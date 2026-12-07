<script setup>
import { computed } from 'vue'
import { deviceTypeIcon } from '../services/deviceIdentity.js'
import { formatBytes } from '../services/router.js'
import { formatTerminalConnectionLabel } from '../services/terminalPresence.js'

const props = defineProps({
  item: { type: Object, required: true },
  showAddress: { type: Boolean, default: true }
})
const emit = defineEmits(['click'])
const brand = computed(() => props.item.identity?.brand || null)
const brandStyle = computed(() => {
  const value = brand.value
  if (!value) return {}
  return {
    '--brand-bg': value.bg || 'rgba(var(--v-theme-primary),.12)',
    '--brand-fg': value.fg || '#fff'
  }
})
const typeIcon = computed(() => deviceTypeIcon(props.item.identity?.type))
const onlineState = computed(() => {
  if (props.item.online === true) return 'online'
  return props.item.onlineKnown === false ? 'unknown' : 'offline'
})
const onlineTitle = computed(() => ({
  online: '在线', offline: '离线', unknown: '状态未知'
}[onlineState.value]))
const connectionLabel = computed(() => formatTerminalConnectionLabel(props.item))
const sourceLabels = computed(() => {
  const labels = []
  if (props.item.sources?.includes('dhcp4')) labels.push('DHCPv4')
  if (props.item.sources?.includes('dhcp6')) labels.push('DHCPv6')
  if (props.item.sources?.includes('wireless') && !connectionLabel.value) labels.push('无线')
  if (props.item.sources?.includes('neighbor') && !labels.length) labels.push('邻居发现')
  if (props.item.sources?.includes('oaf')) labels.push('应用用户')
  return labels
})
const dhcpLabels = computed(() => sourceLabels.value.filter(label => label.startsWith('DHCP')))
const additionalSourceLabels = computed(() => sourceLabels.value.filter(label => !label.startsWith('DHCP')))
const trafficRows = computed(() => {
  const traffic = props.item.traffic
  if (!traffic) return []
  const period = { today: '当日', recent7d: '最近7天', period: '统计周期' }[props.item.trafficPeriod]
  const hasValue = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
  return [
    { label: period || '累计', rx: traffic.rxBytes, tx: traffic.txBytes, suffix: '' },
    { label: '实时', rx: traffic.rxBps, tx: traffic.txBps, suffix: '/s' }
  ].filter(row => hasValue(row.rx) || hasValue(row.tx))
    .map(row => ({
      label: row.label,
      down: hasValue(row.rx) ? formatBytes(row.rx) + row.suffix : '',
      up: hasValue(row.tx) ? formatBytes(row.tx) + row.suffix : ''
    }))
})
const title = computed(() => '查看终端 ' + (props.item.displayName || props.item.name || '未知设备'))
</script>

<template>
  <v-card
    role="listitem"
    rounded="lg"
    variant="outlined"
    class="terminal-tile"
    tabindex="0"
    :aria-label="title + (item.kind ? '，' + item.kind : '') + '，' + onlineTitle + (connectionLabel ? '，' + connectionLabel : '')"
    @click="emit('click')"
    @keydown.enter.self.prevent="emit('click')"
  >
    <div
      class="terminal-identity"
      :class="{
        'terminal-identity--brand': !!brand,
        'terminal-identity--inverse': !!brand?.inv
      }"
      :style="brandStyle"
      :title="brand?.n || item.kind || '未知设备类型'"
      aria-hidden="true"
    >
      <svg v-if="brand?.p" viewBox="0 0 24 24">
        <path :d="brand.p"/>
      </svg>
      <v-icon v-else :icon="typeIcon" size="23"/>
    </div>
    <div class="terminal-heading">
      <div class="terminal-name-line">
        <span class="terminal-online-dot" :class="'is-' + onlineState"
          :title="onlineTitle" aria-hidden="true"/>
        <div class="terminal-name" :title="item.displayName || item.name">{{ item.displayName || item.name || '未知设备' }}</div>
        <span v-if="item.kind" class="terminal-kind" :title="item.kind">{{ item.kind }}</span>
      </div>
    </div>
    <div class="terminal-information-row" tabindex="0" role="group" aria-label="MAC 地址与终端标签">
      <span v-if="item.mac" class="terminal-mac">{{ item.mac }}</span>
      <span v-if="onlineState !== 'unknown'" class="v3-client-state"
        :class="'is-' + onlineState">{{ onlineTitle }}</span>
      <v-chip v-for="source in dhcpLabels" :key="source"
        size="x-small" variant="tonal" color="primary" class="terminal-tag">{{ source }}</v-chip>
      <v-chip v-if="item.privateMac" size="x-small" variant="tonal"
        class="terminal-tag terminal-tag--private"
        title="随机/私有 MAC，无法通过 MAC 前缀可靠识别厂商">随机 MAC</v-chip>
      <v-chip v-if="connectionLabel" size="x-small" variant="tonal"
        :color="item.connectionType === 'wireless' ? 'primary' : 'secondary'"
        :prepend-icon="item.connectionType === 'wireless' ? 'mdi-wifi' : 'mdi-ethernet'"
        class="terminal-tag terminal-tag--connection"
        :title="'连接方式：' + connectionLabel">{{ connectionLabel }}</v-chip>
      <v-chip v-for="source in additionalSourceLabels" :key="source"
        size="x-small" variant="tonal" color="secondary" class="terminal-tag">{{ source }}</v-chip>
      <v-chip v-if="item.wifi && item.online && item.wifi.signal != null"
        size="x-small" variant="tonal" class="terminal-tag terminal-tag--wifi"
        :title="'无线信号 ' + item.wifi.signal + ' dBm'">Wi-Fi {{ item.wifi.signal }} dBm</v-chip>
    </div>
    <div v-if="(showAddress && (item.ip || item.ip6)) || !trafficRows.length" class="terminal-subline">
      <span v-if="showAddress && (item.ip || item.ip6)" class="terminal-ip terminal-ip6">{{ item.ip || item.ip6 }}</span>
      <span v-if="!trafficRows.length" class="terminal-traffic-unavailable" title="暂无可用的终端流量统计">流量 —</span>
    </div>
    <div v-if="trafficRows.length" class="terminal-traffic" role="group" aria-label="终端流量">
      <div v-for="row in trafficRows" :key="row.label" class="terminal-traffic-row">
        <span>{{ row.label }}</span>
        <span v-if="row.down">下行 <strong>{{ row.down }}</strong></span>
        <span v-if="row.up">上行 <strong>{{ row.up }}</strong></span>
      </div>
    </div>
    <div class="terminal-trailing">
      <v-icon icon="mdi-chevron-right" size="19" color="secondary" aria-hidden="true"/>
    </div>
  </v-card>
</template>
