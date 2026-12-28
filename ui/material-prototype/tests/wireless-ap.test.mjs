import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { parseApSnapshot, parseApStations, mergeApStations } from '../src/services/apStations.js'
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
      if (options.data.object === 'luci.xxwrt-ap') return {status:200,data:{result:[4]}}
      calls.push(options)
      let output = {}
      if (options.data.method === 'exec') {
        const [,script,,,offset] = options.data.args.params
        if (script.includes('mktemp')) output = {code:0,stdout:'/tmp/xxwrt-ap.Abcd1234\n'}
        if (script.includes('dbclient -T')) output = {code:0,stdout:'STARTED\n'}
        if (script.includes('dd if=')) {
          const data = this.output || pin + '\n===GZIP===\n' + gzipSync(sample).toString('base64')
          output = {code:0,stdout:this.wait ? 'WAIT' :
            'READY ' + data.length + '\n' + data.slice(offset * 16384,(+offset + 1) * 16384)}
          this.wait = false
        }
      }
      return {status:200,data:{result:[0,output]}}
    }}
}
test('remote access uses only authenticated QWRT, no redirects or password in argv',async()=>{
  const api = router()
  const result = await collectAp(api,{ip,password},true)
  assert.equal(result.pin,pin)
  assert.equal(result.stations.length,2)
  assert.equal(api.calls.length,5)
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
  assert.equal(lan.calls.length,5)
})
test('failed credential write attempts private directory cleanup and never starts SSH',async()=>{
  const api = router()
  const request = api.httpRequest.bind(api)
  api.httpRequest = async (verb,opts) => opts.data.method === 'write' ? {status:403} : request(verb,opts)
  await assert.rejects(collectAp(api,{ip,password,pin}),/主路由/)
  assert.equal(api.calls.length,2)
  assert.match(api.calls[1].data.args.params[1],/^rm -rf/)
})

test('idle AP exposes radios even when no client is associated',()=>{
  const {radios,stations} = parseApSnapshot('===IF:wl1===\nESSID: "访客"\nChannel: 6 (2.437 GHz)\n===ASSOC===\n===OK===\n===TRAFFIC===\n{}',ip)
  assert.equal(stations.length,0)
  assert.deepEqual(radios.map(x=>[x.ssid,x.band,x.channel]),[['访客','2.4G',6]])
})
test('slow AP returns WAIT then paged base64, decoded once without a second login',async()=>{
  const api=router()
  api.wait=true
  api.output=pin+'\n===BASE64===\n'+Buffer.from(sample+JSON.stringify({...hw,large:'大'.repeat(20000)})).toString('base64')
  const res=await collectAp(api,{ip,password,pin})
  assert.equal(res.stations.length,3)
  assert.equal(res.radios[0].ssid,'客厅')
  assert.equal(api.calls.filter(c=>c.data.method==='write').length,1)
  const pages=api.calls.filter(c=>c.data.args.params?.[1].includes('dd if=')).map(c=>c.data.args.params[4])
  assert.deepEqual(pages.slice(0,4),['0','0','1','2'])
  assert.match(api.calls.at(-1).data.args.params[1],/^rm -rf/)
})
test('RPC diagnostics report stage and code without disclosing secrets',async()=>{
  for (const [index,code,pattern] of [[1,7,/准备采集.*file.exec.*超时.*7/],[2,6,/写入临时凭据.*file.write.*权限.*6/],
    [3,3,/启动采集.*file.exec.*3/],[4,8,/读取采集结果.*file.exec.*8/]]) {
    const api=router()
    const request=api.httpRequest.bind(api)
    api.httpRequest=async(...args)=>{
      const res=await request(...args)
      return api.calls.length===index ? {status:200,data:{result:[code,{stderr:password}]}} : res
    }
    await assert.rejects(collectAp(api,{ip,password,pin}),e=>pattern.test(e.message)&&!e.message.includes(password))
  }
})

test('file.exec denied before pairing explains installer without sending a password',async()=>{
  for (const code of [6,-32003]) {
    const api=router()
    const calls=[]
    api.httpRequest=async(_,options)=>{
      calls.push(options.data)
      return {status:200,data:{result:[code]}}
    }
    await assert.rejects(collectAp(api,{ip,password},true),/file.exec.*权限不足.*RPC .*安装 AP 采集插件/)
    assert.deepEqual(calls.map(c=>c.method),['info','exec'])
    assert.ok(!JSON.stringify(calls).includes(password))
  }
})

function pluginRouter(reply) {
  const api=router()
  const ticket='f67c9c21-5dcd-480d-9c7d-87635a8a9f97'
  const bytes=Buffer.from(reply || pin+'\n'+sample+JSON.stringify({...hw,pad:'大'.repeat(4000)}))
  api.httpRequest=async(_,options)=>{
    const {object,method,args}=options.data
    api.calls.push(options)
    if (object!=='luci.xxwrt-ap' || options.url!==api.baseUrl+'/ubus' || !options.disableRedirects)
      return {status:403}
    if (method==='start' && api.deny) return {status:200,data:{result:[6]}}
    if (method==='read' && args.ticket!==ticket) return {status:403}
    const data=method==='info'?{version:1,revision:2}:method==='start'?{ticket}:
      {size:bytes.length,hex:api.truncate?'00':bytes.subarray(8192*args.page,8192*(args.page+1)).toString('hex')}
    return {status:200,data:{result:[0,data]}}
  }
  return api
}
test('restricted AP plugin pairs over HTTPS and decodes paged UTF-8 without shell or file access',async()=>{
  const api=pluginRouter()
  const result=await collectAp(api,{ip,password},true)
  assert.equal(result.pin,pin)
  assert.equal(result.radios[0].ssid,'客厅')
  assert.equal(result.stations.length,3)
  assert.deepEqual(api.calls.map(c=>c.data.method),['info','start','read','read'])
  assert.deepEqual(api.calls[1].data.args,{ip,password,pin:''})
  await assert.rejects(collectAp(pluginRouter(),{ip,password,pin:pin+'X'}),/主机密钥/)
})
test('plugin failure never retries via the legacy path',async()=>{
  for (const [flag,reason] of [['deny',/xxwrt-ap.*权限不足/],['truncate',/结果不完整/]]) {
    const api=pluginRouter()
    api[flag]=true
    await assert.rejects(collectAp(api,{ip,password,pin}),reason)
    assert.equal(api.calls.filter(c=>c.data.method==='start').length,1)
    assert.ok(api.calls.every(c=>c.data.object==='luci.xxwrt-ap'))
  }
})

test('legacy known_hosts variants normalize only the configured IP and port 22',async()=>{
  for (const host of [ip, '['+ip+']:22', ip+':22']) {
    const api=router()
    api.output=host+'\tssh-rsa  '+'A'.repeat(48)+'  fixture comment\r\n'+sample
    assert.equal((await collectAp(api,{ip,password,pin})).pin,pin)
  }
  for (const host of ['192.168.100.23','['+ip+']:2222','*','192.168.100.2.evil']) {
    const api=router()
    api.output=pin.replace(ip,host)+'\n'+sample
    await assert.rejects(collectAp(api,{ip,password},true),/地址与配置不符/)
  }
})
test('unavailable, malformed and mismatched keys stop pairing without trusting the sample',async()=>{
  for (const [header,reason] of [['NOPIN',/未记录.*更新 AP 采集插件/],['KEYFORMAT',/未返回完整/],
    ['KEY',/密钥不匹配/],['',/未返回完整/],[ip+' ssh-rsa short',/密钥格式异常/]]) {
    const api=router()
    api.output=header+'\n'+pin+'\n'+sample
    await assert.rejects(collectAp(api,{ip,password},true),reason)
  }
})

test('revision 2 missing key offers the OpenWrt package without re-sending credentials',async()=>{
  const api=pluginRouter('NOPIN\n')
  await assert.rejects(collectAp(api,{ip,password},true),e=>
    /ssh-keyscan.*openssh-client-utils/.test(e.message) && !e.message.includes(password))
  assert.deepEqual(api.calls.map(c=>c.data.method),['info','start','read'])
})

test('both SSH paths collect all 4 + 10 hostapd clients with only two iwinfo rows',async()=>{
  const installer=readFileSync(new URL('../../../router/install-ap.sh',import.meta.url),'utf8')
  const sampleScript=installer.split("<<'AP_READ'\n")[1].split('\nAP_READ\n')[0]
  const api=router()
  await collectAp(api,{ip,password,pin})
  const start=api.calls.find(c=>c.data.args.params?.[1].includes('dbclient -T'))
  assert.equal(start.data.args.params[5].trim(),sampleScript)
  const makeClients=(id,n)=>Object.fromEntries(Array.from({length:n},(_,index)=>[
    '02:aa:00:00:0'+id+':'+String(index).padStart(2,'0'),
    {assoc:true,signal:4294967233,rate:{rx:72100,tx:144400}}
  ]))
  const fixture=`
    iwinfo() {
      case "$1 $2" in
        "wl0 info") echo 'ESSID: "Home5"' ;;
        "wl0 assoclist") echo '02:aa:00:00:00:00 -41 dBm / -95 dBm' ;;
        "wl1 assoclist") echo '02:aa:00:00:01:00 -59 dBm / -95 dBm' ;;
        *) return 1 ;;
      esac
    }
    ubus() {
      case "$*" in
        "list hostapd.*") echo hostapd.wl0; echo hostapd.guest0 ;;
        "-S call hostapd.wl0 get_clients") echo '${JSON.stringify({freq:5180,clients:makeClients(0,4)})}' ;;
        "call hostapd.wl1 get_clients") echo '${JSON.stringify({freq:2437,clients:makeClients(1,10)},null,2)}' ;;
        "call hostapd.wl1 get_status") echo '{"ssid":"家庭","channel":6}' ;;
        "-S call hostapd.wl5 get_clients"|"-S call hostapd.wl13 get_clients"|"-S call hostapd.guest0 get_clients") echo '{"clients":{}}' ;;
        "-S call trafficd hw") echo '{"02:AA:00:00:01:02":{"ifname":"wl1","hostname":"pad","assoc":1,"ip_list":[{"ip":"192.168.100.31","tx_bytes":9}]}}' ;;
        *) return 1 ;;
      esac
    }
  `
  const raw=execFileSync('/bin/sh',['-c',fixture+sampleScript],{encoding:'utf8'})
  assert.equal(raw.match(/===IF:wl0===/g).length,1)
  const {stations,radios}=parseApSnapshot(raw,ip)
  assert.equal(stations.length,14)
  assert.equal(stations.filter(x=>x.device==='wl0').length,4)
  assert.equal(stations.filter(x=>x.device==='wl1').length,10)
  assert.equal(stations.find(x=>x.mac==='02:AA:00:00:00:00').signal,-41)
  const pad=stations.find(x=>x.name==='pad')
  assert.deepEqual([pad.ip,pad.ssid,pad.band,pad.channel,pad.signal,pad.rxMbps,pad.txMbps,pad.counters.tx],
    ['192.168.100.31','家庭','2.4G',6,-63,72.1,144.4,9])
  assert.deepEqual(radios.map(r=>r.device),['wl0','wl1','wl5','wl13','guest0'])
  const map=new Map()
  mergeApStations(map,stations)
  assert.equal(map.size,14)
  assert.ok([...map.values()].every(x=>x.apOnline))
})

test('an empty hostapd table suppresses stale iwinfo and trafficd per interface only',()=>{
  const dump=(device,reply,addr)=>'===IF:'+device+'===\n===HOSTAPD===\n'+reply+
    '\n===ASSOC===\n'+addr+' -40 dBm / -90 dBm\n===OK===\n'
  const stale='02:00:00:00:00:AB'
  const traffic=JSON.stringify({[stale]:{assoc:1,ifname:'wl0'}})
  const input=dump('wl0','{"clients":{}}',mac)+dump('wl1','bad json','02:00:00:00:00:01')+
    dump('wl13','{"clients":{"02:00:00:00:00:02":{"assoc":false}}}','02:00:00:00:00:03')+
    '===TRAFFIC===\n'+traffic
  const result=parseApSnapshot(input,ip)
  assert.deepEqual(result.stations.map(x=>x.device),['wl1'])
  assert.equal(result.radios.length,3)
  assert.deepEqual(parseApStations(dump('wl0','{"clients":[]}',mac),ip),[])
})

test('a hostapd-only client beats a stronger stale association across interfaces and APs',()=>{
  const host='===IF:wl1===\n===HOSTAPD===\n'+JSON.stringify({clients:{[mac.toLowerCase()]:{}}})+'\n===ASSOC===\n'
  const stale='===IF:wl0===\n===ASSOC===\n'+mac+' -10 dBm / -95 dBm\n'
  for (const raw of [host+stale,stale+host]) {
    const rows=parseApStations(raw,ip)
    assert.equal(rows.length,1)
    assert.equal(rows[0].device,'wl1')
    assert.equal(rows[0].signal,null)
    const map=new Map()
    mergeApStations(map,[...parseApStations(stale,'192.168.100.3'),...rows])
    assert.equal(map.get(mac).wifi.ap,ip)
  }
})
