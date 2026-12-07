import test from 'node:test'
import assert from 'node:assert/strict'
import {resolveWechatHostname, readWechatHostnames} from '../src/services/wechatHostnames.js'

const mac = 'AA:BB:CC:DD:EE:FF'
const phone = '02:00:00:00:00:01'
const service = ['rc','list',{},true]
const stat = ['file','stat',{path:'/etc/init.d/wechatpush'},true]
const read = ['file','read',{path:'/tmp/wechatpush/devices.json'},true]
const snapshot = {data:JSON.stringify({devices:[
  {mac:mac.toLowerCase(),name:'客厅电脑',ip:'10.9.9.9',status:'offline',interface:'5G',uptime:20},
  {mac:phone,hostname:'手机',status:'online'},
  {mac:phone,name:'不覆盖'},
  {mac:'02:00:00:00:00:02',name:'unknown'},
  {mac:'02:00:00:00:00:03',name:'bad\nname'},
  {mac:'invalid',name:'错误标识'}
]})}

function rpc(...replies) {
  const calls = []
  return {calls, async call(...args) {
    calls.push(args)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply
  }}
}

test('installed, even when disabled: only calls the existing LuCI read path and uses MAC/name fields', async () => {
  const client = rpc({wechatpush:{enabled:false,running:false}},snapshot)
  const names = await readWechatHostnames(client)
  assert.deepEqual(client.calls,[service,read])
  assert.deepEqual({...names},{[mac]:'客厅电脑',[phone]:'手机'})
  assert.equal(resolveWechatHostname(names,mac.toLowerCase(),'DHCP'),'客厅电脑')
  assert.equal(resolveWechatHostname(names,'02:00:00:00:00:09','DHCP'),'DHCP')
  assert.equal(resolveWechatHostname(names,'','DHCP'),'DHCP')
})

test('absent plugin: neither fetches device data nor restarts or probes anything', async () => {
  const client = rpc({network:{enabled:true}})
  assert.deepEqual({...await readWechatHostnames(client)},{})
  assert.deepEqual(client.calls,[service])
})

test('unavailable service list only checks init metadata; missing metadata stops there', async () => {
  const absent = rpc(new Error('method denied'),null)
  assert.deepEqual({...await readWechatHostnames(absent)},{})
  assert.deepEqual(absent.calls,[service,stat])
  const installed = rpc(null,{type:'file'},snapshot)
  assert.equal((await readWechatHostnames(installed))[mac],'客厅电脑')
  assert.deepEqual(installed.calls,[service,stat,read])
})

test('missing, inaccessible, oversized or malformed snapshots fall back to QWRT', async () => {
  for(const reply of [null,new Error('ACL denied'),{data:'broken'},{data:'[]'},{data:' '.repeat(524289)}]){
    const client = rpc({wechatpush:{}},reply)
    const names = await readWechatHostnames(client)
    assert.equal(resolveWechatHostname(names,mac,'QWRT'),'QWRT')
    assert.deepEqual(client.calls,[service,read])
  }
})
