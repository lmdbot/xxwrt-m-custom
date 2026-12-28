<script setup>
import { computed } from 'vue'

const props = defineProps({
  statuses: {type:Array, required:true},
  terminals: {type:Array, required:true},
  showAddress: Boolean,
  busy: Boolean
})
defineEmits(['configure','open'])

// Use the merged roster so a roaming station only appears on the winning AP.
const groups = computed(() => props.statuses.map(ap => ({
  ...ap, clients:props.terminals.filter(item => item.wifi?.ap === ap.ip)
})))
</script>

<template>
  <section class="ap-list" aria-label="外置无线 AP">
    <header>
      <strong>无线 AP</strong>
      <v-btn color="primary" variant="tonal" rounded="lg" size="small" prepend-icon="mdi-plus"
        :disabled="busy" @click="$emit('configure','')">添加 AP</v-btn>
    </header>
    <p v-if="!groups.length" class="hint">添加小米 AP，查看无线网络和接入终端。</p>
    <article v-for="(ap, index) in groups" :key="ap.ip">
      <header>
        <v-icon icon="mdi-access-point" color="primary" size="21"/>
        <strong>{{ showAddress ? ap.ip : 'AP ' + (index + 1) }}</strong>
        <small v-if="!ap.error">{{ ap.count == null ? '正在采集…' : '接入终端 · ' + ap.clients.length }}</small>
        <v-btn variant="text" size="small" color="primary" :disabled="busy"
          @click="$emit('configure',ap.ip)">管理</v-btn>
      </header>
      <p v-if="ap.error" class="text-error">{{ ap.error }}</p>
      <p v-if="ap.oldPlugin" class="hint">旧插件可能漏报终端，请点「管理」复制新版安装脚本。</p>
      <div v-for="radio in ap.radios" :key="radio.device" class="radio">
        <span>{{ radio.ssid || radio.device }}</span>
        <small>{{ [radio.band, radio.channel ? '信道 ' + radio.channel : ''].filter(Boolean).join(' · ') }}</small>
        <small>{{ ap.clients.filter(item => item.wifi.device === radio.device).length }} 台</small>
      </div>
      <p v-if="!ap.error && ap.count != null && !ap.clients.length" class="hint">暂无接入终端</p>
      <button v-for="item in ap.clients" :key="item.mac" type="button" class="station"
        @click="$emit('open',item)">
        <span>
          <strong>{{ item.displayName || item.name || item.mac }}</strong>
          <small>{{ [showAddress && (item.ip || item.ip6), item.mac].filter(Boolean).join(' · ') }}</small>
        </span>
        <small>{{ item.wifi.band || item.wifi.device }}<br v-if="item.wifi.signal != null"/>
          {{ item.wifi.signal != null ? item.wifi.signal + ' dBm' : '' }}</small>
        <v-icon icon="mdi-chevron-right" size="17"/>
      </button>
    </article>
  </section>
</template>

<style scoped>
.ap-list{display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr);margin-bottom:16px}
header,.radio,.station{display:flex;align-items:center;gap:8px;min-width:0}
header>strong{font-size:16px;flex:1;min-width:0}
article{padding:12px 14px 4px;border-radius:16px;background:var(--ui-surface);border:1px solid var(--ui-border)}
article header{margin-bottom:8px}
article header>strong{font-size:14px;overflow-wrap:anywhere}
small,.hint,.text-error{font-size:12px;line-height:1.55;color:var(--ui-muted)}
p{margin:0 0 10px}
.radio{padding:7px 10px;margin-bottom:7px;background:var(--ui-surface-2);border-radius:10px;font-size:13px}
.radio span,.station span{min-width:0;flex:1}
.radio span,.station strong,.station span small{display:block;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
.station{width:100%;text-align:left;padding:11px 0;border-top:1px solid var(--ui-border);font-size:14px}
.station>small{text-align:right}
.station span small{margin-top:3px;font-size:11px}
</style>
