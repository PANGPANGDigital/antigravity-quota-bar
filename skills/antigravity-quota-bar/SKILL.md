---
name: antigravity-quota-bar
description: Install, configure, verify, update, rollback, or uninstall antigravity-quota-bar — a native Antigravity Plugin displaying 5h/7d model quota in the sidebar with 6x6 Ink styles, hover style-switcher popover, and dual-source (usage-monitor snapshot + native cloudCodeService) sync.
---

# Agent Operations Guide: antigravity-quota-bar

Follow this guide whenever a user provides `https://github.com/PANGPANGDigital/antigravity-quota-bar` and asks you to install, verify, configure, update, rollback, or uninstall **`antigravity-quota-bar`**.

> **Requirements**:
> - **Node.js `>= 22.13.0`**
> - **Google Antigravity** (macOS, Linux, or Windows)
> - Zero external npm dependencies (no `npm install` needed).
> - Ships as a **standard Antigravity Plugin** (`plugin.json` + `mcp_config.json` + `skills/` + `assets/logo.svg`): visible inside Antigravity **Plugins / Customizations** UI, managed directly by Antigravity with zero context token overhead (`tools: []`), and completely isolated from `usage-monitor` and `codex-theme`.

---

## 1. Key Paths & Plugin Identifiers

| Item | Path / Identifier |
| :--- | :--- |
| Plugin install directory | `~/.gemini/config/plugins/antigravity-quota-bar` |
| Plugin manifest & MCP host | `plugin.json`, `mcp_config.json` (`quota_bar_host` → `core/mcp-entry.mjs`) |
| Runtime user config | `~/.gemini/antigravity/plugin_data/antigravity-quota-bar/config.json` |
| Bundled skill | `~/.gemini/config/plugins/antigravity-quota-bar/skills/antigravity-quota-bar/SKILL.md` |
| `usage-monitor` snapshot (optional) | `~/.gemini/antigravity/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json` |

---

## 2. Installation Workflow (Recommended for AI Agents)

### Option A: Direct Clone into Plugins Directory (Simplest)

```bash
git clone --depth=1 https://github.com/PANGPANGDigital/antigravity-quota-bar.git ~/.gemini/config/plugins/antigravity-quota-bar
node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs install
node --disable-warning=ExperimentalWarning ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs doctor
```

*(Running `node install.mjs install` from a temporary clone works identically — it deploys into `~/.gemini/config/plugins/antigravity-quota-bar`, sets up `argv.json` CDP opt-in, seeds `plugin_data/.../config.json`, and runs a `--once` injection pass.)*

Optional install flags:
- `--channel auto|stable|insiders`: restrict target Antigravity channel
- `--sync-user`: reset `config.json` from repository defaults
- `--with-service`: also register a standalone OS background service (`LaunchAgent` / `systemd` / `schtasks`) instead of relying solely on Antigravity's built-in MCP plugin lifecycle

### Step 3: Verify Live Injection & Handle `cdpStatus`

Inspect the JSON output of `doctor`:
- **Success criteria**:
  - `ok === true`
  - `coreIntegrity.clean === true`
  - `liveWindow.reachable === true`
  - `liveWindow.state.hasStyle === true` (`#agq-quota-style`)
  - `liveWindow.state.quotaMounted === true` (`#agq-quota` mounted above `[data-testid="settings-button"]`)
- **If `cdpStatus === "missing_opt_in_flag"`** (Antigravity 2.33.0+ started without `--remote-debugging-port=0`):
  - **Case A — You are running INSIDE Antigravity**: **NEVER run `relaunch --force`** during an active turn (it would terminate your own host window; running without `--force` is also safely blocked by the 15s `.db-wal` active-conversation guard). Tell the user installation is complete and ask them to reopen Antigravity once after your reply finishes, or run `node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs relaunch` from an external terminal.
  - **Case B — You are running in an external terminal**: Run:
    ```bash
    node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs relaunch
    ```

To run a single-shot injection + live verification anytime:

```bash
node --disable-warning=ExperimentalWarning ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs verify
```

---

## 3. Configuration (`config.json` & Floating Popover)

Users can switch styles visually inside Antigravity by hovering over the top-right corner of the sidebar quota block (gear icon) or right-clicking `#agq-quota` to open `#agq-quota-popover`. Changes persist immediately to `~/.gemini/antigravity/plugin_data/antigravity-quota-bar/config.json`:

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
node --disable-warning=ExperimentalWarning ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs update --check

# Apply SHA-256 verified update (backs up core.prev/ and preserves plugin_data config)
node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs update

# Rollback to previous core.prev/ backup
node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs rollback

# Uninstall plugin cleanly (or disable/uninstall directly inside Antigravity Plugins UI)
node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs uninstall
```

---

## 5. Maintainer Verification Checklist

After modifying any file in `core/`, regenerate `core/manifest.json` and run syntax + unit tests before pushing:

```bash
npm run manifest
npm run check
npm test
```
