'use strict'
;(() => {
  const get = id => document.getElementById(id)
  const lobby = get('lobby'), ident = get('ident'), form = get('entryform'), input = get('pass')
  const go = get('go'), status = get('status'), repeat = get('repeat'), peek = get('peek')
  const mark = get('mark')
  const quiet = matchMedia('(prefers-reduced-motion:reduce)').matches
  const salt = Uint8Array.from(atob(document.body.dataset.salt), c => c.charCodeAt(0))
  const boot = document.body.dataset.bundle
  const decode = new TextDecoder()
  const te = new TextEncoder()
  let active = false, startToken = 0, watchdog
  const stop = () => {
    clearTimeout(watchdog)
    startToken++
    ident.pause()
    ident.hidden = true
    mark.hidden = true
    get('still').hidden = false
    form.inert = false
    lobby.classList.add('ready')
  }
  function play(manual) {
    const token = ++startToken
    if (active) return
    if (quiet && !manual) return stop()
    get('still').hidden = true
    mark.hidden = false
    ident.hidden = false
    form.inert = true
    lobby.classList.remove('ready')
    ident.muted = !manual
    ident.currentTime = 0
    const visible = () => { if (token === startToken) mark.hidden = true }
    if (ident.requestVideoFrameCallback) ident.requestVideoFrameCallback(visible)
    else ident.addEventListener('playing',visible,{once:true})
    ident.play().catch(() => { if (token === startToken) stop() })
    clearTimeout(watchdog)
    watchdog = setTimeout(() => { if (token === startToken) stop() }, 5200)
  }
  ident.addEventListener('ended',stop)
  ident.addEventListener('error',stop)
  ident.addEventListener('timeupdate',()=>{if(ident.currentTime>.06&&!ident.seeking)mark.hidden=true})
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
    if (e.key === 'Escape' && !lobby.classList.contains('ready')) stop()
    if (e.key === 'Enter' && !active && !form.contains(e.target) && e.target !== repeat && e.target !== get('skip')) {
      e.preventDefault()
      stop()
      input.focus({preventScroll:true})
    }
  }
  window.addEventListener('keydown',enter)
  play(false)
  const read = async (name,key,label) => {
    let raw
    for(let attempt=0;attempt<3;attempt++){
      try{
        const response = await fetch('vault/'+name+'.bin')
        if(!response.ok)throw new Error('Asset unavailable')
        raw=await response.arrayBuffer()
        break
      }catch(error){
        if(attempt===2) throw error
        await new Promise(done=>setTimeout(done,175*(attempt+1)))
      }
    }
    return crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:te.encode(label)},key,raw.slice(12))
  }
  // Pages can cache the gate longer than a release. Recheck the public
  // bundle id while deriving the key, without sending the access code.
  async function currentEntry() {
    const abort=new AbortController()
    const timer=setTimeout(()=>abort.abort(),3500)
    try{
      const result=await fetch('./?release='+Math.floor(Date.now()/60000),{cache:'no-store',signal:abort.signal})
      if(!result.ok)return boot
      const html=await result.text()
      return html.match(/data-bundle="([a-f0-9]{40})"/)?.[1]||boot
    }catch{return boot}
    finally{clearTimeout(timer)}
  }
  async function unlock(secret) {
    const entry=currentEntry()
    const basis = await crypto.subtle.importKey('raw',te.encode(secret),'PBKDF2',false,['deriveKey'])
    const key = await crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},basis,{name:'AES-GCM',length:256},false,['decrypt'])
    const doc = JSON.parse(decode.decode(await read(await entry,key,'main')))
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
    const load = name => {
      const asset = doc.assets[name]
      if (!asset) return Promise.reject(new Error('No asset '+name))
      return read(asset.id,key,name)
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
    window.MediaLibrary = {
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
    window.removeEventListener('keydown',enter)
    lobby.classList.add('exit')
    input.value=''
    if (!quiet) await new Promise(done=>setTimeout(done,390))
    const style = document.createElement('style')
    style.textContent = doc.css
    document.head.append(style)
    get('entry-design').remove()
    document.body.removeAttribute('data-bundle')
    document.body.removeAttribute('data-salt')
    document.body.className = ''
    document.body.innerHTML = doc.page
    app.start()
  }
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
