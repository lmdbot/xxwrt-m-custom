import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { parseApStations, mergeApStations } from '../src/services/apStations.js'
import { collectAp, isApIp } from '../src/services/apRelay.js'
import { resolveTerminalRosterPresence } from '../src/services/terminalPresence.js'

const ip = '192.168.100.2'
const mac = '02:AA:BB:CC:DD:EE'
const pin = ip + ' ssh-rsa ' + 'A'.repeat(48)
const password = "dummy '$() & ! 中文"
const sample = `===IF:wl0===
ESSID: "客厅"
Mode: Master  Channel: 36 (5.180 GHz)
===ASSOC===
02:aa:bb:cc:dd:ee  192.168.100.55 0x1 -52 dBm -95 dBm 43 1201M 80 0 0 0 866M
===OK===
===IF:wlan1===
ESSID: "IoT"
Channel: 6 (2.437 GHz)
===ASSOC===
02:00:00:00:00:02  -65 dBm / -93 dBm (SNR 28)
   RX: 72.2 MBit/s
   TX: 54.0 MBit/s
===OK===
===TRAFFIC===
`
const hw = {
  [mac]: {hostname:'phone', ifname:'wl0', assoc:1, online_timer:90,
    ip_list:[{ip:'192.168.100.55',rx_bytes:120,tx_rate:5},{ip:'192.168.100.56',rx_bytes:30}]},
  '02:00:00:00:00:03': {ifname:'wl17',assoc:'1',ip_list:[{ip:'192.168.100.77'}]},
  '02:00:00:00:00:04': {ifname:'wl1',assoc:0},
  '02:00:00:00:00:05': {ifname:'br-lan',assoc:1},
  '02:00:00:00:00:06': {ifname:'wl5',assoc:1},
  'FF:FF:FF:FF:FF:FF': {ifname:'wl0',assoc:1}
}
test('Xiaomi and standard iwinfo, idle stations and live trafficd records only', () => {
  const rows = parseApStations(sample + JSON.stringify(hw), ip)
  assert.equal(rows.length,3)
  const [a,b,c] = rows
  assert.deepEqual([a.mac,a.ssid,a.channel,a.band,a.signal,a.snr,a.rxMbps,a.txMbps,a.uptime,a.counters.rx],
    [mac,'客厅',36,'5G',-52,43,1201,866,90,150])
  assert.deepEqual([b.band,b.rxMbps,b.txMbps,b.snr],['2.4G',72.2,54,28])
  assert.equal(c.ip,'192.168.100.77')
  assert.equal(parseApStations(sample + 'broken',ip).length,2)
  assert.deepEqual(parseApStations('===TRAFFIC===\n{}',ip),[])
  assert.throws(()=>parseApStations('empty',ip),/未返回/)
})
test('roaming uses real associations then strongest signal without replacing router metadata',()=>{
  const rows = parseApStations(sample,ip)
  const map = new Map([[mac,{mac,ip:'192.168.100.99',name:'router name',sources:new Set(['dhcp4'])}]])
  mergeApStations(map,[...rows,{...rows[0],signal:-32,ap:'192.168.100.3'},{...rows[0],associated:false,signal:-10}])
  assert.equal(map.size,2)
  const item = map.get(mac)
  assert.deepEqual([item.wifi.ap,item.name,item.ip],['192.168.100.3','router name','192.168.100.99'])
  assert.equal(resolveTerminalRosterPresence(item).online,true)
  assert.equal(resolveTerminalRosterPresence({qwrtOnline:true,apOnline:false}).online,true)
  const fresh = new Map()
  mergeApStations(fresh,[])
  assert.equal(fresh.size,0)
})
function router(baseUrl = 'https://router.example.com') {
  const calls = []
  return {baseUrl,calls,session:'mock',envelope:(object,method,args)=>({object,method,args}),
    async httpRequest(_,options) {
      calls.push(options)
      let output = {}
      if (options.data.method === 'exec') output = calls.length === 1 ?
        {code:0,stdout:'/tmp/xxwrt-ap.Abcd1234\n'} :
        {code:0,stdout:pin + '\n===GZIP===\n' + gzipSync(sample).toString('base64')}
      return {status:200,data:{result:[0,output]}}
    }}
}
test('remote access uses only authenticated QWRT, no redirects or password in argv',async()=>{
  const api = router()
  const result = await collectAp(api,{ip,password},true)
  assert.equal(result.pin,pin)
  assert.equal(result.stations.length,2)
  assert.equal(api.calls.length,3)
  for (const call of api.calls) {
    assert.equal(call.url,api.baseUrl + '/ubus')
    assert.equal(call.disableRedirects,true)
    if (call.data.method === 'exec') assert.ok(!JSON.stringify(call).includes(password))
    else assert.deepEqual(call.data.args,{path:'/tmp/xxwrt-ap.Abcd1234/input',mode:384,data:'\n'+password+'\n'})
  }
  await assert.rejects(collectAp(router(),{ip,password,pin:pin+'X'}),/主机密钥/)
  await assert.rejects(collectAp(router(),{ip,password}),/重新配对/)
})
test('reject injected targets, public HTTP, unverified TLS and unapproved LAN HTTP before RPC',async()=>{
  for (const target of ['192.168.0.1;id','192.168.002.1','10.0.256.1','8.8.8.8','127.0.0.1','host','172.32.0.1'])
    assert.equal(isApIp(target),false)
  for (const api of [router('http://example.org'),{...router(),ignoreTlsErrors:true},router('http://10.0.0.1')]) {
    await assert.rejects(collectAp(api,{ip,password,pin,lanOrigin:'http://10.0.0.2'}),/HTTPS/)
    assert.equal(api.calls.length,0)
  }
  const lan = router('http://192.168.100.1')
  await collectAp(lan,{ip,password,pin,lanOrigin:lan.baseUrl})
  assert.equal(lan.calls.length,3)
})
test('failed credential write attempts private directory cleanup and never starts SSH',async()=>{
  const api = router()
  const request = api.httpRequest.bind(api)
  api.httpRequest = async (verb,opts) => opts.data.method === 'write' ? {status:403} : request(verb,opts)
  await assert.rejects(collectAp(api,{ip,password,pin}),/主路由/)
  assert.equal(api.calls.length,2)
  assert.match(api.calls[1].data.args.params[1],/^rm -rf/)
})
