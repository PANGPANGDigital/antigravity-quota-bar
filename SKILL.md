---
name: antigravity-quota-bar
description: Deploy, configure, verify, update, rollback, or uninstall antigravity-quota-bar — a lightweight standalone sidebar 5h/7d model quota widget for Google Antigravity (macOS, Linux, Windows) with 6x6 Ink styles, hover style-switcher popover, and dual-source (usage-monitor snapshot + native cloudCodeService) sync.
---

# Agent Operations Guide: antigravity-quota-bar

Follow this guide whenever a user provides `https://github.com/PANGPANGDigital/antigravity-quota-bar` and asks you to install, verify, configure, update, rollback, or uninstall **`antigravity-quota-bar`**.

> **Requirements**:
> - **Node.js `>= 22.13.0`**
> - **Google Antigravity** (macOS, Linux, or Windows)
> - No `npm install` needed (zero external npm dependencies).
> - Completely isolated from `antigravity-usage-monitor` and `antigravity-codex-theme` (does not modify Antigravity's `app.asar` or overwrite other plugins' configs).

---

## 1. Key Paths & Service Identifiers

| Item | Path / Identifier |
| :--- | :--- |
| Deployed runtime directory | `~/.gemini/antigravity/quota-bar` |
| Daemon wrapper entry | `~/.gemini/antigravity/quota-bar/antigravity-quota-daemon.mjs` |
| macOS LaunchAgent | `com.antigravity.quota-bar` (`~/Library/LaunchAgents/com.antigravity.quota-bar.plist`) |
| macOS daemon logs | `/tmp/antigravity-quota-daemon.log`, `/tmp/antigravity-quota-daemon.err` |
| Linux systemd user unit | `antigravity-quota-bar.service` (`~/.config/systemd/user/antigravity-quota-bar.service`) |
| Windows autostart | Scheduled Task `AntigravityQuotaBarDaemon` / `AntigravityQuotaBarDaemon.vbs` |
| User hot-reload config | `~/.gemini/antigravity/quota-bar/user/config.json` |
| `usage-monitor` snapshot (optional) | `~/.gemini/antigravity/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json` |

---

## 2. Installation Workflow (Recommended for AI Agents)

### Step 1: Clone into a temporary directory (skip `tests/` via sparse checkout)

```bash
WORK_DIR="$(mktemp -d)"
git clone --depth=1 --filter=blob:none --sparse https://github.com/PANGPANGDigital/antigravity-quota-bar.git "$WORK_DIR/antigravity-quota-bar"
cd "$WORK_DIR/antigravity-quota-bar"
git sparse-checkout set core user
```

*(If sparse checkout is unavailable, a normal `git clone --depth=1 https://github.com/PANGPANGDigital/antigravity-quota-bar.git` works identically.)*

### Step 2: Run Installer & Doctor

```bash
node install.mjs install
node --disable-warning=ExperimentalWarning ~/.gemini/antigravity/quota-bar/install.mjs doctor
```

Then remove the temporary clone directory (`rm -rf "$WORK_DIR"`). The active runtime lives permanently in `~/.gemini/antigravity/quota-bar`.

Optional install flags:
- `--channel auto|stable|insiders`: restrict target Antigravity channel
- `--sync-user`: overwrite existing `user/config.json` with repository defaults
- `--target-dir <dir>`: install to a custom directory instead of `~/.gemini/antigravity/quota-bar`

### Step 3: Handle `cdpStatus` & Verify Live Injection

Inspect the JSON output of `doctor`:
- **Success criteria**:
  - `ok === true`
  - `coreIntegrity.clean === true`
  - `liveWindow.reachable === true`
  - `liveWindow.state.hasStyle === true` (`#agq-quota-style`)
  - `liveWindow.state.quotaMounted === true` (`#agq-quota` mounted above `[data-testid="settings-button"]`)
- **If `cdpStatus === "missing_opt_in_flag"`** (Antigravity 2.33.0+ was started without `--remote-debugging-port=0`):
  - **Case A — You are running INSIDE Antigravity**: **NEVER run `relaunch --force`** during an active turn (it would terminate your own host window; running without `--force` is also safely blocked by the 15s `.db-wal` active-conversation guard). Inform the user that installation succeeded and ask them to either:
    1. Quit and reopen Antigravity once after your reply completes (the background daemon's cold-start relay attaches `--remote-debugging-port=0` automatically), OR
    2. Run `node ~/.gemini/antigravity/quota-bar/install.mjs relaunch` from an external terminal.
  - **Case B — You are running in an external terminal** (iTerm2, Terminal.app, Claude Code, Codex, etc. with no active Antigravity turn): Run:
    ```bash
    node ~/.gemini/antigravity/quota-bar/install.mjs relaunch
    ```

To run a single-shot injection + live check anytime:

```bash
node --disable-warning=ExperimentalWarning ~/.gemini/antigravity/quota-bar/install.mjs verify
```

---

## 3. Configuration (`user/config.json` & Floating Popover)

Users can switch styles visually inside Antigravity by hovering over the top-right corner of the sidebar quota block (gear icon) or right-clicking `#agq-quota` to open the floating popover (`#agq-quota-popover`). Changes persist immediately to `~/.gemini/antigravity/quota-bar/user/config.json`:

```json
{
  "enabled": true,
  "channel": "auto",
  "language": "zh",
  "quotaStyle": "segments",
  "quotaOtherStyle": "lines",
  "quotaSource": "hybrid",
  "usageMonitorSnapshotPath": ""
}
```

| Field | Values | Default | Notes |
| :--- | :--- | :--- | :--- |
| `enabled` | `true` \| `false` | `true` | Enable/disable sidebar quota widget |
| `language` | `"zh"` \| `"en"` | `"zh"` | UI & popover language |
| `quotaStyle` | `"segments"` \| `"bar"` \| `"rings"` \| `"gauge"` \| `"dots"` \| `"compact"` | `"segments"` | Active model pool visualization |
| `quotaOtherStyle` | `"lines"` \| `"text"` \| `"segments"` \| `"rings"` \| `"rows"` \| `"hidden"` | `"lines"` | Idle model pools visualization |
| `quotaSource` | `"hybrid"` \| `"usage-monitor"` \| `"native"` | `"hybrid"` | `hybrid` reads `usage-monitor` snapshot for instant startup/sync and uses Antigravity's `cloudCodeService` for live refresh/fallback |
| `usageMonitorSnapshotPath` | path string | `""` | Override `cli-status-snapshot.json` path if needed |

---

## 4. Update, Rollback & Uninstall

```bash
# Check for updates on GitHub (compares core/manifest.json & latest release)
node --disable-warning=ExperimentalWarning ~/.gemini/antigravity/quota-bar/install.mjs update --check

# Apply SHA-256 verified update (backs up core.prev/ and preserves user/config.json)
node ~/.gemini/antigravity/quota-bar/install.mjs update

# Rollback to previous core.prev/ backup
node ~/.gemini/antigravity/quota-bar/install.mjs rollback

# Stop service, remove autostart registration, and remove DOM elements
node ~/.gemini/antigravity/quota-bar/install.mjs uninstall
```

---

## 5. Maintainer Verification Checklist

After modifying any file in `core/`, regenerate the SHA-256 manifest and run syntax + unit tests before pushing:

```bash
node install.mjs build-manifest
npm run check
npm test
```
