import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = __dirname
const IS_WIN = process.platform === 'win32'
const ADB_NAME = IS_WIN ? 'adb.exe' : 'adb'

function adbCandidates() {
  const list = []
  const override = (process.env.KUAIPAI_ADB || '').trim()
  if (override) list.push(override)
  // 随插件目录放置，或放在插件上一级目录（仓库根的 kuaipai/adb）。
  list.push(path.join(ROOT, 'adb', 'platform-tools', ADB_NAME))
  list.push(path.join(ROOT, '..', 'adb', 'platform-tools', ADB_NAME))
  if (IS_WIN && process.env.LOCALAPPDATA) {
    // get-adb.ps1 的默认安装位置，以及 Android Studio 的默认 SDK 位置。
    list.push(path.join(process.env.LOCALAPPDATA, 'Kuaipai', 'adb', 'platform-tools', 'adb.exe'))
    list.push(path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'))
  }
  if (process.env.ANDROID_HOME) list.push(path.join(process.env.ANDROID_HOME, 'platform-tools', ADB_NAME))
  if (process.env.ANDROID_SDK_ROOT) list.push(path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', ADB_NAME))
  return [...new Set(list)]
}

function resolveAdb() {
  for (const candidate of adbCandidates()) {
    if (fs.existsSync(candidate)) return candidate
  }
  // 最后在 PATH 的各个目录里找，找到后返回真实路径，方便区分“没装”与“装了但启动失败”。
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const clean = dir.trim().replace(/^"|"$/g, '')
    if (!clean) continue
    const candidate = path.join(clean, ADB_NAME)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

const ADB_FOUND = resolveAdb()
const ADB = ADB_FOUND || ADB_NAME
const ADB_NOT_FOUND = '没找到 ADB。请先安装 Android 官方 platform-tools，或运行仓库里的 scripts/get-adb.ps1 下载；装好后重开 DSH 再试'
const argPortIdx = process.argv.indexOf('--port')
const argPort = argPortIdx >= 0 ? parseInt(process.argv[argPortIdx + 1] || '', 10) : 38456
const PORT = Number.isFinite(argPort) && argPort > 0 ? argPort : 38456
const INSTANCE = PORT === 38456 ? '' : '-' + PORT
const HOME = path.join(ROOT, 'adb-home')
const TMPDIR = path.join(ROOT, 'tmp' + INSTANCE)
const WORK = path.join(ROOT, 'work' + INSTANCE)
const ADB_ENV = {
  ...process.env,
  TMP: TMPDIR,
  TEMP: TMPDIR,
  ANDROID_USER_HOME: HOME,
  ANDROID_ADB_SERVER_HOME: HOME,
}
const IMG_RE = /\.(jpe?g|png|webp|heic|heif)$/i
const POLL_MS = 800
const DEVICE_CHECK_MS = 1200
const stable = new Map() // name -> {size, mtime, first}
let state = { listening: false, device: null, error: null, pendingCount: 0, seq: 0, deduped: 0, imported: 0 }
let pending = new Map() // id -> { id, name, local, size, mtime, order }
const importedNames = new Set() // 已导入过的手机文件名，防止同文件重复入队
const importedHashes = new Set() // 已导入过的内容 sha256，防止同一张图重复出现
let baseline = new Set()
let pollTimer = null
let deviceTimer = null
let cleanupOnStop = true
let parentPid = 0
let parentTimer = null
let lastDeviceCheck = 0
let startPhoneTime = 0
let runId = 0

function logErr(msg) {
  // intentionally not persisted to disk
  try { process.stderr.write(String(msg) + '\n') } catch {}
}

fs.mkdirSync(WORK, { recursive: true })
fs.mkdirSync(TMPDIR, { recursive: true })
fs.mkdirSync(HOME, { recursive: true })
clearWork()

function clearWork() {
  try {
    for (const f of fs.readdirSync(WORK)) {
      const p = path.join(WORK, f)
      try { fs.rmSync(p, { recursive: true, force: true }) } catch {}
    }
  } catch {}
  try {
    for (const f of fs.readdirSync(TMPDIR)) {
      if (/^adb/i.test(f) || /^adb\.log$/i.test(f)) {
        try { fs.rmSync(path.join(TMPDIR, f), { force: true }) } catch {}
      }
    }
  } catch {}
}

function adb(args, opts = {}) {
  return new Promise((resolve) => {
    const timeout = opts.timeout || 15000
    const encoding = opts.encoding || 'utf8'
    let child
    try {
      child = execFile(ADB, args, {
        env: ADB_ENV, windowsHide: true, timeout, encoding, maxBuffer: 128 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error ? (error.code || 1) : 0,
          stdout: stdout || '',
          stderr: stderr || '',
          error: error ? String(error.message || error) : null,
        })
      })
    } catch (e) {
      resolve({ ok: false, code: 1, stdout: '', stderr: '', error: String(e && e.message || e) })
      return
    }
    if (opts.onChild) opts.onChild(child)
  })
}

function startAdbServer() {
  return new Promise((resolve) => {
    let done = false
    const finish = () => { if (!done) { done = true; resolve() } }
    try {
      const child = spawn(ADB, ['start-server'], { env: ADB_ENV, windowsHide: true, stdio: 'ignore' })
      child.on('error', finish)
      child.on('exit', finish)
      setTimeout(finish, 4000)
    } catch { finish() }
  })
}

async function getDevices() {
  const r = await adb(['devices'], { timeout: 8000 })
  if (!r.ok) return { ok: false, listed: false, devices: [], error: r.stderr || r.error || 'adb failed' }
  const devices = []
  const lines = String(r.stdout).split(/\r?\n/)
  for (const line of lines) {
    const m = line.match(/^(\S+)\s+(\S+)(?:\s+.*)?$/)
    if (m && m[1] !== 'List') devices.push({ id: m[1], state: m[2] })
  }
  return { ok: true, listed: true, devices }
}

async function phoneNow(id) {
  const r = await adb(['-s', id, 'shell', 'date', '+%s'], { timeout: 8000 })
  const n = parseInt(String(r.stdout).trim(), 10)
  return Number.isFinite(n) ? n : Math.floor(Date.now() / 1000)
}

function singleQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

async function listCamera(id) {
  const cmd = "toybox stat -c '%n|%s|%Y' /sdcard/DCIM/Camera/* 2>/dev/null"
  const r = await adb(['-s', id, 'shell', cmd], { timeout: 15000 })
  if (!r.ok) return { ok: false, error: r.stderr || r.error || 'list failed', files: [] }
  const files = []
  for (const line of String(r.stdout).split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    const last = t.lastIndexOf('|')
    if (last < 0) continue
    const mid = t.lastIndexOf('|', last - 1)
    if (mid < 0) continue
    const full = t.slice(0, mid)
    const size = parseInt(t.slice(mid + 1, last), 10)
    const mtime = parseInt(t.slice(last + 1), 10)
    if (!Number.isFinite(size) || !Number.isFinite(mtime)) continue
    if (!IMG_RE.test(full)) continue
    if (/Screenshot/i.test(full)) continue
    if (size <= 0) continue
    const name = full.slice(full.lastIndexOf('/') + 1)
    files.push({ full, name, size, mtime })
  }
  return { ok: true, files }
}

function looksLikeImage(buf) {
  if (!buf || buf.length < 12) return false
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return true
  const box = buf.slice(4, 8).toString('ascii')
  if (box === 'ftyp') return true
  return false
}

function bumpPendingCount() {
  state.pendingCount = pending.size
}

function stopInternal(reason = null, clear = true) {
  runId++
  state.listening = false
  state.error = reason
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
  if (deviceTimer) { clearInterval(deviceTimer); deviceTimer = null }
  if (clear) {
    pending = new Map()
    stable.clear()
    baseline = new Set()
    clearWork()
  }
  bumpPendingCount()
}

async function startInternal() {
  stopInternal(null, true)
  state.error = null
  await startAdbServer()
  let dev = await getDevices()
  for (let i = 0; i < 4 && !dev.ok; i++) {
    await new Promise(r => setTimeout(r, 500))
    dev = await getDevices()
  }
  if (!dev.ok) {
    state.error = ADB_FOUND ? 'ADB 没启动起来：' + String(dev.error || '').slice(0, 120) : ADB_NOT_FOUND
    return { ok: false, error: state.error }
  }
  let online = dev.devices.filter(d => d.state === 'device')
  if (!online.length) {
    const unauthorized = dev.devices.some(d => d.state === 'unauthorized')
    state.error = unauthorized ? '手机没允许 USB 调试，请在手机弹窗里点「允许」' : '没检测到手机，请检查数据线和 USB 调试'
    return { ok: false, error: state.error }
  }
  const device = online[0].id
  state.device = device
  startPhoneTime = await phoneNow(device)
  const lst = await listCamera(device)
  if (!lst.ok) {
    state.error = '读不到手机相机文件夹：' + String(lst.error || '').slice(0, 120)
    return { ok: false, error: state.error }
  }
  baseline = new Set(lst.files.map(f => f.name))
  for (const f of lst.files) importedNames.add(f.name)
  runId++
  state.listening = true
  const myRun = runId
  state.error = null
  schedulePoll()
  scheduleNext(DEVICE_CHECK_MS, checkDevice)
  return { ok: true, device }
}

function scheduleNext(ms, fn) {
  if (deviceTimer) { clearInterval(deviceTimer); deviceTimer = null }
  deviceTimer = setTimeout(async () => {
    if (!state.listening) return
    await fn()
    if (state.listening) scheduleNext(DEVICE_CHECK_MS, fn)
  }, ms)
}

async function checkDevice() {
  if (!state.listening) return
  try {
    const dev = await getDevices()
    if (!dev.ok) return
    const online = dev.devices.some(d => d.id === state.device && d.state === 'device')
    if (!online) {
      stopInternal('手机已断开，快拍已停止，临时照片已清理')
    }
  } catch {}
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = setTimeout(async () => {
    pollTimer = null
    if (!state.listening) return
    try { await pollOnce() } catch (e) { logErr(e) }
    if (state.listening) schedulePoll()
  }, POLL_MS)
}

async function pollOnce() {
  if (!state.listening || !state.device) return
  const myRun = runId
  const lst = await listCamera(state.device)
  if (!lst.ok) {
    // if device vanished, stop; otherwise keep trying
    const dev = await getDevices()
    if (dev.ok && !dev.devices.some(d => d.id === state.device && d.state === 'device')) {
      stopInternal('手机已断开，快拍已停止，临时照片已清理')
    }
    return
  }
  const now = Date.now()
  // finalize stable candidates and enqueue in capture-time order
  const newReady = []
  for (const f of lst.files) {
    if (baseline.has(f.name) || importedNames.has(f.name)) continue
    if (f.mtime < startPhoneTime - 3) continue // don't import pre-existing older files
    let cand = stable.get(f.name)
    if (!cand) {
      stable.set(f.name, { size: f.size, mtime: f.mtime, first: now })
      continue
    }
    if (cand.size !== f.size || cand.mtime !== f.mtime) {
      // 文件还在写入 / 系统刚更新 mtime：保留已入队状态，避免同一文件被再次入队
      stable.set(f.name, { size: f.size, mtime: f.mtime, first: now, queued: !!cand.queued })
      continue
    }
    if (now - cand.first < POLL_MS * 1.5) continue
    // check not already pending/downloaded by name
    let exists = false
    for (const p of pending.values()) if (p.name === f.name) { exists = true; break }
    if (exists) continue
    if (!cand.queued) {
      cand.queued = true
      importedNames.add(f.name)
      newReady.push(f)
    }
  }
  newReady.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name))
  for (const f of newReady) await downloadAndAdd(f, myRun)
}

async function downloadAndAdd(f, myRun = runId) {
  const id = Date.now().toString(36) + '-' + (++state.seq)
  const safe = f.name.replace(/[^\w.\-]+/g, '_').slice(-80)
  const local = path.join(WORK, id + '_' + safe)
  try {
    const r = await adb(['-s', state.device, 'exec-out', 'cat', f.full], { timeout: 60000, encoding: 'buffer' })
    if (!r.ok || !r.stdout || !r.stdout.length || !looksLikeImage(r.stdout) || String(r.stderr || '').trim()) { const c = stable.get(f.name); if (c) c.queued = false; importedNames.delete(f.name); return }
    if (!state.listening || myRun !== runId) { importedNames.delete(f.name); return }
    const hash = crypto.createHash('sha256').update(r.stdout).digest('hex')
    if (importedHashes.has(hash)) {
      // 同一张图（即使文件名/时间变了）只放一次
      state.deduped++
      const c = stable.get(f.name); if (c) c.queued = true
      importedNames.add(f.name)
      return
    }
    fs.writeFileSync(local, r.stdout)
    if (!state.listening || myRun !== runId) { try { fs.rmSync(local, {force:true}) } catch {} ; importedNames.delete(f.name); return }
    importedHashes.add(hash)
    importedNames.add(f.name)
    state.imported++
    pending.set(id, { id, name: f.name, local, size: r.stdout.length, mtime: f.mtime, order: state.seq, full: f.full, delivered: false })
    bumpPendingCount()
  } catch (e) { const c = stable.get(f.name); if (c) c.queued = false; importedNames.delete(f.name); logErr(e) }
}

function json(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function isAllowedOrigin(origin) {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(String(origin || ''))
}

function isLoopbackHost(hostHeader) {
  try {
    const hostname = new URL('http://' + String(hostHeader || '')).hostname.toLowerCase()
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
  } catch { return false }
}

function cleanAttachmentPath(id) {
  const p = pending.get(id)
  if (p) {
    try { fs.rmSync(p.local, { force: true }) } catch {}
    pending.delete(id)
    bumpPendingCount()
  }
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  if (!isLoopbackHost(req.headers.host) || (origin && !isAllowedOrigin(origin))) {
    json(res, 403, { ok: false, error: 'forbidden' })
    return
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    })
    res.end()
    return
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const p = url.pathname
  if (req.method === 'GET' && p === '/status') {
    json(res, 200, {
      ok: true, listening: state.listening, device: state.listening ? state.device : null,
      pendingCount: pending.size, error: state.error, imported: state.imported, deduped: state.deduped,
    })
    return
  }
  if (req.method === 'POST' && p === '/start') {
    startInternal().then(r => json(res, 200, { ok: !!r.ok, listening: state.listening, device: state.listening ? state.device : null, error: r.ok ? null : r.error, pendingCount: pending.size })).catch(e => json(res, 200, { ok: false, error: String(e && e.message || e) }))
    return
  }
  if (req.method === 'POST' && p === '/stop') {
    stopInternal(null, true)
    json(res, 200, { ok: true, listening: false, pendingCount: 0 })
    return
  }
  if (req.method === 'GET' && p === '/pending') {
    let list = [...pending.values()]
      .filter(x => !x.delivered)
      .sort((a, b) => a.order - b.order)
    const limit = parseInt(url.searchParams.get('limit') || '', 10)
    if (Number.isFinite(limit) && limit > 0) list = list.slice(0, limit)
    const peek = url.searchParams.get('peek') === '1'
    const out = list.map(x => ({
      id: x.id, name: x.name, size: x.size, mtime: x.mtime, url: '/photo/' + encodeURIComponent(x.id),
    }))
    if (!peek) for (const x of list) x.delivered = true
    json(res, 200, { ok: true, listening: state.listening, pending: out })
    return
  }
  const photoMatch = p.match(/^\/photo\/([^/]+)$/)
  if (req.method === 'GET' && photoMatch) {
    const id = decodeURIComponent(photoMatch[1])
    const item = pending.get(id)
    if (!item || !fs.existsSync(item.local)) { json(res, 404, { ok: false, error: 'not found' }); return }
    try {
      const buf = fs.readFileSync(item.local)
      const ext = path.extname(item.name).toLowerCase()
      const ctype = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.heic' || ext === '.heif' ? 'image/heic' : 'image/jpeg'
      res.writeHead(200, { 'Content-Type': ctype, 'Content-Length': buf.length, 'Cache-Control': 'no-store' })
      res.end(buf)
    } catch { json(res, 404, { ok: false, error: 'not found' }) }
    return
  }
  const ackMatch = p.match(/^\/ack\/([^/]+)$/)
  if (req.method === 'POST' && ackMatch) {
    const id = decodeURIComponent(ackMatch[1])
    cleanAttachmentPath(id)
    json(res, 200, { ok: true, pendingCount: pending.size })
    return
  }
  json(res, 404, { ok: false, error: 'not found' })
})

function parseArgs() {
  const idx = process.argv.indexOf('--parent-pid')
  if (idx >= 0) parentPid = parseInt(process.argv[idx + 1] || '0', 10) || 0
  const idx2 = process.argv.indexOf('--port')
  if (idx2 >= 0) state.port = parseInt(process.argv[idx2 + 1] || '', 10) || PORT
}

function checkParent() {
  if (!parentPid || !Number.isFinite(parentPid)) return
  try { process.kill(parentPid, 0) } catch {
    stopInternal(null, true)
    try { server.close() } catch {}
    process.exit(0)
  }
}

parseArgs()
server.listen(PORT, '127.0.0.1', () => {
  // started; wait for explicit /start
})
if (parentPid) parentTimer = setInterval(checkParent, 2000)
function onExit() { stopInternal(null, true); try { server.close() } catch {} }
process.on('SIGTERM', () => { onExit(); process.exit(0) })
process.on('SIGINT', () => { onExit(); process.exit(0) })
process.on('exit', onExit)
process.on('uncaughtException', (e) => { logErr(e); stopInternal(null, true) })
process.on('unhandledRejection', (e) => { logErr(e) })
