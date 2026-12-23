// Read-only adapter for a native media element. No site navigation, asset
// download or other request is intercepted. This worker holds no key, cache,
// movie or credentials. Only the requesting tab can respond to a byte request.
'use strict'
const base=new URL('./_screen/',self.registration.scope).href
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))

function ask(client,ticket,part){
  return new Promise((resolve,reject)=>{
    const {port1,port2}=new MessageChannel()
    const timer=setTimeout(()=>{port1.close();reject(Error('Player disconnected'))},24000)
    port1.onmessage=e=>{
      clearTimeout(timer);port1.close()
      if(e.data==null)reject(Error('Unavailable'))
      else resolve(e.data)
    }
    client.postMessage({kind:'film-v1',ticket,part},[port2])
  })
}
function range(text,size){
  if(!text)return [0,size-1]
  const m=text.match(/^bytes=(\d*)-(\d*)$/)
  if(!m||!m[1]&&!m[2])return null
  const a=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
  const b=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
  if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a>b||a>=size)return null
  return [a,b]
}
async function play({request,clientId},ticket){
  const client=clientId&&await self.clients.get(clientId)
  if(!client||client.type!=='window')return new Response(null,{status:404})
  const info=await ask(client,ticket,-1)
  if(info.closed)return new Response(null,{status:204})
  const {size,chunk}=info
  const text=request.headers.get('Range')
  const headers={'Content-Type':'video/mp4','Cache-Control':'no-store','Accept-Ranges':'bytes',
    'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}
  const pair=range(text,size)
  if(!pair)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+size}})
  const [start,end]=pair
  headers['Content-Length']=String(end-start+1)
  if(text)headers['Content-Range']='bytes '+start+'-'+end+'/'+size
  let cursor=start,stop=false
  const body=request.method==='HEAD'?null:new ReadableStream({
    async pull(sink){
      if(stop)return
      const part=Math.floor(cursor/chunk)
      const buffer=await ask(client,ticket,part)
      if(stop)return
      if(buffer.closed){sink.close();return}
      const off=cursor%chunk,length=Math.min(end-cursor+1,buffer.byteLength-off)
      if(length<=0)throw Error('Incomplete segment')
      sink.enqueue(new Uint8Array(buffer,off,length))
      cursor+=length
      if(cursor>end)sink.close()
    },
    cancel(){stop=true}
  })
  return new Response(body,{status:text?206:200,headers})
}
self.addEventListener('fetch',e=>{
  const r=e.request
  if(!r.url.startsWith(base)||r.mode==='navigate'||!['GET','HEAD'].includes(r.method))return
  const match=r.url.slice(base.length).match(/^([a-f0-9]{32})\.mp4$/)
  if(!match)return
  e.respondWith(play(e,match[1]).catch(()=>new Response(null,{status:404})))
})
