'use strict'
;(() => {
  const get = id => document.getElementById(id)
  const lobby = get('lobby'), ident = get('ident'), form = get('entryform'), input = get('pass')
  const go = get('go'), status = get('status'), repeat = get('repeat'), peek = get('peek')
  const mark = get('mark')
  const quiet = matchMedia('(prefers-reduced-motion:reduce)').matches
  const salt = Uint8Array.from(atob(document.body.dataset.salt), c => c.charCodeAt(0))
  const streams=typeof DecompressionStream==='function'
  const local={boot:document.body.dataset.bundle,fast:document.body.dataset.compact||document.body.dataset.fast}
  const decode = new TextDecoder()
  const te = new TextEncoder()
  let active=false,watchdog,endAnimation
  function stop(){
    clearTimeout(watchdog)
    endAnimation?.()
    endAnimation=null
    ident.hidden=true
    mark.setAttribute('hidden','')
    get('still').hidden=false
    form.inert=false
    lobby.classList.add('ready')
  }
  function play(manual){
    if(active)return
    if(!window.ChopMark||quiet&&!manual)return stop()
    get('still').hidden=true
    ident.hidden=false
    form.inert=true
    lobby.classList.remove('ready')
    try{
      endAnimation=ChopMark.play(ident,manual,stop)
      mark.setAttribute('hidden','')
      watchdog=setTimeout(stop,3000)
    }catch{stop()}
  }
  get('skip').onclick = stop
  repeat.onclick = () => play(true)
  peek.onclick = () => {
    let show = input.type === 'password'
    input.type = show ? 'text' : 'password'
    peek.setAttribute('aria-pressed',String(show))
    peek.setAttribute('aria-label',show?'Hide access code':'Show access code')
    input.focus({preventScroll:true})
  }
  input.addEventListener('input',() => { status.textContent = '' })
  const enter = e => {
    if(form.hidden)return
    if(!lobby.classList.contains('ready')){
      if(e.key==='Escape')stop()
      if(/^[0-9]$/.test(e.key)&&!e.altKey&&!e.metaKey&&!e.ctrlKey){
        stop()
        input.focus({preventScroll:true})
      }
    }
    if (e.key === 'Enter' && !active && !form.contains(e.target) && e.target !== repeat && e.target !== get('skip')) {
      e.preventDefault()
      stop()
      input.focus({preventScroll:true})
    }
  }
  window.addEventListener('keydown',enter)
  form.hidden=true
  play(false)
  // Cache encrypted responses by their immutable content ID. Decryption still
  // requires the access code. On other routes only the application is warmed.
  const slots=new Map()
  // Consume the request made by the HTML itself. With link preload WebKit
  // can fetch the same encrypted file a second time at sign-in.
  const early=get('early')
  function transfer(id,priority='auto'){
    if(slots.has(id))return slots.get(id)
    const job=(async()=>{
      if(early?.opening&&early.dataset.id===id){
        const bytes=await early.opening
        delete early.opening
        if(bytes)return bytes
      }
      for(let attempt=0;attempt<3;attempt++){
        try{
          const response=await fetch('vault/'+id+'.bin',{priority})
          if(!response.ok)throw new Error('Asset unavailable')
          return await response.arrayBuffer()
        }catch(error){
          if(attempt===2){
            // The file may belong to an earlier release. Offer a reload instead of a dead scene.
            currentEntry().then(next=>{if(entryId(next)!==entryId(local))dispatchEvent(new Event('chop-stale'))})
            throw error
          }
          await new Promise(done=>setTimeout(done,175*(attempt+1)))
        }
      }
    })()
    slots.set(id,job)
    job.catch(()=>slots.delete(id))
    return job
  }
  async function read(id,key,label,compressed=false){
    const raw=await transfer(id)
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:te.encode(label)},key,raw.slice(12))
    slots.delete(id)
    if(!compressed)return clear
    return new Response(new Blob([clear]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  }
  function entryId(entry){return (streams&&entry.fast)||entry.boot}
  const application=transfer(entryId(local),'high')
  const home=/^#?(?:overview)?$/.test(location.hash)
  const lean=navigator.connection?.saveData||/2g/.test(navigator.connection?.effectiveType||'')
  if(home&&!lean&&streams){
    const items=document.body.dataset.warm.split(',')
    const which=(quiet?2:0)+(innerWidth/innerHeight<.82?1:0)
    const cover=transfer(items[which],'high')
    // Prioritize the code and first exposure even on mobile stacks which
    // ignore fetch priority. A visitor may skip the ident immediately.
    Promise.allSettled([application,cover]).then(async()=>{
      const model=items.slice(4,7).concat(quiet?items[9]:items[7])
      await Promise.allSettled(model.map(id=>transfer(id,'low')))
      if(!quiet&&lobby.isConnected)transfer(items[8],'low')
    })
  }
  // A browser can keep a sign-in page across a Pages deployment. Refresh
  // the public release pointer in parallel, never sending the access code.
  async function currentEntry(){
    const abort=new AbortController()
    const timer=setTimeout(()=>abort.abort(),3500)
    try{
      const result=await fetch('./?release='+Math.floor(Date.now()/60000),{cache:'no-store',signal:abort.signal})
      if(!result.ok)return local
      const html=await result.text()
      const boot=html.match(/data-bundle="([a-f0-9]{40})"/)?.[1]
      const fast=html.match(/data-(?:compact|fast)="([a-f0-9]{40})"/)?.[1]
      if(!boot)return local
      return {boot,fast}
    }catch{return local}
    finally{clearTimeout(timer)}
  }
  const started=Date.now(),release=currentEntry()
  // IndexedDB can clone a non-extractable CryptoKey without exporting it.
  // Only the authenticated application can be opened with the remembered key.
  function deviceKey(action,key){
    return new Promise((resolve,reject)=>{
      const dbRequest=indexedDB.open('chopchop-access',1)
      let expired=false
      const timer=setTimeout(()=>{expired=true;reject(Error('Storage unavailable'))},1800)
      const fail=()=>{clearTimeout(timer);reject(Error('Storage unavailable'))}
      dbRequest.onerror=fail
      dbRequest.onupgradeneeded=()=>dbRequest.result.createObjectStore('access')
      dbRequest.onsuccess=()=>{
        const db=dbRequest.result
        if(expired){db.close();return}
        try{
          const tx=db.transaction('access',action==='get'?'readonly':'readwrite')
          tx.onabort=fail
          const store=tx.objectStore('access')
          const op=action==='put'?store.put(key,'site'):store[action]('site')
          tx.oncomplete=()=>{clearTimeout(timer);resolve(op.result)}
        }catch{fail()}finally{db.close()}
      }
    })
  }
  async function derive(secret){
    const basis = await crypto.subtle.importKey('raw',te.encode(secret),'PBKDF2',false,['deriveKey'])
    return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},basis,{name:'AES-GCM',length:256},false,['decrypt'])
  }
  async function unlock(secret,saved){
    const check=Date.now()-started>45000?currentEntry():release
    const key=saved||await derive(secret)
    const entry=await Promise.race([check,new Promise(r=>setTimeout(()=>r(local),160))])
    const open=e=>read(entryId(e),key,'main',!!(streams&&e.fast))
    let bytes
    try{bytes=await open(entry)}
    catch(error){
      if(error.name==='OperationError')throw error
      const next=await currentEntry()
      if(entryId(next)===entryId(entry))throw error
      bytes=await open(next)
    }
    const doc=JSON.parse(decode.decode(bytes))
    const urls = new Map(), tables = new Map(), movies = new Map()
    // Keep the current transport usable. Old camera passes can be read again
    // from the browser's HTTP cache without retaining every decoded Blob.
    const limit = (matchMedia('(max-width: 830px)').matches ? 68 : 96) * 1024 * 1024
    let pendingSweep
    const sweep = () => {
      clearTimeout(pendingSweep)
      pendingSweep = setTimeout(() => {
        const active = new Set(Array.from(document.querySelectorAll('video, source'), m => m.src))
        let bytes = Array.from(movies.values()).reduce((sum, f) => sum + f.bytes, 0)
        for (const [name, record] of movies) {
          if (bytes <= limit) break
          if (active.has(record.src)) continue
          bytes -= record.bytes
          movies.delete(name)
          urls.delete(name)
          URL.revokeObjectURL(record.src)
        }
      }, 240)
    }
    // Each recording has its own block table. Fetch that table alongside its
    // descriptor, and the saved-run table only when entering the workbench.
    const indexes=doc.indexes||{},pending=new Map()
    function directory({id,prefix}){
      if(pending.has(id))return pending.get(id)
      const request=read(id,key,'index/'+prefix,true).then(data=>{
        Object.assign(doc.assets,JSON.parse(decode.decode(data)))
      })
      pending.set(id,request)
      request.catch(()=>pending.delete(id))
      return request
    }
    const load = async name => {
      if(indexes[name])directory(indexes[name])
      if(!doc.assets[name]){
        const group=Object.values(indexes).find(item=>name.startsWith(item.prefix))
        if(group)await directory(group)
      }
      const asset = doc.assets[name]
      if (!asset) return Promise.reject(new Error('No asset '+name))
      return streams&&asset.gzip?read(asset.gzip,key,name,true):read(asset.id,key,name)
    }
    const resolve = name => {
      if (urls.has(name)) {
        const current = movies.get(name)
        if (current) {
          movies.delete(name)
          movies.set(name, current)
          sweep()
        }
        return urls.get(name)
      }
      const request = load(name).then(buf=>{
        const type = doc.assets[name].type
        const src = URL.createObjectURL(new Blob([buf],{type}))
        if (type === 'video/mp4' && urls.get(name) === request) {
          movies.set(name, {src,bytes:buf.byteLength})
          sweep()
        }
        return src
      })
      urls.set(name,request)
      request.catch(()=>urls.delete(name))
      return request
    }
    let remembered=!!saved
    window.MediaLibrary = {
      async lock(){
        if(remembered)await deviceKey('clear')
        history.replaceState(null,'',location.pathname+location.search)
        location.reload()
      },
      sweep,
      url:resolve,
      bytes:load,
      json(name){
        if(tables.has(name))return tables.get(name)
        const p=load(name).then(b=>JSON.parse(decode.decode(b)))
        tables.set(name,p)
        p.catch(()=>tables.delete(name))
        return p
      },
      text:name=>load(name).then(b=>decode.decode(b)),
      has:name=>Object.hasOwn(doc.assets,name),
      release(name) {
        tables.delete(name)
        movies.delete(name)
        const url = urls.get(name)
        if (url) { urls.delete(name); url.then(s=>URL.revokeObjectURL(s),()=>{}) }
      }
    }
    const script = URL.createObjectURL(new Blob([doc.application],{type:'text/javascript'}))
    const app = await import(script)
    URL.revokeObjectURL(script)
    if(!saved){
      try{await deviceKey('put',key);remembered=true}catch{/* Storage is optional. */}
    }
    stop()
    window.removeEventListener('keydown',enter)
    lobby.classList.add('exit')
    input.value=''
    // The first cover and viewer can decode as soon as the key is ready.
    const style = document.createElement('style')
    style.textContent = doc.css
    document.head.append(style)
    get('entry-design').remove()
    document.body.removeAttribute('data-bundle')
    document.body.removeAttribute('data-salt')
    document.body.removeAttribute('data-fast')
    document.body.removeAttribute('data-compact')
    document.body.removeAttribute('data-warm')
    document.body.className = ''
    document.body.innerHTML = doc.page
    app.start()
  }
  async function restore(){
    const saved=await deviceKey('get').catch(()=>null)
    if(saved){
      active=true
      try{await unlock(null,saved);return}
      catch(error){
        if(error.name==='OperationError')await deviceKey('clear').catch(()=>{})
        active=false
      }
    }
    form.hidden=false
  }
  restore()
  form.addEventListener('submit',async e=>{
    e.preventDefault()
    if (active || !input.value) return
    if (!window.isSecureContext || !crypto.subtle) {
      status.textContent = 'Open this page over HTTPS.'
      return
    }
    active = true
    input.readOnly = true
    go.disabled = repeat.disabled = peek.disabled = true
    status.textContent = ''
    lobby.classList.add('busy')
    try {
      await unlock(input.value.trim())
    } catch (error) {
      if (!lobby.isConnected) {
        document.body.innerHTML = '<main style="color:#f8efde;background:#090d14;padding:10vw;min-height:100vh">This page could not load. <a style="color:inherit" href="">Reload</a></main>'
        console.error(error)
        return
      }
      lobby.classList.remove('busy','exit')
      status.textContent = error.name === 'OperationError' ? 'Check the access code.' : 'Couldn’t load the site. Try again.'
      active = false
      input.readOnly = false
      go.disabled = repeat.disabled = peek.disabled = false
      input.focus({preventScroll:true})
      input.select()
    }
  })
})()
