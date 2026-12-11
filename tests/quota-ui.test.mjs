import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import {
  sanitizeConfigPatch,
  resolveConfigFilePath,
  convertUsageMonitorQuotaToGroups,
  readUsageMonitorQuotaSnapshot
} from '../core/daemon/paths.mjs';
import {
  handleMcpJsonRpcMessage,
  readPluginVersion
} from '../core/mcp-entry.mjs';
import { isDaemonCommandLine } from '../core/shared.mjs';
import {
  compareSemver,
  diffManifestFiles,
  checkForUpdates,
  applyPluginUpdate
} from '../core/daemon/updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const RUNTIME_DIR = path.join(ROOT_DIR, 'core', 'runtime');

const PROBE_SRC = fs.readFileSync(path.join(RUNTIME_DIR, '30-model-probe.js'), 'utf8');
const QUOTA_SRC = fs.readFileSync(path.join(RUNTIME_DIR, '55-quota-ui.js'), 'utf8');
const ASSEMBLED_CODE = ['00-head.js', '30-model-probe.js', '55-quota-ui.js', '90-tail.js']
  .map((f) => fs.readFileSync(path.join(RUNTIME_DIR, f), 'utf8'))
  .join('\n');

function loadQuotaHelpers() {
  const sandbox = { console, Date, Math, Number, String, Array, Object, Boolean };
  vm.createContext(sandbox);
  vm.runInContext(
    `${PROBE_SRC}\n${QUOTA_SRC}\nglobalThis.__exports = {
      normalizeQuotaStyle,
      normalizeQuotaOtherStyle,
      normalizeQuotaSource,
      normalizeQuotaLanguage,
      parseQuotaResetMs,
      parseQuotaSummary,
      parseUsageMonitorSnapshot,
      selectDualSourceQuota,
      matchActiveQuotaGroupIndex,
      classifyQuotaLevel,
      computeQuotaSegments,
      computeQuotaDotLevels,
      formatQuotaResetDetail,
      formatQuotaCountdownLabel,
      formatQuotaModelShort,
      hasExpiredQuotaBucket
    };`,
    sandbox
  );
  return sandbox.__exports;
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.nodeType = 1;
    this.tagName = String(tag || 'DIV').toUpperCase();
    this.id = attrs.id || '';
    this.className = attrs.className || '';
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this.style = {};
    this.innerHTML = '';
    this.textContent = attrs.textContent || '';
    this.innerText = attrs.textContent || '';
    this._listeners = new Map();
  }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
  }
  appendChild(ch) {
    if (ch.parentElement) ch.parentElement.removeChild(ch);
    ch.parentElement = this;
    ch.parentNode = this;
    this.children.push(ch);
    return ch;
  }
  insertBefore(ch, ref) {
    if (ch.parentElement) ch.parentElement.removeChild(ch);
    ch.parentElement = this;
    ch.parentNode = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx === -1) this.children.push(ch);
    else this.children.splice(idx, 0, ch);
    return ch;
  }
  removeChild(ch) {
    const idx = this.children.indexOf(ch);
    if (idx !== -1) this.children.splice(idx, 1);
    ch.parentElement = null;
    ch.parentNode = null;
    return ch;
  }
  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }
  setAttribute(k, v) {
    const val = String(v);
    this.attrs.set(k, val);
    if (k === 'id') this.id = val;
    if (k === 'class') this.className = val;
  }
  getAttribute(k) {
    if (k === 'id') return this.id || null;
    if (k === 'class') return this.className || null;
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    const list = this._listeners.get(ev.type) || [];
    for (const fn of [...list]) fn(ev);
  }
  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  getBoundingClientRect() {
    return { left: 10, right: 230, top: 400, bottom: 480 };
  }
  querySelectorAll() {
    return [];
  }
  querySelector() {
    return null;
  }
}

function walkTree(root, visitor) {
  for (const ch of root.children) {
    visitor(ch);
    walkTree(ch, visitor);
  }
}

function createDomHarness({ bootOverrides = {}, initialCloudGroups = null } = {}) {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const sidebar = new FakeElement('div', { class: 'flex flex-col' });
  const settingsBtn = new FakeElement('button', { 'data-testid': 'settings-button', textContent: 'Settings' });
  const modelTrigger = new FakeElement('button', {
    'data-testid': 'model-selector-trigger',
    'data-model-label': 'Gemini 4 Hydrogen (High)'
  });
  sidebar.appendChild(settingsBtn);
  body.appendChild(sidebar);
  body.appendChild(modelTrigger);

  const findById = (id) => {
    let found = null;
    for (const root of [head, body]) {
      walkTree(root, (n) => {
        if (!found && n.id === id) found = n;
      });
    }
    return found;
  };
  const findByAttr = (attr, val) => {
    let found = null;
    walkTree(body, (n) => {
      if (!found && n.getAttribute(attr) === val) found = n;
    });
    return found;
  };

  const docListeners = new Map();
  const document = {
    head,
    body,
    documentElement: new FakeElement('html'),
    hidden: false,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => findById(id),
    querySelector: (sel) => {
      if (sel === '[data-testid="settings-button"]') return findByAttr('data-testid', 'settings-button');
      if (sel === '[data-testid="model-selector-trigger"]') return findByAttr('data-testid', 'model-selector-trigger');
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const l = docListeners.get(t);
      if (l) {
        const i = l.indexOf(fn);
        if (i !== -1) l.splice(i, 1);
      }
    }
  };

  const savedConfigs = [];
  let requestedUmCount = 0;
  const timers = [];

  const cloudCodeService = {
    retrieveUserQuotaSummary: async () => ({
      response: {
        groups: initialCloudGroups || [
          {
            displayName: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Hydrogen, Gemini 4 Carbon',
            buckets: [
              { window: '5h', remaining: { case: 'remainingFraction', value: 0.9 }, resetTime: { seconds: String(Math.floor(Date.now() / 1000) + 3600) } },
              { window: 'weekly', remaining: { case: 'remainingFraction', value: 0.45 }, resetTime: { seconds: String(Math.floor(Date.now() / 1000) + 86400) } }
            ]
          }
        ]
      }
    })
  };
  body.__reactFiber$test = { memoizedProps: { value: { core: { cloudCodeService } } }, return: null };

  const windowObj = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: (el) => ({
      display: el.className.includes('flex') ? 'flex' : 'block',
      flexDirection: el.className.includes('flex-col') ? 'column' : 'row'
    }),
    __agqUpdateConfig: (raw) => savedConfigs.push(JSON.parse(raw)),
    __agqRequestUsageMonitorQuota: () => {
      requestedUmCount += 1;
    }
  };
  windowObj.top = windowObj;
  windowObj.window = windowObj;

  const boot = {
    version: '1.0.0-test',
    enabled: true,
    language: 'zh',
    quotaStyle: 'segments',
    quotaOtherStyle: 'lines',
    quotaSource: 'hybrid',
    initialUsageMonitorSnapshot: null,
    cssText: '/* test */',
    ...bootOverrides
  };

  const sandbox = {
    window: windowObj,
    document,
    __AGQ_BOOT_PAYLOAD__: boot,
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Set,
    Map,
    JSON,
    setTimeout: (fn) => {
      const id = timers.length + 1;
      timers.push(id);
      return id;
    },
    clearTimeout: () => {},
    setInterval: (fn) => {
      const id = timers.length + 1;
      timers.push(id);
      return id;
    },
    clearInterval: () => {}
  };
  vm.createContext(sandbox);
  vm.runInContext(ASSEMBLED_CODE, sandbox);

  return {
    window: windowObj,
    document,
    sidebar,
    settingsBtn,
    savedConfigs,
    getRequestedUmCount: () => requestedUmCount
  };
}

test('parseUsageMonitorSnapshot converts real usage-monitor cli-status-snapshot schema cleanly', () => {
  const h = loadQuotaHelpers();
  const sample = {
    updatedAtMs: 1796971591055,
    quotas: {
      meta: { fetchedAtMs: 1796971590762, hasOfficialData: true, isStale: false },
      pools: [
        {
          poolKey: 'Gemini',
          poolLabel: 'Gemini',
          has5h: true,
          hasWeekly: true,
          remainingFraction: 0.9498432,
          remainingPct: 95,
          resetTime: '2026-12-11T11:31:37Z',
          weeklyRemainingFraction: 0.1337349,
          weeklyRemainingPct: 13.4,
          weeklyResetTime: '2026-12-13T01:23:51Z',
          models: ['Gemini 4 Hydrogen (High)', 'Gemini 4 Carbon']
        },
        {
          poolKey: 'Claude & GPT',
          poolLabel: 'Claude & GPT',
          has5h: true,
          hasWeekly: true,
          remainingFraction: 0.8,
          resetTime: '2026-12-11T12:00:00Z',
          weeklyRemainingFraction: 0.6,
          weeklyResetTime: '2026-12-14T00:00:00Z',
          models: ['Claude Opus 5.5']
        }
      ]
    }
  };
  const parsed = h.parseUsageMonitorSnapshot(sample);
  assert.ok(parsed);
  assert.equal(parsed.source, 'usage-monitor');
  assert.equal(parsed.fetchedAtMs, 1796971590762);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].shortLabel, 'Gemini');
  assert.equal(parsed.groups[0].fiveHour.pct, 95);
  assert.equal(parsed.groups[0].weekly.pct, 13);
  assert.equal(parsed.groups[1].shortLabel, 'Claude·GPT');
  assert.equal(parsed.groups[1].fiveHour.pct, 80);
  assert.equal(h.matchActiveQuotaGroupIndex(parsed.groups, 'Gemini 4 Hydrogen (High)'), 0);
  assert.equal(h.matchActiveQuotaGroupIndex(parsed.groups, 'Claude Opus 5.5'), 1);
});

test('selectDualSourceQuota respects hybrid freshness, manual native override, and single-source modes', () => {
  const h = loadQuotaHelpers();
  const now = 1_796_971_600_000;
  const umFresh = {
    groups: [{ displayName: 'Gemini', shortLabel: 'Gemini', fiveHour: { pct: 95 } }],
    fetchedAtMs: now - 15_000,
    isStale: false,
    source: 'usage-monitor'
  };
  const natNewerManual = {
    groups: [{ displayName: 'Gemini', shortLabel: 'Gemini', fiveHour: { pct: 92 } }],
    fetchedAtMs: now - 1_000,
    manual: true,
    source: 'native'
  };
  const umStale = { ...umFresh, fetchedAtMs: now - 300_000, isStale: true };

  // Hybrid prefers fresh usage-monitor when native is not newer manual
  assert.equal(
    h.selectDualSourceQuota({ mode: 'hybrid', usageMonitor: umFresh, native: null, nowMs: now }).activeSource,
    'usage-monitor'
  );
  // Hybrid picks manual native refresh when newer than usage-monitor
  const pickedManual = h.selectDualSourceQuota({ mode: 'hybrid', usageMonitor: umFresh, native: natNewerManual, nowMs: now });
  assert.equal(pickedManual.activeSource, 'native');
  assert.equal(pickedManual.groups[0].fiveHour.pct, 92);

  // Hybrid falls back to native when usage-monitor is stale
  const pickedFallback = h.selectDualSourceQuota({
    mode: 'hybrid',
    usageMonitor: umStale,
    native: { ...natNewerManual, manual: false },
    nowMs: now
  });
  assert.equal(pickedFallback.activeSource, 'native');

  // Strict single-source modes
  assert.equal(
    h.selectDualSourceQuota({ mode: 'usage-monitor', usageMonitor: umFresh, native: natNewerManual, nowMs: now }).activeSource,
    'usage-monitor'
  );
  assert.equal(
    h.selectDualSourceQuota({ mode: 'native', usageMonitor: umFresh, native: natNewerManual, nowMs: now }).activeSource,
    'native'
  );
});

test('daemon paths convert and read usage-monitor cli-status-snapshot.json from disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agq-snap-'));
  const snapFile = path.join(tmpDir, 'cli-status-snapshot.json');
  fs.writeFileSync(
    snapFile,
    JSON.stringify({
      updatedAtMs: 1796971591055,
      quotas: {
        meta: { fetchedAtMs: 1796971590762, isStale: false },
        pools: [
          {
            poolKey: 'Gemini',
            poolLabel: 'Gemini',
            remainingFraction: 0.88,
            resetTime: '2026-12-11T12:00:00Z',
            weeklyRemainingFraction: 0.42,
            weeklyResetTime: '2026-12-13T01:23:51Z',
            models: ['Gemini 4 Hydrogen (High)']
          }
        ]
      }
    }),
    'utf8'
  );
  const res = readUsageMonitorQuotaSnapshot(snapFile);
  assert.equal(res.ok, true);
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].fiveHour.pct, 88);
  assert.equal(res.groups[0].weekly.pct, 42);
  assert.equal(convertUsageMonitorQuotaToGroups({}).length, 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('sanitizeConfigPatch validates quota styles, sources, and languages', () => {
  const cfg = sanitizeConfigPatch({
    quotaStyle: 'rings',
    quotaOtherStyle: 'hidden',
    quotaSource: 'usage-monitor',
    language: 'en'
  });
  assert.equal(cfg.quotaStyle, 'rings');
  assert.equal(cfg.quotaOtherStyle, 'hidden');
  assert.equal(cfg.quotaSource, 'usage-monitor');
  assert.equal(cfg.language, 'en');

  const fallback = sanitizeConfigPatch({
    quotaStyle: 'bogus',
    quotaOtherStyle: 'bogus',
    quotaSource: 'bogus',
    language: 'fr'
  });
  assert.equal(fallback.quotaStyle, 'segments');
  assert.equal(fallback.quotaOtherStyle, 'lines');
  assert.equal(fallback.quotaSource, 'hybrid');
  assert.equal(fallback.language, 'zh');
});

test('mounted sidebar quota block renders immediately from usage-monitor snapshot, switches styles via popover, and persists config', () => {
  const now = Date.now();
  const h = createDomHarness({
    bootOverrides: {
      initialUsageMonitorSnapshot: {
        ok: true,
        fetchedAtMs: now - 5000,
        isStale: false,
        groups: [
          {
            displayName: 'Gemini',
            shortLabel: 'Gemini',
            models: ['Gemini 4 Hydrogen (High)'],
            fiveHour: { window: '5h', remainingFraction: 0.95, pct: 95, resetMs: now + 3600000 },
            weekly: { window: 'weekly', remainingFraction: 0.13, pct: 13, resetMs: now + 86400000 }
          },
          {
            displayName: 'Claude & GPT',
            shortLabel: 'Claude·GPT',
            models: ['Claude Opus 5.5'],
            fiveHour: { window: '5h', remainingFraction: 0.72, pct: 72, resetMs: now + 3600000 },
            weekly: { window: 'weekly', remainingFraction: 0.5, pct: 50, resetMs: now + 86400000 }
          }
        ]
      }
    }
  });

  const mountEl = h.document.getElementById('agq-quota');
  assert.ok(mountEl, 'Sidebar quota element should mount immediately from usage-monitor snapshot');
  assert.equal(mountEl.nextElementSibling, h.settingsBtn, 'Should mount directly above settings button');
  assert.match(mountEl.innerHTML, /agq-gear-btn/, 'Should render hover gear button');
  assert.match(mountEl.innerHTML, /95/, 'Should show 5h pct');
  assert.match(mountEl.innerHTML, /13/, 'Should show 7d pct');
  assert.equal(h.window.__agq_quota_status().activeSource, 'usage-monitor');

  // Open popover via right-click (contextmenu)
  mountEl.dispatchEvent({
    type: 'contextmenu',
    preventDefault: () => {},
    stopPropagation: () => {}
  });
  const pop = h.document.getElementById('agq-quota-popover');
  assert.ok(pop, 'Floating popover should open on right-click');
  assert.match(pop.innerHTML, /模型额度样式/);
  assert.match(pop.innerHTML, /双源融合/);

  // Simulate clicking style="rings" inside popover
  const fakeStyleBtn = new FakeElement('button', { 'data-agq-style': 'rings' });
  fakeStyleBtn.closest = () => fakeStyleBtn;
  pop.dispatchEvent({
    type: 'click',
    target: fakeStyleBtn,
    stopPropagation: () => {}
  });
  assert.equal(mountEl.getAttribute('data-style'), 'rings');
  assert.equal(h.savedConfigs.at(-1).patch.quotaStyle, 'rings');
  assert.match(mountEl.innerHTML, /agq-ring-svg/);

  // Simulate clicking source="native" inside popover
  const fakeSourceBtn = new FakeElement('button', { 'data-agq-source': 'native' });
  fakeSourceBtn.closest = () => fakeSourceBtn;
  pop.dispatchEvent({
    type: 'click',
    target: fakeSourceBtn,
    stopPropagation: () => {}
  });
  assert.equal(h.savedConfigs.at(-1).patch.quotaSource, 'native');

  // Clicking quota block body triggers manual refresh
  mountEl.dispatchEvent({
    type: 'click',
    target: mountEl,
    preventDefault: () => {},
    stopPropagation: () => {}
  });
  assert.ok(h.window.__agq_quota_status().style === 'rings');
});

test('updater checks version/manifest diffs and applies SHA-256 verified updates while preserving user config', async () => {
  assert.equal(compareSemver('0.0.2', '0.0.1'), 1);
  assert.equal(compareSemver('0.0.1', '0.0.1'), 0);
  assert.equal(compareSemver('0.0.1', '0.0.2'), -1);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agq-upd-'));
  const coreDir = path.join(tmpDir, 'core');
  const userDir = path.join(tmpDir, 'user');
  fs.mkdirSync(coreDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, 'config.json'), JSON.stringify({ quotaStyle: 'gauge', language: 'zh' }), 'utf8');
  fs.writeFileSync(path.join(coreDir, 'daemon.mjs'), '// old daemon\n', 'utf8');
  fs.writeFileSync(
    path.join(coreDir, 'manifest.json'),
    JSON.stringify({ version: '0.0.1', files: { 'daemon.mjs': { sha256: 'oldhash', bytes: 14 } } }),
    'utf8'
  );

  const newDaemonBuf = Buffer.from('// new daemon v0.0.2\n', 'utf8');
  const newDaemonSha = crypto.createHash('sha256').update(newDaemonBuf).digest('hex');
  const remoteManifest = {
    version: '0.0.2',
    files: {
      'daemon.mjs': { sha256: newDaemonSha, bytes: newDaemonBuf.length }
    }
  };

  const checkRes = await checkForUpdates({
    targetDir: tmpDir,
    fetchJson: async (url) => {
      if (url.includes('core/manifest.json')) return remoteManifest;
      throw new Error('no release');
    }
  });
  assert.equal(checkRes.ok, true);
  assert.equal(checkRes.status, 'update_available');
  assert.equal(checkRes.currentVersion, '0.0.1');
  assert.equal(checkRes.latestVersion, '0.0.2');
  assert.equal(checkRes.updateAvailable, true);
  assert.equal(diffManifestFiles({ files: {} }, remoteManifest).added.length, 1);

  const applyRes = await applyPluginUpdate({
    targetDir: tmpDir,
    ref: 'main',
    scheduleRestart: false,
    fetchJson: async () => remoteManifest,
    fetchBuffer: async (url) => {
      if (url.endsWith('/core/daemon.mjs')) return newDaemonBuf;
      if (url.endsWith('/package.json')) return Buffer.from('{"name":"antigravity-quota-bar","version":"0.0.2"}', 'utf8');
      throw new Error('optional file missing');
    }
  });
  assert.equal(applyRes.ok, true);
  assert.equal(applyRes.applied, true);
  assert.equal(applyRes.version, '0.0.2');
  assert.equal(fs.readFileSync(path.join(coreDir, 'daemon.mjs'), 'utf8'), '// new daemon v0.0.2\n');
  assert.ok(fs.existsSync(path.join(tmpDir, 'core.prev', 'daemon.mjs')), 'Backup core.prev must exist');
  const preservedCfg = JSON.parse(fs.readFileSync(path.join(userDir, 'config.json'), 'utf8'));
  assert.equal(preservedCfg.quotaStyle, 'gauge', 'user/config.json must stay untouched during update');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('MCP supervisor handles zero-tool JSON-RPC handshake and resolves plugin_data config path', () => {
  const initRes = handleMcpJsonRpcMessage(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    readPluginVersion()
  );
  assert.equal(initRes.result.protocolVersion, '2025-03-26');
  assert.equal(initRes.result.serverInfo.name, 'quota-bar-host');
  assert.equal(initRes.result.serverInfo.version, '0.0.2');

  const toolsRes = handleMcpJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(toolsRes.result.tools, []);

  assert.equal(handleMcpJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);

  const pluginCfgPath = resolveConfigFilePath({
    rootDir: '/Users/demo/.gemini/config/plugins/antigravity-quota-bar',
    env: {},
    homeDir: '/Users/demo'
  });
  assert.equal(
    pluginCfgPath,
    path.join('/Users/demo', '.gemini', 'antigravity', 'plugin_data', 'antigravity-quota-bar', 'config.json')
  );

  // Regression: daemon PID sweep must NEVER classify parent mcp-entry.mjs as a daemon
  assert.equal(
    isDaemonCommandLine('node /Users/demo/.gemini/config/plugins/antigravity-quota-bar/core/mcp-entry.mjs', {
      extraPatterns: ['antigravity-quota-daemon.mjs']
    }),
    false
  );
  assert.equal(
    isDaemonCommandLine('node --max-semi-space-size=4 /Users/demo/.gemini/config/plugins/antigravity-quota-bar/core/daemon.mjs'),
    true
  );
});
