# dsh-shot-attach

> **v0.1.4 · DSH 0.4.0-rc.1 adaptation (2026-12-28):** declared range is now `engines.dsh: ^0.4.0-rc.1`; the Host smoke suite passes **7/7** (routes, real PNG capture, diagnostics, boot log). DSH 0.4 still provides the composer-dock, overlay, shortcut, attachment and plugin-config surfaces used here; the row stays disabled in the current profile by user choice.

Screenshot with a hotkey and put the image straight into the DSH composer as an attachment. The selected model reads the picture natively — no OCR step, no separate vision plugin.

- **Global hotkey** (default `Ctrl+Alt+S`): capture while any program is in front. The chord is recorded in the plugin's own settings card.
- **In-app shortcuts** (default `Ctrl+Shift+S` / `Ctrl+Shift+V`): registered through DSH's shortcut service, so they appear in **Settings → Keyboard shortcuts** and can be rebound like any built-in command.
- **Native region overlay**: the whole screen freezes and dims; drag a rectangle at 1:1 physical pixels, double-click for the whole screen, `Esc` or right-click to cancel.
- **One-step by default**: a capture is attached immediately. Turn on **two-step** to stash it instead and insert it later with the insert shortcut — handy for carrying a screenshot into another conversation.
- **Hides DSH while capturing** (optional), so the app does not end up in its own screenshot.

## Requirements

- Windows 10/11 (the capture overlay and the global hotkey use Win32 APIs; other platforms are refused explicitly).
- Windows PowerShell 5.1 (ships with Windows; PowerShell 7 is not required and not used by default — set `DSH_POWERSHELL` to override).
- DSH `0.2.2-rc.1` through `0.3.x` (`engines.dsh: >=0.2.2-rc.1 <0.4.0-0`); verified on `0.3.0-rc.4`.
- An image-capable model. The bundled `deepseek-flash` declares `inputModalities: ["text", "image"]`; text-only routes still receive the attachment but cannot see the picture.

DSH 0.3.0-rc.4 only changes Bash execution/presentation when `description` is omitted. This plugin uses the composer dock, shortcut service and attachment APIs rather than the Bash schema, so that change needs no capture or attach code changes.

## Install

From the plugin market or GitHub:

```sh
dsh plugin --profile desktop add github:qingweimahuadong/dsh-shot-attach
```

For local development, add it as a link dependency and list it under `dsh.profile.bundles` in the profile's `package.json`:

```json
"dsh-shot-attach": "link:D:/path/to/dsh-shot-attach"
```

Restart DSH Desktop (or toggle the bundle row off and on in the Plugins page).

## Use

1. Press `Ctrl+Alt+S` anywhere, or the camera button under the composer.
2. The screen freezes and dims. Drag the region you want.
3. The capture lands in the current conversation's composer as an attachment. Type your question and press Enter.

With **two-step** on, step 3 only stages the image and a toast shows the insert chord; press it in whichever conversation should receive the picture.

## Settings

**Plugins → 截图进对话 → Configuration**:

| Field | Meaning |
|---|---|
| Enable screenshots | Master switch for hotkeys and the button. |
| Capture area | Drag a region (default) or take the whole screen. |
| Hide the DSH window while capturing | Minimizes DSH first so it is not in its own screenshot; restored afterwards. |
| Two-step | Stash the capture instead of inserting it immediately. |
| Global hotkey | On/off plus a recorder. The chord is reserved system-wide while the plugin runs. |
| In-app shortcuts | Read-only display; rebind them in Settings → Keyboard shortcuts. |

The settings live in `<profile>/data/dsh-shot-attach/config.json`. Diagnostics: `GET /shot/diag` on the DSH web origin, or read `boot.log` in the same folder.

### Note: the global hotkey and the in-app shortcuts are separate systems

- The **global capture hotkey** can only be changed in this plugin's card (recorder + switch). It is a system-wide `RegisterHotKey` and never appears in DSH's shortcut registry.
- The **in-app capture and insert shortcuts** can only be changed in DSH **Settings → Keyboard shortcuts**. They are registered through `ctx.shortcuts` and listed with the built-in commands.
- Neither side syncs to the other.

### Note: side effects and the conflict check

- **In-app shortcuts take priority over the composer's native behavior for the same chord.** Binding insert to `Ctrl+Shift+V` disables plain-text paste there; that priority belongs to DSH's shortcut layer, not to this plugin. Rebind it if you need the native action.
- **A global chord owned by another program fails to register.** The card then shows “Taken”; pick another chord — the in-app shortcuts keep working.
- The card's **“Notes and conflict check”** section expands to show: each of this plugin's three chords with its status, the DSH commands and system-reserved chords (`Win+Shift+S`, `Win+V`, `Alt+Tab`, …) that collide with the global hotkey, and the full list of chords DSH already uses so you can pick a free one.


## How it works

```
global hotkey  ──RegisterHotKey──▶ runtime/hotkey.ps1 (resident)
                                        │ appends hotkey-events.jsonl
                                        ▼
                                     Host index.js ──SSE──▶ client.js
in-app shortcut ──ctx.shortcuts──▶ client.js ──POST /shot/capture──▶ runtime/capture.ps1
                                                              │ PNG + JSON
                                                              ▼
                                     conversation.createDrafts() + shell.actions.addAttachments()
```

The Host keeps no image on disk after a capture and never uploads anything by itself: the PNG only reaches the conversation when you send the message.

## Limitations

- Windows only. macOS and Linux receive an explicit `unsupported-platform` refusal.
- The global hotkey consumes its chord system-wide; if another program already owns it, the plugin reports it in the settings card and keeps the in-app shortcuts working.
- One staged capture at a time; a new capture replaces it.
- The insert shortcut needs a mounted composer (a conversation must be open).
- `Ctrl+Shift+S` and `Ctrl+Shift+V` are in-app chords on Desktop; in the browser (`dsh web`) the browser may reserve them.
- The insert chord takes `Ctrl+Shift+V`, so it shadows plain-text paste in the composer; rebind it in Settings → Keyboard shortcuts if you need that.

## Development

```sh
# host routes + a real fullscreen capture (needs a desktop session)
node scripts/smoke-host.mjs

# native region overlay with an injected drag (moves the mouse, ~4 s)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\test-region.ps1
```

## License

MIT
