// Optional read-only hostname enrichment. No device discovery or presence data.
const SNAPSHOT = '/tmp/wechatpush/devices.json'
const ALIASES = '/usr/share/wechatpush/api/device_aliases.list'
const MAC = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/
const keyFor = value => typeof value === 'string' ? value.trim().toUpperCase() : ''
function cleanName(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim()
  return name && name.length <= 255 && !/[\x00-\x1f\x7f]/.test(name) &&
    !['unknown','null','undefined','--','*','未知'].includes(name.toLowerCase()) &&
    !MAC.test(name.toUpperCase()) ? name : ''
}

export function parseWechatHostnames(snapshot, aliases) {
  const names = Object.create(null)
  if (typeof snapshot?.data === 'string' && snapshot.data.length <= 524288) {
    try {
      const rows = JSON.parse(snapshot.data)?.devices
      if (Array.isArray(rows)) for (const row of rows.slice(0, 1024)) {
        const mac = keyFor(row?.mac)
        const name = cleanName(row?.name) || cleanName(row?.hostname)
        if (MAC.test(mac) && name && !names[mac]) names[mac] = name
      }
    } catch (_) { /* An invalid snapshot contributes no names. */ }
  }
  if (typeof aliases?.data === 'string' && aliases.data.length <= 65536) {
    const seen = new Set()
    for (const line of aliases.data.split(/\r?\n/)) {
      const match = /^\s*(\S+)\s+(.+?)\s*$/.exec(line)
      if (!match) continue
      const mac = keyFor(match[1]), name = cleanName(match[2])
      // Only MAC-keyed aliases: an IP may have been reassigned.
      if (MAC.test(mac) && name && !seen.has(mac)) {
        seen.add(mac)
        names[mac] = name
      }
    }
  }
  return names
}

export function resolveWechatHostname(names, mac, fallback = '') {
  const key = keyFor(mac)
  return (MAC.test(key) && names?.[key]) || fallback
}

export async function readWechatHostnames(client) {
  const call = async (object, method, params = {}) => {
    try { return await client.call(object, method, params, true) }
    catch (_) { return null }
  }
  // rc.list includes disabled init services. If permission is missing,
  // check only the init script metadata, never the plugin configuration.
  const services = await call('rc', 'list')
  let installed = Boolean(services && Object.hasOwn(services, 'wechatpush'))
  if (!services || typeof services !== 'object' || Array.isArray(services)) {
    const stat = await call('file', 'stat', {path:'/etc/init.d/wechatpush'})
    installed = Boolean(stat && ['file','link','symlink'].includes(stat.type))
  }
  if (!installed) return Object.create(null)
  const [snapshot, aliases] = await Promise.all([
    call('file','read',{path:SNAPSHOT}),
    call('file','read',{path:ALIASES})
  ])
  // The original file contains other fields; only MAC -> name survives parsing.
  // No App-side caching of old names, no status or connection fields returned.
  return parseWechatHostnames(snapshot, aliases)
}
