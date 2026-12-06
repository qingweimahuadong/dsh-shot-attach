/**
 * dsh-shot-attach —— 宿主半区
 *
 * 职责：
 *   1. 调 runtime/capture.ps1 抓屏（原生全屏遮罩、框选），把 PNG 交给浏览器半区；
 *   2. 维护 runtime/hotkey.ps1 常驻监听进程（系统级全局热键），把命中事件推给页面；
 *   3. 保存运行配置（全局热键、截图范围、是否先隐藏 DSH、是否两段式）。
 *
 * 边界：任何异常都吞掉并写 boot.log；本插件最坏的结局是「截图按钮点了没反应」，
 * 绝不能让宿主启动失败。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN = 'dsh-shot-attach'
const ROUTE = '/shot'
const MAX_BODY_BYTES = 256 * 1024
const STATE_KEY = '__dshShotAttach'
const LISTENER_RESTART_DELAYS = [2000, 4000, 8000]

const DEFAULT_CONFIG = {
  enabled: true,
  globalHotkeyEnabled: true,
  globalHotkey: 'Ctrl+Alt+S',
  // region = 框选；fullscreen = 整屏
  mode: 'region',
  // 截图前把 DSH 窗口收起来，避免截到自己
  hideApp: true,
  // false = 截完立即插入输入框；true = 先暂存，按插入键才进对话
  twoStep: false
}

// ── 进程内状态（挂 globalThis，HMR 不丢）────────────────────────────────────

function state() {
  const holder = globalThis
  let current = holder[STATE_KEY]
  if (current === undefined || typeof current !== 'object' || current === null) {
    current = { sse: new Set(), listener: null, listenerAttempts: 0, listenerError: '', busy: false, lastCapture: null, clientReports: [], pollTimer: null, restartTimer: null, disposed: false }
    holder[STATE_KEY] = current
  }
  if (!(current.sse instanceof Set)) current.sse = new Set()
  if (!Array.isArray(current.clientReports)) current.clientReports = []
  return current
}

// ── 目录与配置 ──────────────────────────────────────────────────────────────

function profileDir() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const roots = join(home, 'profiles')
  try {
    for (const entry of readdirSync(roots, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (!existsSync(join(roots, entry.name, 'package.json'))) continue
      if (existsSync(join(roots, entry.name, 'node_modules', PLUGIN))) return join(roots, entry.name)
    }
  } catch {
    /* 探测失败继续回退 */
  }
  return join(home, 'profiles', 'web')
}

function dataDir() {
  return join(profileDir(), 'data', PLUGIN)
}

function configPath() {
  return join(dataDir(), 'config.json')
}

function trace(label) {
  try {
    mkdirSync(dataDir(), { recursive: true })
    const file = join(dataDir(), 'boot.log')
    try {
      if (statSync(file).size > 200 * 1024) writeFileSync(file, '', 'utf8')
    } catch {
      /* 文件还不存在 */
    }
    writeFileSync(file, new Date().toISOString() + '  ' + label + '\n', { encoding: 'utf8', flag: 'a' })
  } catch {
    /* 记录失败不能影响主流程 */
  }
}

function normalizeConfig(value) {
  const out = { ...DEFAULT_CONFIG }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out
  if (typeof value.enabled === 'boolean') out.enabled = value.enabled
  if (typeof value.globalHotkeyEnabled === 'boolean') out.globalHotkeyEnabled = value.globalHotkeyEnabled
  if (typeof value.globalHotkey === 'string' && /^[A-Za-z0-9+\- ]+$/.test(value.globalHotkey.trim())) {
    out.globalHotkey = value.globalHotkey.trim()
  }
  if (value.mode === 'region' || value.mode === 'fullscreen') out.mode = value.mode
  if (typeof value.hideApp === 'boolean') out.hideApp = value.hideApp
  if (typeof value.twoStep === 'boolean') out.twoStep = value.twoStep
  return out
}

function readConfig() {
  try {
    return normalizeConfig(JSON.parse(readFileSync(configPath(), 'utf8')))
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

function writeConfig(patch) {
  const next = normalizeConfig({ ...readConfig(), ...patch })
  mkdirSync(dataDir(), { recursive: true })
  const file = configPath()
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
  return next
}

// ── 运行时脚本 ──────────────────────────────────────────────────────────────

const HERE = dirname(fileURLToPath(import.meta.url))

function runtimeScript(name) {
  return join(HERE, 'runtime', name)
}

function workDir() {
  return join(tmpdir(), PLUGIN)
}

function workFile(name) {
  return join(workDir(), name)
}

function ensureWorkDir() {
  mkdirSync(workDir(), { recursive: true })
}

function powershell() {
  return process.env.DSH_POWERSHELL || 'powershell.exe'
}

// ── HTTP 小工具 ─────────────────────────────────────────────────────────────

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(body.length)
  })
  res.end(body)
}

function trustRejection(req) {
  const site = String(req.headers['sec-fetch-site'] ?? '')
  if (site === 'cross-site') return 403
  if (site === 'same-origin' || site === 'same-site' || site === 'none') return undefined
  const host = String(req.headers.host ?? '')
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') return undefined
  return 403
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

// ── 全局热键监听进程 ────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

/** pid recorded by the last listener that touched the work directory. */
function readLockedPid() {
  try {
    const raw = JSON.parse(readFileSync(workFile('listener.json'), 'utf8'))
    const pid = Number(raw.pid)
    return Number.isInteger(pid) && pid > 0 ? pid : 0
  } catch {
    return 0
  }
}

/** A previous Host instance, or an earlier restart race, may still own the chord. */
function killStaleListener() {
  const current = state()
  const pid = readLockedPid()
  if (pid === 0) return
  if (current.listener !== null && current.listener.pid === pid) return
  try {
    process.kill(pid)
    trace('listener: killed stale pid ' + pid)
  } catch {
    /* already gone */
  }
}

function stopListener() {
  const current = state()
  if (current.restartTimer !== null) {
    clearTimeout(current.restartTimer)
    current.restartTimer = null
  }
  const child = current.listener
  current.listener = null
  if (child === null) return
  // Mark the child so its exit handler knows this was deliberate and must not
  // schedule a restart (the old code raced itself and spawned duplicates).
  child.__stopping = true
  try {
    writeFileSync(workFile('hotkey.stop'), String(Date.now()), 'utf8')
  } catch {
    /* workdir 可能还没建 */
  }
  try {
    child.kill()
  } catch {
    /* 已经退出 */
  }
  trace('listener stopped')
}

function scheduleListenerRestart(reason) {
  const current = state()
  if (current.disposed) return
  if (current.listenerAttempts >= LISTENER_RESTART_DELAYS.length) {
    current.listenerError = current.listenerError === '' ? reason : current.listenerError
    trace('listener giving up: ' + reason)
    return
  }
  const delay = LISTENER_RESTART_DELAYS[current.listenerAttempts]
  current.listenerAttempts += 1
  current.restartTimer = setTimeout(() => {
    current.restartTimer = null
    void startListener()
  }, delay)
  if (typeof current.restartTimer.unref === 'function') current.restartTimer.unref()
  trace('listener restart in ' + delay + 'ms: ' + reason)
}

// Serialize starts: a config save can arrive while a restart is in flight.
let startChain = Promise.resolve()

function startListener() {
  startChain = startChain.then(() => startListenerOnce()).catch((error) => {
    trace('listener chain failed: ' + String((error && error.message) || error))
  })
  return startChain
}

async function startListenerOnce() {
  const config = readConfig()
  const current = state()
  if (current.disposed) return
  current.listenerError = ''
  if (process.platform !== 'win32') {
    current.listenerError = 'unsupported-platform'
    return
  }
  if (!config.enabled || !config.globalHotkeyEnabled) {
    stopListener()
    trace('listener not started (disabled)')
    return
  }
  ensureWorkDir()
  stopListener()
  killStaleListener()
  await sleep(300)
  for (const name of ['hotkey-events.jsonl', 'hotkey.stop']) {
    try {
      unlinkSync(workFile(name))
    } catch {
      /* 不存在 */
    }
  }

  const args = [
    '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', runtimeScript('hotkey.ps1'),
    '-Hotkey', config.globalHotkey,
    '-WorkDir', workDir(),
    '-ParentPid', String(process.pid)
  ]
  let child
  try {
    child = spawn(powershell(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    current.listenerError = 'spawn-failed'
    trace('listener spawn failed: ' + String((error && error.message) || error))
    scheduleListenerRestart('spawn-failed')
    return
  }
  child.__stopping = false
  current.listener = child
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      const text = line.trim()
      if (text !== '') trace('listener: ' + text)
    }
  })
  child.stderr.on('data', (chunk) => {
    const text = String(chunk).trim()
    if (text !== '') trace('listener stderr: ' + text)
  })
  child.on('error', (error) => {
    if (current.listener !== child) return
    trace('listener error: ' + String((error && error.message) || error))
    scheduleListenerRestart('spawn-error')
  })
  child.on('exit', (code) => {
    // A superseded child (deliberate stop or a newer listener) must stay silent.
    if (current.listener !== child) return
    current.listener = null
    if (child.__stopping || current.disposed) return
    if (code === 4) {
      current.listenerError = 'hotkey-taken'
      trace('listener: hotkey already taken; retrying')
      scheduleListenerRestart('hotkey-taken')
      return
    }
    if (code === 3) {
      current.listenerError = 'bad-hotkey'
      trace('listener: hotkey could not be parsed')
      return
    }
    scheduleListenerRestart('exit-' + String(code))
  })
  trace('listener started: ' + config.globalHotkey)
}

function listenerStatus() {
  const current = state()
  const status = { running: current.listener !== null, error: current.listenerError, hotkey: readConfig().globalHotkey }
  try {
    const raw = JSON.parse(readFileSync(workFile('listener.json'), 'utf8'))
    status.registered = raw.registered === true
    status.pid = raw.pid
    if (typeof raw.error === 'string') status.statusError = raw.error
  } catch {
    status.registered = false
  }
  return status
}

function drainHotkeyEvents() {
  const current = state()
  let raw
  try {
    raw = readFileSync(workFile('hotkey-events.jsonl'), 'utf8')
  } catch {
    return
  }
  if (raw.trim() === '') return
  try {
    unlinkSync(workFile('hotkey-events.jsonl'))
  } catch {
    return
  }
  const lines = raw.split('\n').filter((line) => line.trim() !== '')
  let fired = 0
  for (const line of lines) {
    try {
      const event = JSON.parse(line)
      current.hotkeySeq = (current.hotkeySeq ?? 0) + 1
      broadcast('hotkey', { seq: current.hotkeySeq, at: event.at, hotkey: event.hotkey })
      fired += 1
    } catch {
      /* 半截写入的行直接丢掉 */
    }
  }
  if (fired > 0) trace('hotkey fired x' + fired)
}

// ── SSE 广播 ────────────────────────────────────────────────────────────────

function broadcast(event, data) {
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'
  for (const res of state().sse) {
    try {
      res.write(payload)
    } catch {
      state().sse.delete(res)
    }
  }
}

function openEventStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })
  res.write('event: hello\ndata: ' + JSON.stringify({ platform: process.platform, listener: listenerStatus() }) + '\n\n')
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n')
    } catch {
      /* 连接已断，由 close 清理 */
    }
  }, 15000)
  if (typeof heartbeat.unref === 'function') heartbeat.unref()
  state().sse.add(res)
  const cleanup = () => {
    clearInterval(heartbeat)
    state().sse.delete(res)
  }
  req.on('close', cleanup)
  req.on('error', cleanup)
  res.on('close', cleanup)
}

// ── 截图 ────────────────────────────────────────────────────────────────────

function runCapture(options) {
  const config = readConfig()
  const current = state()
  return new Promise((resolve) => {
    if (current.busy) {
      resolve({ ok: false, error: { code: 'busy', message: 'A capture is already running' } })
      return
    }
    current.busy = true
    ensureWorkDir()
    const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const outFile = workFile('shot-' + stamp + '.png')
    const resultFile = workFile('shot-' + stamp + '.json')
    const mode = options.mode === 'fullscreen' ? 'fullscreen' : config.mode
    const hideApp = options.hideApp === undefined ? config.hideApp : options.hideApp === true
    const args = [
      '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', runtimeScript('capture.ps1'),
      '-Mode', mode,
      '-OutFile', outFile,
      '-ResultFile', resultFile,
      '-ParentPid', String(process.ppid)
    ]
    if (hideApp) args.push('-HideApp')

    const timeoutMs = mode === 'region' ? 300000 : 60000
    const started = Date.now()
    if (config.twoStep !== true) args.push('-FocusApp')
    let settled = false
    let child
    const finish = (value) => {
      if (settled) return
      settled = true
      current.busy = false
      try { unlinkSync(resultFile) } catch { /* 不存在 */ }
      try { unlinkSync(outFile) } catch { /* 不存在 */ }
      resolve(value)
    }

    try {
      child = spawn(powershell(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      finish({ ok: false, error: { code: 'spawn-failed', message: String((error && error.message) || error) } })
      return
    }

    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已经退出 */ }
      finish({ ok: false, error: { code: 'timeout', message: 'Capture timed out' } })
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    let stderr = ''
    child.stdout.resume()
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })

    child.on('error', (error) => {
      clearTimeout(timer)
      finish({ ok: false, error: { code: 'spawn-failed', message: String((error && error.message) || error) } })
    })

    child.on('exit', () => {
      clearTimeout(timer)
      let result = null
      try {
        result = JSON.parse(readFileSync(resultFile, 'utf8'))
      } catch {
        /* 脚本没写结果 */
      }
      if (result === null || typeof result !== 'object') {
        const tail = stderr.trim().split('\n').slice(-2).join(' ')
        finish({ ok: false, error: { code: 'capture-failed', message: tail || 'Capture produced no result' } })
        return
      }
      if (result.ok !== true) {
        finish({ ok: false, error: result.error ?? { code: 'capture-failed', message: 'Capture failed' }, cancelled: result.cancelled === true })
        return
      }
      try {
        const bytes = readFileSync(result.imagePath)
        current.lastCapture = { at: Date.now(), width: result.width, height: result.height, bytes: bytes.length }
        finish({
          ok: true,
          image: { mime: 'image/png', base64: bytes.toString('base64'), width: result.width, height: result.height },
          mode: result.mode,
          capturedAt: Date.now(),
          elapsedMs: Date.now() - started
        })
      } catch (error) {
        finish({ ok: false, error: { code: 'image-read-failed', message: String((error && error.message) || error) } })
      }
    })
  })
}

// ── 路由 ────────────────────────────────────────────────────────────────────

function registerRoutes(ctx, webServer) {
  const disposers = []
  const route = (path, handler) => {
    disposers.push(webServer.register({ kind: 'exact', path: ROUTE + path, handler }))
  }

  route('/config', async (req, res) => {
    const rejected = trustRejection(req)
    if (rejected !== undefined) {
      sendJson(res, rejected, { ok: false })
      return
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, config: readConfig(), listener: listenerStatus(), platform: process.platform })
      return
    }
    if (req.method === 'POST') {
      try {
        const raw = await readBody(req, MAX_BODY_BYTES)
        const config = writeConfig(JSON.parse(raw))
        trace('config saved: ' + JSON.stringify(config))
        await startListener()
        sendJson(res, 200, { ok: true, config, listener: listenerStatus() })
      } catch (error) {
        sendJson(res, 400, { ok: false, message: String((error && error.message) || error) })
      }
      return
    }
    sendJson(res, 405, { ok: false })
  })

  route('/capture', async (req, res) => {
    const rejected = trustRejection(req)
    if (rejected !== undefined) {
      sendJson(res, rejected, { ok: false })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false })
      return
    }
    const config = readConfig()
    if (!config.enabled) {
      sendJson(res, 200, { ok: false, error: { code: 'disabled', message: 'Screenshot is disabled in settings' } })
      return
    }
    let options = {}
    try {
      const raw = await readBody(req, MAX_BODY_BYTES)
      if (raw.trim() !== '') options = JSON.parse(raw)
    } catch {
      /* 空 body 用默认值 */
    }
    const result = await runCapture(options && typeof options === 'object' ? options : {})
    trace('capture: ok=' + result.ok + ' mode=' + (result.mode ?? '') + ' elapsed=' + (result.elapsedMs ?? 0))
    sendJson(res, 200, result)
  })

  route('/events', (req, res) => {
    const rejected = trustRejection(req)
    if (rejected !== undefined) {
      sendJson(res, rejected, { ok: false })
      return
    }
    openEventStream(req, res)
  })

  route('/client-report', async (req, res) => {
    const rejected = trustRejection(req)
    if (rejected !== undefined) {
      sendJson(res, rejected, { ok: false })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false })
      return
    }
    try {
      const raw = await readBody(req, MAX_BODY_BYTES)
      const report = JSON.parse(raw)
      const current = state()
      current.clientReports.push({ at: Date.now(), report })
      while (current.clientReports.length > 10) current.clientReports.shift()
      trace('client-report: ' + JSON.stringify(report))
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendJson(res, 400, { ok: false, message: String((error && error.message) || error) })
    }
  })

  route('/diag', (req, res) => {
    const rejected = trustRejection(req)
    if (rejected !== undefined) {
      sendJson(res, rejected, { ok: false })
      return
    }
    const current = state()
    sendJson(res, 200, {
      ok: true,
      platform: process.platform,
      config: readConfig(),
      listener: listenerStatus(),
      lastCapture: current.lastCapture,
      sseClients: current.sse.size,
      clientReports: current.clientReports.slice(-3),
      workDir: workDir(),
      runtimeDir: join(HERE, 'runtime')
    })
  })

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* 单个路由注销失败不影响其它 */
      }
    }
  }
}

// ── 插件入口 ────────────────────────────────────────────────────────────────

export const name = PLUGIN

export function apply(ctx) {
  const current = state()
  current.disposed = false
  trace('apply: version=0.1.0 platform=' + process.platform + ' lifecycle=2')

  try {
    if (current.pollTimer !== null) {
      clearInterval(current.pollTimer)
      current.pollTimer = null
    }
    current.pollTimer = setInterval(drainHotkeyEvents, 300)
    if (typeof current.pollTimer.unref === 'function') current.pollTimer.unref()
  } catch (error) {
    trace('poll timer failed: ' + String((error && error.message) || error))
  }

  ctx.effect(() => {
    void startListener()
    return () => {
      current.disposed = true
      if (current.pollTimer !== null) {
        clearInterval(current.pollTimer)
        current.pollTimer = null
      }
      stopListener()
      for (const res of current.sse) {
        try { res.end() } catch { /* 已断 */ }
      }
      current.sse.clear()
    }
  }, PLUGIN + ': runtime')

  // 路由按需挂载：Host 没有 webServer（例如 ACP/SDK 形态）时静默跳过。
  try {
    ctx.inject(['webServer'], (scope) => {
      try {
        let webServer
        try {
          webServer = scope === null || scope === undefined ? undefined : scope.webServer
        } catch {
          webServer = undefined
        }
        if (webServer === undefined) {
          try {
            webServer = ctx.get('webServer')
          } catch {
            webServer = undefined
          }
        }
        if (webServer === undefined || typeof webServer.register !== 'function') {
          trace('webServer missing in inject callback')
          return
        }
        const dispose = registerRoutes(ctx, webServer)
        ctx.effect(() => dispose, PLUGIN + ': routes')
        trace('routes registered')
      } catch (error) {
        trace('route registration failed: ' + String((error && error.stack) || error))
      }
    })
  } catch (error) {
    trace('ctx.inject failed: ' + String((error && error.message) || error))
  }
}
