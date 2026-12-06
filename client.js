/**
 * dsh-shot-attach —— 浏览器半区
 *
 * 三个座位：
 *   ① conversation.composer.dock —— 输入框下方一枚相机按钮（+ 暂存缩略图）
 *   ② shell.overlay —— 全局 toast（没打开会话时也能提示）
 *   ③ plugins.bundle.config —— 插件页里的配置卡片
 *
 * 两条热键路径：
 *   - 全局：宿主常驻 PowerShell 监听 RegisterHotKey → 事件推给这里 → 这里请求截图
 *   - 应用内：ctx.shortcuts 注册两个命令，出现在“设置 → 快捷键”，可改键
 *
 * 插图走宿主既有能力：conversation.createDrafts() + shell.actions.addAttachments()。
 * 任何注册/流程异常都只影响本插件，不向上抛。
 */
window.__ModuleLoader__.load({
  id: 'dsh-shot-attach',
  factory: (require) => {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement

    const NS = 'dsh-shot-attach'
    const ROUTE = '/shot'
    const PACKAGE_NAME = 'dsh-shot-attach'

    const REASON = {
      busy: 'busy',
      disabled: 'disabled',
      timeout: 'timeout',
      failed: 'failed',
      cancelled: 'cancelled',
      noSession: 'noSession',
      composerBusy: 'composerBusy',
      rejected: 'rejected',
      noConversation: 'noConversation',
      none: 'none'
    }

    // ── 文案 ────────────────────────────────────────────────────────────────

    const zh = {
      'capture.label': '截图进对话',
      'capture.hint': '框选屏幕，把截图放进输入框',
      'insert.label': '插入最近的截图',
      'insert.hint': '把上一次截图作为附件放进当前输入框',
      'shortcut.capture': '截图并插入对话',
      'shortcut.insert': '插入最近的截图',
      'toast.cancelled': '已取消截图',
      'toast.busy': '上一次截图还没结束',
      'toast.disabled': '截图功能已在设置里关闭',
      'toast.timeout': '截图超时，请重试',
      'toast.failed': '截图失败',
      'toast.staged': '已截图，按 {key} 插入对话',
      'toast.inserted': '已插入截图，输入问题后回车发送',
      'toast.none': '还没有截图，先按 {key} 截一张',
      'toast.noSession': '请先打开一个对话',
      'toast.noConversation': '当前宿主没有会话服务',
      'toast.composerBusy': '输入框正在发送中，稍后再试',
      'toast.rejected': '输入框拒绝了这张图',
      'settings.title': '截图进对话',
      'settings.subtitle': '按热键框选屏幕，截图作为附件进入当前对话。模型直接读图，不需要额外识别步骤。',
      'settings.enabled': '启用截图',
      'settings.enabledHint': '关掉后热键与按钮都不再截图。',
      'settings.mode': '截图范围',
      'settings.modeRegion': '拖动框选区域',
      'settings.modeFullscreen': '整个屏幕',
      'settings.modeHint': '框选会冻结屏幕，拖动选框；Esc 或右键取消，双击选整屏。',
      'settings.hideApp': '截图时收起 DSH 窗口',
      'settings.hideAppHint': '避免截到 DSH 自己；截图结束后会自动恢复窗口。',
      'settings.twoStep': '两段式：先暂存，再按键插入',
      'settings.twoStepHint': '打开后截图只进暂存区，按「插入最近的截图」才进输入框；适合跨对话搬运。关闭时截完立即插入。',
      'settings.globalHotkey': '全局截图热键',
      'settings.globalHotkeyHint': '在任何程序前面按下都生效，是独立于应用内快捷键的另一条通道。',
      'settings.globalHotkeyOff': '不注册全局热键（只用应用内快捷键）',
      'settings.keysTitle': '当前键位',
      'settings.keysGlobal': '全局截图',
      'settings.keysCapture': '应用内截图',
      'settings.keysInsert': '应用内插入',
      'settings.keysScopeGlobal': '任何程序前面都生效',
      'settings.keysScopeInApp': '仅 DSH 窗口有焦点时',
      'settings.keysOff': '未启用',
      'system.snip': 'Windows 截图',
      'system.clipboard': 'Windows 剪贴板历史',
      'system.lock': '锁定屏幕',
      'system.desktop': '显示桌面',
      'system.explorer': '资源管理器',
      'system.switch': '切换窗口',
      'system.close': '关闭当前窗口',
      'system.taskmgr': '任务管理器',
      'system.printscreen': '截屏键',
      'settings.notice': '须知与冲突检查',
      'settings.expand': '展开',
      'settings.collapse': '收起',
      'settings.noticeGlobalOnly': '「全局截图」只能在插件里改；「应用内截图 / 应用内插入」只能在 DSH 的 设置 → 快捷键 里改。两边互不同步。',
      'settings.noticeShadow': '应用内快捷键优先于输入框原生的同键行为：例如插入键设为 Ctrl+Shift+V，输入框里原本的「纯文本粘贴」就会失效。',
      'settings.noticeGlobalTaken': '全局键是系统级注册：被其他程序占用时监听会失败，卡片会显示「已被占用」，换一个组合即可，不影响应用内快捷键。',
      'settings.ourKeys': '本插件键位',
      'settings.statusOk': '正常',
      'settings.statusTaken': '已被占用',
      'settings.statusOff': '未启用',
      'settings.statusIssue': '键位不合法',
      'settings.statusMissing': '未注册',
      'settings.statusConflict': '与 {name} 冲突',
      'settings.conflictsTitle': '冲突（{count}）',
      'settings.conflictsNone': '没有检测到冲突。',
      'settings.conflictDsh': '{keys} 同时被 {owner} 使用',
      'settings.conflictSystem': '{keys} 是系统保留组合（{owner}）',
      'settings.systemTitle': '系统保留组合',
      'settings.systemHit': '当前全局键命中',
      'settings.occupiedTitle': 'DSH 已占用的快捷键（{count}）',
      'settings.scopeGlobalShort': '任何程序',
      'settings.scopeInAppShort': '仅 DSH 内',
      'settings.record': '录入',
      'settings.recording': '按下组合键…',
      'settings.needsModifier': '组合键至少要带一个修饰键（Ctrl / Alt / Shift / Win）',
      'settings.clear': '清除',
      'settings.listenerReady': '全局热键已生效：{key}',
      'settings.listenerTaken': '全局热键 {key} 已被其他程序占用，换一个组合键',
      'settings.listenerUnsupported': '当前平台不支持全局热键',
      'settings.listenerStopped': '全局热键未运行',
      'settings.inApp': '应用内快捷键',
      'settings.inAppHint': '这两条只在 DSH 窗口有焦点时生效；改键去 设置 → 快捷键。',
      'settings.captureNow': '现在截一张',
      'settings.capturing': '截图中…',
      'settings.saved': '已保存',
      'settings.saveFailed': '保存失败',
      'settings.loading': '读取中…',
      'settings.loadFailed': '读取配置失败',
      'settings.diag': '诊断',
      'settings.workDir': '临时目录',
      'blocked.busy': '截图进行中',
      'blocked.disabled': '截图功能已关闭',
      'blocked.none': '还没有可插入的截图'
    }

    const en = {
      'capture.label': 'Screenshot to chat',
      'capture.hint': 'Drag a region and put it in the composer',
      'insert.label': 'Insert last capture',
      'insert.hint': 'Attach the last capture to the current composer',
      'shortcut.capture': 'Screenshot and attach',
      'shortcut.insert': 'Insert last capture',
      'toast.cancelled': 'Capture cancelled',
      'toast.busy': 'The previous capture is still running',
      'toast.disabled': 'Screenshots are disabled in settings',
      'toast.timeout': 'Capture timed out — try again',
      'toast.failed': 'Capture failed',
      'toast.staged': 'Captured — press {key} to insert',
      'toast.inserted': 'Attached — type your question and press Enter',
      'toast.none': 'No capture yet — press {key} first',
      'toast.noSession': 'Open a conversation first',
      'toast.noConversation': 'The conversation service is unavailable',
      'toast.composerBusy': 'The composer is busy — try again',
      'toast.rejected': 'The composer rejected this image',
      'settings.title': 'Screenshot to chat',
      'settings.subtitle': 'Press a hotkey, drag a region, and the capture lands in the current conversation as an attachment. The model reads the image directly.',
      'settings.enabled': 'Enable screenshots',
      'settings.enabledHint': 'Turning this off disables both the hotkeys and the button.',
      'settings.mode': 'Capture area',
      'settings.modeRegion': 'Drag a region',
      'settings.modeFullscreen': 'Whole screen',
      'settings.modeHint': 'Region mode freezes the screen; press Esc or right-click to cancel, double-click for the whole screen.',
      'settings.hideApp': 'Hide the DSH window while capturing',
      'settings.hideAppHint': 'Keeps DSH out of its own screenshot; the window is restored afterwards.',
      'settings.twoStep': 'Two-step: stash first, insert on the second key',
      'settings.twoStepHint': 'When on, a capture only goes to the stash; press Insert last capture to put it in the composer. Useful for moving a capture between conversations. Off: attach immediately.',
      'settings.globalHotkey': 'Global capture hotkey',
      'settings.globalHotkeyHint': 'Works while any program is in front; it is a separate channel from the in-app shortcuts below.',
      'settings.globalHotkeyOff': 'Do not register a global hotkey (in-app shortcuts only)',
      'settings.keysTitle': 'Current keys',
      'settings.keysGlobal': 'Global capture',
      'settings.keysCapture': 'In-app capture',
      'settings.keysInsert': 'In-app insert',
      'settings.keysScopeGlobal': 'Works anywhere',
      'settings.keysScopeInApp': 'Only while DSH has focus',
      'settings.keysOff': 'Off',
      'system.snip': 'Windows screenshot',
      'system.clipboard': 'Windows clipboard history',
      'system.lock': 'Lock the screen',
      'system.desktop': 'Show the desktop',
      'system.explorer': 'File Explorer',
      'system.switch': 'Switch windows',
      'system.close': 'Close the active window',
      'system.taskmgr': 'Task Manager',
      'system.printscreen': 'Print Screen',
      'settings.notice': 'Notes and conflict check',
      'settings.expand': 'Show',
      'settings.collapse': 'Hide',
      'settings.noticeGlobalOnly': 'The global capture hotkey can only be changed here. The in-app capture and insert shortcuts can only be changed in DSH Settings → Keyboard shortcuts. Neither side syncs to the other.',
      'settings.noticeShadow': 'In-app shortcuts take priority over the composer’s native behavior for the same chord: binding insert to Ctrl+Shift+V disables plain-text paste there.',
      'settings.noticeGlobalTaken': 'The global hotkey is a system-wide registration. If another program owns the chord, the listener fails and this card says so; pick another chord — the in-app shortcuts keep working.',
      'settings.ourKeys': 'This plugin’s keys',
      'settings.statusOk': 'OK',
      'settings.statusTaken': 'Taken',
      'settings.statusOff': 'Off',
      'settings.statusIssue': 'Invalid chord',
      'settings.statusMissing': 'Not registered',
      'settings.statusConflict': 'Conflicts with {name}',
      'settings.conflictsTitle': 'Conflicts ({count})',
      'settings.conflictsNone': 'No conflicts detected.',
      'settings.conflictDsh': '{keys} is also used by {owner}',
      'settings.conflictSystem': '{keys} is reserved by the system ({owner})',
      'settings.systemTitle': 'System-reserved chords',
      'settings.systemHit': 'matches the current global hotkey',
      'settings.occupiedTitle': 'Chords already used by DSH ({count})',
      'settings.scopeGlobalShort': 'anywhere',
      'settings.scopeInAppShort': 'DSH only',
      'settings.record': 'Record',
      'settings.recording': 'Press a chord…',
      'settings.needsModifier': 'The chord needs at least one modifier (Ctrl / Alt / Shift / Win)',
      'settings.clear': 'Clear',
      'settings.listenerReady': 'Global hotkey active: {key}',
      'settings.listenerTaken': 'Global hotkey {key} is taken by another program — pick another chord',
      'settings.listenerUnsupported': 'Global hotkeys are not supported on this platform',
      'settings.listenerStopped': 'The global hotkey is not running',
      'settings.inApp': 'In-app shortcuts',
      'settings.inAppHint': 'Both work only while the DSH window has focus; rebind them in Settings → Keyboard shortcuts.',
      'settings.captureNow': 'Capture now',
      'settings.capturing': 'Capturing…',
      'settings.saved': 'Saved',
      'settings.saveFailed': 'Save failed',
      'settings.loading': 'Loading…',
      'settings.loadFailed': 'Could not read the configuration',
      'settings.diag': 'Diagnostics',
      'settings.workDir': 'Temporary directory',
      'blocked.busy': 'A capture is running',
      'blocked.disabled': 'Screenshots are disabled',
      'blocked.none': 'No capture to insert'
    }

    // ── 小工具 ──────────────────────────────────────────────────────────────

    let tGlobal = (key) => key
    function text(key, vars) {
      let value
      try {
        value = tGlobal(key)
      } catch {
        value = undefined
      }
      // A stale locale namespace (a client-plugin reload keeps the previous
      // dictionaries) returns the key itself for newer entries. Fall back to
      // the bundled dictionaries so the UI never prints raw keys.
      if (typeof value !== 'string' || value === key) {
        value = zh[key] !== undefined ? zh[key] : (en[key] !== undefined ? en[key] : key)
      }
      if (vars) {
        for (const name of Object.keys(vars)) value = value.split('{' + name + '}').join(String(vars[name]))
      }
      return value
    }

    function base64ToFile(base64, mime, name = 'screenshot.png') {
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      return new File([bytes], name, { type: mime || 'image/png' })
    }

    function formatKeys(keys) {
      if (!Array.isArray(keys) || keys.length === 0) return ''
      return keys.join('')
    }

    function shortcutsService() {
      try {
        return ctxRef === null ? undefined : ctxRef.get('shortcuts')
      } catch {
        return undefined
      }
    }

    /** Comparable identity for one normalized binding. */
    function bindingIdOf(binding) {
      if (binding === null || binding === undefined || typeof binding.code !== 'string') return ''
      const modifiers = Array.isArray(binding.modifiers) ? [...binding.modifiers].sort() : []
      const second = binding.secondCode === undefined ? '' : '+' + binding.secondCode
      return modifiers.join('+') + '|' + binding.code + second
    }

    /** Turn a recorded chord such as "Ctrl+Alt+S" into a comparable binding. */
    function chordBinding(chord) {
      const parts = String(chord === undefined || chord === null ? '' : chord).toLowerCase().split('+')
      const modifiers = new Set()
      let code = ''
      for (const raw of parts) {
        const part = raw.trim()
        if (part === '') continue
        if (part === 'ctrl' || part === 'control') modifiers.add('control')
        else if (part === 'alt') modifiers.add('alt')
        else if (part === 'shift') modifiers.add('shift')
        else if (part === 'win' || part === 'meta') modifiers.add('meta')
        else if (/^[a-z]$/.test(part)) code = 'Key' + part.toUpperCase()
        else if (/^[0-9]$/.test(part)) code = 'Digit' + part
        else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(part)) code = 'F' + part.slice(1)
        else code = part
      }
      if (code === '') return null
      return { code, modifiers: [...modifiers].sort() }
    }

    // Chords the operating system (or a very common shell) already owns; a
    // global hotkey bound to one of these either fails to register or is stolen.
    const SYSTEM_RESERVED = [
      { chord: 'Win+Shift+S', labelKey: 'system.snip' },
      { chord: 'Win+V', labelKey: 'system.clipboard' },
      { chord: 'Win+L', labelKey: 'system.lock' },
      { chord: 'Win+D', labelKey: 'system.desktop' },
      { chord: 'Win+E', labelKey: 'system.explorer' },
      { chord: 'Alt+Tab', labelKey: 'system.switch' },
      { chord: 'Alt+F4', labelKey: 'system.close' },
      { chord: 'Ctrl+Shift+Esc', labelKey: 'system.taskmgr' },
      { chord: 'PrintScreen', labelKey: 'system.printscreen' }
    ]

    // ── 状态仓库（跨组件共享，页面级）────────────────────────────────────────

    const store = (() => {
      let snapshot = { pending: null, busy: false, toast: null, config: null, listener: null, ready: false }
      const listeners = new Set()
      const emit = () => { for (const listener of [...listeners]) { try { listener() } catch { /* 单个订阅者出错不影响别处 */ } } }
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        get() { return snapshot },
        set(patch) {
          snapshot = { ...snapshot, ...patch }
          emit()
        }
      }
    })()

    let toastTimer = 0
    function showToast(message, isError) {
      if (typeof window === 'undefined') return
      store.set({ toast: { message, isError: isError === true } })
      window.clearTimeout(toastTimer)
      toastTimer = window.setTimeout(() => store.set({ toast: null }), 3600)
    }

    // ── 宿主接口 ────────────────────────────────────────────────────────────

    async function postJson(path, body) {
      const response = await fetch(ROUTE + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body)
      })
      const parsed = await response.json()
      if (parsed === null || typeof parsed !== 'object') throw new Error('invalid response')
      return parsed
    }

    async function readConfig() {
      try {
        const response = await fetch(ROUTE + '/config')
        const body = await response.json()
        if (body && body.ok === true) {
          store.set({ config: body.config, listener: body.listener, ready: true })
          return body.config
        }
      } catch {
        /* 读不到就退化为默认 */
      }
      store.set({ ready: true })
      return null
    }

    async function saveConfig(patch) {
      try {
        const body = await postJson('/config', patch)
        if (body.ok === true) {
          store.set({ config: body.config, listener: body.listener })
          showToast(text('settings.saved'), false)
          // The listener registers a moment after the spawn; re-read so the
          // card shows the real state instead of "not running".
          window.setTimeout(() => { void readConfig() }, 1500)
          return true
        }
        showToast(text('settings.saveFailed'), true)
      } catch {
        showToast(text('settings.saveFailed'), true)
      }
      return false
    }

    function report(payload) {
      try {
        void fetch(ROUTE + '/client-report', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        })
      } catch {
        /* 诊断上报失败不影响功能 */
      }
    }

    // ── 会话与插图 ──────────────────────────────────────────────────────────

    let ctxRef = null
    let sessionHint = null

    function conversationService() {
      try {
        const service = ctxRef === null ? undefined : ctxRef.get('conversation')
        return service === undefined ? undefined : service
      } catch {
        return undefined
      }
    }

    function composerOf(sessionId) {
      const conversation = conversationService()
      if (conversation === undefined || typeof conversation.createDrafts !== 'function') return null
      if (conversation.input === undefined || typeof conversation.input.shell !== 'function') return null
      let shell
      try {
        shell = conversation.input.shell(sessionId)
      } catch {
        return null
      }
      if (shell === undefined || shell === null || shell.actions === undefined) return null
      return { conversation, shell }
    }

    async function insertPending() {
      const pending = store.get().pending
      if (pending === null) {
        showToast(text('toast.none', { key: insertKeyLabel() }), true)
        report({ kind: 'insert', stage: 'no-pending' })
        return false
      }
      if (sessionHint === null || sessionHint === '') {
        showToast(text('toast.noSession'), true)
        report({ kind: 'insert', stage: 'no-session' })
        return false
      }
      const parts = composerOf(sessionHint)
      if (parts === null) {
        const conversation = conversationService()
        showToast(text(conversation === undefined ? 'toast.noConversation' : 'toast.noSession'), true)
        report({ kind: 'insert', stage: 'no-composer', session: sessionHint })
        return false
      }
      try {
        const phase = parts.shell.state && typeof parts.shell.state.getSnapshot === 'function'
          ? parts.shell.state.getSnapshot()
          : null
        if (phase !== null && phase.phase !== 'plain') {
          showToast(text('toast.composerBusy'), true)
          report({ kind: 'insert', stage: 'composer-busy', phase: phase.phase })
          return false
        }
        const file = base64ToFile(pending.base64, pending.mime)
        const drafts = parts.conversation.createDrafts(sessionHint, [file], true)
        const ids = drafts.map((draft) => draft.id)
        if (ids.length !== 1) {
          for (const id of ids) {
            try { parts.conversation.releaseDraftAttachment?.(id) } catch { /* 交给宿主清理 */ }
          }
          showToast(text('toast.rejected'), true)
          report({ kind: 'insert', stage: 'draft-count', count: ids.length })
          return false
        }
        const attached = parts.shell.actions.addAttachments(ids)
        if (attached === false) {
          for (const id of ids) {
            try { parts.conversation.releaseDraftAttachment?.(id) } catch { /* 交给宿主清理 */ }
          }
          showToast(text('toast.rejected'), true)
          report({ kind: 'insert', stage: 'attach-refused' })
          return false
        }
        window.setTimeout(() => {
          try { parts.shell.editor?.focus?.() } catch { /* 焦点失败不影响插图 */ }
        }, 0)
        showToast(text('toast.inserted'), false)
        report({ kind: 'insert', stage: 'ok', width: pending.width, height: pending.height })
        return true
      } catch (error) {
        showToast(text('toast.failed') + '：' + String((error && error.message) || error), true)
        report({ kind: 'insert', stage: 'threw', message: String((error && error.message) || error) })
        return false
      }
    }

    // ── 截图 ────────────────────────────────────────────────────────────────

    async function capture() {
      if (store.get().busy) {
        showToast(text('toast.busy'), true)
        return
      }
      store.set({ busy: true })
      try {
        const body = await postJson('/capture', {})
        if (body.ok !== true) {
          const code = body.error && body.error.code ? body.error.code : ''
          if (body.cancelled === true || code === 'cancelled') {
            showToast(text('toast.cancelled'), false)
          } else if (code === 'disabled') {
            showToast(text('toast.disabled'), true)
          } else if (code === 'busy') {
            showToast(text('toast.busy'), true)
          } else if (code === 'timeout') {
            showToast(text('toast.timeout'), true)
          } else {
            const detail = body.error && body.error.message ? String(body.error.message) : ''
            showToast(text('toast.failed') + (detail === '' ? '' : '：' + detail), true)
          }
          return
        }
        const dataUrl = 'data:' + body.image.mime + ';base64,' + body.image.base64
        store.set({
          pending: {
            base64: body.image.base64,
            mime: body.image.mime,
            preview: dataUrl,
            width: body.image.width,
            height: body.image.height,
            at: Date.now()
          }
        })
        report({ kind: 'capture', stage: 'ok', width: body.image.width, height: body.image.height, elapsedMs: body.elapsedMs })
        const config = store.get().config
        if (config !== null && config.twoStep === true) {
          showToast(text('toast.staged', { key: insertKeyLabel() }), false)
          return
        }
        await insertPending()
      } catch (error) {
        showToast(text('toast.failed') + '：' + String((error && error.message) || error), true)
      } finally {
        store.set({ busy: false })
      }
    }

    function insertKeyLabel() {
      try {
        const catalog = ctxRef === null ? null : ctxRef.get('shortcuts')
        const entries = catalog && catalog.catalog ? catalog.catalog.getSnapshot() : null
        const row = Array.isArray(entries) ? entries.find((entry) => entry.id === 'shot.insert') : undefined
        const label = row ? formatKeys(row.keys) : ''
        return label === '' ? 'Ctrl+Shift+V' : label
      } catch {
        return 'Ctrl+Shift+V'
      }
    }

    // ── 全局热键事件流 ──────────────────────────────────────────────────────

    let eventSource = null
    const pageToken = Math.random().toString(36).slice(2) + Date.now().toString(36)

    /**
     * Every open page receives the same broadcast; only one may run the capture.
     * The claim goes through localStorage, which all windows of this origin share.
     */
    async function claimHotkey(seq) {
      if (typeof seq !== 'number') return true
      try {
        const key = 'dsh-shot-attach/claim/' + seq
        if (window.localStorage.getItem(key) !== null) return false
        window.localStorage.setItem(key, pageToken)
        await new Promise((resolve) => { window.setTimeout(resolve, 60) })
        return window.localStorage.getItem(key) === pageToken
      } catch {
        return true
      }
    }

    function startEventStream() {
      if (typeof window === 'undefined' || typeof window.EventSource !== 'function') return
      try {
        eventSource = new window.EventSource(ROUTE + '/events')
        eventSource.addEventListener('hotkey', (event) => {
          let data = null
          try { data = JSON.parse(event.data) } catch { data = null }
          void claimHotkey(data === null ? undefined : data.seq).then((won) => {
            if (!won) return
            void capture()
          })
        })
        eventSource.onerror = () => { /* 宿主会自动重连 */ }
      } catch (error) {
        report({ events: 'failed', message: String((error && error.message) || error) })
      }
    }

    // ── 组件 ────────────────────────────────────────────────────────────────

    const CSS = `
.dsa-wrap{position:relative;display:flex;align-items:center;gap:4px}
.dsa-btn{background:0 0;border:none;border-radius:999px;width:28px;height:28px;padding:0;display:grid;place-items:center;cursor:pointer;color:var(--dsw-alias-label-secondary,#8a94a6);transition:background-color .15s,color .15s}
.dsa-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#111)}
.dsa-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}
.dsa-btn:disabled{opacity:.5;cursor:default}
.dsa-btn[data-busy="1"]{animation:dsa-pulse 1.2s ease-in-out infinite}
@keyframes dsa-pulse{0%,100%{opacity:.45}50%{opacity:1}}
@media (prefers-reduced-motion: reduce){.dsa-btn[data-busy="1"]{animation:none;opacity:.6}}
.dsa-pending{width:28px;height:28px;padding:0;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background-size:cover;background-position:center;cursor:pointer;position:relative}
.dsa-pending:hover{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dsa-toast{position:fixed;top:64px;left:50%;transform:translateX(-50%);max-width:70vw;padding:7px 16px;border-radius:9px;font:13px/20px var(--dsw-font-family,"Microsoft YaHei UI","PingFang SC",sans-serif);background:var(--dsw-alias-toast-bg,rgba(20,24,32,.95));color:var(--dsw-alias-toast-label,#fff);box-shadow:0 6px 24px rgba(0,0,0,.18);z-index:2147483647;pointer-events:none;text-align:center}
.dsa-toast[data-error="1"]{background:var(--dsw-alias-state-error-primary,#8c2020)}
.dsa-card{display:flex;flex-direction:column;gap:14px;font-size:13px}
.dsa-keys{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.03));border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08))}
.dsa-keys-row{display:grid;grid-template-columns:110px minmax(96px,auto) 1fr;align-items:center;gap:10px;font-size:12px}
.dsa-keys-row code{justify-self:start;min-width:96px;text-align:center;font-family:ui-monospace,Consolas,monospace;font-size:12px}
.dsa-row{display:flex;flex-direction:column;gap:4px}
.dsa-row-inline{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dsa-label{font-weight:600}
.dsa-hint{color:var(--dsw-alias-label-secondary,#8a94a6);font-size:12px;line-height:18px}
.dsa-control{font:inherit;padding:5px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.16));background:var(--dsw-alias-bg-layer-1,#fff);color:inherit}
.dsa-btn2{font:inherit;padding:5px 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.16));background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;cursor:pointer}
.dsa-btn2:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.06))}
.dsa-status{font-size:12px;color:var(--dsw-alias-label-secondary,#8a94a6)}
.dsa-status[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#b42318)}
.dsa-status[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#067647)}
`

    function ensureStyle() {
      if (typeof document === 'undefined') return
      const id = 'dsh-shot-attach/css'
      let tag = document.querySelector('style[data-dsa-css="' + id + '"]')
      if (tag === null) {
        tag = document.createElement('style')
        tag.dataset.dsaCss = id
        document.head.appendChild(tag)
      }
      if (tag.textContent !== CSS) tag.textContent = CSS
    }

    function cameraIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M5.1 3.2a.5.5 0 0 1 .4-.2h5a.5.5 0 0 1 .4.2l.9 1.2h2.2a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h2.2l.9-1.2Zm-.06.8-.75 1H2v7h12v-7h-2.29l-.75-1H5.04ZM8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0-1.2a1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 1 0 3.6Z',
          fill: 'currentColor'
        }))
    }

    function ShotButton(props) {
      const snapshot = React.useSyncExternalStore(store.subscribe, store.get, store.get)
      const t = typeof props.t === 'function' ? props.t : tGlobal
      React.useEffect(() => {
        ensureStyle()
      }, [])
      React.useEffect(() => {
        if (props.sessionId !== undefined && props.sessionId !== null) sessionHint = props.sessionId
        return () => {
          if (sessionHint === props.sessionId) sessionHint = null
        }
      }, [props.sessionId])
      const busy = snapshot.busy === true
      const pending = snapshot.pending
      const buttons = [
        h('button', {
          key: 'capture',
          type: 'button',
          className: 'dsa-btn',
          'data-busy': busy ? '1' : '0',
          disabled: busy,
          title: busy ? t('settings.capturing') : t('capture.hint'),
          'aria-label': t('capture.label'),
          onClick: () => { void capture() }
        }, cameraIcon())
      ]
      if (pending !== null) {
        buttons.push(h('button', {
          key: 'pending',
          type: 'button',
          className: 'dsa-pending',
          style: { backgroundImage: 'url(' + JSON.stringify(pending.preview) + ')' },
          title: t('insert.hint'),
          'aria-label': t('insert.label'),
          onClick: () => { void insertPending() }
        }))
      }
      return h('div', { className: 'dsa-wrap' }, buttons)
    }

    function ToastHost() {
      const snapshot = React.useSyncExternalStore(store.subscribe, store.get, store.get)
      const toast = snapshot.toast
      if (toast === null || typeof document === 'undefined') return null
      return createPortal(h('div', {
        className: 'dsa-toast',
        'data-error': toast.isError === true ? '1' : '0',
        role: 'status',
        'aria-live': 'polite'
      }, toast.message), document.body)
    }

    function Switch(props) {
      return h('input', {
        type: 'checkbox',
        checked: props.checked === true,
        disabled: props.disabled === true,
        onChange: (event) => props.onChange(event.target.checked)
      })
    }

    function HotkeyRecorder(props) {
      const [recording, setRecording] = React.useState(false)
      const [problem, setProblem] = React.useState('')
      React.useEffect(() => {
        if (!recording) return undefined
        const onKey = (event) => {
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') { setRecording(false); setProblem(''); return }
          if (event.repeat) return
          const parts = []
          if (event.ctrlKey) parts.push('Ctrl')
          if (event.altKey) parts.push('Alt')
          if (event.shiftKey) parts.push('Shift')
          if (event.metaKey) parts.push('Win')
          const code = event.code || ''
          let key = ''
          if (/^Key[A-Z]$/.test(code)) key = code.slice(3)
          else if (/^Digit[0-9]$/.test(code)) key = code.slice(5)
          else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code
          if (key === '') return
          if (parts.length === 0) { setProblem(text('settings.needsModifier')); return }
          parts.push(key)
          setProblem('')
          setRecording(false)
          props.onChange(parts.join('+'))
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [recording, props.onChange])
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        h('code', { className: 'dsa-control', style: { minWidth: '112px', textAlign: 'center', fontFamily: 'ui-monospace, Consolas, monospace' } },
          recording ? text('settings.recording') : (props.value || '—')),
        h('button', { type: 'button', className: 'dsa-btn2', onClick: () => { setProblem(''); setRecording((was) => !was) } },
          recording ? 'Esc' : text('settings.record')),
        h('button', { type: 'button', className: 'dsa-btn2', disabled: recording, onClick: () => props.onChange('') },
          text('settings.clear')),
        problem === '' ? null : h('span', { className: 'dsa-status', 'data-tone': 'error' }, problem)
      )
    }

    function shortcutLabel(id, fallback) {
      try {
        const catalog = ctxRef === null ? null : ctxRef.get('shortcuts')
        const entries = catalog && catalog.catalog ? catalog.catalog.getSnapshot() : null
        const row = Array.isArray(entries) ? entries.find((entry) => entry.id === id) : undefined
        const label = row ? formatKeys(row.keys) : ''
        return label === '' ? fallback : label
      } catch {
        return fallback
      }
    }

    function SettingsCard(props) {
      const snapshot = React.useSyncExternalStore(store.subscribe, store.get, store.get)
      const t = typeof props.t === 'function' ? props.t : tGlobal
      const config = snapshot.config
      const listener = snapshot.listener
      const [busy, setBusy] = React.useState(false)
      const [detailsOpen, setDetailsOpen] = React.useState(false)
      const [catalogRows, setCatalogRows] = React.useState([])
      React.useEffect(() => { void readConfig() }, [])
      React.useEffect(() => {
        const service = shortcutsService()
        if (service === undefined || service === null) return undefined
        const read = () => {
          const rows = []
          try {
            const entries = service.catalog.getSnapshot()
            for (const row of Array.isArray(entries) ? entries : []) {
              rows.push({ id: row.id, label: row.label, keys: row.keys, binding: row.binding, conflicts: row.conflicts, issue: row.issue })
            }
          } catch {
            /* catalog not ready yet */
          }
          try {
            const fixed = service.fixedCatalog?.getSnapshot?.()
            for (const row of Array.isArray(fixed) ? fixed : []) {
              rows.push({ id: row.id, label: row.label, keys: row.keys, bindings: row.bindings, fixed: true })
            }
          } catch {
            /* fixed catalog is optional */
          }
          setCatalogRows(rows)
        }
        read()
        const disposers = []
        try { disposers.push(service.catalog.subscribe(read)) } catch { /* ignore */ }
        try { if (typeof service.fixedCatalog?.subscribe === 'function') disposers.push(service.fixedCatalog.subscribe(read)) } catch { /* ignore */ }
        return () => {
          for (const dispose of disposers) {
            try { dispose() } catch { /* ignore */ }
          }
        }
      }, [])
      if (props.view === 'summary') return null

      const captureKeys = shortcutLabel('shot.capture', 'Ctrl+Shift+S')
      const insertKeys = shortcutLabel('shot.insert', 'Ctrl+Shift+V')
      const globalHotkey = config === null ? '' : String(config.globalHotkey || '')
      const globalEnabled = config === null ? false : config.globalHotkeyEnabled !== false

      let listenerStatus = text('settings.listenerStopped')
      let listenerTone = 'error'
      if (listener !== null && listener !== undefined) {
        if (listener.running === true && listener.registered === true) {
          listenerStatus = text('settings.listenerReady', { key: globalHotkey })
          listenerTone = 'ok'
        } else if (listener.error === 'hotkey-taken' || listener.statusError === 'hotkey-taken' || String(listener.statusError || '').startsWith('hotkey-taken')) {
          listenerStatus = text('settings.listenerTaken', { key: globalHotkey })
          listenerTone = 'error'
        } else if (listener.error === 'unsupported-platform') {
          listenerStatus = text('settings.listenerUnsupported')
          listenerTone = 'error'
        } else if (listener.error === 'bad-hotkey') {
          listenerStatus = text('settings.listenerTaken', { key: globalHotkey })
          listenerTone = 'error'
        }
      }

      const change = (patch) => {
        setBusy(true)
        void saveConfig(patch).then(() => setBusy(false))
      }

      // ── 键位冲突检查 ────────────────────────────────────────────────────
      const occupied = []
      for (const row of catalogRows) {
        const bindings = row.fixed
          ? (Array.isArray(row.bindings) ? row.bindings : [])
          : (row.binding ? [row.binding] : [])
        const keys = formatKeys(row.keys || [])
        for (const binding of bindings) {
          occupied.push({ id: row.id, label: row.label, keys, bindingId: bindingIdOf(binding), fixed: row.fixed === true })
        }
      }
      const ownIds = new Set(['shot.capture', 'shot.insert'])
      const others = occupied.filter((row) => !ownIds.has(row.id))
      const rowOf = (id) => catalogRows.find((row) => row.id === id)

      const globalBinding = chordBinding(globalHotkey)
      const globalBindingId = bindingIdOf(globalBinding)
      const conflicts = []
      if (globalEnabled && globalBindingId !== '') {
        for (const row of others) {
          if (row.bindingId === globalBindingId) conflicts.push({ keys: row.keys, owner: row.label, system: false })
        }
        for (const entry of SYSTEM_RESERVED) {
          if (bindingIdOf(chordBinding(entry.chord)) === globalBindingId) {
            conflicts.push({ keys: entry.chord, owner: text(entry.labelKey), system: true })
          }
        }
      }

      const statusOf = (id) => {
        const row = rowOf(id)
        if (row === undefined) return { tone: 'error', label: text('settings.statusMissing') }
        if (row.issue) return { tone: 'error', label: text('settings.statusIssue') }
        if (Array.isArray(row.conflicts) && row.conflicts.length > 0) {
          const names = row.conflicts.map((other) => {
            const found = rowOf(other)
            return found === undefined ? other : found.label
          }).join(' / ')
          return { tone: 'error', label: text('settings.statusConflict', { name: names }) }
        }
        return { tone: 'ok', label: text('settings.statusOk') }
      }
      const captureStatus = statusOf('shot.capture')
      const insertStatus = statusOf('shot.insert')
      let globalStatus = { tone: 'error', label: text('settings.statusOff') }
      if (globalEnabled) {
        const running = listener !== null && listener !== undefined && listener.running === true && listener.registered === true
        globalStatus = running
          ? { tone: 'ok', label: text('settings.statusOk') }
          : { tone: 'error', label: text('settings.statusTaken') }
      }
      const statusRow = (label, keys, status) => h('div', { className: 'dsa-keys-row', key: 'status-' + label },
        h('span', null, label),
        h('code', { className: 'dsa-control' }, keys),
        h('span', { className: 'dsa-status', 'data-tone': status.tone }, status.label)
      )

      return h('div', { className: 'dsa-card' },
        h('div', { className: 'dsa-row' },
          h('strong', { style: { fontSize: '14px' } }, t('settings.title')),
          h('span', { className: 'dsa-hint' }, t('settings.subtitle'))
        ),

        h('div', { className: 'dsa-row' },
          h('span', { className: 'dsa-label' }, t('settings.keysTitle')),
          h('div', { className: 'dsa-keys' },
            h('div', { className: 'dsa-keys-row' },
              h('span', null, t('settings.keysGlobal')),
              h('code', { className: 'dsa-control' }, globalEnabled ? (globalHotkey === '' ? '—' : globalHotkey) : t('settings.keysOff')),
              h('span', { className: 'dsa-hint' }, t('settings.keysScopeGlobal'))
            ),
            h('div', { className: 'dsa-keys-row' },
              h('span', null, t('settings.keysCapture')),
              h('code', { className: 'dsa-control' }, captureKeys),
              h('span', { className: 'dsa-hint' }, t('settings.keysScopeInApp'))
            ),
            h('div', { className: 'dsa-keys-row' },
              h('span', null, t('settings.keysInsert')),
              h('code', { className: 'dsa-control' }, insertKeys),
              h('span', { className: 'dsa-hint' }, t('settings.keysScopeInApp'))
            )
          )
        ),

        h('div', { className: 'dsa-row' },
          h('div', { className: 'dsa-row dsa-row-inline' },
            h('span', { className: 'dsa-label' }, t('settings.notice')),
            h('button', {
              type: 'button',
              className: 'dsa-btn2',
              onClick: () => setDetailsOpen((was) => !was)
            }, detailsOpen ? t('settings.collapse') : t('settings.expand'))
          ),
          h('span', { className: 'dsa-hint' }, t('settings.noticeGlobalOnly')),
          h('span', { className: 'dsa-hint' }, t('settings.noticeShadow')),
          h('span', { className: 'dsa-hint' }, t('settings.noticeGlobalTaken')),
          detailsOpen
            ? h('div', { className: 'dsa-keys', style: { marginTop: '4px' } },
              statusRow(t('settings.keysGlobal'), globalEnabled ? (globalHotkey === '' ? '—' : globalHotkey) : t('settings.keysOff'), globalStatus),
              statusRow(t('settings.keysCapture'), captureKeys, captureStatus),
              statusRow(t('settings.keysInsert'), insertKeys, insertStatus),

              h('div', { className: 'dsa-hint', style: { marginTop: '8px', fontWeight: 600 } }, t('settings.conflictsTitle', { count: conflicts.length })),
              conflicts.length === 0
                ? h('div', { className: 'dsa-hint' }, t('settings.conflictsNone'))
                : conflicts.map((conflict, index) => h('div', { className: 'dsa-hint', key: 'conflict-' + index },
                  t(conflict.system ? 'settings.conflictSystem' : 'settings.conflictDsh', { keys: conflict.keys, owner: conflict.owner }))),

              h('div', { className: 'dsa-hint', style: { marginTop: '8px', fontWeight: 600 } }, t('settings.systemTitle')),
              SYSTEM_RESERVED.map((entry, index) => {
                const hit = globalEnabled && bindingIdOf(chordBinding(entry.chord)) === globalBindingId
                return h('div', { className: 'dsa-hint', key: 'system-' + index },
                  entry.chord + ' — ' + text(entry.labelKey) + (hit ? '（' + t('settings.systemHit') + '）' : ''))
              }),

              h('div', { className: 'dsa-hint', style: { marginTop: '8px', fontWeight: 600 } }, t('settings.occupiedTitle', { count: others.length })),
              others.length === 0
                ? h('div', { className: 'dsa-hint' }, t('settings.conflictsNone'))
                : others.slice(0, 30).map((row, index) => h('div', { className: 'dsa-hint', key: 'occupied-' + index },
                  (row.keys === '' ? '—' : row.keys) + ' — ' + row.label))
            )
            : null
        ),

        h('div', { className: 'dsa-row dsa-row-inline' },
          h('div', { className: 'dsa-row' },
            h('span', { className: 'dsa-label' }, t('settings.enabled')),
            h('span', { className: 'dsa-hint' }, t('settings.enabledHint'))
          ),
          h(Switch, {
            checked: config === null ? true : config.enabled !== false,
            disabled: config === null || busy,
            onChange: (next) => change({ enabled: next })
          })
        ),

        h('div', { className: 'dsa-row' },
          h('span', { className: 'dsa-label' }, t('settings.mode')),
          h('select', {
            className: 'dsa-control',
            value: config === null ? 'region' : (config.mode === 'fullscreen' ? 'fullscreen' : 'region'),
            disabled: config === null || busy,
            onChange: (event) => change({ mode: event.target.value })
          },
            h('option', { value: 'region' }, t('settings.modeRegion')),
            h('option', { value: 'fullscreen' }, t('settings.modeFullscreen'))
          ),
          h('span', { className: 'dsa-hint' }, t('settings.modeHint'))
        ),

        h('div', { className: 'dsa-row dsa-row-inline' },
          h('div', { className: 'dsa-row' },
            h('span', { className: 'dsa-label' }, t('settings.hideApp')),
            h('span', { className: 'dsa-hint' }, t('settings.hideAppHint'))
          ),
          h(Switch, {
            checked: config === null ? true : config.hideApp !== false,
            disabled: config === null || busy,
            onChange: (next) => change({ hideApp: next })
          })
        ),

        h('div', { className: 'dsa-row dsa-row-inline' },
          h('div', { className: 'dsa-row' },
            h('span', { className: 'dsa-label' }, t('settings.twoStep')),
            h('span', { className: 'dsa-hint' }, t('settings.twoStepHint'))
          ),
          h(Switch, {
            checked: config === null ? false : config.twoStep === true,
            disabled: config === null || busy,
            onChange: (next) => change({ twoStep: next })
          })
        ),

        h('div', { className: 'dsa-row' },
          h('span', { className: 'dsa-label' }, t('settings.globalHotkey')),
          h('div', { className: 'dsa-row dsa-row-inline' },
            h(Switch, {
              checked: globalEnabled,
              disabled: config === null || busy,
              onChange: (next) => change({ globalHotkeyEnabled: next })
            }),
            h('span', { className: 'dsa-hint' }, t('settings.globalHotkeyHint'))
          ),
          globalEnabled
            ? h(HotkeyRecorder, {
              value: globalHotkey,
              onChange: (value) => {
                if (value === '') change({ globalHotkeyEnabled: false })
                else change({ globalHotkey: value })
              }
            })
            : h('span', { className: 'dsa-hint' }, t('settings.globalHotkeyOff')),
          h('span', { className: 'dsa-status', 'data-tone': listenerTone }, listenerStatus)
        ),

        h('div', { className: 'dsa-row' },
          h('span', { className: 'dsa-label' }, t('settings.inApp')),
          h('span', { className: 'dsa-hint' }, t('settings.inAppHint')),
          h('div', { className: 'dsa-hint' }, t('shortcut.capture') + '：' + captureKeys),
          h('div', { className: 'dsa-hint' }, t('shortcut.insert') + '：' + insertKeys)
        ),

        h('div', { className: 'dsa-row dsa-row-inline' },
          h('button', {
            type: 'button',
            className: 'dsa-btn2',
            disabled: busy || snapshot.busy === true,
            onClick: () => { void readConfig().then(() => capture()) }
          }, snapshot.busy === true ? t('settings.capturing') : t('settings.captureNow')),
          snapshot.pending === null ? null : h('span', { className: 'dsa-hint' }, t('toast.staged', { key: insertKeys }))
        )
      )
    }

    // ── 插件入口 ────────────────────────────────────────────────────────────

    const inject = ['slots', 'locale', 'shortcuts']

    function apply(ctx) {
      ctxRef = ctx
      // Registering through an effect makes the dictionaries removable, so a
      // module reload can register the current ones instead of colliding with
      // the previous copy and silently keeping stale text.
      let localeState = 'registered'
      try {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-shot-attach: dictionaries')
        localeState = 'effect'
      } catch (error) {
        localeState = 'fallback'
        report({ locale: 'failed', message: String((error && error.message) || error) })
      }
      try {
        tGlobal = ctx.locale.bind(NS)
      } catch {
        /* keep the identity translator */
      }
      ensureStyle()
      void readConfig()
      startEventStream()

      const shortcuts = (() => {
        try { return ctx.get('shortcuts') } catch { return undefined }
      })()

      const reportState = { shortcuts: {}, slots: {}, errors: [] }

      const commands = [
        {
          key: 'shot.capture',
          build: () => ({
            id: 'shot.capture',
            label: () => text('shortcut.capture'),
            aliases: ['screenshot', 'capture screen', '截图', '截屏'],
            defaults: {
              'desktop:windows': { code: 'KeyS', modifiers: ['primary', 'shift'] },
              'desktop:macos': { code: 'KeyS', modifiers: ['primary', 'shift'] },
              'web:windows': { code: 'KeyS', modifiers: ['primary', 'shift'] },
              'web:macos': { code: 'KeyS', modifiers: ['primary', 'shift'] }
            },
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => ({ status: 'handled', run: () => { void capture() } })
          })
        },
        {
          key: 'shot.insert',
          build: () => ({
            id: 'shot.insert',
            label: () => text('shortcut.insert'),
            aliases: ['insert screenshot', 'attach capture', '插入截图', '截图附件'],
            defaults: {
              'desktop:windows': { code: 'KeyV', modifiers: ['primary', 'shift'] },
              'desktop:macos': { code: 'KeyV', modifiers: ['primary', 'shift'] },
              'web:windows': { code: 'KeyV', modifiers: ['primary', 'shift'] },
              'web:macos': { code: 'KeyV', modifiers: ['primary', 'shift'] }
            },
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => ({ status: 'handled', run: () => { void insertPending() } })
          })
        }
      ]

      for (const command of commands) {
        if (shortcuts === undefined || typeof shortcuts.register !== 'function') {
          reportState.shortcuts[command.key] = 'no-service'
          continue
        }
        try {
          ctx.effect(() => shortcuts.register(command.build()), 'dsh-shot-attach: ' + command.key)
          reportState.shortcuts[command.key] = 'registered'
        } catch (error) {
          reportState.shortcuts[command.key] = 'failed'
          reportState.errors.push(command.key + ': ' + String((error && error.message) || error))
        }
      }

      try {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: PACKAGE_NAME,
          order: 20,
          locale: NS,
          inject: () => ({ t: tGlobal })
        }, ShotButton))
        reportState.slots.dock = 'registered'
      } catch (error) {
        reportState.slots.dock = 'failed'
        reportState.errors.push('dock: ' + String((error && error.message) || error))
      }

      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: PACKAGE_NAME + '-toast',
          order: 100,
          locale: NS,
          inject: () => ({ t: tGlobal })
        }, ToastHost))
        reportState.slots.overlay = 'registered'
      } catch (error) {
        reportState.slots.overlay = 'failed'
        reportState.errors.push('overlay: ' + String((error && error.message) || error))
      }

      try {
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_NAME,
          locale: NS,
          inject: () => ({ t: tGlobal })
        }, SettingsCard))
        reportState.slots.settings = 'registered'
      } catch (error) {
        reportState.slots.settings = 'failed'
        reportState.errors.push('settings: ' + String((error && error.message) || error))
      }

      report({ kind: 'apply', version: '0.1.0', build: 'b7', locale: localeState, ...reportState })

      // Confirm the effective chords after the registry republishes its catalog.
      window.setTimeout(() => {
        try {
          const entries = shortcuts !== undefined && shortcuts.catalog ? shortcuts.catalog.getSnapshot() : []
          const keysOf = (id) => {
            const row = Array.isArray(entries) ? entries.find((entry) => entry.id === id) : undefined
            return row ? formatKeys(row.keys) : ''
          }
          report({ kind: 'catalog', capture: keysOf('shot.capture'), insert: keysOf('shot.insert') })
        } catch {
          /* 诊断失败不影响功能 */
        }
      }, 900)

      ctx.effect(() => () => {
        try { if (eventSource !== null) eventSource.close() } catch { /* 已关 */ }
        eventSource = null
      }, 'dsh-shot-attach: events')
    }

    return { inject, apply }
  }
})
