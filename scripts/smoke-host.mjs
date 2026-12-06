/**
 * Host smoke test: loads index.js with a fake Cordis context, checks the routes
 * register, runs one fullscreen capture through /shot/capture, and disposes.
 *
 * Run from the plugin directory:
 *   node scripts/smoke-host.mjs
 * Requires Windows PowerShell 5.1 and a desktop session.
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = dirname(here)

const profile = mkdtempSync(join(tmpdir(), 'dsa-profile-'))
const dataDir = join(profile, 'data', 'dsh-shot-attach')
mkdirSync(dataDir, { recursive: true })
writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
  enabled: true,
  globalHotkeyEnabled: false,
  mode: 'fullscreen',
  hideApp: false,
  twoStep: false
}), 'utf8')
process.env.DSH_PROFILE_DIR = profile

const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + detail))
}

function fakeReq(method, body) {
  const req = new EventEmitter()
  req.method = method
  req.headers = { host: '127.0.0.1:1234', 'sec-fetch-site': 'same-origin' }
  req.destroy = () => {}
  setTimeout(() => {
    if (body !== undefined) req.emit('data', Buffer.from(body, 'utf8'))
    req.emit('end')
  }, 0)
  return req
}

function invoke(handler, method, body) {
  return new Promise((resolve) => {
    const res = {
      status: 0,
      writeHead(status) { this.status = status },
      end(buffer) {
        let parsed = null
        try { parsed = JSON.parse(buffer.toString('utf8')) } catch { parsed = null }
        resolve({ status: this.status, body: parsed })
      }
    }
    handler(fakeReq(method, body), res)
  })
}

const routes = new Map()
const disposers = []
const webServer = {
  register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  }
}

const fakeContext = {
  get(name) { return name === 'webServer' ? webServer : undefined },
  inject(deps, callback) { callback({ webServer }) },
  effect(fn, label) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push({ label, dispose })
    return dispose
  }
}

const plugin = await import(pathToFileURL(join(pluginRoot, 'index.js')).href)
plugin.apply(fakeContext)

check('plugin apply', typeof plugin.apply === 'function')
check('routes registered', routes.size === 5, [...routes.keys()].join(', '))

const configResponse = await invoke(routes.get('/shot/config').handler, 'GET')
check('GET /shot/config', configResponse.status === 200 && configResponse.body.ok === true)

let capture
try {
  capture = await invoke(routes.get('/shot/capture').handler, 'POST', '{}')
} catch (error) {
  check('POST /shot/capture', false, String(error && error.message || error))
}

if (capture !== undefined) {
  const ok = capture.status === 200 && capture.body !== null && capture.body.ok === true &&
    typeof capture.body.image?.base64 === 'string' && capture.body.image.base64.length > 100
  check('POST /shot/capture', ok, ok ? (capture.body.image.width + 'x' + capture.body.image.height + ' in ' + capture.body.elapsedMs + 'ms') : JSON.stringify(capture.body).slice(0, 200))
  if (ok) {
    const png = Buffer.from(capture.body.image.base64, 'base64')
    check('captured bytes are a PNG', png.length > 8 && png[0] === 0x89 && png[1] === 0x50, png.length + ' bytes')
  }
}

const diag = await invoke(routes.get('/shot/diag').handler, 'GET')
check('GET /shot/diag', diag.status === 200 && diag.body.ok === true)

let bootLog = ''
try { bootLog = readFileSync(join(dataDir, 'boot.log'), 'utf8') } catch { /* none yet */ }
check('boot.log written', bootLog.includes('apply'), bootLog.split('\n').slice(0, 2).join(' | '))

for (const disposer of disposers) {
  try { disposer.dispose() } catch (error) {
    check('dispose ' + disposer.label, false, String(error && error.message || error))
  }
}

const failed = results.filter((entry) => entry.ok === false)
console.log('')
console.log(failed.length === 0 ? 'ALL PASS (' + results.length + ')' : failed.length + ' FAILED of ' + results.length)
process.exit(failed.length === 0 ? 0 : 1)
