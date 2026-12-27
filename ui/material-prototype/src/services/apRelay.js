import { parseApStations } from './apStations.js'

export function isApIp(ip) {
  if (typeof ip !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) return false
  const [a,b,c,d] = ip.split('.').map(Number)
  return b <= 255 && c <= 255 && d <= 255 &&
    (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31))
}

export function relayTransport(api) {
  const url = new URL(api.baseUrl)
  if (url.protocol === 'https:' && !api.ignoreTlsErrors) return 'https'
  if (url.protocol === 'http:' && isApIp(url.hostname)) return 'lan'
  return 'blocked'
}

// No interactive shell, scan, UCI change or package installation on the AP.
// Probe common Xiaomi VAPs as well as interfaces exposed by other drivers.
const SAMPLE = `
seen=" "
for path in wl0 wl1 wl13 wl16 wl17 /sys/class/net/wl* /sys/class/net/ath* /sys/class/net/ra* /sys/class/net/phy*; do
  i=\${path##*/}
  case "$i" in wl5|*[!a-zA-Z0-9_.-]*) continue;; esac
  case "$seen" in *" $i "*) continue;; esac
  seen="$seen$i "
  info=$(iwinfo "$i" info 2>/dev/null) || info=""
  printf '\\n===IF:%s===\\n%s\\n===ASSOC===\\n' "$i" "$info"
  iwinfo "$i" assoclist 2>/dev/null && printf '\\n===OK===\\n'
done
printf '\\n===TRAFFIC===\\n'
ubus -S call trafficd hw 2>/dev/null || ubus call trafficd hw 2>/dev/null || :
`

// rpcd rejects env on authenticated file.exec. Pass the secret via file.write
// only to a private, single-use directory in OpenWrt tmpfs. A detached expiry
// also covers interrupted requests between the write and the SSH invocation.
const PREPARE = `
umask 077
command -v dbclient >/dev/null || exit 41
d=$(mktemp -d /tmp/xxwrt-ap.XXXXXXXX) || exit 42
( sleep 45; rm -rf "$d" ) </dev/null >/dev/null 2>&1 &
echo "$d"`

const COLLECT = `
umask 077
export HOME="$1"
trap 'rm -rf "$HOME"' EXIT
mkdir "$HOME/.ssh" || exit 42
{
  IFS= read -r pin && IFS= read -r DROPBEAR_PASSWORD || exit 42
} < "$HOME/input"
rm -f "$HOME/input" || exit 42
keys="$HOME/.ssh/known_hosts"
if [ -n "$pin" ]; then
  printf '%s\\n' "$pin" > "$keys" || exit 42
  trust="-o StrictHostKeyChecking=yes"
else
  trust="-y"
fi
export DROPBEAR_PASSWORD
dbclient -T -I 6 $trust "root@$2" "$3" > "$HOME/sample" || exit 43
unset DROPBEAR_PASSWORD
[ -s "$keys" ] || exit 44
head -n 1 "$keys"
if [ "$4" = zip ] && command -v gzip >/dev/null && command -v base64 >/dev/null; then
  echo '===GZIP==='
  gzip -c "$HOME/sample" | base64
else
  cat "$HOME/sample"
fi`

export class ApError extends Error {}
const failed = message => { throw new ApError(message) }
const validPin = (pin, ip) => typeof pin === 'string' && pin.startsWith(ip + ' ') &&
  /^\S+ [\w@.+-]+ [a-zA-Z0-9+/=]{30,8192}$/.test(pin)

async function decode(data) {
  if (!data.startsWith('===GZIP===\n')) return data
  const bytes = Uint8Array.from(atob(data.slice(11)), ch => ch.charCodeAt(0))
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const decoder = new TextDecoder()
  let output = ''
  while (true) {
    const {done, value} = await reader.read()
    if (done) return output + decoder.decode()
    output += decoder.decode(value, {stream:true})
    if (output.length > 1024 * 1024) {
      await reader.cancel()
      failed('AP 返回的数据过大')
    }
  }
}

export async function collectAp(api, config, pairing = false) {
  const {ip, password, pin = '', lanOrigin} = config
  if (!isApIp(ip)) failed('请填写 AP 的局域网 IPv4 地址')
  if (typeof password !== 'string' || !password || /[\0\r\n]/.test(password)) failed('请填写有效的 root 密码')
  if ((!pairing || pin) && !validPin(pin, ip)) failed('请重新配对 AP')
  const mode = relayTransport(api)
  if (mode === 'blocked' || (mode === 'lan' && api.baseUrl !== lanOrigin))
    failed('请使用有效的 HTTPS 入口，或确认可信内网 HTTP 地址')
  const token = api.session
  const rpc = async (method, args) => {
    if (!token || api.session !== token) failed('路由器会话已变更')
    // Keep the credential out of diagnostics and prohibit HTTP redirects.
    const response = await api.httpRequest('POST', {
      url: api.baseUrl + '/ubus', data: api.envelope('file', method, args, token),
      headers: {'Content-Type':'application/json', Accept:'application/json'},
      connectTimeout: 4500, readTimeout: 11000, disableRedirects: true
    })
    if (response.status !== 200) failed('主路由请求失败，请检查入口与登录状态')
    const body = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    if (body?.result?.[0] !== 0) failed('请检查主路由的 file.exec、file.write 权限及 RPC 超时')
    return body.result[1] || {}
  }
  const exec = (script, ...args) => rpc('exec', {command:'/bin/sh', params:['-c',script,'ap',...args]})
  const prep = await exec(PREPARE)
  if (prep.code === 41) failed('主路由缺少 Dropbear dbclient')
  const dir = prep.stdout?.trim()
  if (prep.code !== 0 || !/^\/tmp\/xxwrt-ap\.[a-zA-Z0-9]{8}$/.test(dir)) failed('主路由无法创建临时目录')
  let result
  try {
    await rpc('write', {path:dir + '/input', mode:0o600, data:pin + '\n' + password + '\n'})
    result = await exec(COLLECT, dir, ip, SAMPLE, typeof DecompressionStream === 'function' ? 'zip' : 'plain')
  } catch (error) {
    await exec('rm -rf "$1"', dir).catch(() => {})
    throw error
  }
  if (result.code !== 0) {
    if (/host key|hostkey|fingerprint|key mismatch|not accepted/i.test(result.stderr || '') && pin)
      failed('SSH 主机密钥不匹配，请核实 AP 身份后移除并重新配对')
    if (/password|auth fail|exited before auth|permission denied/i.test(result.stderr || ''))
      failed('SSH 认证失败，请检查密码和 dbclient 密码认证支持')
    failed('SSH 采集失败，请检查 AP 地址、SSH 服务和主路由 dbclient')
  }
  const boundary = result.stdout.indexOf('\n')
  const actual = result.stdout.slice(0, boundary).trim()
  if (boundary < 0 || !validPin(actual, ip) || (pin && actual !== pin)) failed('无法验证 AP 主机密钥')
  const raw = await decode(result.stdout.slice(boundary + 1))
  return {pin:actual, stations:parseApStations(raw, ip)}
}
