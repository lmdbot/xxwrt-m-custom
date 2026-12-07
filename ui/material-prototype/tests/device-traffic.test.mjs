import test from 'node:test'
import assert from 'node:assert/strict'
import {compareDeviceTrafficDescending, parseMaofanDeviceTraffic, parseNlbwDeviceTraffic, readDeviceTraffic} from '../src/services/deviceTraffic.js'

const first = 'AA:BB:CC:DD:EE:FF'
const second = '02:00:00:00:00:02'
const unknown = '00:00:00:00:00:00'
const now = 1760000000
const maofanRpc = ['maofan','snapshot',{history:false},true]
const nlbwRpc = ['file','exec',{command:'/usr/sbin/nlbw',params:['-c','json','-g','mac'],env:null},true]
function fixture(accounting = {}) {
  return {time:now, clients:[{mac:'02:00:00:00:00:99',online:true}], accounting:{
    available:true,source:'nlbwmon',period:'本月',updated:now-5,interval:30,...accounting
  }}
}
function nlbw(rows, columns = ['mac','conns','rx_bytes','rx_pkts','tx_bytes','tx_pkts']) {
  return {code:0,stdout:JSON.stringify({columns,data:rows})}
}
function rpc(...replies) {
  const calls = []
  return {calls,async call(...args) {
    calls.push(args)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply
  }}
}

test('MaoFan daily ledger is MAC-keyed and never mixed with current-period totals', () => {
  const result = parseMaofanDeviceTraffic(fixture({
    today:{[first.toLowerCase()]:{rx:1536,tx:0}},
    totals:{[first]:{rx:999999,tx:111111},[second]:{rx:12345,tx:5678}},
    rates:{[first]:{rx:12,tx:23,h:[[3,2]]},[second]:{rx:25,tx:null}}
  }))
  assert.equal(result.available,true)
  assert.equal(result.source,'nlbwmon')
  assert.equal(result.period,'today')
  assert.deepEqual({...result.byMac},{
    [first]:{rxBytes:1536,txBytes:0,rxBps:12,txBps:23},
    [second]:{rxBytes:null,txBytes:null,rxBps:25,txBps:null}
  })
})

test('uses reported conntrack seven-day totals and rejects stale or future rates', () => {
  for(const updated of [now-91,now-301,now+1,null]){
    const result = parseMaofanDeviceTraffic(fixture({
      source:'conntrack',period:'近 7 天',updated,
      today:{[first]:{rx:'',tx:null}},
      totals:{[first]:{rx:100,tx:10},[unknown]:{rx:300,tx:600}},
      rates:{[first]:{rx:5,tx:7}}
    }))
    assert.equal(result.period,'recent7d')
    assert.equal(result.source,'conntrack')
    assert.deepEqual({...result.byMac},{[first]:{rxBytes:100,txBytes:10,rxBps:null,txBps:null}})
  }
})

test('nlbw MAC-grouped output preserves partial and explicit zero values without summing duplicates', () => {
  const sample = nlbw([
    [first.toLowerCase(),5,0,2,'80',7],
    [second,1,123,2,99,8],[second,1,999,2,1234,8],
    [unknown,1,999,2,1234,8],
    ['02:00:00:00:00:03',3,false,2,'29',4]
  ])
  const result = parseNlbwDeviceTraffic(sample)
  assert.equal(result.period,'period')
  assert.deepEqual({...result.byMac},{
    [first]:{rxBytes:0,txBytes:80,rxBps:null,txBps:null},
    '02:00:00:00:00:03':{rxBytes:null,txBytes:29,rxBps:null,txBps:null}
  })
})

test('prefers a usable MaoFan snapshot without invoking exec; existing nlbw alone returns period totals', async () => {
  const direct = rpc(fixture({today:{[first]:{rx:2,tx:3}}}))
  assert.equal((await readDeviceTraffic(direct)).byMac[first].rxBytes,2)
  assert.deepEqual(direct.calls,[maofanRpc])
  const fallback = rpc(new Error('unsupported'),nlbw([[first,1,100,2,80,3]]))
  const result = await readDeviceTraffic(fallback)
  assert.deepEqual(result.byMac[first],{rxBytes:100,txBytes:80,rxBps:null,txBps:null})
  assert.deepEqual(fallback.calls,[maofanRpc,nlbwRpc])
})

test('unsupported sources, non-zero exit and malformed or non-grouped data stay unavailable', async () => {
  const badResponses = [
    null,{code:0,stdout:'truncated'}, {code:127,stdout:nlbw([]).stdout},
    nlbw([], ['ip','mac','rx_bytes','tx_bytes']), nlbw([], ['mac','mac','rx_bytes','tx_bytes']),
    new Error('permission denied')
  ]
  for(const response of badResponses){
    const client = rpc(fixture({available:false}),response)
    const result = await readDeviceTraffic(client)
    assert.equal(result.available,false)
    assert.equal(result.period,null)
    assert.deepEqual({...result.byMac},{})
    assert.deepEqual(client.calls,[maofanRpc,nlbwRpc])
  }
})

test('terminal traffic sort ranks byte sums, not speed; stable ties and unknown totals come last', () => {
  const rows = [
    {id:'missing'},
    {id:'speedOnly',traffic:{rxBps:9999999,txBps:9999999}},
    {id:'measuredZero',traffic:{rxBytes:0,txBytes:0}},
    {id:'oneDirection',traffic:{rxBytes:null,txBytes:30}},
    {id:'bigDown',traffic:{rxBytes:150,txBytes:3}},
    {id:'sumWins',traffic:{rxBytes:130,txBytes:24}},
    {id:'equalSum',traffic:{rxBytes:151,txBytes:2}},
    {id:'huge1',traffic:{rxBytes:Number.MAX_SAFE_INTEGER,txBytes:2}},
    {id:'huge2',traffic:{rxBytes:Number.MAX_SAFE_INTEGER,txBytes:3}}
  ]
  assert.deepEqual(rows.sort((a,b) => compareDeviceTrafficDescending(a.traffic,b.traffic)).map(row => row.id),
    ['huge2','huge1','sumWins','bigDown','equalSum','oneDirection','measuredZero','missing','speedOnly'])
})
