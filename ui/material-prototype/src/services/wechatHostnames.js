// Optional name enrichment. The router returns a MAC/name map, never raw files.
const MAC = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/
const keyFor = value => typeof value === 'string' ? value.trim().toUpperCase() : ''

export function resolveWechatHostname(names, mac, fallback = '') {
  const key = keyFor(mac)
  return (MAC.test(key) && names?.[key]) || fallback
}

export async function readWechatHostnames(client) {
  const names = Object.create(null)
  try {
    const reply = await client.call('luci.xxwrt-wechat-hostnames', 'GetHostnames', {}, true)
    const map = reply?.names
    if (!map || typeof map !== 'object' || Array.isArray(map)) return names
    for (const [mac, value] of Object.entries(map)) {
      const key = keyFor(mac)
      const name = typeof value === 'string' ? value.trim() : ''
      if (MAC.test(key) && name && name.length <= 255 &&
          !/[\x00-\x1f\x7f]/.test(name) && !MAC.test(keyFor(name)) &&
          !['unknown', 'null', 'undefined', '--', '*', '未知'].includes(name.toLowerCase())) {
        names[key] = name
      }
    }
  } catch (_) {
    // Older routers, missing helper, and denied requests all fall back to QWRT.
  }
  return names
}
