<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Vue port of MaoFan's native SVG traffic plot, with App-specific scales and accessibility. -->
<script setup>
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { buildMaoFanLine, nearestMaoFanPoint } from '../services/maofanLineGeometry.js'

const props = defineProps({
  samples:{type:Array, default:()=>[]},
  series:{type:Array, default:()=>[]},
  unit:{type:String, default:''},
  title:{type:String, default:'实时曲线'},
  gapMs:{type:Number, default:15000},
  fit:{type:Boolean, default:false},
  precision:{type:Number, default:1},
  showLegend:{type:Boolean, default:true}
})
const root = ref(null)
const measuredWidth = ref(360)
const hoveredTime = ref(null)
const hidden = ref(new Set())
const id = useId()
let observer
const palette = ['var(--mf-chart-down)', 'var(--mf-chart-up)', 'var(--mf-chart-third)']
const allSeries = computed(() => props.series.map((s,i)=>({...s,color:s.color || palette[i % palette.length]})))
const shownSeries = computed(() => allSeries.value.filter(s=>!hidden.value.has(s.key)))
const model = computed(() => buildMaoFanLine(props.samples,shownSeries.value,{
  width:measuredWidth.value,height:measuredWidth.value < 375 ? 184 : 202,
  gapMs:props.gapMs,fit:props.fit,axisWidth:props.unit.trim()==='KB/s'?61:43,
  minPad:props.precision === 2 ? .05 : .5
}))
const picked = computed(() => model.value.hoverRows.find(row => row.time === hoveredTime.value) ?? null)
const tooltipOffset = computed(() => {
  const percent = (picked.value?.x ?? 0) / model.value.width * 100
  return percent > 52 ? {right:(100-percent)+'%'} : {left:percent+'%'}
})
const visibleTitle = computed(() => props.title + '（' + model.value.hoverRows.length + ' 个有效采样点）')
const clock = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const clockSeconds = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
const day = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit'})
const detail = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
const tickDate = t => (model.value.span >= 172800000 ? day : model.value.span < 120000 ? clockSeconds : clock).format(t)
const detailDate = t => detail.format(t)
const valueText = v => Number(v).toFixed(props.precision) + props.unit
function axisText(value) {
  if (props.unit.trim() === 'KB/s' && value >= 1024) {
    return (value / 1024).toFixed(value >= 10240 ? 0 : 1).replace(/\.0$/,'') + ' MB/s'
  }
  const digits = value === 0 || Math.abs(value) >= 100 ? 0 : props.precision
  return Number(value.toFixed(digits)).toString() + props.unit
}
function selectSeries(key) {
  const next = new Set(hidden.value)
  if (next.has(key)) next.delete(key)
  else if (shownSeries.value.length > 1) next.add(key)
  hidden.value = next
  hoveredTime.value = null
}
function pointAt(event) {
  const rect = event.currentTarget.getBoundingClientRect()
  if (!rect.width) return
  const x = (event.clientX-rect.left) * model.value.width / rect.width
  hoveredTime.value = nearestMaoFanPoint(model.value,x)?.time ?? null
}
function followPointer(event) {
  if (event.pointerType !== 'touch') pointAt(event)
}
function navigatePoint(event) {
  if (!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const rows = model.value.hoverRows
  if (event.key === 'Escape' || !rows.length) { hoveredTime.value = null; return }
  const current = rows.findIndex(row=>row.time===hoveredTime.value)
  const target = event.key==='Home' ? 0 : event.key==='End' ? rows.length-1
    : current<0 ? (event.key==='ArrowLeft'?rows.length-1:0)
      : Math.max(0,Math.min(rows.length-1,current+(event.key==='ArrowLeft'?-1:1)))
  hoveredTime.value = rows[target].time
}
function measure() {
  const width = Math.round(root.value?.getBoundingClientRect().width || 0)
  if (width) measuredWidth.value = width
}
watch(() => props.series.map(entry=>entry.key).join('|'),()=>{hidden.value=new Set();hoveredTime.value=null})
onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined' && root.value) {
    observer = new ResizeObserver(measure)
    observer.observe(root.value)
  }
})
onUnmounted(() => observer?.disconnect())
</script>

<template>
  <div ref="root" class="maofan-line-chart" data-chart-renderer="maofan-svg">
    <div v-if="showLegend && allSeries.length > 1" class="mf-line-legend" role="group" aria-label="折线图图例">
      <button v-for="s in allSeries" :key="s.key" type="button" :aria-pressed="!hidden.has(s.key)"
        @click.stop="selectSeries(s.key)" @keydown.enter.stop @keydown.space.stop>
        <i :style="{background:s.color}"/>{{s.title}}
      </button>
    </div>
    <div class="mf-line-plot">
      <svg class="mf-line-svg" :viewBox="`0 0 ${model.width} ${model.height}`" role="img"
        :aria-label="visibleTitle" :tabindex="model.hasData ? 0 : undefined"
        @pointermove="followPointer" @pointerleave="event=>{if(event.pointerType!=='touch') hoveredTime=null}"
        @pointerdown="pointAt" @click.stop @pointercancel="hoveredTime=null" @blur="hoveredTime=null" @keydown="navigatePoint">
        <defs>
          <linearGradient v-for="(s,i) in model.series" :id="`mf-area-${id}-${i}`" :key="s.key"
            x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" :stop-color="s.color" :stop-opacity="i===0 ? .26 : .16"/>
            <stop offset="100%" :stop-color="s.color" stop-opacity=".01"/>
          </linearGradient>
        </defs>
        <g v-if="model.hasData">
          <g v-for="(tick,i) in model.yTicks" :key="i">
            <line :x1="model.left" :x2="model.right" :y1="tick.y" :y2="tick.y" class="mf-line-grid"
              :stroke-dasharray="i===model.yTicks.length-1 ? undefined : '3 3'"/>
            <text v-if="tick.label" :x="model.left-6" :y="tick.y+3" text-anchor="end" class="mf-line-axis">{{axisText(tick.value)}}</text>
          </g>
          <g v-for="(s,i) in model.series" :key="'area-'+s.key">
            <path v-for="(seg,j) in s.segments.filter(segment=>segment.area)" :key="j" :d="seg.area" :fill="`url(#mf-area-${id}-${i})`"/>
          </g>
          <g v-for="s in model.series" :key="'line-'+s.key">
            <template v-for="(seg,j) in s.segments" :key="j">
              <path v-if="!seg.single" :d="seg.line" :stroke="s.color" class="mf-line-stroke"/>
              <circle v-else :cx="seg.single.x" :cy="seg.single.y" r="2.6" :fill="s.color"/>
            </template>
          </g>
          <text v-for="tick in model.xTicks" :key="tick.time" :x="tick.x" :y="model.height-6"
            :text-anchor="tick.anchor" class="mf-line-axis">{{tickDate(tick.time)}}</text>
          <g v-if="picked" class="mf-line-hover" aria-hidden="true">
            <line :x1="picked.x" :x2="picked.x" :y1="model.top" :y2="model.bottom" stroke-dasharray="3 3"/>
            <circle v-for="v in picked.values" :key="v.key" :cx="picked.x" :cy="v.y" r="4" :fill="v.color"/>
          </g>
        </g>
        <text v-else :x="model.width/2" :y="model.height/2" text-anchor="middle" class="mf-line-axis">暂无有效采样</text>
      </svg>
      <div v-if="picked" class="mf-line-tooltip" role="status" :style="tooltipOffset">
        <div>{{detailDate(picked.time)}}</div>
        <div v-for="v in picked.values" :key="v.key" class="mf-line-tip-row">
          <i :style="{background:v.color}"/><span>{{v.title}}</span><strong>{{valueText(v.value)}}</strong>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.maofan-line-chart{--mf-chart-down:#e67e22;--mf-chart-up:#18a3ba;--mf-chart-third:#7464cf;min-width:0;width:100%;touch-action:pan-y}
:global(.theme-is-dark .maofan-line-chart){--mf-chart-down:#f39c4b;--mf-chart-up:#3ccae0;--mf-chart-third:#a99aed}
.mf-line-legend{display:flex;justify-content:center;gap:12px;flex-wrap:wrap;font-size:11px;min-height:20px}
.mf-line-legend button{display:inline-flex;align-items:center;gap:5px;color:var(--ui-muted,rgb(var(--v-theme-on-surface)))}
.mf-line-legend button[aria-pressed=false]{opacity:.55;text-decoration:line-through}
.mf-line-legend i,.mf-line-tip-row i{display:inline-block;width:8px;height:8px;border-radius:50%;flex:none}
.mf-line-plot{position:relative;min-width:0}
.mf-line-svg{width:100%;height:auto;display:block;outline-offset:-2px}
.mf-line-grid{stroke:var(--ui-border,rgba(var(--v-theme-on-surface),.15));stroke-width:1}
.mf-line-axis{fill:var(--ui-muted,rgb(var(--v-theme-on-surface)));font-size:10px;font-variant-numeric:tabular-nums}
.mf-line-stroke{fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.mf-line-hover line{stroke:var(--ui-muted,rgb(var(--v-theme-on-surface)));opacity:.65}
.mf-line-hover circle{stroke:var(--ui-surface,rgb(var(--v-theme-surface)));stroke-width:2}
.mf-line-tooltip{pointer-events:none;position:absolute;top:2px;z-index:1;width:max-content;max-width:52%;padding:6px 8px;border-radius:8px;
  border:1px solid var(--ui-border,rgba(var(--v-theme-on-surface),.16));background:var(--ui-surface,rgb(var(--v-theme-surface)));
  color:var(--ui-text,rgb(var(--v-theme-on-surface)));font-size:11px;font-variant-numeric:tabular-nums;box-shadow:0 4px 15px #0002}
.mf-line-tip-row{display:flex;align-items:center;gap:5px}
.mf-line-tip-row strong{margin-inline-start:auto}
</style>
