<script setup>
import { computed } from 'vue'
import { formatBytes } from '../services/router.js'

const props = defineProps({ item: {type:Object, required:true}, detail:Boolean })
const rows = computed(() => {
  const traffic = props.item.traffic
  const period = {today:'当日', recent7d:'最近7天', period:'统计周期'}[props.item.trafficPeriod] || '累计'
  const value = (n, rate) => Number.isFinite(n) && n >= 0 ? formatBytes(n) + (rate ? '/s' : '') : null
  const out = []
  function add(label, rx, tx, rate) {
    const values = [value(rx, rate), value(tx, rate)]
    if (values.some(Boolean)) out.push({ label, values })
  }
  if (props.item.online) add('实时', traffic?.rxBps, traffic?.txBps, true)
  if (props.detail) add(period, traffic?.rxBytes, traffic?.txBytes, false)
  return out
})
</script>

<template>
  <div v-if="rows.length" role="group" aria-label="终端流量" class="client-rates" :class="{ 'rate-detail': detail }">
    <template v-for="row in rows" :key="row.label">
      <span v-if="detail">{{ row.label }}</span>
      <span v-for="(value, i) in row.values" :key="i" :aria-label="(i ? '上行 ' : '下行 ') + (value || '—')">
        <v-icon :icon="i ? 'mdi-arrow-up' : 'mdi-arrow-down'" size="14" :class="i ? 'upload' : 'download'"/>
        <strong>{{ value || '—' }}</strong>
      </span>
    </template>
  </div>
  <small v-else-if="!detail" class="missing">流量 —</small>
</template>

<style scoped>
.client-rates{display:grid;gap:4px;justify-items:end;font-size:12px;line-height:17px;font-variant-numeric:tabular-nums}
.client-rates span{display:flex;align-items:center;gap:3px;white-space:nowrap}
.client-rates strong{font-weight:600}
.download{color:var(--ui-primary)}
.upload{color:var(--ui-teal)}
.missing{font-size:12px;color:var(--ui-muted)}
.rate-detail{grid-template-columns:auto 1fr 1fr;gap:10px 5px;padding:12px;margin-bottom:16px;background:var(--ui-surface-2);border-radius:14px;font-size:13px}
.rate-detail span:nth-child(3n+1){justify-self:start;color:var(--ui-muted);white-space:normal}
@media(max-width:360px){.rate-detail{padding:10px 6px;font-size:11px}.client-rates span{gap:1px}}
</style>
