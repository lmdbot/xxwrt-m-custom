// MaoFan maofan.snapshot {history:true} exports the collector's aggregate
// ring buffer as [unix seconds, RX bytes/sec, TX bytes/sec]. The selected
// interface in XX-WRT is a kernel device, not a LuCI logical interface name.
export const WAN_HISTORY_MS = 15 * 60 * 1000
export const MAX_COUNTER_GAP_MS = 15000

const positiveEpoch = n => Number.isSafeInteger(n) && n > 0 && n < 1e11
const validRate = n => typeof n === 'number' && Number.isFinite(n) && n >= 0

function wanScope(snapshot) {
  const wan = snapshot?.wan
  if (!wan || typeof wan !== 'object') return null
  const list = Array.isArray(snapshot.wans) ? snapshot.wans : []
  if (wan.multi || wan.total_count > 1 || list.length > 1) return { device: null }
  const device = list[0]?.device || wan.device
  return typeof device === 'string' && device ? { device } : null
}

export function parseWanTrafficHistory(snapshot, receivedAt) {
  const scope = wanScope(snapshot)
  const history = snapshot?.history
  if (!scope || !positiveEpoch(snapshot.time) || !Number.isFinite(receivedAt) ||
      !Array.isArray(history?.wan)) return null
  const routerNow = snapshot.time * 1000
  const interval = Number.isInteger(history.interval) && history.interval >= 1 && history.interval <= 30
    ? history.interval : 3
  const rows = new Map()
  const add = (time, rx, tx) => {
    if (!positiveEpoch(time) || time * 1000 > routerNow || time * 1000 < routerNow - WAN_HISTORY_MS ||
        !validRate(rx) || !validRate(tx)) return
    const t = time * 1000
    rows.set(t, { time: t, rx: rx / 1024, tx: tx / 1024 })
  }
  for (const row of history.wan) if (Array.isArray(row)) add(...row.slice(0, 3))
  // Some cache revisions include a latest point not yet in the ring. Do not
  // duplicate a point at the same time or use an untimestamped current speed.
  const latest = snapshot.latest_rate
  if (latest && !rows.has(latest.time * 1000)) add(latest.time, latest.rx, latest.tx)
  const points = [...rows.values()].sort((a, b) => a.time - b.time)
  return { ...scope, interval, points, receivedAt, routerNow, uptime: snapshot.uptime }
}

export async function readWanTrafficHistory(client) {
  try {
    const snapshot = await client.call('maofan', 'snapshot', { history: true }, true)
    return parseWanTrafficHistory(snapshot, Date.now())
  } catch {
    return null // Optional: no MaoFan, no permission or transient router error.
  }
}

// The collector is authoritative up to its latest sample. Continue with
// newer matching local samples only, aligned to the router's time base.
export function mergeWanTrafficHistory(history, local = [], now = Date.now()) {
  if (!history?.points.length) return local
  const offset = history.routerNow - history.receivedAt
  const cutoff = now + offset - WAN_HISTORY_MS
  const newest = history.points.at(-1).time
  return [
    ...history.points.filter(point => point.time >= cutoff),
    ...local.map(point => ({ ...point, time: point.time + offset }))
      .filter(point => point.time > newest && point.time >= cutoff)
  ]
}

export function updateLocalBandwidthHistory(points, point) {
  return [...points.filter(item => item.time >= point.time - WAN_HISTORY_MS && item.time < point.time), point]
}
