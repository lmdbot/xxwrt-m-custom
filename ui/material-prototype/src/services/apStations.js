// Xiaomi trafficd + iwinfo, based on the observations in
// https://github.com/imetn/homelab-os/blob/2f95cbc/agent/collect_wireless.go
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i
const usableMac = mac => macPattern.test(mac) && mac !== '00:00:00:00:00:00' && !(parseInt(mac, 16) & 1)
const wifiName = /^(?:wl|wlan|ath|ra|rai|rax|phy)\d[\w.-]*$/
const validIp = value => typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) &&
  value.split('.').every(n => +n < 256) && !value.startsWith('0.')
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 128) : ''
const positive = value => Number.isFinite(+value) && +value > 0 ? +value : null

function radioInfo(device, info) {
  const ssid = clean(info.match(/ESSID:\s*"(.*)"/)?.[1])
  const channel = positive(info.match(/Channel:\s*(\d+)/)?.[1])
  const freq = Number(info.match(/\(([\d.]+)\s*GHz/i)?.[1])
  const band = freq >= 5.925 ? '6G' : freq >= 4.9 ? '5G' : freq >= 2.4 ? '2.4G' :
    channel ? (channel > 14 ? '5G' : '2.4G') : device === 'wl0' ? '5G' : device === 'wl1' ? '2.4G' : ''
  const bssid = info.match(/Access Point:\s*([0-9a-f:]{17})/i)?.[1]?.toUpperCase() || ''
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

export function parseApSnapshot(output, ap) {
  const [wireless, payload] = output.replace(/\r/g, '').split(/^===TRAFFIC===$/m)
  const radios = new Map(), records = new Map(), excluded = new Set(['wl5'])
  let readable = false
  for (const part of wireless.split(/^===IF:/m).slice(1)) {
    const [header, data] = part.split(/^===ASSOC===$/m)
    const device = header.split('===')[0].trim()
    if (!data || !/^[\w.-]{1,24}$/.test(device)) continue
    if (/Mode:\s*(?:Client|Managed|Station|Mesh)/i.test(header)) excluded.add(device)
    if (excluded.has(device)) continue
    const radio = radioInfo(device, header)
    if (radio.ssid || radio.channel || radio.bssid) radios.set(device, radio)
    if (/^===OK===$/m.test(data)) readable = true
    for (const block of data.trim().split(/\n(?=[\t ]*(?:[\da-f]{2}:){5}[\da-f]{2}\s)/i)) {
      const [raw, address] = block.trim().split(/\s+/, 2)
      const mac = raw.toUpperCase()
      if (!usableMac(mac) || !/dBm|\b[RT]X:/.test(block)) continue
      readable = true
      records.set(mac, {mac, ap, ...radio, ...links(block), associated: true, ip: validIp(address) ? address : ''})
    }
  }
  let traffic
  try { traffic = JSON.parse(payload) } catch { /* association-only firmware */ }
  if (traffic && typeof traffic === 'object' && !Array.isArray(traffic)) {
    readable = true
    for (const [key, row] of Object.entries(traffic)) {
      const mac = key.trim().toUpperCase()
      if (!usableMac(mac) || !row || typeof row !== 'object') continue
      const device = clean(row.ifname)
      const station = records.get(mac)
      const radio = radios.get(device)
      // Never revive historical entries, bridge peers or Xiaomi mesh backhaul.
      if (!station && (Number(row.assoc) !== 1 || excluded.has(device) ||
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
  if (!readable) throw new Error('AP 未返回可用的 trafficd 或 iwinfo 数据')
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
    if (!old || Number(row.associated) > Number(old.associated) ||
        (row.associated === old.associated && (row.signal ?? -Infinity) > (old.signal ?? -Infinity))) best.set(row.mac, row)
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
