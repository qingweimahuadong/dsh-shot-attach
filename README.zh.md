# dsh-shot-attach 截图进对话

> **v0.1.4 · DSH 0.4.0-rc.1 适配（2026-12-28）：** 声明范围改为 `engines.dsh: ^0.4.0-rc.1`；Host 冒烟套件 **7/7** 通过（路由、实际 PNG 截图、诊断、boot 日志）。DSH 0.4 仍提供本插件使用的输入框坞、浮层、快捷键、附件及插件配置页接口；当前 profile 中该行继续保持用户原本的停用选择。

按热键框选屏幕，截图**作为附件直接进 DSH 输入框**。选中的模型原生看图——不需要 OCR，也不需要额外的视觉插件。

- **全局热键**（默认 `Ctrl+Alt+S`）：在任何程序前面都能截。组合键在插件自己的设置卡片里按键录入。
- **应用内快捷键**（默认 `Ctrl+Shift+S` / `Ctrl+Shift+V`）：通过 DSH 的快捷键服务注册，会出现在 **设置 → 快捷键** 里，和原生命令一样可改键。
- **原生框选遮罩**：整屏冻结压暗，按物理像素 1:1 拖动框选；双击选整屏，`Esc` 或右键取消。
- **默认一段式**：截完立即插入输入框。打开**两段式**后只进暂存区，稍后按插入键才进对话——适合把一张图搬到另一个对话。
- **截图时收起 DSH**（可选），避免把 DSH 自己截进去。

## 环境要求

- Windows 10/11（遮罩与全局热键都是 Win32 API，其他平台会明确报错）。
- Windows PowerShell 5.1（系统自带；默认不用 PowerShell 7，可用 `DSH_POWERSHELL` 覆盖）。
- DSH `0.2.2-rc.1` ～ `0.3.x`（`engines.dsh: >=0.2.2-rc.1 <0.4.0-0`）；已在 `0.3.0-rc.4` 验证。
- 能看图的模型。自带的 `deepseek-flash` 声明了 `inputModalities: ["text", "image"]`；纯文本模型仍会收到附件，但看不到画面。

DSH 0.3.0-rc.4 只调整了省略 `description` 时的 Bash 执行与显示。本插件使用的是输入框槽位、快捷键服务和附件接口，不依赖 Bash 参数结构，因此无需改动截图或插入逻辑。

## 安装

从插件市场或 GitHub：

```sh
dsh plugin --profile desktop add github:qingweimahuadong/dsh-shot-attach
```

本地开发用 link 依赖，并把它列进 profile `package.json` 的 `dsh.profile.bundles`：

```json
"dsh-shot-attach": "link:D:/path/to/dsh-shot-attach"
```

重启 DSH 桌面端，或在插件页把这个 bundle 关掉再打开。

## 使用

1. 在任意位置按 `Ctrl+Alt+S`，或点输入框下方的相机按钮。
2. 屏幕冻结压暗，拖出要截的区域。
3. 截图出现在当前对话的输入框附件栏里，输入问题后回车发送。

打开**两段式**时，第 3 步只暂存，toast 会显示插入快捷键；切到目标对话再按它即可。

## 设置

**插件 → 截图进对话 → 配置**：

| 项 | 含义 |
|---|---|
| 启用截图 | 热键与按钮的总开关 |
| 截图范围 | 拖动框选（默认）/ 整个屏幕 |
| 截图时收起 DSH 窗口 | 先最小化 DSH，截完自动恢复 |
| 两段式 | 只暂存，不立即插入 |
| 全局截图热键 | 开关 + 按键录入；运行时该组合键被系统占用 |
| 应用内快捷键 | 只读展示，去 设置 → 快捷键 改键 |

配置存在 `<profile>/data/dsh-shot-attach/config.json`；诊断看 `GET /shot/diag`（DSH 页面同源）或同目录的 `boot.log`。

### 须知：全局键和应用内键是两套东西

- **全局截图热键只能在本插件的配置里改**（录入框 + 开关）。它是系统级 `RegisterHotKey` 注册，不进入 DSH 的快捷键体系。
- **应用内截图 / 应用内插入只能在 DSH 的 设置 → 快捷键 里改**。它们走 `ctx.shortcuts`，和原生命令一起出现在快捷键列表里。
- 两边互不同步：在插件里改了全局键，不会动到应用内键；在 DSH 设置里改了应用内键，也不会动到全局键。

### 须知：按键副作用与冲突检查

- **应用内快捷键优先于输入框原生的同键行为**。例如把「插入最近的截图」设为 `Ctrl+Shift+V`，输入框里原本的「纯文本粘贴」就会失效（这是 DSH 快捷键层的既定优先级，不是本插件的特例）。不想占用就换一个组合。
- **全局键被其他程序占用时注册会失败**。卡片会显示「已被占用」，换一个组合即可，应用内快捷键不受影响。
- 配置卡片里的 **「须知与冲突检查」** 可以展开，会列出：
  - 本插件三条键位各自的状态（正常 / 已被占用 / 与某个 DSH 命令冲突 / 键位不合法）；
  - 与当前全局键冲突的 **DSH 现有快捷键** 和 **系统保留组合**（`Win+Shift+S`、`Win+V`、`Alt+Tab`…）；
  - 「DSH 已占用的快捷键」完整清单，方便挑一个没被占用的组合。


## 实现

```
全局热键 ──RegisterHotKey──▶ runtime/hotkey.ps1（常驻）
                                  │ 追加 hotkey-events.jsonl
                                  ▼
                             宿主 index.js ──SSE──▶ client.js
应用内快捷键 ──ctx.shortcuts──▶ client.js ──POST /shot/capture──▶ runtime/capture.ps1
                                                          │ PNG + JSON
                                                          ▼
                             conversation.createDrafts() + shell.actions.addAttachments()
```

宿主截完就删除临时 PNG，插件自己不会上传任何东西：图片只有在你发送消息时才随对话发出去。

## 已知限制

- 仅 Windows；其他平台明确返回 `unsupported-platform`。
- 全局热键会独占组合键；被别的程序占用时设置卡片会提示，应用内快捷键仍然可用。
- 暂存区同时只保留一张，新截图会覆盖。
- 插入快捷键需要有已挂载的输入框（先打开一个对话）。
- `Ctrl+Shift+S` / `Ctrl+Shift+V` 是桌面端的应用内组合键；在浏览器（`dsh web`）里可能被浏览器占用。
- 插入键占用了 `Ctrl+Shift+V`，输入框里原本的“纯文本粘贴”会被它顶掉；不想要的话去 设置 → 快捷键 改成别的组合。

## 开发

```sh
# 宿主路由 + 一次真实整屏截图（需要桌面会话）
node scripts/smoke-host.mjs

# 原生框选遮罩，注入一次鼠标拖拽（会移动鼠标，约 4 秒）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\test-region.ps1
```

## 许可

MIT
