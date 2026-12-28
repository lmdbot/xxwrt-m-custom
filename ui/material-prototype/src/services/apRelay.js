import { parseApSnapshot } from './apStations.js'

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
objects=$(ubus list 'hostapd.*' 2>/dev/null | grep -E '^hostapd\\.[a-zA-Z0-9_][a-zA-Z0-9_.-]*$')
for path in wl0 wl1 wl5 wl13 wl16 wl17 $objects /sys/class/net/wl* /sys/class/net/ath* /sys/class/net/ra* /sys/class/net/phy*; do
  i=\${path##*/}
  i=\${i#hostapd.}
  case "$i" in ''|-*|*[!a-zA-Z0-9_.-]*) continue;; esac
  case "$seen" in *" $i "*) continue;; esac
  seen="$seen$i "
  info=$(iwinfo "$i" info 2>/dev/null) || info=""
  printf '\\n===IF:%s===\\n%s\\n' "$i" "$info"
  if clients=$(ubus -S call "hostapd.$i" get_clients 2>/dev/null) ||
     clients=$(ubus call "hostapd.$i" get_clients 2>/dev/null); then
    printf '===HOSTAPD===\\n%s\\n' "$clients"
    case "$info" in
      *'ESSID: "'*) ;;
      *) printf '===STATUS===\\n'
         ubus call "hostapd.$i" get_status 2>/dev/null || : ;;
    esac
  fi
  printf '\\n===ASSOC===\\n'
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
d=$(mktemp -d /tmp/xxwrt-ap.XXXXXX) || exit 42
: > "$d/input" || exit 42
( sleep 60; rm -rf "$d" ) </dev/null >/dev/null 2>&1 &
echo "$d"`

// Never hold a file.exec request open for SSH. rpcd can kill a long exec
// independently of the phone's HTTP timeout. Only publish completed output.
const START = `
umask 077
export HOME="$1"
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
(
  export DROPBEAR_PASSWORD
  limit=""
  if command -v timeout >/dev/null; then limit="timeout 15"; fi
  $limit dbclient -T -I 8 $trust "root@$2" "$3" > "$HOME/sample" 2>"$HOME/err"
  rc=$?
  unset DROPBEAR_PASSWORD
  if [ "$rc" != 0 ]; then
    if grep -Eiq 'host key mismatch|key unknown|not accepted|identification has changed' "$HOME/err"; then
      echo KEY
    elif grep -Eiq 'no matching|no match for|no common|algorithm negotiation' "$HOME/err"; then
      echo ALGO
    elif grep -Eiq 'refused|unreachable|no route|timed out|timeout|connect failed' "$HOME/err"; then
      echo CONNECT
    elif grep -Eiq 'password|auth fail|exited before auth|permission denied|no auth' "$HOME/err"; then
      echo AUTH
    else
      echo "SSH $rc"
    fi
  elif [ ! -s "$keys" ]; then
    echo NOPIN
  else
    head -n 1 "$keys"
    if [ "$4" = zip ] && command -v gzip >/dev/null && command -v base64 >/dev/null; then
      echo '===GZIP==='
      gzip -c "$HOME/sample" | base64
    elif command -v base64 >/dev/null; then
      echo '===BASE64==='
      base64 "$HOME/sample"
    else
      cat "$HOME/sample"
    fi
  fi > "$HOME/tmp"
  mv "$HOME/tmp" "$HOME/result"
) </dev/null >/dev/null 2>&1 &
echo STARTED`

// rpcd buffers both output pipes. Read at most 16 KiB per reply, even on
// routers without gzip. ASCII wrapping protects UTF-8 across chunk boundaries.
const POLL = `
file="$1/result"
[ -d "$1" ] || { echo EXPIRED; exit; }
[ -f "$file" ] || { echo WAIT; exit; }
size=$(wc -c < "$file")
echo "READY $size"
dd if="$file" bs=16384 skip="$2" count=1 2>/dev/null`

const plugin = 'luci.xxwrt-ap'
const pageSize = 8192

async function collectWithPlugin(rpc, credentials) {
  const {ticket} = await rpc('启动采集', 'start', credentials, plugin)
  if (!/^[0-9a-f-]{36}$/.test(ticket || '')) failed('主路由未返回有效采集编号')
  const deadline = Date.now() + 20000
  let pause = 300, page = 0, bytes
  for (;;) {
    if (pause) await new Promise(resolve => setTimeout(resolve, pause))
    const {wait, size, hex} = await rpc('读取采集结果', 'read', {ticket, page}, plugin)
    if (wait && !page) {
      if (Date.now() >= deadline) failed('SSH 采集超过 20 秒，请检查 AP 的 22 端口')
      pause = Math.min(1500, pause * 2)
      continue
    }
    const offset = page * pageSize
    if (!Number.isSafeInteger(size) || size <= offset || size > 1048576 ||
        (bytes && size !== bytes.length) || typeof hex !== 'string' ||
        hex.length !== 2 * Math.min(pageSize, size - offset) || !/^[a-f0-9]+$/.test(hex))
      failed('主路由采集结果不完整，请重试')
    bytes ??= new Uint8Array(size)
    for (let i = 0; i < hex.length; i += 2)
      bytes[offset + i / 2] = parseInt(hex.slice(i, i + 2), 16)
    if (++page * pageSize >= size) return new TextDecoder().decode(bytes)
    pause = 0
  }
}

export class ApError extends Error {}
const failed = message => { throw new ApError(message) }
const validPin = (pin, ip) => typeof pin === 'string' && pin.startsWith(ip + ' ') &&
  /^\S+ [\w@.+-]+ [a-zA-Z0-9+/=]{30,8192}$/.test(pin)

async function decode(data) {
  if (data.startsWith('===BASE64===\n')) {
    return new TextDecoder().decode(Uint8Array.from(atob(data.slice(13)), ch => ch.charCodeAt(0)))
  }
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
  const origin = api.baseUrl
  async function rpc(stage, method, args, object = 'file') {
    if (!token || api.session !== token || origin !== api.baseUrl) failed('路由器会话已变更')
    const label = stage + '（' + object + '.' + method + '）'
    let response, body
    try {
      response = await api.httpRequest('POST', {
        url: origin + '/ubus', data: api.envelope(object, method, args, token),
        headers: {'Content-Type':'application/json', Accept:'application/json'},
        connectTimeout: 4500, readTimeout: 11000, disableRedirects: true
      })
    } catch {
      failed(label + '未收到主路由响应，请检查网络和 HTTPS 入口')
    }
    if (response.status !== 200) failed(label + '主路由返回 HTTP ' + response.status)
    try { body = typeof response.data === 'string' ? JSON.parse(response.data) : response.data }
    catch { failed(label + '返回格式异常，请检查 /ubus 反向代理') }
    const status = body?.result?.[0] ?? body?.error?.code
    if (status !== 0 && status !== '0') {
      // Some uhttpd builds hide missing objects behind an access error.
      // Probe without credentials. Never retry an SSH request via a different backend.
      if (method === 'info' && [3,4,6,-32000,-32003,-32601].includes(Number(status))) return null
      if (Number(status) === -32000 && stage === '准备采集')
        failed('未找到可用的 AP 采集接口，请在主路由安装 AP 采集插件并重新登录 · RPC -32000')
      if ([6,-32003].includes(Number(status))) {
        if (object === plugin) failed(label + '权限不足，请使用获准访问 xxwrt-ap 的账号重新登录 · RPC ' + status)
        failed(label + '权限不足 · RPC ' + status + '。尚未连接 AP。请在主路由安装 AP 采集插件，已安装请确认账号具有 xxwrt-ap 权限并重新登录。')
      }
      const reason = {
        2:'参数不兼容', 3:'主路由不支持此方法', 4:'主路由缺少接口或目标文件',
        7:'主路由 RPC 超时',
        8:'返回内容过大或接口不支持', 9:'主路由内部错误', 10:'主路由连接失败',
        '-32002':'会话无效，请重新登录'
      }[status] || '主路由调用失败'
      const code = Number.isInteger(Number(status)) ? ' · RPC ' + Number(status) : ''
      failed(label + reason + code)
    }
    const data = body.result[1] || {}
    if (object === plugin && data.error) {
      const messages = new Map([
        ['IP','请填写 AP 的局域网 IPv4 地址'], ['PASSWORD','请检查 AP root 密码'],
        ['PIN','请核实 AP 身份后重新配对'], ['EXPIRED','采集结果已失效，请重试'],
        ['STORAGE','主路由无法创建临时目录']
      ])
      failed(messages.get(data.error) || '主路由 AP 采集插件调用失败')
    }
    return data
  }
  const info = await rpc('检查采集插件', 'info', {}, plugin)
  if (info && info.version !== 1) failed('请更新主路由 AP 采集插件')
  const output = info ? await collectWithPlugin(rpc, {ip, password, pin}) :
    await collectWithFile(rpc, {ip, password, pin})
  const result = await parseOutput(output, ip, pin, info?.revision || 1)
  return {...result, oldPlugin:!!info && (info.revision || 1) < 3}
}

async function collectWithFile(rpc, {ip, password, pin}) {
  const exec = (stage, script, ...args) => rpc(stage, 'exec', {command:'/bin/sh', params:['-c',script,'ap',...args]})
  const prep = await exec('准备采集', PREPARE)
  if (prep.code === 41) failed('主路由缺少 Dropbear dbclient')
  const dir = prep.stdout?.trim()
  if (prep.code !== 0 || !/^\/tmp\/xxwrt-ap\.[a-zA-Z0-9]{6,8}$/.test(dir)) failed('主路由无法创建临时目录')
  let output = ''
  try {
    await rpc('写入临时凭据', 'write', {path:dir + '/input', mode:0o600, data:pin + '\n' + password + '\n'})
    const job = await exec('启动采集', START, dir, ip, SAMPLE, typeof DecompressionStream === 'function' ? 'zip' : 'plain')
    if (job.code !== 0 || job.stdout?.trim() !== 'STARTED') failed('主路由未能启动采集，请检查临时文件权限')
    const deadline = Date.now() + 20000
    let index = 0, pause = 300
    for (;;) {
      if (pause) await new Promise(resolve => setTimeout(resolve, pause))
      const result = await exec('读取采集结果', POLL, dir, String(index))
      const data = result.stdout || ''
      if (data.trim() === 'WAIT') {
        if (Date.now() >= deadline) failed('SSH 采集超过 20 秒，请检查 AP 的 22 端口')
        pause = Math.min(1500, pause * 2)
        continue
      }
      const match = /^READY\s+(\d+)\n/.exec(data)
      if (!match || result.code !== 0) failed('主路由采集结果已失效，请重试')
      const size = Number(match[1])
      if (size > 1500000) failed('AP 返回的数据过大')
      const chunk = data.slice(match[0].length)
      if (!chunk) failed('主路由未返回采集数据')
      output += chunk
      if (++index * 16384 >= size) break
      pause = 0
    }
  } finally {
    await exec('清理临时文件', 'rm -rf "$1"', dir).catch(() => {})
  }
  return output
}

async function parseOutput(output, ip, pin, revision) {
  const boundary = output.indexOf('\n')
  const header = (boundary < 0 ? output : output.slice(0, boundary)).trim()
  if (header === 'KEY') failed('SSH 主机密钥不匹配，请核实 AP 身份后移除并重新配对')
  if (header === 'CLOSED') failed('AP 关闭了 SSH 连接，请检查 root 密码及 AP 登录限制')
  if (header === 'AUTH') failed('SSH 认证失败，请检查 root 密码和 dbclient 密码认证支持')
  if (header === 'ALGO') failed('主路由与 AP 的 SSH 算法不兼容，请检查固件版本')
  if (header === 'CONNECT' || /^SSH (124|137|143)$/.test(header)) failed('SSH 连接失败或超时，请检查 AP 的 IP 和 22 端口')
  if (/^SSH \d+$/.test(header)) failed('主路由连接 AP 失败（' + header + '）')
  if (header === 'STORAGE') failed('主路由无法保存 AP 采集结果，请检查临时目录')
  const update = '请在主路由更新 AP 采集插件后重试'
  if (header === 'NOPIN') failed('主路由未记录 AP 主机密钥。' + (revision < 2 ? update :
    '若缺少 ssh-keyscan，请在主路由安装 openssh-client-utils。若已安装，请检查 AP 的 SSH 服务和 22 端口。'))
  if (header === 'KEYFORMAT' || !header || boundary < 0)
    failed('主路由未返回完整的 AP 主机密钥。' + (revision < 2 ? update : '请检查主路由的 SSH 客户端'))

  // Older collectors send the first known_hosts line verbatim. Only parse
  // that header, never a key-like string from the remote wireless data.
  const [host, algorithm, key] = header.split(/[ \t]+/)
  if (![ip, ip + ':22', '[' + ip + ']:22'].includes(host))
    failed('AP 主机密钥记录的地址与配置不符，请核实 AP 地址')
  const actual = [ip, algorithm, key].join(' ')
  if (!validPin(actual, ip)) failed('AP 主机密钥格式异常。' + (revision < 2 ? update : '请检查主路由的 SSH 客户端'))
  if (pin && actual !== pin) failed('SSH 主机密钥不匹配，请核实 AP 身份后移除并重新配对')
  try {
    const raw = await decode(output.slice(boundary + 1))
    return {pin:actual, ...parseApSnapshot(raw, ip)}
  } catch (e) {
    if (e instanceof ApError) throw e
    failed('SSH 已连接，未读到可用的 hostapd、iwinfo 或 trafficd 数据，请检查 AP 固件')
  }
}
