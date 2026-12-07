// MaoFan's dashboard uses maofan.snapshot -> accounting. Use only that
// read-only subobject, without importing its device roster or presence.
// Upstream: huladabang/luci-theme-maofan, packages/maofan-data/.../snapshot.uc.
const MAC = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/
const MAX_ROWS = 4096
const MAX_NLBW_BYTES = 512 * 1024

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const macKey = value => {
  const mac = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return MAC.test(mac) && mac !== '00:00:00:00:00:00' && mac !== 'FF:FF:FF:FF:FF:FF' ? mac : null
}
const emptyEntry = () => ({rxBytes:null, txBytes:null, rxBps:null, txBps:null})
const emptyTraffic = () => ({available:false, source:null, period:null, byMac:Object.create(null)})

// Avoid coercing null, blanks, booleans or missing data to zero. nlbw sends
// integer JSON counters; numeric strings are accepted for compatible forks.
function counter(value) {
  if (typeof value === 'string' && /^\d{1,16}$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

// Rank by volume within a presence group. Rates cannot be mixed with byte
// totals, and a measured zero still ranks ahead of a missing total.
function trafficTotalBytes(traffic) {
  const rx = counter(traffic?.rxBytes), tx = counter(traffic?.txBytes)
  if (rx === null && tx === null) return null
  return BigInt(rx ?? 0) + BigInt(tx ?? 0)
}

export function compareDeviceTrafficDescending(a, b) {
  const first = trafficTotalBytes(a), second = trafficTotalBytes(b)
  if (first === second) return 0
  if (first === null) return 1
  if (second === null) return -1
  return first > second ? -1 : 1
}

function addPairs(byMac, pairs, keys) {
  if (!record(pairs)) return 0
  const [rxKey, txKey] = keys
  let entries = 0
  for (const [rawMac, pair] of Object.entries(pairs).slice(0, MAX_ROWS)) {
    const mac = macKey(rawMac)
    if (!mac || !record(pair)) continue
    const rx = counter(pair.rx), tx = counter(pair.tx)
    if (rx === null && tx === null) continue
    const entry = byMac[mac] ?? (byMac[mac] = emptyEntry())
    // If keys differ only by MAC case, don't count or reassign either direction twice.
    entry[rxKey] ??= rx
    entry[txKey] ??= tx
    entries++
  }
  return entries
}

function periodKey(label) {
  if (['今日', '当日', 'today'].includes(label)) return 'today'
  if (['近 7 天', '近7天', '最近7天', 'recent7d'].includes(label)) return 'recent7d'
  return 'period'
}

export function parseMaofanDeviceTraffic(snapshot) {
  const accounting = snapshot?.accounting
  if (!record(accounting) || accounting.available !== true ||
      !['nlbwmon','conntrack'].includes(accounting.source)) return emptyTraffic()
  const byMac = Object.create(null)
  // Pick one counter period for the whole result. Never pass a full-period
  // value off as a daily one for a device missing from the daily ledger.
  const todayRows = addPairs(byMac, accounting.today, ['rxBytes', 'txBytes'])
  const periodRows = todayRows || addPairs(byMac, accounting.totals, ['rxBytes', 'txBytes'])
  const period = todayRows ? 'today' : periodRows ? periodKey(accounting.period) : null
  // Compare timestamps from the same router, not the phone's wall clock.
  // MaoFan emits sampled bytes/second (rx=download, tx=upload), never bits/s.
  const now = counter(snapshot.time), updated = counter(accounting.updated)
  const interval = counter(accounting.interval) ?? 30
  const maxAge = Math.max(30, Math.min(120, interval * 3))
  if (now !== null && updated !== null && updated > 0 && now >= updated && now - updated <= maxAge) {
    addPairs(byMac, accounting.rates, ['rxBps', 'txBps'])
  }
  return {available:true, source:accounting.source, period, byMac}
}

export function parseNlbwDeviceTraffic(response) {
  const raw = response?.stdout
  if (response?.code !== 0 || typeof raw !== 'string' || raw.length > MAX_NLBW_BYTES)
    return emptyTraffic()
  let data
  try { data = JSON.parse(raw) } catch (_) { return emptyTraffic() }
  if (!Array.isArray(data?.columns) || !Array.isArray(data.data)) return emptyTraffic()
  const fields = data.columns
  const macIdx = fields.indexOf('mac'), rxIdx = fields.indexOf('rx_bytes'), txIdx = fields.indexOf('tx_bytes')
  if ([macIdx, rxIdx, txIdx].includes(-1)) return emptyTraffic()
  // Only consume the MAC-grouped shape. It has no IP/family/protocol grouping,
  // so summing here could double count a malformed or incompatible reply.
  if (fields.some(field => !['mac','conns','rx_bytes','rx_pkts','tx_bytes','tx_pkts'].includes(field)) ||
      fields.length !== new Set(fields).size) return emptyTraffic()
  const byMac = Object.create(null)
  const seen = new Set()
  for (const row of data.data.slice(0, MAX_ROWS)) {
    if (!Array.isArray(row)) continue
    const mac = macKey(row[macIdx])
    if (!mac) continue
    if (seen.has(mac)) {
      delete byMac[mac]
      continue
    }
    seen.add(mac)
    const rxBytes = counter(row[rxIdx]), txBytes = counter(row[txIdx])
    if (rxBytes !== null || txBytes !== null) {
      byMac[mac] = {rxBytes, txBytes, rxBps:null, txBps:null}
    }
  }
  return {available:true, source:'nlbwmon', period:'period', byMac}
}

export async function readDeviceTraffic(client) {
  let snapshot
  try { snapshot = await client.call('maofan', 'snapshot', {history:false}, true) }
  catch (_) { /* Missing/denied optional MaoFan RPC must not break the terminal list. */ }
  const native = parseMaofanDeviceTraffic(snapshot)
  if (native.available) return native

  // Optional, permitted fallback for routers already running nlbwmon. No shell,
  // dynamic arguments, configuration changes, installation, or counter reset.
  try {
    const response = await client.call('file', 'exec', {
      command:'/usr/sbin/nlbw', params:['-c','json','-g','mac'], env:null
    }, true)
    return parseNlbwDeviceTraffic(response)
  } catch (_) {
    return emptyTraffic()
  }
}
