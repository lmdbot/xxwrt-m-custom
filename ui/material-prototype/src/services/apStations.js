// Xiaomi hostapd + trafficd + iwinfo, based on the observations in
// https://github.com/imetn/homelab-os/blob/2f95cbc/agent/collect_wireless.go
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i
const usableMac = mac => macPattern.test(mac) && mac !== '00:00:00:00:00:00' && !(parseInt(mac, 16) & 1)
const wifiName = /^(?:wl|wlan|ath|ra|rai|rax|phy)\d[\w.-]*$/
const validIp = value => typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) &&
  value.split('.').every(n => +n < 256) && !value.startsWith('0.')
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 128) : ''
const positive = value => Number.isFinite(+value) && +value > 0 ? +value : null

function radioInfo(device, info, hosts, status) {
  const ssid = clean(status?.ssid) || clean(hosts?.ssid) || clean(info.match(/ESSID:\s*"(.*)"/)?.[1])
  const channel = positive(status?.channel) || positive(hosts?.channel) || positive(info.match(/Channel:\s*(\d+)/)?.[1])
  const freq = (positive(hosts?.freq) || positive(status?.freq)) / 1000 || Number(info.match(/\(([\d.]+)\s*GHz/i)?.[1])
  const band = freq >= 5.925 ? '6G' : freq >= 4.9 ? '5G' : freq >= 2.4 ? '2.4G' :
    channel ? (channel > 14 ? '5G' : '2.4G') : device === 'wl0' ? '5G' : device === 'wl1' ? '2.4G' : ''
  const bssid = clean(status?.bssid).toUpperCase() || info.match(/Access Point:\s*([0-9a-f:]{17})/i)?.[1]?.toUpperCase() || ''
  return {device, ssid, channel, band, bssid}
}

function links(block) {
  // Xiaomi uses a single line with IP and flags. Standard iwinfo has
  // separate RX/TX lines, possibly with decimal bit rates and MCS fields.
  const pair = block.match(/(-?\d+)\s*dBm\s*\/?\s*(-?\d+)\s*dBm/)
  const signal = pair && +pair[1] < 0 && +pair[1] >= -127 ? +pair[1] : null
  const noise = pair && +pair[2] < 0 && +pair[2] >= -127 ? +pair[2] : null
  const columns = block.match(/dBm\s+(\d+)\s+([\d.]+)M(?:\s+\d+){4}\s+([\d.]+)M/i)
  const snr = columns?.[1] ?? block.match(/SNR[:\s]+(\d+)/i)?.[1]
  return {
    signal, noise,
    snr: snr != null ? +snr : signal != null && noise != null ? signal - noise : null,
    rxMbps: positive(columns?.[2] ?? block.match(/\bRX:\s*([\d.]+)\s*M/i)?.[1]),
    txMbps: positive(columns?.[3] ?? block.match(/\bTX:\s*([\d.]+)\s*M/i)?.[1])
  }
}

function jsonObject(text) {
  if (!text) return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}

// A successful empty table is authoritative. Malformed or unavailable data
// should only affect the interface that returned it.
function clientTable(clients) {
  if (!clients || typeof clients !== 'object') return null
  const entries = Array.isArray(clients)
    ? clients.map(row => typeof row === 'string' ? [row, {}] : [row?.mac || row?.addr, row])
    : Object.entries(clients)
  const table = new Map()
  let recognized = false
  for (const [key, row] of entries) {
    const mac = clean(key).toUpperCase()
    if (!macPattern.test(mac) || !row || typeof row !== 'object' || Array.isArray(row)) continue
    recognized = true
    if (!usableMac(mac) || /^(0|false)$/i.test(String(row.assoc))) continue
    table.set(mac, row)
  }
  return recognized || !entries.length ? table : null
}

function hostapdLinks(row, detail) {
  // ubus may serialize a signed dBm value as uint32. Rates are in kbit/s.
  const raw = Number(row.signal ?? row.rssi)
  const dbm = raw > 0x7fffffff ? raw - 0x100000000 : raw
  const signal = detail?.signal ?? (dbm >= -127 && dbm < 0 ? dbm : null)
  const noise = detail?.noise ?? null
  const mbps = value => positive(value) ? Number(value) / 1000 : null
  return {
    signal, noise, snr:detail?.snr ?? (signal != null && noise != null ? signal - noise : null),
    rxMbps:detail?.rxMbps ?? mbps(row.rate?.rx),
    txMbps:detail?.txMbps ?? mbps(row.rate?.tx)
  }
}

function preferStation(row, old) {
  const rank = item => item.hostapd ? 2 : item.associated ? 1 : 0
  return !old || rank(row) > rank(old) ||
    (rank(row) === rank(old) && (row.signal ?? -Infinity) > (old.signal ?? -Infinity))
}

export function parseApSnapshot(output, ap) {
  const [wireless, payload] = output.replace(/\r/g, '').split(/^===TRAFFIC===$/m)
  const radios = new Map(), records = new Map(), excluded = new Set(['wl5'])
  const authoritative = new Set()
  let readable = false
  for (const part of wireless.split(/^===IF:/m).slice(1)) {
    const [header, data] = part.split(/^===ASSOC===$/m)
    const [info, hostSection] = header.split(/^===HOSTAPD===$/m)
    const device = info.split('===')[0].trim()
    if (data == null || !/^[\w.-]{1,24}$/.test(device)) continue
    const [clientsJson, statusJson] = (hostSection || '').split(/^===STATUS===$/m)
    const hosts = jsonObject(clientsJson)
    const clients = clientTable(hosts?.clients)
    // Ignore station/backhaul peers. A live hostapd object can also serve
    // downstream clients on wl5, which used to be skipped unconditionally.
    if (/Mode:\s*(?:Client|Managed|Station|Mesh)/i.test(info)) excluded.add(device)
    if (!clients && excluded.has(device)) continue
    const radio = radioInfo(device, info, hosts, jsonObject(statusJson))
    if (clients || radio.ssid || radio.channel || radio.bssid) radios.set(device, radio)
    if (/^===OK===$/m.test(data)) readable = true
    const details = new Map()
    for (const block of data.trim().split(/\n(?=[\t ]*(?:[\da-f]{2}:){5}[\da-f]{2}\s)/i)) {
      const [raw, address] = block.trim().split(/\s+/, 2)
      const mac = raw.toUpperCase()
      if (!usableMac(mac) || !/dBm|\b[RT]X:/.test(block)) continue
      readable = true
      details.set(mac, {...links(block), ip:validIp(address) ? address : ''})
    }
    if (clients) {
      readable = true
      authoritative.add(device)
    }
    for (const [mac, row] of clients || details) {
      const detail = details.get(mac)
      const metrics = clients ? hostapdLinks(row, detail) : detail
      const station = {mac, ap, ...radio, ...metrics, associated:true, hostapd:!!clients,
        ip:detail?.ip || (validIp(row.ip) ? row.ip : '')}
      if (preferStation(station, records.get(mac))) records.set(mac, station)
    }
  }
  const traffic = jsonObject(payload)
  if (traffic) {
    readable = true
    for (const [key, row] of Object.entries(traffic)) {
      const mac = key.trim().toUpperCase()
      if (!usableMac(mac) || !row || typeof row !== 'object') continue
      const device = clean(row.ifname)
      const station = records.get(mac)
      const radio = radios.get(device)
      // Never revive historical entries, bridge peers or Xiaomi mesh backhaul.
      if (!station && (Number(row.assoc) !== 1 || authoritative.has(device) || excluded.has(device) ||
          (!radio && !wifiName.test(device)))) continue
      const ips = Array.isArray(row.ip_list) ? row.ip_list.filter(x => validIp(x?.ip)) : []
      const item = station || {mac, ap, ...(radio || radioInfo(device, '')), associated: false}
      item.ip ||= ips[0]?.ip || ''
      const name = clean(row.hostname)
      item.name = /^(unknown|null|\*|--)$/i.test(name) ? '' : name
      if (Number(row.assoc) === 1 && item.device === device) {
        item.uptime = positive(row.online_timer)
        const sum = field => {
          const values = ips.map(x => x[field]).filter(v => v !== null && v !== '' && Number.isFinite(+v) && +v >= 0)
          return values.length ? values.reduce((n, v) => n + Number(v), 0) : null
        }
        item.counters = {rx: sum('rx_bytes'), tx: sum('tx_bytes'), rxRate: sum('rx_rate'), txRate: sum('tx_rate')}
      }
      records.set(mac, item)
    }
  }
  if (!readable) throw new Error('AP 未返回可用的 hostapd、iwinfo 或 trafficd 数据')
  const stations = [...records.values()]
  for (const station of stations) {
    if (station.device && !radios.has(station.device)) radios.set(station.device, radioInfo(station.device, ''))
  }
  return {stations, radios:[...radios.values()]}
}

export function parseApStations(output, ap) {
  return parseApSnapshot(output, ap).stations
}

export function mergeApStations(byMac, stations, hints = {}) {
  const best = new Map()
  for (const row of stations) {
    const old = best.get(row.mac)
    if (preferStation(row, old)) best.set(row.mac, row)
  }
  for (const [mac, wifi] of best) {
    const hint = hints[mac] || hints[mac.toLowerCase()] || {}
    const item = byMac.get(mac) || {mac, sources: new Set()}
    if (!item.name || item.name === '--' || item.name === '*') item.name = hint.name || wifi.name || ''
    if (!item.ip || item.ip === '--') item.ip = wifi.ip || hint.ipaddrs?.[0] || ''
    item.ip6 ||= hint.ip6addrs?.[0] || ''
    if (!item.wifi || wifi.associated) item.wifi = wifi
    item.sources.add('wireless')
    item.sources.add('AP')
    item.apOnline = true
    byMac.set(mac, item)
  }
}
