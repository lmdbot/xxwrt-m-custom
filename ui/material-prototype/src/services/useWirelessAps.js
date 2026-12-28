import { computed, ref, shallowRef, watch, onUnmounted } from 'vue'
import { Capacitor } from '@capacitor/core'
import { SecureStorage } from '@aparajita/capacitor-secure-storage'
import { runPackageAction } from './softwarePackages.js'
import { ApError, collectAp, relayTransport } from './apRelay.js'

const key = id => 'xxwrt_ap_ssh_v1_' + id
const native = Capacitor.isNativePlatform()
// The web prototype must never use the plugin's localStorage fallback.
const transient = new Map()
async function write(id, list) {
  if (!native) {
    if (list.length) transient.set(id, list)
    else transient.delete(id)
  } else if (list.length) await SecureStorage.set(key(id), list)
  else await SecureStorage.remove(key(id))
}
export async function forgetAps(id) { await write(id, []) }
const message = error => error instanceof ApError ? error.message : '采集失败，请检查主路由连接、权限及 AP 状态'

export function useWirelessAps(routerId, client, connected, viewMode) {
  const dialog = ref(false), busy = ref(false), error = ref('')
  let storageFailed = false
  const profiles = shallowRef([])
  const profilesReady = ref(false)
  const snapshots = ref({})
  const transport = computed(() => client.value ? relayTransport(client.value) : 'blocked')
  const statuses = computed(() => profiles.value.map(({ip,lanOrigin}) => ({
    ip, trusted: Boolean(lanOrigin && lanOrigin === client.value?.baseUrl),
    count: snapshots.value[ip]?.rows?.length, error: snapshots.value[ip]?.error,
    radios: snapshots.value[ip]?.radios || [], oldPlugin:snapshots.value[ip]?.oldPlugin
  })))
  const stations = computed(() => profiles.value.flatMap(p => snapshots.value[p.ip]?.rows || []))
  let epoch = 0
  const pending = new Set()
  function reset() {
    epoch++
    storageFailed = false
    profilesReady.value = false
    profiles.value = []
    snapshots.value = {}
    pending.clear()
    busy.value = false
    dialog.value = false
    error.value = ''
  }
  async function poll(profile, manual) {
    const {ip} = profile
    const old = snapshots.value[ip]
    if (pending.has(ip) || (!manual && old?.retry > Date.now())) return
    const token = epoch
    pending.add(ip)
    try {
      const {stations:rows, radios, oldPlugin} = await collectAp(client.value, profile)
      if (token === epoch && profiles.value.includes(profile)) snapshots.value[ip] = {rows, radios, oldPlugin}
    } catch (e) {
      if (token !== epoch || !profiles.value.includes(profile)) return
      const reason = message(e)
      const wait = /认证失败|关闭了 SSH|主机密钥|权限不足/.test(reason) ? Infinity : 60000
      snapshots.value[ip] = {error:reason, rows:[], retry:Date.now() + wait}
    } finally {
      if (token === epoch) pending.delete(ip)
    }
  }
  function refresh(manual = false) {
    if (document.hidden || busy.value || !connected.value || viewMode.value !== 'detail') return
    for (const profile of profiles.value) void poll(profile, manual)
  }
  watch([routerId,client,connected,viewMode], async ([id,api,online,view]) => {
    reset()
    if (!id || !api?.session || !online || view !== 'detail') return
    const token = epoch
    busy.value = true
    try {
      const saved = native ? await SecureStorage.get(key(id)) : transient.get(id)
      if (token !== epoch) return
      profiles.value = Array.isArray(saved) ? saved : []
      profilesReady.value = true
    } catch {
      if (token === epoch) {
        storageFailed = true
        error.value = '无法读取 AP 安全存储，请重新登录'
      }
      return
    } finally {
      if (token === epoch) busy.value = false
    }
    refresh()
  }, {immediate:true})
  function visibility() {
    if (!document.hidden) {
      for (const ip of Object.keys(snapshots.value)) {
        if (!snapshots.value[ip].error) delete snapshots.value[ip]
      }
      refresh()
    }
  }
  document.addEventListener('visibilitychange', visibility)
  onUnmounted(() => { reset(); document.removeEventListener('visibilitychange', visibility) })

  function openDialog() {
    if (!storageFailed) error.value = ''
    dialog.value = true
  }
  // Invoked only by the explicit package confirmation in the AP dialog.
  // Keep package operations separate from pairing and its credentials.
  async function installKeyscan() {
    const api = client.value, token = epoch
    if (!dialog.value || busy.value || !api?.session || transport.value === 'blocked' ||
        !error.value.includes('openssh-client-utils')) return false
    const origin = api.baseUrl, session = api.session
    const active = () => token === epoch && api === client.value && api.session === session &&
      api.baseUrl === origin && connected.value && dialog.value
    if (!active()) return false
    busy.value = true
    try {
      await runPackageAction(api, 'update')
      if (!active()) return false
      await runPackageAction(api, 'install', ['openssh-client-utils'])
      if (!active()) return false
      error.value = ''
      return true
    } catch {
      return false
    } finally {
      if (token === epoch) busy.value = false
    }
  }
  async function update({ip, password, trustLan}, remove = false) {
    if (storageFailed || busy.value || !client.value?.session || !routerId.value) return false
    const token = epoch, id = routerId.value
    const previous = profiles.value.find(p => p.ip === ip)
    const next = profiles.value.filter(p => p.ip !== ip)
    busy.value = true
    error.value = ''
    try {
      let snapshot
      if (!remove) {
        const profile = {ip, password:password || previous?.password, pin:previous?.pin || '',
          lanOrigin: transport.value === 'lan' ? (trustLan ? client.value.baseUrl : '') : previous?.lanOrigin || ''}
        const result = await collectAp(client.value, profile, !previous)
        if (token !== epoch) return false
        next.push({...profile, pin:result.pin})
        snapshot = {rows:result.stations, radios:result.radios, oldPlugin:result.oldPlugin}
      }
      try { await write(id, next) }
      catch { throw new ApError('无法更新 AP 安全存储') }
      if (token !== epoch) return false
      profiles.value = next
      if (remove) delete snapshots.value[ip]
      else snapshots.value[ip] = snapshot
      return true
    } catch (e) {
      if (token === epoch) error.value = message(e)
      return false
    } finally {
      if (token === epoch) busy.value = false
    }
  }
  return {dialog, openDialog, busy, error, transport, statuses, stations, profilesReady, refresh, update, installKeyscan}
}
