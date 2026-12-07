/** Summarize real buckets only. Chart geometry lives in the shared SVG renderer. */
export function summarizeTrend(points = [], range = 'h24') {
  const valid = (Array.isArray(points) ? points : [])
    .filter(p => Number.isFinite(p?.time) && Number.isFinite(p?.value))
    .slice().sort((a,b)=>a.time-b.time)
  // Retain the existing maximum interpolation interval for each history window.
  const gapMs = range==='d30' ? 9*3600000 : range==='d7' ? 2*3600000 : 25*60000
  if (!valid.length) return {points:valid,gapMs,gaps:0,minimum:null,maximum:null,average:null,firstTime:null,lastTime:null,flat:false}
  let minimum = Infinity, maximum = -Infinity, sum = 0, gaps = 0
  valid.forEach((p,i)=>{
    minimum = Math.min(minimum,p.value)
    maximum = Math.max(maximum,p.value)
    sum += p.value
    if (i && p.time - valid[i-1].time > gapMs) gaps++
  })
  return {points:valid,gapMs,gaps,minimum,maximum,average:sum/valid.length,
    firstTime:valid[0].time,lastTime:valid.at(-1).time,flat:maximum-minimum<.01}
}
