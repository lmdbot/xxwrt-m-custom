import test from 'node:test'
import assert from 'node:assert/strict'
import { parseWanTrafficHistory, readWanTrafficHistory, mergeWanTrafficHistory,
  updateLocalBandwidthHistory } from '../src/services/wanTrafficHistory.js'

const time = 1796626200
const device = 'pppoe-wan'
const make = patch => ({
  time, uptime: 1000, wan: { device }, wans: [{ device }],
  history: { interval: 3, wan: [[time-9, 2048, 512], [time-6, 0, 0]] },
  ...patch
})

test('reads only the native authenticated snapshot history; absence and errors are optional', async () => {
  const parsed = await readWanTrafficHistory({ call: async (...args) => {
    assert.deepEqual(args, ['maofan', 'snapshot', { history: true }, true])
    return make()
  } })
  assert.equal(parsed.device, device)
  assert.deepEqual(parsed.points, [
    { time: (time-9)*1000, rx: 2, tx: .5 }, { time: (time-6)*1000, rx: 0, tx: 0 }
  ])
  assert.equal(await readWanTrafficHistory({ call: async () => null }), null)
  assert.equal(await readWanTrafficHistory({ call: async () => { throw Error('denied') } }), null)
  assert.equal(parseWanTrafficHistory(make({history:undefined}), time*1000), null)
})

test('rejects malformed, future and older-than-window samples; duplicate epochs and latest are reconciled', () => {
  const parsed = parseWanTrafficHistory(make({
    history: { interval: 30, wan: [
      [time-3, 3072, 512], [time-6, 1024, 1024], [time-6, 2048, 512],
      [time-900, 0, 0], [time-901, 1, 1], [time+1, 3, 4],
      [time-7, null, 1], [time-8, -1, 1], [time-9, '2', 1], {}
    ] },
    latest_rate: {time, rx:4096, tx:128}
  }), time*1000)
  assert.equal(parsed.interval, 30)
  assert.deepEqual(parsed.points.map(row=>[row.time/1000-time,row.rx,row.tx]), [
    [-900,0,0],[-6,2,.5],[-3,3,.5],[0,4,.125]
  ])
  assert.equal(parseWanTrafficHistory(make({latest_rate:{time:time-6,rx:999,tx:999}}),time*1000).points.at(-1).rx,0)
})

test('multiple WANs stay aggregate even if only one WAN is up', () => {
  const parsed = parseWanTrafficHistory(make({
    wan: {device,multi:true,total_count:2,online_count:1},
    wans: [{device,up:true},{device:'eth1',up:false}]
  }), time*1000)
  assert.equal(parsed.device,null)
  assert.equal(parsed.points.length,2)
})

test('merges only local points newer than router history, aligned for clock skew; re-backfill replaces overlaps', () => {
  const appNow = time*1000 + 45000
  const history = parseWanTrafficHistory(make(), appNow)
  const local = [
    {time:appNow-7000,rx:88,tx:88}, {time:appNow-6000,rx:99,tx:99},
    {time:appNow-3000,rx:5,tx:3}
  ]
  const stitched = mergeWanTrafficHistory(history,local,appNow)
  assert.deepEqual(stitched.map(row=>row.rx),[2,0,5])
  assert.equal(stitched.at(-1).time,time*1000-3000)
  const newer = parseWanTrafficHistory(make({latest_rate:{time:time-3,rx:8192,tx:1024}}),appNow)
  assert.deepEqual(mergeWanTrafficHistory(newer,local,appNow).map(row=>row.rx),[2,0,8])
  assert.equal(mergeWanTrafficHistory(history,local,appNow+900000).length,0)
  assert.equal(mergeWanTrafficHistory(null,local,appNow),local)
  assert.deepEqual(updateLocalBandwidthHistory(local,{time:appNow+900000,rx:0,tx:0}),[
    {time:appNow+900000,rx:0,tx:0}
  ])
})
