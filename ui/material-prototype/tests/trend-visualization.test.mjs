import test from 'node:test'
import assert from 'node:assert/strict'
import {summarizeTrend} from '../src/services/trendVisualization.js'
import {buildMaoFanLine, nearestMaoFanPoint} from '../src/services/maofanLineGeometry.js'

const now = 1700000000000
const single = [{key:'value',title:'CPU'}]
test('trend covers only the real sampled interval, with summary values unchanged',()=>{
  const stats = summarizeTrend([{time:now-1800000,value:12},{time:now-1200000,value:20},{time:now-600000,value:18}])
  const chart = buildMaoFanLine(stats.points,single,{gapMs:stats.gapMs,fit:true})
  assert.deepEqual([stats.minimum,stats.maximum,stats.average],[12,20,50/3])
  assert.deepEqual([chart.start,chart.end],[now-1800000,now-600000])
  assert.deepEqual([chart.hoverRows[0].x,chart.hoverRows.at(-1).x],[chart.left,chart.right])
  assert.equal(chart.series[0].segments.length,1)
  assert.ok(chart.series[0].segments[0].area.endsWith('Z'))
})
test('flat zero stays centered in fitted history; a single real sample stays visible',()=>{
  const stats = summarizeTrend([{time:now,value:0},{time:now+300000,value:0}])
  assert.equal(stats.flat,true)
  const chart = buildMaoFanLine(stats.points,single,{fit:true})
  assert.equal(chart.hoverRows[0].values[0].y,(chart.top+chart.bottom)/2)
  const one = buildMaoFanLine(stats.points.slice(0,1),single,{fit:true})
  assert.equal(one.series[0].segments[0].single.x,(one.left+one.right)/2)
  assert.equal(one.series[0].segments[0].area,null)
})
test('long gaps split both paths and gradient areas; no tooltip invents samples in the gap',()=>{
  const stats = summarizeTrend([{time:now,value:12},{time:now+300000,value:15},{time:now+5*3600000,value:17},{time:now+5*3600000+300000,value:21}])
  const chart = buildMaoFanLine(stats.points,single,{gapMs:stats.gapMs})
  assert.equal(stats.gaps,1)
  assert.equal(chart.series[0].segments.length,2)
  assert.equal(nearestMaoFanPoint(chart,(chart.left+chart.right)/2),null)
  assert.equal(nearestMaoFanPoint(chart,chart.right).values[0].value,21)
})
test('live SVG keeps actual time spacing and draws each direction independently',()=>{
  const samples = [{time:now,rx:0,tx:12},{time:now+3000,rx:null,tx:15},{time:now+9000,rx:24,tx:16}]
  const chart = buildMaoFanLine(samples,[{key:'rx'},{key:'tx'}],{gapMs:15000})
  assert.equal(chart.series[0].segments.length,2)
  assert.equal(chart.series[1].segments.length,1)
  assert.ok(Math.abs(chart.hoverRows[1].x-(chart.left+(chart.right-chart.left)/3))<.00001)
  assert.deepEqual(nearestMaoFanPoint(chart,chart.hoverRows[1].x).values.map(v=>v.key),['tx'])
  assert.equal(chart.series[0].segments[0].single.value,0)
})
test('empty, invalid and out-of-order observations are safe',()=>{
  const stats = summarizeTrend([{time:now+300000,value:3.4},{time:now,value:2.2},{time:NaN,value:null}])
  assert.deepEqual([stats.firstTime,stats.maximum,stats.average],[now,3.4,2.8])
  const chart = buildMaoFanLine([{time:now,value:'n/a'}],single)
  assert.equal(chart.hasData,false)
  assert.equal(chart.hoverRows.length,0)
  assert.equal(nearestMaoFanPoint(chart,100),null)
})
