import test from 'node:test'
import assert from 'node:assert/strict'
import {parseWechatHostnames, resolveWechatHostname, readWechatHostnames} from '../src/services/wechatHostnames.js'

const mac = 'AA:BB:CC:DD:EE:FF'
const snap = {data:JSON.stringify({devices:[
  {mac:mac.toLowerCase(),name:'路由器记录名',status:'offline',ip:'192.168.1.8',interface:'5G',uptime:42},
  {mac:'02:00:00:00:00:01',name:'仅推送存在的设备',status:'online'},
  {mac:'02:00:00:00:00:02',name:'unknown'},
  {mac:'bad',name:'bad'}
]})}

test('only MAC and name are exported; manual MAC alias wins over snapshot', () => {
  const names = parseWechatHostnames(snap,{data:mac+' 客厅电脑\n192.168.1.8 错误设备\n'})
  assert.deepEqual({...names},{[mac]:'客厅电脑','02:00:00:00:00:01':'仅推送存在的设备'})
  assert.equal(resolveWechatHostname(names,mac.toLowerCase(),'DHCP'),'客厅电脑')
  assert.equal(resolveWechatHostname(names,'02:00:00:00:00:03','DHCP'),'DHCP')
  assert.equal(resolveWechatHostname(names,'','IPv6'),'IPv6')
})
test('invalid reads never retain previous names; aliases work independently', () => {
  assert.deepEqual({...parseWechatHostnames({data:'bad'},null)}, {})
  assert.deepEqual({...parseWechatHostnames(null,{data:mac+' 手工备注'})},{[mac]:'手工备注'})
  assert.equal(resolveWechatHostname(parseWechatHostnames(null,null),mac,'DHCP'),'DHCP')
})
test('uninstalled plugin performs no hostname file reads', async () => {
  const calls = []
  const names = await readWechatHostnames({async call(...args){calls.push(args);return {network:{enabled:true}}}})
  assert.deepEqual({...names},{})
  assert.deepEqual(calls.map(x=>x.slice(0,2)),[['rc','list']])
})
test('installed but disabled plugin only reads name files; no writes or status use', async () => {
  const calls = []
  const names = await readWechatHostnames({async call(...args){
    calls.push(args)
    if(args[0]==='rc')return {wechatpush:{enabled:false,running:false}}
    return args[2].path.endsWith('devices.json')?snap:{data:mac+' 客厅电脑'}
  }})
  assert.equal(names[mac],'客厅电脑')
  assert.deepEqual(calls.map(x=>x.slice(0,2)),[['rc','list'],['file','read'],['file','read']])
})
test('missing permissions fall back to init metadata, failures return empty names', async () => {
  const calls = []
  const names = await readWechatHostnames({async call(...args){calls.push(args);if(args[1]==='stat')return {type:'file'};throw Error('denied')}})
  assert.deepEqual({...names},{})
  assert.equal(calls.length,4)
})
