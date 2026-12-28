<script setup>
import { computed, ref } from 'vue'
import TerminalDeviceCard from './TerminalDeviceCard.vue'

const props = defineProps({
  statuses: {type:Array, required:true},
  terminals: {type:Array, required:true},
  showAddress: Boolean,
  searching: Boolean,
  busy: Boolean
})
defineEmits(['configure','open'])
const folded = ref(new Set())
function toggle(key) {
  if (!folded.value.delete(key)) folded.value.add(key)
}

// Start with the configured radios (including idle ones), then distribute the
// already deduplicated roster. Main-router stations may lack an interface name.
const groups = computed(() => {
  const aps = new Map()
  function addAp(ap, label) {
    const group = { ...ap, label, networks:new Map(), total:0 }
    aps.set(ap.ip, group)
    return group
  }
  function network(group, wifi) {
    const key = JSON.stringify([group.ip, wifi.device, wifi.ssid, wifi.band])
    if (!group.networks.has(key)) group.networks.set(key, { ...wifi, key, clients:[] })
    return group.networks.get(key)
  }
  props.statuses.forEach((ap, i) => {
    const group = addAp(ap, 'AP ' + (i + 1))
    for (const radio of ap.radios || []) network(group, radio)
  })
  for (const item of props.terminals) {
    if (!item.wifi) continue
    const ip = item.wifi.ap || ''
    const group = aps.get(ip) || addAp({ip, count:0}, ip ? 'AP' : '主路由')
    network(group, item.wifi).clients.push(item)
    group.total++
  }
  return [...aps.values()].filter(group => !props.searching || group.total)
})
</script>

<template>
  <section class="ap-list" aria-label="无线设备列表">
    <header>
      <strong>无线 AP</strong>
      <v-btn color="primary" variant="tonal" rounded="lg" size="small" prepend-icon="mdi-plus"
        :disabled="busy" @click="$emit('configure','')">添加 AP</v-btn>
    </header>
    <p v-if="!groups.length" class="hint">{{ searching ? '没有匹配的终端' : '添加小米 AP，查看无线网络和接入终端。' }}</p>
    <article v-for="ap in groups" :key="ap.ip">
      <header class="ap-summary">
        <v-icon icon="mdi-router-wireless" color="primary" size="35"/>
        <div>
          <strong>{{ ap.label }}<span v-if="showAddress && ap.ip"> · {{ ap.ip }}</span></strong>
          <small v-if="ap.error" class="text-error">采集异常</small>
          <small v-else>{{ ap.count == null ? '正在采集…' : '接入终端 · ' + ap.total }}</small>
        </div>
        <v-btn v-if="ap.ip" variant="text" size="small" color="primary" :disabled="busy"
          @click="$emit('configure',ap.ip)">管理</v-btn>
      </header>
      <p v-if="ap.error" class="text-error">{{ ap.error }}</p>
      <p v-if="ap.oldPlugin" class="hint">旧插件可能漏报终端，请点「管理」复制新版安装脚本。</p>
      <template v-for="radio in ap.networks.values()" :key="radio.key">
        <template v-if="!searching || radio.clients.length">
          <button type="button" class="radio" :class="{ low:radio.band === '2.4G' }"
            :disabled="!radio.clients.length || searching" :aria-expanded="!!radio.clients.length && (searching || !folded.has(radio.key))"
            @click="toggle(radio.key)">
            <v-icon icon="mdi-wifi" size="17"/>
            <strong>{{ radio.ssid || radio.device || 'Wi-Fi' }}</strong>
            <b>{{ radio.band }}</b>
            <small v-if="radio.channel">信道 {{ radio.channel }}</small>
            <small>{{ radio.clients.length }} 台</small>
            <v-icon v-if="radio.clients.length && !searching" :icon="folded.has(radio.key) ? 'mdi-chevron-right' : 'mdi-chevron-down'" size="18"/>
          </button>
          <div v-if="radio.clients.length && (searching || !folded.has(radio.key))"
            class="terminal-grid" role="list" :aria-label="radio.ssid || radio.device || 'Wi-Fi'">
            <TerminalDeviceCard v-for="item in radio.clients" :key="item.mac" :item="item" wireless
              :show-address="showAddress" @click="$emit('open',item)"/>
          </div>
        </template>
      </template>
      <p v-if="!ap.error && ap.count != null && !ap.total" class="hint">暂无接入终端</p>
    </article>
  </section>
</template>

<style scoped>
.ap-list{display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr);margin-bottom:16px}
header,.radio{display:flex;align-items:center;gap:8px;min-width:0}
header>strong{font-size:16px;flex:1}
.ap-summary{padding:12px;gap:12px;border-radius:17px;background:linear-gradient(110deg,rgba(var(--v-theme-primary),.14),transparent),var(--ui-surface)}
.ap-summary div{flex:1;min-width:0;overflow-wrap:anywhere}
.ap-summary strong{font-size:15px}
.ap-summary span{font-size:13px;font-weight:500}
.ap-summary small{display:block;margin-top:3px}
small,.hint,.text-error{font-size:12px;line-height:1.55;color:var(--ui-muted)}
p{margin:8px 0;overflow-wrap:anywhere}
.radio{width:100%;padding:10px 3px;min-height:46px;text-align:left;gap:6px;color:var(--ui-primary);font-size:12px;white-space:nowrap}
.radio.low{color:var(--ui-teal)}
.radio strong{flex:1;min-width:0;overflow-wrap:anywhere;white-space:normal;font-size:14px;color:var(--ui-text)}
.radio small{font-size:11px}
</style>
