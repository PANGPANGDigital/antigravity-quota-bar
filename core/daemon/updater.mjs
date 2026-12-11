/**
 * core/daemon/updater.mjs — GitHub Release / Main Manifest Update Checker & SHA-256 Verified Self-Updater
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ROOT_DIR } from './paths.mjs';

export const UPDATE_REPO = Object.freeze({
  owner: 'PANGPANGDigital',
  name: 'antigravity-quota-bar',
  branch: 'main',
  releaseApiUrl: 'https://api.github.com/repos/PANGPANGDigital/antigravity-quota-bar/releases/latest',
  repoUrl: 'https://github.com/PANGPANGDigital/antigravity-quota-bar'
});

const SAFE_REL_PATH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,180}$/;
const TOP_LEVEL_SYNC_FILES = [
  'package.json',
  'plugin.json',
  'mcp_config.json',
  'install.mjs',
  'README.md',
  'SKILL.md',
  'LICENSE',
  'assets/logo.svg',
  'skills/antigravity-quota-bar/SKILL.md'
];

export function buildRawGitHubUrl(relPath, ref = UPDATE_REPO.branch) {
  const cleanRef = String(ref || UPDATE_REPO.branch).trim();
  const cleanPath = String(relPath || '').replace(/^\/+/, '');
  return `https://raw.githubusercontent.com/${UPDATE_REPO.owner}/${UPDATE_REPO.name}/${encodeURIComponent(cleanRef)}/${cleanPath}`;
}

export function isSafeManifestRelPath(relPath) {
  const s = String(relPath || '').trim();
  if (!s || s.startsWith('/') || s.includes('..') || s.includes('\\')) return false;
  return SAFE_REL_PATH_RE.test(s);
}

export function parseSemver(raw) {
  const m = String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function readInstalledManifest(targetDir = ROOT_DIR) {
  const manifestPath = path.join(targetDir, 'core', 'manifest.json');
  const pkgPath = path.join(targetDir, 'package.json');
  let manifest = null;
  let version = '0.0.2';
  try {
    if (fs.existsSync(manifestPath)) {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest && typeof manifest.version === 'string') version = manifest.version;
    }
  } catch {}
  try {
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if ((!manifest || !manifest.version) && pkg && typeof pkg.version === 'string') {
        version = pkg.version;
      }
    }
  } catch {}
  return { version, manifest };
}

export function diffManifestFiles(localManifest, remoteManifest) {
  const localFiles =
    localManifest && localManifest.files && typeof localManifest.files === 'object' ? localManifest.files : {};
  const remoteFiles =
    remoteManifest && remoteManifest.files && typeof remoteManifest.files === 'object' ? remoteManifest.files : {};

  const changed = [];
  const added = [];
  for (const [rel, meta] of Object.entries(remoteFiles)) {
    if (!isSafeManifestRelPath(rel) || !meta || typeof meta.sha256 !== 'string') continue;
    if (Object.prototype.hasOwnProperty.call(localFiles, rel)) {
      if (localFiles[rel]?.sha256 !== meta.sha256) changed.push(rel);
    } else {
      added.push(rel);
    }
  }
  return { changed, added, totalDiff: changed.length + added.length };
}

async function defaultFetchJson(url, { timeoutMs = 10000, headers = {} } = {}) {
  const res = await fetch(url, {
    headers: Object.assign({ 'User-Agent': 'antigravity-quota-bar-updater', 'Cache-Control': 'no-cache' }, headers),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.json();
}

async function defaultFetchBuffer(url, { timeoutMs = 15000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'antigravity-quota-bar-updater', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function checkForUpdates({ targetDir = ROOT_DIR, fetchJson = defaultFetchJson } = {}) {
  const installed = readInstalledManifest(targetDir);
  const currentVersion = installed.version;
  const checkedAt = Date.now();

  let remoteManifest = null;
  let releaseMeta = null;

  try {
    remoteManifest = await fetchJson(buildRawGitHubUrl('core/manifest.json', UPDATE_REPO.branch), {
      timeoutMs: 10000
    });
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      currentVersion,
      latestVersion: '',
      updateAvailable: false,
      canSyncMain: false,
      changedCount: 0,
      targetRef: UPDATE_REPO.branch,
      releaseUrl: `${UPDATE_REPO.repoUrl}/releases`,
      checkedAt,
      error: err?.message || String(err || 'Network error')
    };
  }

  try {
    const rel = await fetchJson(UPDATE_REPO.releaseApiUrl, {
      timeoutMs: 5000,
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (rel && typeof rel.tag_name === 'string') {
      releaseMeta = {
        tagName: rel.tag_name,
        version: rel.tag_name.replace(/^v/i, ''),
        htmlUrl: typeof rel.html_url === 'string' ? rel.html_url : `${UPDATE_REPO.repoUrl}/releases`,
        publishedAt: typeof rel.published_at === 'string' ? rel.published_at : ''
      };
    }
  } catch {}

  const remoteMainVersion =
    remoteManifest && typeof remoteManifest.version === 'string' ? remoteManifest.version : currentVersion;
  const latestVersion =
    releaseMeta && compareSemver(releaseMeta.version, remoteMainVersion) > 0
      ? releaseMeta.version
      : remoteMainVersion;

  const cmp = compareSemver(latestVersion, currentVersion);
  const diff = diffManifestFiles(installed.manifest, remoteManifest);

  let status = 'up_to_date';
  let updateAvailable = false;
  let canSyncMain = false;
  let targetRef = UPDATE_REPO.branch;

  if (cmp > 0) {
    status = 'update_available';
    updateAvailable = true;
    targetRef =
      releaseMeta && compareSemver(releaseMeta.version, remoteMainVersion) >= 0 && releaseMeta.tagName
        ? releaseMeta.tagName
        : UPDATE_REPO.branch;
  } else if (cmp < 0) {
    status = 'ahead';
  } else if (compareSemver(remoteMainVersion, currentVersion) >= 0 && diff.totalDiff > 0) {
    status = 'main_diff';
    canSyncMain = true;
    targetRef = UPDATE_REPO.branch;
  }

  return {
    ok: true,
    status,
    currentVersion,
    latestVersion,
    updateAvailable,
    canSyncMain,
    changedCount: diff.totalDiff,
    targetRef,
    releaseUrl: releaseMeta?.htmlUrl || `${UPDATE_REPO.repoUrl}/releases`,
    publishedAt: releaseMeta?.publishedAt || '',
    checkedAt,
    error: ''
  };
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const item of fs.readdirSync(src)) {
    const s = path.join(src, item);
    const d = path.join(dest, item);
    if (fs.statSync(s).isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function verifyBufferSha256(buf, expectedSha256) {
  const actual = crypto.createHash('sha256').update(buf).digest('hex');
  if (actual === expectedSha256) return { ok: true, buf };
  try {
    const txt = buf.toString('utf8');
    if (txt.includes('\r\n')) {
      const lfBuf = Buffer.from(txt.replace(/\r\n/g, '\n'), 'utf8');
      if (crypto.createHash('sha256').update(lfBuf).digest('hex') === expectedSha256) {
        return { ok: true, buf: lfBuf };
      }
    }
  } catch {}
  return { ok: false, actual };
}

async function runPool(items, concurrency, workerFn) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await workerFn(cur);
    }
  });
  await Promise.all(runners);
}

export async function applyPluginUpdate({
  targetDir = ROOT_DIR,
  ref = UPDATE_REPO.branch,
  fetchJson = defaultFetchJson,
  fetchBuffer = defaultFetchBuffer,
  scheduleRestart = true
} = {}) {
  const cleanRef = /^[a-zA-Z0-9._/-]{1,64}$/.test(String(ref || '')) ? String(ref) : UPDATE_REPO.branch;
  const installed = readInstalledManifest(targetDir);
  const targetCore = path.join(targetDir, 'core');
  const backupsDir = path.join(targetDir, 'backups');
  const targetPrev = path.join(targetDir, 'core.prev');
  const stageDir = path.join(targetDir, `.update-stage-${Date.now()}`);

  try {
    const remoteManifest = await fetchJson(buildRawGitHubUrl('core/manifest.json', cleanRef), { timeoutMs: 12000 });
    if (!remoteManifest || typeof remoteManifest !== 'object' || !remoteManifest.files || typeof remoteManifest.files !== 'object') {
      throw new Error('Invalid remote core/manifest.json');
    }

    const entries = Object.entries(remoteManifest.files);
    if (entries.length === 0) throw new Error('Remote manifest contains no files');

    const stageCore = path.join(stageDir, 'core');
    fs.mkdirSync(stageCore, { recursive: true });

    const verifiedManifestFiles = {};
    await runPool(entries, 6, async ([rel, meta]) => {
      if (!isSafeManifestRelPath(rel)) throw new Error(`Unsafe manifest path: ${rel}`);
      if (!meta || typeof meta.sha256 !== 'string') throw new Error(`Missing sha256 metadata for core/${rel}`);
      const rawBuf = await fetchBuffer(buildRawGitHubUrl(`core/${rel}`, cleanRef), { timeoutMs: 15000 });
      const check = verifyBufferSha256(rawBuf, meta.sha256);
      if (!check.ok) throw new Error(`SHA-256 mismatch for core/${rel}`);
      const dstPath = path.join(stageCore, rel);
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.writeFileSync(dstPath, check.buf);
      verifiedManifestFiles[rel] = { sha256: meta.sha256, bytes: check.buf.length };
    });

    const finalManifest = Object.assign({}, remoteManifest, { files: verifiedManifestFiles });
    fs.writeFileSync(path.join(stageCore, 'manifest.json'), JSON.stringify(finalManifest, null, 2) + '\n', 'utf8');

    const stageTop = path.join(stageDir, 'top');
    fs.mkdirSync(stageTop, { recursive: true });
    for (const topFile of TOP_LEVEL_SYNC_FILES) {
      try {
        const buf = await fetchBuffer(buildRawGitHubUrl(topFile, cleanRef), { timeoutMs: 10000 });
        if (topFile.endsWith('.json')) JSON.parse(buf.toString('utf8'));
        const dstTop = path.join(stageTop, topFile);
        fs.mkdirSync(path.dirname(dstTop), { recursive: true });
        fs.writeFileSync(dstTop, buf);
      } catch {}
    }

    let backupDir = null;
    if (fs.existsSync(targetCore)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backupDir = path.join(backupsDir, stamp);
      fs.mkdirSync(backupsDir, { recursive: true });
      copyDirRecursive(targetCore, backupDir);
      fs.rmSync(targetPrev, { recursive: true, force: true });
      copyDirRecursive(targetCore, targetPrev);
    }

    fs.rmSync(targetCore, { recursive: true, force: true });
    copyDirRecursive(stageCore, targetCore);

    for (const topFile of TOP_LEVEL_SYNC_FILES) {
      const stagedTopFile = path.join(stageTop, topFile);
      if (fs.existsSync(stagedTopFile)) {
        const dstPath = path.join(targetDir, topFile);
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.copyFileSync(stagedTopFile, dstPath);
      } else if (topFile === 'package.json' || topFile === 'plugin.json') {
        const localJsonPath = path.join(targetDir, topFile);
        if (fs.existsSync(localJsonPath) && typeof remoteManifest.version === 'string' && remoteManifest.version) {
          try {
            const parsed = JSON.parse(fs.readFileSync(localJsonPath, 'utf8'));
            if (parsed && typeof parsed === 'object') {
              parsed.version = remoteManifest.version;
              fs.writeFileSync(localJsonPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
            }
          } catch {}
        }
      }
    }

    fs.rmSync(stageDir, { recursive: true, force: true });

    const newVersion = String(remoteManifest.version || installed.version);

    if (scheduleRestart) {
      if (process.env.QUOTA_BAR_MCP_SUPERVISED === '1') {
        setTimeout(() => process.exit(0), 350);
      } else {
        const installScript = path.join(targetDir, 'install.mjs');
        if (fs.existsSync(installScript)) {
          setTimeout(() => {
            let logFd = null;
            try {
              try { logFd = fs.openSync(path.join(targetDir, 'last-update.log'), 'w'); } catch { logFd = null; }
              const child = spawn(
                process.execPath,
                ['--disable-warning=ExperimentalWarning', installScript, 'install', '--target-dir', targetDir, '--from-updater'],
                {
                  detached: true,
                  stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
                  windowsHide: true,
                  env: Object.assign({}, process.env, { AGQ_FROM_DAEMON_UPDATER: '1' })
                }
              );
              child.unref();
            } catch {} finally {
              if (logFd !== null) {
                try { fs.closeSync(logFd); } catch {}
              }
            }
          }, 350);
        }
      }
    }

    return {
      ok: true,
      applied: true,
      previousVersion: installed.version,
      version: newVersion,
      filesUpdated: entries.length,
      backupDir,
      restarting: Boolean(scheduleRestart),
      error: ''
    };
  } catch (err) {
    try {
      if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {}
    return {
      ok: false,
      applied: false,
      previousVersion: installed.version,
      version: installed.version,
      filesUpdated: 0,
      backupDir: null,
      restarting: false,
      error: err?.message || String(err || 'Update failed')
    };
  }
}
