// SPDX-License-Identifier: Apache-2.0
// Vue-port geometry for MaoFan createTrafficChart() (line mode).
// Adapted for generic dated series, responsive dimensions, null samples and load/percent scales.
// https://github.com/huladabang/luci-theme-maofan/blob/938b93a515b83aab98c50393a21174984af80de6/packages/luci-app-maofan/htdocs/luci-static/resources/maofan/dashboard.js#L296-L721

function niceCeiling(value) {
  if (!(value > 0)) return 1
  const order = 10 ** Math.floor(Math.log10(value))
  return ([1, 2, 2.5, 5, 10].find(step => step * order >= value) ?? 10) * order
}

export function buildMaoFanLine(samples = [], series = [], options = {}) {
  const width = Math.max(160, options.width || 360), height = Math.max(126, options.height || 190)
  const left = width < 220 ? 39 : options.axisWidth ?? 56
  const right = width - 14, top = 12, bottom = height - 25
  const gap = Number.isFinite(options.gapMs) && options.gapMs > 0 ? options.gapMs : Infinity
  const rows = samples.filter(sample => Number.isFinite(sample?.time)).slice().sort((a, b) => a.time - b.time)
  const start = rows[0]?.time ?? null, end = rows.at(-1)?.time ?? null
  const span = start === null ? 0 : end - start
  let minimum = Infinity, maximum = -Infinity
  for (const row of rows) for (const entry of series) {
    const v = row[entry.key]
    if (!Number.isFinite(v)) continue
    minimum = Math.min(minimum, v)
    maximum = Math.max(maximum, v)
  }
  const hasData = minimum !== Infinity
  let low = 0, high = 1
  if (hasData && options.fit) {
    const pad = maximum - minimum < .01 ? 1 : Math.max((maximum - minimum) * .18, options.minPad ?? .5)
    low = minimum - pad
    high = maximum + pad
  } else if (hasData) {
    low = minimum < 0 ? -niceCeiling(-minimum) : 0
    high = Math.max(low + Number.EPSILON, niceCeiling(maximum))
  }
  const x = time => span > 0 ? left + (time - start) / span * (right - left) : (left + right) / 2
  const y = value => bottom - (value - low) / (high - low) * (bottom - top)
  const seriesPlots = series.map(entry => {
    const segments = []
    let points = []
    const flush = () => { if (points.length) segments.push(points); points = [] }
    for (const row of rows) {
      const value = row[entry.key]
      if (!Number.isFinite(value)) { flush(); continue }
      if (points.length && row.time - points.at(-1).time > gap) flush()
      points.push({time:row.time, value, x:x(row.time), y:y(value)})
    }
    flush()
    return {
      ...entry,
      segments:segments.map(segment => {
        const line = segment.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ',' + p.y.toFixed(1)).join('')
        const area = segment.length > 1
          ? line + 'L' + segment.at(-1).x.toFixed(1) + ',' + bottom + 'L' + segment[0].x.toFixed(1) + ',' + bottom + 'Z'
          : null
        return {line, area, single:segment.length === 1 ? segment[0] : null}
      })
    }
  })
  const hoverRows = rows.flatMap(row => {
    const values = series.filter(entry => Number.isFinite(row[entry.key])).map(entry => ({
      key:entry.key, title:entry.title, color:entry.color, value:row[entry.key], y:y(row[entry.key])
    }))
    return values.length ? [{time:row.time, x:x(row.time), values}] : []
  })
  const yTicks = Array.from({length:5}, (_, i) => {
    const value = low + (high - low) * (4 - i) / 4
    return {value, y:y(value), label:minimum < 0 || value >= 0}
  })
  const divisions = width < 280 ? 2 : width < 470 ? 3 : 5
  const xTicks = !hasData ? [] : !span ? [{time:start, x:x(start), anchor:'middle'}]
    : Array.from({length:divisions + 1}, (_, i) => {
      const time = start + i / divisions * span
      return {time, x:x(time), anchor:i === 0 ? 'start' : i === divisions ? 'end' : 'middle'}
    })
  return {width,height,left,right,top,bottom,start,end,gap,span,hasData,series:seriesPlots,hoverRows,xTicks,yTicks}
}

export function nearestMaoFanPoint(model, x) {
  const {left,right,hoverRows,span,gap} = model
  if (x < left || x > right || !hoverRows.length) return null
  let lo = 0, hi = hoverRows.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (hoverRows[mid].x < x) lo = mid + 1
    else hi = mid
  }
  const after = hoverRows[lo], before = hoverRows[lo - 1]
  const best = before && Math.abs(before.x - x) <= Math.abs(after.x - x) ? before : after
  // A wide empty span is not a measurement; hover should not bridge it either.
  if (span && Number.isFinite(gap) && Math.abs(best.x - x) > (right - left) * gap / span / 2) return null
  return best
}
