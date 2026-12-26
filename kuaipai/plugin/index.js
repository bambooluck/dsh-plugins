// 快拍 · 宿主半边：拉起同目录下的本地 daemon，DSH 退出时 daemon 也跟着退出。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'jianglan-kuaipai'

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.join(PLUGIN_DIR, 'server.mjs')
const TMP_DIR = path.join(PLUGIN_DIR, 'tmp')
const STATUS_URL = 'http://127.0.0.1:38456/status'
const NODE_EXE = process.platform === 'win32' ? 'node.exe' : 'node'

function nodeCandidates() {
  const list = []
  const override = (process.env.KUAIPAI_NODE || '').trim()
  if (override) list.push(override)

  const running = process.execPath || ''
  if (path.basename(running).toLowerCase() === NODE_EXE) list.push(running)

  // DSH 桌面版把自带的 Node 运行时放在安装目录的 resources 下。
  if (process.resourcesPath) {
    list.push(path.join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', NODE_EXE))
  }
  if (running) {
    const appDir = path.dirname(running)
    list.push(path.join(appDir, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', NODE_EXE))
  }
  if (process.platform === 'win32') {
    if (process.env.ProgramFiles) list.push(path.join(process.env.ProgramFiles, 'nodejs', NODE_EXE))
    if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', NODE_EXE))
  }
  // 最后交给 PATH 查找。
  list.push(NODE_EXE)
  return [...new Set(list)]
}

function findNode() {
  return nodeCandidates().find(p => p === NODE_EXE || existsSync(p)) || NODE_EXE
}

export function apply() {
  let child = null
  let disposed = false
  let starting = null

  async function alreadyRunning() {
    try {
      const r = await fetch(STATUS_URL)
      if (!r.ok) return false
      const j = await r.json()
      return !!(j && j.ok)
    } catch { return false }
  }

  async function start() {
    if (disposed || child || starting) return starting
    starting = (async () => {
      try {
        if (!existsSync(SERVER)) return
        if (await alreadyRunning()) return
        if (disposed || child) return
        mkdirSync(TMP_DIR, { recursive: true })
        let proc
        try {
          proc = spawn(findNode(), [SERVER, '--parent-pid', String(process.pid)], {
            cwd: PLUGIN_DIR,
            env: { ...process.env, TMP: TMP_DIR, TEMP: TMP_DIR },
            windowsHide: true,
            stdio: 'ignore',
          })
        } catch {
          return
        }
        child = proc
        proc.once('exit', () => { if (child === proc) child = null })
        proc.once('error', () => { if (child === proc) child = null })
      } finally {
        starting = null
      }
    })()
    return starting
  }

  start()
  return function off() {
    disposed = true
    try { if (child) child.kill() } catch { /* ignore */ }
    child = null
  }
}
