/**
 * All client refresh entry points use one status policy.
 *
 * WeChatPush (when installed) is the only authority for its monitored
 * devices. Each poll reads a new router-side snapshot; a failed poll is NOT
 * replaced by a prior app snapshot, including within the old 90s grace.
 * DHCP/ARP/iwinfo may supplement addresses and discovered clients.
 */
export function reconcileTerminalClientData(current, previous = null) {
  if (!current) return null
  // Installation is capability metadata, not cached terminal observations.
  // Retain that flag if the next RPC has insufficient permissions to detect it.
  return {
    ...current,
    wechatInstalled: Boolean(current.wechatInstalled || previous?.wechatInstalled),
    wechatRecords: Array.isArray(current.wechatRecords) ? current.wechatRecords : [],
    wechatAliases: Array.isArray(current.wechatAliases) ? current.wechatAliases : [],
    monitorAvailable: current.monitorAvailable === true
  }
}

export function resolveTerminalPresence({ wechatInstalled, monitored, fallbackOnline, fallbackKnown }) {
  if (wechatInstalled) {
    const status = monitored?.status
    return {
      online: status === 'online',
      onlineKnown: status === 'online' || status === 'offline',
      monitorStatus: status === 'online' || status === 'offline' ? status : ''
    }
  }
  return {
    online: fallbackOnline === true,
    onlineKnown: fallbackKnown === true,
    monitorStatus: ''
  }
}

// Only QWRT's current discovery (DHCPv4/DHCPv6/associated Wi-Fi) and
// WeChatPush's *online* monitor roster may introduce a terminal. Xiaomi
// inventory and OpenAppFilter never enlarge the device list.
export function terminalDiscoveryEntries({
  dhcp4 = [], dhcp6 = [], wireless = [], wechatRecords = []
} = {}) {
  return [
    ...dhcp4.map(item => ({ item, source: 'dhcp4' })),
    ...dhcp6.map(item => ({ item, source: 'dhcp6' })),
    ...wireless.map(item => ({ item, source: 'wireless' })),
    ...wechatRecords.filter(item => item?.status === 'online')
      .map(item => ({ item, source: 'wechatpush' }))
  ]
}

// Kernel NUD states are observations, not proof of application reachability.
// Keep weak IPv4 STALE evidence separate from active observations: a router
// behind an external AP cannot infer a client's attachment from br-lan.
const NEIGHBOR_STATES = new Set(['REACHABLE', 'STALE', 'DELAY', 'PROBE', 'FAILED', 'INCOMPLETE', 'PERMANENT', 'NOARP'])
const ACTIVE_NEIGHBOR_STATES = new Set(['REACHABLE', 'DELAY', 'PROBE'])
const neighborIp = value => String(value || '').split('%')[0].toLowerCase()
const neighborMac = value => String(value || '').toUpperCase()
const validNeighborMac = value => /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(value)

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
      const state = parts.findLast(part => NEIGHBOR_STATES.has(part))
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
      const observation = { mac, status, ipv4Stale: !ipv6 && state === 'STALE' }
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

/**
 * Explicit priority requested for the terminal screen:
 * 1. WeChatPush online -> online, even if Xiaomi reports offline.
 * 2. Not WeChatPush online AND Xiaomi explicitly offline -> offline.
 * 3. Otherwise, use the QWRT neighbour/association state; unknown remains
 *    unknown. Xiaomi online never authorizes an online status.
 *
 * Only an explicit offline flag in a freshly fetched Xiaomi record can
 * override QWRT. A historical record without such a flag proves nothing.
 */
export function resolveTerminalRosterPresence({
  monitored, xiaomiReportedOffline = false,
  qwrtOnline = false, qwrtOnlineKnown = false,
  qwrtIpv4Stale = false, confirmedWired = false
} = {}) {
  if (monitored?.status === 'online')
    return { online: true, onlineKnown: true, monitorStatus: 'online' }
  if (xiaomiReportedOffline === true)
    return { online: false, onlineKnown: true, monitorStatus: monitored?.status === 'offline' ? 'offline' : '' }
  // A fresh, explicit wired attachment may support an idle IPv4 neighbour.
  // Historical or unknown attachment must not turn STALE into online.
  const idleWired = !qwrtOnlineKnown && qwrtIpv4Stale === true && confirmedWired === true
  return {
    online: qwrtOnline === true || idleWired,
    onlineKnown: qwrtOnlineKnown === true || qwrtOnline === true || idleWired,
    monitorStatus: monitored?.status === 'offline' ? 'offline' : ''
  }
}
