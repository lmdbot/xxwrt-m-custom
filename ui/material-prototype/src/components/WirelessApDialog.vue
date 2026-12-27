<script setup>
import { computed, ref, watch } from 'vue'
import installer from '../../../../router/install-ap.sh?raw'

const installCommand = "sh <<'XXWRT_INSTALL'\n" + installer.trimEnd() + '\nXXWRT_INSTALL\n'
const copyState = ref('')
async function copyInstaller() {
  try {
    await navigator.clipboard.writeText(installCommand)
    copyState.value = 'copied'
  } catch {
    copyState.value = 'manual'
  }
}
const props = defineProps({
  initialIp: String, statuses: Array, busy: Boolean, error: String, transport: String,
  update: Function, native: Boolean, origin: String
})
const emit = defineEmits(['close'])
const ip = ref(props.initialIp || ''), password = ref(''), trustLan = ref(false), removing = ref('')
const current = computed(() => props.statuses.find(item => item.ip === ip.value))
const needsInstaller = computed(() => [props.error, current.value?.error].some(message => message?.includes('AP 采集插件')))
watch(ip, () => {
  password.value = ''
  trustLan.value = current.value?.trusted || false
  removing.value = ''
  copyState.value = ''
}, {immediate:true})
async function submit(remove = false) {
  if (props.busy) return
  const ok = await props.update({ip:remove ? removing.value : ip.value, password:password.value, trustLan:trustLan.value}, remove)
  if (ok) {
    password.value = ''
    emit('close')
  }
}
</script>

<template>
  <v-dialog :model-value="true" :persistent="busy" max-width="460" scrollable
    @update:model-value="value => !value && emit('close')">
    <v-card rounded="xl">
      <v-card-title class="d-flex align-center">无线 AP
        <v-spacer/><v-btn icon="mdi-close" variant="text" aria-label="关闭无线 AP" :disabled="busy" @click="emit('close')"/>
      </v-card-title>
      <v-card-text class="pt-0 ap-form">
        <p class="text-body-2 mb-3">主路由通过 SSH 读取小米 AP。手机在外网时，只需通过 HTTPS 登录主路由。每台 AP 需开启 SSH，端口 22。</p>
        <div v-for="item in statuses" :key="item.ip" class="mb-3">
          <div class="d-flex align-center">
            <v-btn variant="tonal" prepend-icon="mdi-access-point" :disabled="busy" @click="ip = item.ip">{{ item.ip }}</v-btn>
            <v-spacer/>
            <v-btn v-if="removing === item.ip" color="error" variant="text" :disabled="busy" @click="submit(true)">确认移除</v-btn>
            <v-btn v-else variant="text" :disabled="busy" @click="removing = item.ip">移除</v-btn>
          </div>
          <div class="text-body-2 mt-1" :class="{'text-error': item.error}">
            {{ item.error || (item.count == null ? '正在采集…' : '无线终端 · ' + item.count) }}
          </div>
        </div>
        <v-divider v-if="statuses.length" class="mb-4"/>
        <form @submit.prevent="submit()">
          <v-text-field v-model.trim="ip" label="AP 内网 IP 地址" placeholder="192.168.100.2"
            inputmode="decimal" autocomplete="off" density="compact" variant="outlined" :disabled="busy" />
          <v-text-field v-model="password" type="password" label="AP root 密码" autocomplete="new-password"
            :placeholder="current ? '留空使用已保存密码' : ''" variant="outlined" density="compact" :disabled="busy" hide-details/>
          <p v-if="transport === 'blocked'" class="text-error text-body-2 mt-2">请使用证书有效的 HTTPS 入口或可信内网 IP。</p>
          <v-checkbox v-if="transport === 'lan'" v-model="trustLan" :disabled="busy" color="primary" density="compact" hide-details>
            <template #label><span class="text-body-2">信任 {{ origin }}，允许在此内网用 HTTP 明文传输 AP 密码</span></template>
          </v-checkbox>
          <p class="text-caption my-2">首次配对会信任并记录 AP 主机密钥。请核对 IP。{{ native ? '密码保存在手机安全存储中。' : '网页预览仅在本次会话保留密码。' }}</p>
          <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}</v-alert>
          <div v-if="needsInstaller" class="mb-3">
            <p class="text-body-2">在主路由的 root 终端粘贴并执行一次。脚本会重启 rpcd，请随后重新登录。无需在小米 AP 上安装。</p>
            <v-btn block variant="tonal" class="mt-2" type="button" @click="copyInstaller">
              {{ copyState === 'copied' ? '已复制安装脚本' : '复制主路由安装脚本' }}
            </v-btn>
            <textarea v-if="copyState === 'manual'" readonly aria-label="主路由安装脚本" class="w-100 mt-2"
              :value="installCommand" @focus="$event.target.select()"></textarea>
          </div>
          <v-btn block color="primary" type="submit" :loading="busy"
            :disabled="!ip || (!current && !password) || transport === 'blocked' || (transport === 'lan' && !trustLan)">
            {{ current ? '测试并更新' : '测试并添加' }}
          </v-btn>
        </form>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.ap-form :deep(.v-field-label){color:rgb(var(--v-theme-on-surface))!important;opacity:.86!important}
.ap-form :deep(.v-field-label--floating){background:rgb(var(--v-theme-surface));padding-inline:4px}
.ap-form .text-caption{color:rgb(var(--v-theme-on-surface))}
</style>
