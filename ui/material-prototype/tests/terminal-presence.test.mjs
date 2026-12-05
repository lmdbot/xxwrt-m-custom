import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileTerminalClientData, terminalDiscoveryEntries, resolveTerminalRosterPresence, parseNeighborTables, neighborEvidence, discoverLanNeighbors, formatTerminalConnectionLabel } from '../src/services/terminalPresence.js'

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
