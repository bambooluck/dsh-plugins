// 快拍 · 浏览器半边：输入框下方状态胶囊 + 说「快拍」启动 + 轮询新照片塞进当前输入框
window.__ModuleLoader__.load({
  id: 'dsh-jianglan-kuaipai',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const BASE = 'http://127.0.0.1:38456'
    const claimed = new Set()
    const injected = new Set()
    const inFlight = new Set()
    const inFlightSigs = new Set()
    const seenSigs = new Set()
    let pollBusy = false
    let sigLoaded = false

    function sigOf(item) {
      return [item.name || '', item.size || 0, item.mtime || 0].join('|')
    }
    function loadSigs() {
      if (sigLoaded) return
      sigLoaded = true
      try {
        const raw = localStorage.getItem('kuaipai_seen_sigs')
        if (raw) for (const s of JSON.parse(raw)) seenSigs.add(s)
      } catch {}
    }
    function saveSigs() {
      try { localStorage.setItem('kuaipai_seen_sigs', JSON.stringify([...seenSigs].slice(-500))) } catch {}
    }

    const api = async (path, method) => {
      const r = await fetch(BASE + path, { method: method || 'GET', cache: 'no-store' })
      return r.json()
    }

    async function injectOne(item) {
      if (claimed.has(item.id) || injected.has(item.id) || inFlight.has(item.id)) return false
      loadSigs()
      const sig = sigOf(item)
      if (seenSigs.has(sig) || inFlightSigs.has(sig)) {
        claimed.add(item.id)
        try { await fetch(BASE + '/ack/' + encodeURIComponent(item.id), { method: 'POST' }) } catch {}
        injected.add(item.id)
        return false
      }
      inFlight.add(item.id)
      inFlightSigs.add(sig)
      try {
        const res = await fetch(BASE + item.url, { cache: 'no-store' })
        if (!res.ok) return false
        const blob = await res.blob()
        const file = new File([blob], item.name || ('photo_' + item.id + '.jpg'), { type: blob.type || 'image/jpeg' })
        const dt = new DataTransfer()
        dt.items.add(file)
        const ev = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(ev, 'clipboardData', { value: dt })
        document.dispatchEvent(ev)
        if (!ev.defaultPrevented) return false
        claimed.add(item.id)
        seenSigs.add(sig)
        saveSigs()
        await fetch(BASE + '/ack/' + encodeURIComponent(item.id), { method: 'POST' })
        injected.add(item.id)
        return true
      } catch (e) {
        return false
      } finally {
        inFlight.delete(item.id)
        inFlightSigs.delete(sig)
      }
    }

    function Dock(props) {
      const input = props.useInput ? props.useInput(s => s) : null
      const draft = (input && input.draft) || ''
      const phase = (input && input.phase) || 'plain'
      const actions = props.inputActions
      const [st, setSt] = React.useState({ listening: false, pendingCount: 0, error: null })
      const [msg, setMsg] = React.useState('')
      const busyRef = React.useRef(false)
      const triggerRef = React.useRef(false)

      React.useEffect(() => {
        let stop = false
        const tick = async () => {
          if (pollBusy) return
          pollBusy = true
          loadSigs()
          try {
            const s = await api('/status')
            if (stop) return
            if (s && s.ok) {
              setSt(s)
              if (s.listening) {
                const p = await api('/pending')
                if (stop || !p || !p.ok) return
                for (const item of p.pending || []) {
                  if (stop) return
                  if (injected.has(item.id) || claimed.has(item.id)) continue
                  const ok = await injectOne(item)
                  if (ok) setMsg('照片已放进输入框，等你自己发送')
                }
              }
            } else {
              setSt({ listening: false, pendingCount: 0, error: '快拍服务未响应' })
            }
          } catch {
            if (!stop) setSt({ listening: false, pendingCount: 0, error: '快拍服务未启动' })
          } finally {
            pollBusy = false
          }
        }
        tick()
        const timer = setInterval(tick, 900)
        return () => { stop = true; clearInterval(timer) }
      }, [])

      // 输入框里出现「快拍」就启动监听，并清掉这两个字
      React.useEffect(() => {
        const text = (draft || '').trim()
        if (text === '快拍' && phase === 'plain' && !triggerRef.current && !busyRef.current) {
          triggerRef.current = true
          busyRef.current = true
          setMsg('正在连手机…')
          if (actions && typeof actions.setDraft === 'function') actions.setDraft('')
          api('/start', 'POST').then(r => {
            busyRef.current = false
            if (r && r.ok) {
              setSt({ listening: true, device: r.device, pendingCount: r.pendingCount || 0, error: null })
              setMsg('监听中，拍照就会出现在这里')
            } else {
              setSt({ listening: false, pendingCount: 0, error: (r && r.error) || '启动失败' })
              setMsg((r && r.error) || '启动失败')
            }
          }).catch(() => {
            busyRef.current = false
            setSt({ listening: false, pendingCount: 0, error: '快拍服务未启动' })
            setMsg('快拍服务未启动')
          })
        }
        if (text !== '快拍') triggerRef.current = false
      }, [draft, phase])

      const toggle = async () => {
        if (busyRef.current) return
        busyRef.current = true
        setMsg(st.listening ? '正在停止…' : '正在连手机…')
        try {
          if (st.listening) {
            await api('/stop', 'POST')
            setSt({ listening: false, pendingCount: 0, error: null })
            setMsg('已停止，临时照片已清理')
          } else {
            const r = await api('/start', 'POST')
            if (r && r.ok) {
              setSt({ listening: true, device: r.device, pendingCount: r.pendingCount || 0, error: null })
              setMsg('监听中，拍照就会出现在这里')
            } else {
              setSt({ listening: false, pendingCount: 0, error: (r && r.error) || '启动失败' })
              setMsg((r && r.error) || '启动失败')
            }
          }
        } catch {
          setSt({ listening: false, pendingCount: 0, error: '快拍服务未启动' })
          setMsg('快拍服务未启动')
        } finally { busyRef.current = false }
      }

      const label = st.listening
        ? '快拍 · 监听中' + (st.pendingCount ? ' · ' + st.pendingCount : '')
        : '快拍 · 待命'
      const color = st.error ? '#c94a4a' : st.listening ? '#2e8b57' : 'inherit'
      return h('div', { 'data-kuaipai-pill': '', style: { display: 'inline-flex', alignItems: 'center', gap: '8px', margin: '2px 8px' } },
        h('button', {
          type: 'button',
          onClick: toggle,
          title: st.error || msg || '说「快拍」开始监听；点一下也可以切换',
          style: {
            fontSize: '12px', lineHeight: '18px', padding: '1px 10px', borderRadius: '999px',
            border: '1px solid ' + (st.error ? 'rgba(201,74,74,.5)' : 'rgba(127,127,127,.35)'),
            background: 'rgba(127,127,127,.10)', color, cursor: 'pointer', whiteSpace: 'nowrap',
          },
        }, label),
        msg ? h('span', { style: { fontSize: '11px', opacity: 0.65, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '260px' } }, msg) : null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return
        slots.inject('conversation.composer.dock', () => slots.register({
          name: 'conversation.composer.dock', id: 'jianglan-kuaipai', order: 8,
        }, Dock))
      },
    }
  },
})
