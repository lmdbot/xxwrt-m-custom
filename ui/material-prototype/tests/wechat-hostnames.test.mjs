import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {resolveWechatHostname, readWechatHostnames} from '../src/services/wechatHostnames.js'

const mac = 'AA:BB:CC:DD:EE:FF'
const namesRpc = ['luci.xxwrt-wechat-hostnames','GetHostnames',{},true]

test('only uses the filtered router RPC; resolves names by MAC and ignores other fields', async () => {
  const calls = []
  const names = await readWechatHostnames({async call(...args){
    calls.push(args)
    return {names:{[mac.toLowerCase()]:'客厅电脑', ip:'10.0.0.1', '02:00:00:00:00:01':{name:'bad'}}, devices:[{mac,name:'bad'}]}
  }})
  assert.deepEqual({...names},{[mac]:'客厅电脑'})
  assert.equal(resolveWechatHostname(names,mac.toLowerCase(),'DHCP'),'客厅电脑')
  assert.equal(resolveWechatHostname(names,'02:00:00:00:00:03','DHCP'),'DHCP')
  assert.equal(resolveWechatHostname(names,'','IPv6'),'IPv6')
  assert.deepEqual(calls,[namesRpc])
})

test('missing helper, absent plugin, malformed or denied response never trigger a raw file read', async () => {
  for(const reply of [null,{}, {names:{}}, {names:[]}, {names:{[mac]:'unknown'}} , new Error('ACL denied')]){
    const calls = []
    const names = await readWechatHostnames({async call(...args){
      calls.push(args)
      if(reply instanceof Error)throw reply
      return reply
    }})
    assert.deepEqual({...names},{})
    assert.deepEqual(calls,[namesRpc])
    assert.equal(resolveWechatHostname(names,mac,'DHCP'),'DHCP')
  }
})

const installer = new URL('../../../router/XX-WRT-QWRT-wechat-hostnames-install.sh', import.meta.url)
const installText = readFileSync(installer, 'utf8')
const extract = (start, end) => installText.split(start + '\n')[1].split('\n' + end + '\n')[0]
test('installer syntax and ACL expose only the dedicated read-only method', () => {
  const check = spawnSync('sh', ['-n', installer.pathname], {encoding:'utf8'})
  assert.equal(check.status,0,check.stderr)
  const acl = JSON.parse(extract("cat > \"$acl\" <<'ACL'",'ACL'))
  assert.deepEqual(Object.keys(acl), ['xxwrt-wechat-hostnames'])
  const {description,...permissions} = acl['xxwrt-wechat-hostnames']
  assert.deepEqual(permissions, {read:{ubus:{'luci.xxwrt-wechat-hostnames':['GetHostnames']}}})
})

test('the real ucode backend exposes names only, prioritizes aliases, ignores caller arguments and skips an absent plugin',
  {skip: !process.env.UCODE_BIN && 'Set UCODE_BIN to run the router backend against isolated fixtures'}, () => {
  const dir = mkdtempSync(join(tmpdir(),'xxwrt-wechat-'))
  try {
    const init = join(dir,'init')
    const snapshot = join(dir,'snapshot.json')
    const aliases = join(dir,'aliases.txt')
    const backend = join(dir,'backend.uc')
    writeFileSync(backend, extract("cat > \"$backend\" <<'BACKEND'",'BACKEND')
      .replace("'/etc/init.d/wechatpush'",JSON.stringify(init))
      .replace("'/tmp/wechatpush/devices.json'",JSON.stringify(snapshot))
      .replace("'/usr/share/wechatpush/api/device_aliases.list'",JSON.stringify(aliases)))
    const call = (...args) => {
      const result = spawnSync(process.env.UCODE_BIN,[backend,...args],{input:'{"path":"unexpected","command":"not used"}',encoding:'utf8'})
      assert.equal(result.status,0,result.stderr || String(result.error))
      return JSON.parse(result.stdout)
    }
    const phone = '02:00:00:00:00:01'
    const invalid = '02:00:00:00:00:02'
    writeFileSync(snapshot, JSON.stringify({devices:[
      {mac:mac.toLowerCase(),name:'原本名称',status:'offline',ip:'192.168.1.8',uptime:42},
      {mac:phone,hostname:'客厅"手机',online:true,interface:'5G'},
      {mac:invalid,name:'unknown'},
      {mac:'junk',name:'untrusted'}
    ]}))
    writeFileSync(aliases,mac+' 客厅电脑\r\n'+mac+' 不覆盖\n192.168.1.8 错误设备\n')
    assert.deepEqual(call('list'),{GetHostnames:{}})
    assert.deepEqual(call('call','GetHostnames'),{names:{}})
    writeFileSync(init,'')
    assert.deepEqual(call('call','unexpected'),{names:{}})
    assert.deepEqual(call('call','GetHostnames'),{names:{[mac]:'客厅电脑',[phone]:'客厅"手机'}})
    writeFileSync(snapshot,'broken')
    assert.deepEqual(call('call','GetHostnames'),{names:{[mac]:'客厅电脑'}})
    writeFileSync(snapshot,' '.repeat(524289))
    writeFileSync(aliases,' '.repeat(65537))
    assert.deepEqual(call('call','GetHostnames'),{names:{}})
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
