<script setup>
import { computed } from 'vue'
import { deviceTypeIcon } from '../services/deviceIdentity.js'
import TerminalTraffic from './TerminalTraffic.vue'
import { formatTerminalConnectionLabel } from '../services/terminalPresence.js'

const props = defineProps({
  item: { type: Object, required: true },
  wireless: Boolean,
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
const address = computed(() => {
  const ip = [props.item.ip, props.item.ip6].find(value => value && value !== '--')
  return props.showAddress && ip ? ip : props.item.mac
})
const signal = computed(() => props.item.wifi?.signal)
const title = computed(() => '查看终端 ' + (props.item.displayName || props.item.name || '未知设备'))
</script>

<template>
  <v-card
    role="listitem"
    rounded="0"
    :class="{ station: wireless }"
    :data-mac="item.mac"
    variant="flat"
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
      <TerminalTraffic v-if="wireless && (item.traffic?.rxBps != null || item.traffic?.txBps != null)" :item="item"/>
      <div v-else class="client-address">
        <span class="terminal-mac" :title="address">{{ address }}</span>
        <span v-if="connectionLabel && !wireless" class="client-band" :class="{ low: connectionLabel === '2.4G', 'text-medium-emphasis': item.connectionType === 'wired' }">
          <v-icon :icon="item.connectionType === 'wireless' ? 'mdi-wifi' : 'mdi-ethernet'" size="15"/>
          {{ connectionLabel }}
        </span>
      </div>
    </div>
    <TerminalTraffic v-if="!wireless" :item="item"/>
    <span v-else-if="signal != null" class="client-signal"
      :class="{ weak: signal < -69, fair: signal >= -69 && signal < -58 }">
      <v-icon :icon="signal < -69 ? 'mdi-wifi-strength-1' : signal < -58 ? 'mdi-wifi-strength-2' : 'mdi-wifi-strength-4'" size="16"/>
      {{ signal }} dBm
    </span>
    <span v-else class="client-signal missing"><v-icon icon="mdi-wifi-strength-outline" size="16"/>—</span>
  </v-card>
</template>
