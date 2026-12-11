/**
 * core/daemon/paths.mjs — Config, Usage-Monitor Snapshot Reader & Runtime Bundle Assembler
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ALLOWED_ORIGINS, stripUtf8Bom } from '../shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CORE_DIR = path.resolve(__dirname, '..');
export const ROOT_DIR = path.resolve(CORE_DIR, '..');
export const RUNTIME_DIR = path.join(CORE_DIR, 'runtime');
export const STYLES_DIR = path.join(CORE_DIR, 'styles');
export const USER_DIR = path.join(ROOT_DIR, 'user');
export const PACKAGE_FILE = path.join(ROOT_DIR, 'package.json');

export function resolveConfigFilePath({
  rootDir = ROOT_DIR,
  env = process.env,
  homeDir = os.homedir()
} = {}) {
  const pluginDataEnv = String(env?.QUOTA_BAR_PLUGIN_DATA || '').trim();
  if (pluginDataEnv && !pluginDataEnv.includes('${')) {
    return path.join(pluginDataEnv, 'config.json');
  }
  const normRoot = rootDir.replace(/\\/g, '/');
  if (/\/\.gemini\/config\/plugins\/[^/]+$/i.test(normRoot)) {
    const pluginDirName = path.basename(rootDir);
    const geminiBase = String(env?.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homeDir, '.gemini');
    return path.join(geminiBase, 'antigravity', 'plugin_data', pluginDirName, 'config.json');
  }
  return path.join(rootDir, 'user', 'config.json');
}

export const CONFIG_FILE = resolveConfigFilePath();

export const VALID_QUOTA_STYLES = new Set(['segments', 'bar', 'rings', 'gauge', 'dots', 'compact']);
export const VALID_QUOTA_OTHER_STYLES = new Set(['lines', 'text', 'segments', 'rings', 'rows', 'hidden']);
export const VALID_QUOTA_SOURCES = new Set(['hybrid', 'usage-monitor', 'native']);
export const VALID_LANGUAGES = new Set(['zh', 'en']);

export const DEFAULT_USER_CONFIG = Object.freeze({
  enabled: true,
  channel: 'auto',
  language: 'zh',
  quotaStyle: 'segments',
  quotaOtherStyle: 'lines',
  quotaSource: 'hybrid',
  usageMonitorSnapshotPath: ''
});

export function readTextSafe(filePath, fallback = '') {
  try {
    return stripUtf8Bom(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readJsonSafe(filePath, fallback = {}) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = stripUtf8Bom(fs.readFileSync(filePath, 'utf8')).trim();
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function getFileMtimeKey(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

export function sanitizeConfigPatch(patch = {}, currentConfig = {}) {
  const base = Object.assign({}, DEFAULT_USER_CONFIG, currentConfig && typeof currentConfig === 'object' ? currentConfig : {});
  if (!patch || typeof patch !== 'object') return base;

  if (typeof patch.enabled === 'boolean') base.enabled = patch.enabled;
  if (patch.channel === 'auto' || patch.channel === 'stable' || patch.channel === 'insiders') {
    base.channel = patch.channel;
  }
  if (VALID_LANGUAGES.has(patch.language)) base.language = patch.language;
  if (VALID_QUOTA_STYLES.has(patch.quotaStyle)) base.quotaStyle = patch.quotaStyle;
  if (VALID_QUOTA_OTHER_STYLES.has(patch.quotaOtherStyle)) base.quotaOtherStyle = patch.quotaOtherStyle;
  if (VALID_QUOTA_SOURCES.has(patch.quotaSource)) base.quotaSource = patch.quotaSource;
  if (typeof patch.usageMonitorSnapshotPath === 'string') {
    base.usageMonitorSnapshotPath = patch.usageMonitorSnapshotPath.trim().slice(0, 500);
  }
  return base;
}

export function resolveChannelEndpoints(channel = 'auto', homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const buildEp = (ch) => {
    const isInsiders = ch === 'insiders';
    const appDirName = isInsiders ? 'Antigravity - Insiders' : 'Antigravity';
    let portFile;
    if (platform === 'darwin') {
      portFile = path.join(homeDir, 'Library', 'Application Support', appDirName, 'DevToolsActivePort');
    } else if (platform === 'win32') {
      const appData = env?.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
      portFile = path.join(appData, appDirName, 'DevToolsActivePort');
    } else {
      const xdg = env?.XDG_CONFIG_HOME || path.join(homeDir, '.config');
      portFile = path.join(xdg, appDirName, 'DevToolsActivePort');
    }
    const dataRoot = path.join(homeDir, '.gemini', isInsiders ? 'antigravity-insiders' : 'antigravity');
    return {
      channel: ch,
      portFile,
      fallbackPort: isInsiders ? 9223 : 9222,
      conversationsDir: path.join(dataRoot, 'conversations')
    };
  };

  if (channel === 'stable') return [buildEp('stable')];
  if (channel === 'insiders') return [buildEp('insiders')];
  return [buildEp('stable'), buildEp('insiders')];
}

export function resolveUsageMonitorSnapshotPath(userCfg = {}, homeDir = os.homedir(), env = process.env) {
  const explicit = typeof userCfg?.usageMonitorSnapshotPath === 'string' ? userCfg.usageMonitorSnapshotPath.trim() : '';
  if (explicit) {
    return explicit.startsWith('~/') ? path.join(homeDir, explicit.slice(2)) : path.resolve(explicit);
  }
  const geminiBase = String(env?.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homeDir, '.gemini');
  return path.join(geminiBase, 'antigravity', 'sidecar_data', 'usage-monitor', 'panel', 'data', 'cli-status-snapshot.json');
}

function parseIsoTimeMs(raw) {
  if (!raw) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function toFraction(fracVal, pctVal) {
  if (fracVal !== undefined && fracVal !== null && Number.isFinite(Number(fracVal))) {
    return Math.max(0, Math.min(1, Number(fracVal)));
  }
  if (pctVal !== undefined && pctVal !== null && Number.isFinite(Number(pctVal))) {
    return Math.max(0, Math.min(1, Number(pctVal) / 100));
  }
  return null;
}

function shortPoolLabel(displayName) {
  const raw = String(displayName || '').trim();
  if (!raw) return 'Quota';
  if (/^gemini(?:\s+models?)?$/i.test(raw)) return 'Gemini';
  if (/claude/i.test(raw) && /gpt/i.test(raw)) return 'Claude·GPT';
  const cleaned = raw.replace(/\s+models?$/i, '').replace(/\s*(?:and|&|\/)\s*/gi, '·').replace(/\s+/g, ' ').trim();
  return cleaned.length > 18 ? cleaned.slice(0, 17) + '…' : cleaned || raw;
}

export function convertUsageMonitorQuotaToGroups(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const quotas = snapshot.quotas && typeof snapshot.quotas === 'object' ? snapshot.quotas : null;
  if (!quotas) return [];
  const rawPools = Array.isArray(quotas.pools) && quotas.pools.length > 0
    ? quotas.pools
    : quotas.activePool && typeof quotas.activePool === 'object'
    ? [quotas.activePool]
    : [];

  const groups = [];
  for (const p of rawPools) {
    if (!p || typeof p !== 'object') continue;
    const fiveFrac = p.has5h === false ? null : toFraction(p.remainingFraction, p.remainingPct);
    const weekFrac = p.hasWeekly === false ? null : toFraction(p.weeklyRemainingFraction, p.weeklyRemainingPct);

    const fiveHour =
      fiveFrac !== null
        ? {
            window: '5h',
            remainingFraction: fiveFrac,
            pct: Math.round(fiveFrac * 100),
            resetMs: parseIsoTimeMs(p.resetTime),
            ...(p.fiveHourDisabled === true ? { disabled: true } : {})
          }
        : null;
    const weekly =
      weekFrac !== null
        ? {
            window: 'weekly',
            remainingFraction: weekFrac,
            pct: Math.round(weekFrac * 100),
            resetMs: parseIsoTimeMs(p.weeklyResetTime),
            ...(p.weeklyDisabled === true ? { disabled: true } : {})
          }
        : null;

    if (!fiveHour && !weekly) continue;
    const displayName = String(p.poolLabel || p.poolKey || p.family || '').trim();
    groups.push({
      displayName,
      shortLabel: shortPoolLabel(displayName),
      description: '',
      models: Array.isArray(p.models) ? p.models.map((m) => String(m || '').trim()).filter(Boolean) : [],
      fiveHour,
      weekly
    });
  }
  return groups;
}

export function readUsageMonitorQuotaSnapshot(snapshotPath) {
  if (!snapshotPath || !fs.existsSync(snapshotPath)) {
    return { ok: false, reason: 'missing', snapshotPath, fetchedAtMs: 0, updatedAtMs: 0, isStale: true, groups: [], sig: 'missing' };
  }
  const sig = getFileMtimeKey(snapshotPath);
  const parsed = readJsonSafe(snapshotPath, null);
  if (!parsed) {
    return { ok: false, reason: 'invalid_json', snapshotPath, fetchedAtMs: 0, updatedAtMs: 0, isStale: true, groups: [], sig };
  }
  const groups = convertUsageMonitorQuotaToGroups(parsed);
  const meta = parsed.quotas?.meta || {};
  const fetchedAtMs = Number(meta.fetchedAtMs || parsed.updatedAtMs || 0);
  const updatedAtMs = Number(parsed.updatedAtMs || fetchedAtMs || 0);
  return {
    ok: groups.length > 0,
    reason: groups.length > 0 ? 'ok' : 'empty_pools',
    source: 'usage-monitor',
    snapshotPath,
    fetchedAtMs: Number.isFinite(fetchedAtMs) ? fetchedAtMs : 0,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
    isStale: Boolean(meta.isStale),
    groups,
    sig
  };
}

export function parseDaemonCliArgs(argv = []) {
  let runOnce = false;
  let cliChannel = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--once') runOnce = true;
    else if (a === '--channel' && i + 1 < argv.length) cliChannel = argv[++i];
    else if (a.startsWith('--channel=')) cliChannel = a.slice('--channel='.length);
  }
  return { runOnce, cliChannel };
}

export function createBundleController({ cliChannel = null } = {}) {
  const pkg = readJsonSafe(PACKAGE_FILE, { version: '0.0.2' });
  const daemonBootId = crypto.randomBytes(6).toString('hex');
  let cachedVersionSig = '';
  let cachedPatchVersion = pkg.version || '0.0.2';
  let cachedInjectScript = '';
  let activeConfig = Object.assign({}, DEFAULT_USER_CONFIG);

  function readEffectiveUserConfig() {
    const cfgPath = resolveConfigFilePath();
    if (fs.existsSync(cfgPath)) return readJsonSafe(cfgPath, {});
    const fallbackCfg = path.join(USER_DIR, 'config.json');
    return fs.existsSync(fallbackCfg) ? readJsonSafe(fallbackCfg, {}) : {};
  }

  function rebuildBundleIfNeeded() {
    const cfgPath = resolveConfigFilePath();
    const styleFiles = fs.existsSync(STYLES_DIR)
      ? fs.readdirSync(STYLES_DIR).filter((n) => n.endsWith('.css')).sort().map((n) => path.join(STYLES_DIR, n))
      : [];
    const runtimeFiles = fs.existsSync(RUNTIME_DIR)
      ? fs.readdirSync(RUNTIME_DIR).filter((n) => n.endsWith('.js')).sort().map((n) => path.join(RUNTIME_DIR, n))
      : [];

    const sigParts = [
      `cfg:${getFileMtimeKey(cfgPath)}`,
      ...styleFiles.map((f) => `css:${path.basename(f)}:${getFileMtimeKey(f)}`),
      ...runtimeFiles.map((f) => `js:${path.basename(f)}:${getFileMtimeKey(f)}`)
    ];
    const nextSig = sigParts.join('|');
    if (nextSig === cachedVersionSig && cachedInjectScript) return false;

    const userCfg = readEffectiveUserConfig();
    const normalized = sanitizeConfigPatch(userCfg, DEFAULT_USER_CONFIG);
    const channel = cliChannel || normalized.channel || 'auto';
    const snapshotPath = resolveUsageMonitorSnapshotPath(normalized);
    const initialUmSnapshot = readUsageMonitorQuotaSnapshot(snapshotPath);

    activeConfig = {
      ...normalized,
      channel,
      snapshotPath,
      endpoints: resolveChannelEndpoints(channel),
      allowedOrigins: DEFAULT_ALLOWED_ORIGINS
    };

    const cssText = styleFiles.map((f) => readTextSafe(f, '')).join('\n\n');
    const runtimeTemplate = runtimeFiles.map((f) => readTextSafe(f, '')).join('\n');
    const coreHash = crypto.createHash('sha1').update(`${cssText}\n${runtimeTemplate}`).digest('hex').slice(0, 12);

    cachedVersionSig = nextSig;
    const sigHash = crypto.createHash('sha1').update(nextSig).digest('hex').slice(0, 8);
    cachedPatchVersion = `${pkg.version || '0.0.2'}-${coreHash}-${sigHash}`;

    const bootPayload = {
      version: cachedPatchVersion,
      displayVersion: pkg.version || '0.0.2',
      coreHash,
      daemonBootId,
      platform: process.platform,
      enabled: activeConfig.enabled,
      language: activeConfig.language,
      quotaStyle: activeConfig.quotaStyle,
      quotaOtherStyle: activeConfig.quotaOtherStyle,
      quotaSource: activeConfig.quotaSource,
      initialUsageMonitorSnapshot: initialUmSnapshot,
      cssText
    };

    const payloadJson = JSON.stringify(bootPayload)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

    cachedInjectScript = `{\nconst __AGQ_BOOT_PAYLOAD__ = ${payloadJson};\n${runtimeTemplate}\n}`;
    return true;
  }

  function updateUserConfig(patch) {
    try {
      const cfgPath = resolveConfigFilePath();
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      const current = readEffectiveUserConfig();
      const next = sanitizeConfigPatch(patch, current);
      fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
      cachedVersionSig = '';
      rebuildBundleIfNeeded();
      return { ok: true, config: next };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function getUsageMonitorSnapshot() {
    const snapshotPath = resolveUsageMonitorSnapshotPath(activeConfig);
    return readUsageMonitorQuotaSnapshot(snapshotPath);
  }

  return {
    rebuildBundleIfNeeded,
    updateUserConfig,
    getUsageMonitorSnapshot,
    getState: () => ({ activeConfig, cachedPatchVersion, cachedInjectScript })
  };
}
