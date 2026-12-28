// Current QWRT discovery only; never replay previous observations.
export function reconcileTerminalClientData(current) {
  return current || null
}

export function terminalDiscoveryEntries({dhcp4 = [], dhcp6 = [], wireless = [], neighbors = []} = {}) {
  return [
    ...dhcp4.map(item => ({item, source: 'dhcp4'})),
    ...dhcp6.map(item => ({item, source: 'dhcp6'})),
    ...wireless.map(item => ({item, source: 'wireless'})),
    ...neighbors.map(item => ({item, source: 'neighbor'}))
  ]
}

// A missing association only supports an inference when at least one AP
// returned a roster. An x86 gateway without a radio need not provide iwinfo.
export function canInferWired(aps, local, hasLocalRadio) {
  if (local.incomplete || (hasLocalRadio && !local.hasApList)) return false
  if (!aps.length && !local.hasApList) return false
  return aps.every(ap => !ap.error && !ap.oldPlugin && Number.isInteger(ap.count) && ap.count >= 0)
}

export function terminalConnectionType({ wifi, online, mac }, inferWired) {
  if (wifi) return 'wireless'
  return inferWired && online === true && usableTerminalMac(mac) ? 'wired' : ''
}

export function formatTerminalConnectionLabel(item) {
  if (item?.connectionType === 'wireless') return item.connectionBand || 'Wi-Fi'
  if (item?.connectionType === 'wired') return '有线'
  return ''
}

// Kernel NUD states are observations, not proof of application reachability.
// Keep weak IPv4 STALE evidence separate from active observations: a router
// behind an external AP cannot infer a client's attachment from br-lan.
const NEIGHBOR_STATES = new Set(['REACHABLE', 'STALE', 'DELAY', 'PROBE', 'FAILED', 'INCOMPLETE', 'PERMANENT', 'NOARP'])
const ACTIVE_NEIGHBOR_STATES = new Set(['REACHABLE', 'DELAY', 'PROBE'])
const neighborIp = value => String(value || '').split('%')[0].toLowerCase()
const neighborMac = value => String(value || '').toUpperCase()
const validNeighborMac = value => /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(value)

const usableTerminalMac = mac => validNeighborMac(mac) && mac !== '00:00:00:00:00:00' && !(parseInt(mac, 16) & 1)

function mergeNeighborStatus(states) {
  if (states.includes('online')) return 'online'
  if (states.includes('unknown')) return 'unknown'
  return states.includes('offline') ? 'offline' : 'unknown'
}

export function parseNeighborTables(responses) {
  const byIp = new Map()
  const observationsByIp = new Map()
  const observationsByMac = new Map()
  let available = false
  const append = (map, key, value) => {
    if (!key) return
    const entries = map.get(key) || []
    entries.push(value)
    map.set(key, entries)
  }
  for (const response of responses) {
    if (typeof response?.stdout !== 'string' || Number(response?.code ?? 0) !== 0) continue
    available = true
    for (const line of response.stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 3 || !parts.includes('dev')) continue
      const state = [...parts].reverse().find(part => NEIGHBOR_STATES.has(part))
      if (!state) continue
      const ip = neighborIp(parts[0])
      const ipv6 = ip.includes(':')
      // IPv6 gateway/router entries and lingering NDP STALE entries are
      // not terminal presence evidence (including link-local addresses).
      if (ipv6 && (parts.includes('router') || state === 'STALE')) continue
      const macIndex = parts.indexOf('lladdr')
      const candidate = macIndex >= 0 ? neighborMac(parts[macIndex + 1]) : ''
      const mac = validNeighborMac(candidate) ? candidate : ''
      // A static PERMANENT/NOARP record alone is not liveness evidence.
      const status = ACTIVE_NEIGHBOR_STATES.has(state) ? 'online' : state === 'FAILED' ? 'offline' : 'unknown'
      const observation = { mac, ip, device: parts[parts.indexOf('dev') + 1], status, ipv4Stale: !ipv6 && state === 'STALE' }
      append(observationsByIp, ip, observation)
      append(observationsByMac, mac, observation)
    }
  }
  for (const [ip, observations] of observationsByIp) {
    byIp.set(ip, mergeNeighborStatus(observations.map(item => item.status)))
  }
  return { available, byIp, observationsByIp, observationsByMac }
}

export function neighborEvidence(table, mac, ...addresses) {
  const key = neighborMac(mac)
  const observations = [
    ...(table.observationsByMac.get(key) || []),
    ...addresses.flatMap(address => (table.observationsByIp.get(neighborIp(address)) || [])
      // Never attribute an IP reassigned to another MAC to an old lease.
      .filter(item => !key || !item.mac || item.mac === key))
  ]
  return {
    status: mergeNeighborStatus(observations.map(item => item.status)),
    ipv4Stale: observations.some(item => item.ipv4Stale)
  }
}

// External APs are invisible to iwinfo on the main router. Never infer
// wired attachment merely from br-lan or a stale ARP record.
export function resolveTerminalRosterPresence({qwrtOnline = false, qwrtOnlineKnown = false, apOnline = false} = {}) {
  const online = qwrtOnline === true || apOnline === true
  return {online, onlineKnown: online || qwrtOnlineKnown === true}
}

export function discoverLanNeighbors(table, lanDevices, hints = {}) {
  const allowed = new Set(lanDevices.filter(Boolean))
  if (!allowed.size) return []
  const rows = []
  for (const [mac, observations] of table.observationsByMac) {
    if (!usableTerminalMac(mac)) continue
    const matches = observations.filter(item => allowed.has(item.device) && item.status === 'online')
    if (!matches.length) continue
    const hint = hints[mac] || hints[mac.toLowerCase()] || {}
    rows.push({mac, ip: matches.find(item => !item.ip.includes(':'))?.ip || '',
      ip6: matches.find(item => item.ip.includes(':') && !item.ip.startsWith('fe80:'))?.ip ||
        matches.find(item => item.ip.includes(':'))?.ip || '',
      name: hint.name || '', qwrtOnline: true, qwrtOnlineKnown: true,
      online: true, onlineKnown: true, source: 'neighbor'})
  }
  return rows
}
