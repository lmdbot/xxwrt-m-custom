import test from 'node:test'
import assert from 'node:assert/strict'
import { readWirelessStations } from '../src/services/telemetry.js'
import { canInferWired, terminalConnectionType, reconcileTerminalClientData, terminalDiscoveryEntries, resolveTerminalRosterPresence, parseNeighborTables, neighborEvidence, discoverLanNeighbors, formatTerminalConnectionLabel } from '../src/services/terminalPresence.js'

test('refresh replaces prior QWRT data, including failed reads', () => {
  const first = {data:[{mac:'AA:BB:CC:DD:EE:FF'}], neighbors:[]}
  assert.equal(reconcileTerminalClientData(first), first)
  const empty = {data:[], neighbors:[]}
  assert.deepEqual(reconcileTerminalClientData(empty, first), empty)
  assert.equal(reconcileTerminalClientData(null, first), null)
})
test('roster admits DHCP, local Wi-Fi and live LAN neighbors', () => {
  const item = {mac:'AA:BB:CC:DD:EE:FF'}
  assert.deepEqual(terminalDiscoveryEntries({dhcp4:[item],dhcp6:[item],wireless:[item],neighbors:[item]}).map(x=>x.source), ['dhcp4','dhcp6','wireless','neighbor'])
  assert.deepEqual(terminalDiscoveryEntries(), [])
})
test('only QWRT evidence decides presence and attachment', () => {
  assert.deepEqual(resolveTerminalRosterPresence({qwrtOnline:true}), {online:true,onlineKnown:true})
  assert.deepEqual(resolveTerminalRosterPresence({qwrtOnlineKnown:true}), {online:false,onlineKnown:true})
  assert.deepEqual(resolveTerminalRosterPresence(), {online:false,onlineKnown:false})
  assert.equal(formatTerminalConnectionLabel({connectionType:'wireless',connectionBand:'5G'}),'5G')
  assert.equal(formatTerminalConnectionLabel({}), '')
})
const neighborResponse = (...lines) => ({code: 0, stdout: lines.join('\n')})
const testMac = 'AA:BB:CC:DD:EE:FF'

test('active IPv4 and non-router IPv6 NUD observations support presence; permanent entries do not prove it', () => {
  for (const state of ['REACHABLE', 'DELAY', 'PROBE']) {
    for (const ip of ['192.168.100.88', '2001:db8::88']) {
      const table = parseNeighborTables([neighborResponse(ip + ' dev br-lan lladdr ' + testMac + ' ' + state + ' extern_learn')])
      assert.equal(neighborEvidence(table, testMac, ip).status, 'online')
    }
  }
  const table = parseNeighborTables([neighborResponse('192.168.100.88 dev br-lan lladdr ' + testMac + ' PERMANENT')])
  assert.equal(neighborEvidence(table, testMac).status, 'unknown')
})

test('IPv6 stale and router entries are ignored; IPv4 failed without a MAC is matched by IP', () => {
  const table = parseNeighborTables([neighborResponse(
    '192.168.100.88 dev br-lan FAILED',
    'fe80::88 dev br-lan lladdr ' + testMac + ' STALE',
    'fe80::1 dev br-lan lladdr ' + testMac + ' router REACHABLE'
  )])
  assert.deepEqual(neighborEvidence(table, testMac, '192.168.100.88', 'fe80::88'), {status: 'offline', ipv4Stale: false})
  assert.equal(neighborEvidence(table, testMac).status, 'unknown')
})

test('IPv4 stale alone never establishes online presence', () => {
  const table = parseNeighborTables([neighborResponse('192.168.100.88 dev br-lan lladdr ' + testMac + ' STALE')])
  assert.deepEqual(neighborEvidence(table, testMac), {status:'unknown',ipv4Stale:true})
  assert.equal(resolveTerminalRosterPresence().online, false)
})

test('neighbor-only roster admits active unicast LAN devices, excludes WAN and stale', () => {
  const table = parseNeighborTables([neighborResponse(
    '192.168.100.88 dev br-lan lladdr AA:BB:CC:DD:EE:FF REACHABLE',
    '192.168.100.89 dev br-lan lladdr 02:00:00:00:00:01 STALE',
    '10.0.0.1 dev wan lladdr 02:00:00:00:00:02 REACHABLE',
    '192.168.100.90 dev br-lan lladdr 01:00:00:00:00:03 REACHABLE',
    '2001:db8::88 dev br-lan lladdr AA:BB:CC:DD:EE:FF DELAY'
  )])
  const rows = discoverLanNeighbors(table, ['br-lan'], {[testMac]:{name:'LAN host'}})
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'LAN host')
  assert.equal(rows[0].ip6, '2001:db8::88')
  assert.equal(rows[0].qwrtOnline, true)
  assert.deepEqual(discoverLanNeighbors(table, []), [])
})

test('neighbor evidence does not mark a previous lease online after IP reassignment', () => {
  const table = parseNeighborTables([neighborResponse('192.168.100.88 dev br-lan lladdr 02:00:00:00:00:01 REACHABLE')])
  assert.equal(neighborEvidence(table, testMac, '192.168.100.88').status, 'unknown')
  assert.equal(neighborEvidence(table, '02:00:00:00:00:01', '192.168.100.88').status, 'online')
  assert.equal(parseNeighborTables([{code: 1, stdout: ''}]).available, false)
})

test('wired is inferred only for an identifiable, online client without a wireless match', () => {
  const client = {mac:testMac, online:true}
  assert.equal(terminalConnectionType(client, true), 'wired')
  assert.equal(formatTerminalConnectionLabel({connectionType:'wired'}), '有线')
  assert.equal(terminalConnectionType(client, false), '')
  for (const online of [false, undefined]) assert.equal(terminalConnectionType({...client, online}, true), '')
  for (const mac of ['', '--', '00:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF']) {
    assert.equal(terminalConnectionType({...client, mac}, true), '')
  }
  for (const wifi of [{device:'wlan0'}, {ap:'192.168.100.139'}]) {
    assert.equal(terminalConnectionType({...client, wifi}, true), 'wireless')
    assert.equal(terminalConnectionType({...client, wifi}, false), 'wireless')
  }
})

test('an x86 gateway can rely on external APs, but a missing or failed roster is not an empty one', () => {
  const external = [{count:14}, {count:0}]
  assert.equal(canInferWired(external, {}, false), true)
  assert.equal(canInferWired([], {}, false), false)
  assert.equal(canInferWired(external, {}, true), false)
  assert.equal(canInferWired([], {hasApList:true}, true), true)
  for (const ap of [{}, {count:0,error:'SSH'}, {count:2,oldPlugin:true}]) {
    assert.equal(canInferWired([...external,ap], {hasApList:true}, true), false)
  }
})

test('a partial iwinfo query preserves confirmed stations but disables negative inference', async () => {
  const read = second => readWirelessStations({call:async (_,method,params) => {
    if (method === 'devices') return {devices:['wl0','wl1']}
    if (method === 'info') return {mode:'Master'}
    return params.device === 'wl0' ? {results:[{mac:testMac}]} : second
  }})
  const partial = await read(null)
  assert.equal(partial.stations[0].mac, testMac)
  assert.equal(canInferWired([{count:14}], partial, true), false)
  assert.equal(canInferWired([{count:14}], await read({results:[]}), true), true)
})
