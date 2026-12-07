// Use the same read-only LuCI data source as WeChatPush's own device page.
// The response can contain status/address fields; only MAC and name are used.
const SNAPSHOT = '/tmp/wechatpush/devices.json'
const INIT = '/etc/init.d/wechatpush'
const MAC = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/
const keyFor = value => typeof value === 'string' ? value.trim().toUpperCase() : ''

function cleanName(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return ''
  const name = value.trim()
  return name && name.length <= 255 && !MAC.test(keyFor(name)) &&
    !['unknown', 'null', 'undefined', '--', '*', '未知'].includes(name.toLowerCase()) ? name : ''
}

export function resolveWechatHostname(names, mac, fallback = '') {
  const key = keyFor(mac)
  return (MAC.test(key) && names?.[key]) || fallback
}

export async function readWechatHostnames(client) {
  const names = Object.create(null)
  const call = async (object, method, args = {}) => {
    try { return await client.call(object, method, args, true) }
    catch (_) { return null }
  }

  // Include installed but disabled services. If rc.list itself is unavailable,
  // use only init-file metadata, never the plugin's config or its credentials.
  const services = await call('rc', 'list')
  const hasServiceList = services && typeof services === 'object' && !Array.isArray(services)
  if (hasServiceList) {
    if (!Object.hasOwn(services, 'wechatpush')) return names
  } else {
    const metadata = await call('file', 'stat', {path:INIT})
    if (!['file', 'link', 'symlink'].includes(metadata?.type)) return names
  }

  const response = await call('file', 'read', {path:SNAPSHOT})
  if (typeof response?.data !== 'string' || response.data.length > 524288) return names
  try {
    const rows = JSON.parse(response.data)?.devices
    if (!Array.isArray(rows)) return names
    for (const row of rows.slice(0, 1024)) {
      const mac = keyFor(row?.mac)
      const name = cleanName(row?.name) || cleanName(row?.hostname)
      if (MAC.test(mac) && name && !names[mac]) names[mac] = name
    }
  } catch (_) {
    // A missing or malformed snapshot is not a router connection error.
  }
  return names
}
