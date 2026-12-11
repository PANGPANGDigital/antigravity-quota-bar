#!/usr/bin/env node
/**
 * antigravity-quota-bar · Local Installer, Doctor, Relaunch, Verify & Uninstall CLI
 *
 * Subcommands:
 *   node install.mjs install        [--channel auto|stable|insiders] [--target-dir <dir>] [--sync-user]
 *   node install.mjs update         [--check] [--ref <branch|tag>] [--channel auto|stable|insiders] [--target-dir <dir>]
 *   node install.mjs rollback       [--target-dir <dir>]
 *   node install.mjs relaunch       [--channel auto|stable|insiders] [--force] [--target-dir <dir>]
 *   node install.mjs doctor         [--channel auto|stable|insiders] [--target-dir <dir>]
 *   node install.mjs verify         [--channel auto|stable|insiders] [--target-dir <dir>]
 *   node install.mjs uninstall      [--target-dir <dir>]
 *   node install.mjs build-manifest
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findRunningDaemonPids, stripUtf8Bom } from './core/shared.mjs';
import { buildManifest, verifyCoreIntegrity, sha256File } from './core/installer/manifest.mjs';
import { detectEnvironment, ensureArgvRemoteDebugging, inspectLiveWindow } from './core/installer/env.mjs';
import { relaunchAntigravityWithCdp } from './core/installer/cdp-launch.mjs';
import {
  SERVICE_IDS,
  registerSystemService,
  uninstallSystemService,
  stopActiveSystemService,
  stopRunningDaemonProcesses
} from './core/installer/service.mjs';
import {
  DEFAULT_USER_CONFIG,
  resolveConfigFilePath,
  resolveUsageMonitorSnapshotPath,
  readUsageMonitorQuotaSnapshot,
  sanitizeConfigPatch
} from './core/daemon/paths.mjs';
import { checkForUpdates, applyPluginUpdate } from './core/daemon/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const subcommand = args.find((a) => !a.startsWith('-')) || 'help';
const hasFlag = (f) => args.some((a) => a === f || a.startsWith(f + '='));
function getArg(flag, fallback = null) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(flag + '=')) return args[i].slice(flag.length + 1);
  }
  return fallback;
}

function resolvePluginInstallDir() {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-quota-bar');
}

function resolveDefaultTargetDir() {
  const pluginDir = resolvePluginInstallDir();
  if (fs.existsSync(path.join(pluginDir, 'core', 'daemon.mjs'))) return pluginDir;
  const legacyDir = path.join(os.homedir(), '.gemini', 'antigravity', SERVICE_IDS.installDirName);
  if (fs.existsSync(path.join(legacyDir, 'core', 'daemon.mjs'))) return legacyDir;
  return __dirname;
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

async function runDoctor() {
  const channel = getArg('--channel', 'auto');
  const targetDir = path.resolve(getArg('--target-dir', resolveDefaultTargetDir()));
  const env = await detectEnvironment(channel);
  const integrity = verifyCoreIntegrity(targetDir);
  const live = await inspectLiveWindow(env);
  const cfgPath = resolveConfigFilePath({ rootDir: targetDir });
  const fallbackCfgPath = path.join(targetDir, 'user', 'config.json');
  const activeCfgPath = fs.existsSync(cfgPath) ? cfgPath : fallbackCfgPath;
  const userCfg = fs.existsSync(activeCfgPath)
    ? sanitizeConfigPatch(JSON.parse(stripUtf8Bom(fs.readFileSync(activeCfgPath, 'utf8'))), DEFAULT_USER_CONFIG)
    : DEFAULT_USER_CONFIG;
  const umPath = resolveUsageMonitorSnapshotPath(userCfg);
  const umSnap = readUsageMonitorQuotaSnapshot(umPath);

  const daemonPids = findRunningDaemonPids({
    excludePids: [process.pid],
    extraPatterns: ['antigravity-quota-daemon.mjs', 'quota-bar', 'antigravity-quota-bar']
  });
  const cdpMissingFlag = !live.reachable && env.cdpStatus === 'missing_opt_in_flag';

  const report = {
    ok: Boolean(env.nodeMinOk && integrity.ok && !cdpMissingFlag && daemonPids.length <= 1),
    pluginDir: targetDir,
    configFile: activeCfgPath,
    node: { version: env.nodeVer, execPath: process.execPath },
    daemon: { runningCount: daemonPids.length, pids: daemonPids },
    antigravity: {
      channel: env.channel,
      appExists: env.appExists,
      appVersion: env.appVersion,
      cdpStatus: live.reachable ? 'ready' : env.cdpStatus,
      portFile: env.portFile,
      portFileExists: env.portFileExists,
      remediation: cdpMissingFlag ? `node ${JSON.stringify(path.join(targetDir, 'install.mjs'))} relaunch` : null
    },
    usageMonitorSource: {
      snapshotPath: umPath,
      available: umSnap.ok,
      reason: umSnap.reason,
      poolCount: umSnap.groups.length,
      fetchedAtMs: umSnap.fetchedAtMs
    },
    coreIntegrity: { targetDir, clean: integrity.ok, modifiedFiles: integrity.modified },
    liveWindow: live
  };

  console.log(JSON.stringify(report, null, 2));
  if (!env.nodeMinOk) {
    console.error('\n[ERROR] Node.js >= 22.13.0 is required. Current:', env.nodeVer);
    process.exit(1);
  }
}

async function runInstall() {
  const channel = getArg('--channel', 'auto');
  const syncUser = hasFlag('--sync-user');
  const withService = hasFlag('--with-service');
  const defaultTarget = resolvePluginInstallDir();
  const targetDir = path.resolve(getArg('--target-dir', defaultTarget));

  const env = await detectEnvironment(channel);
  if (!env.nodeMinOk) {
    console.error(`[ERROR] Node.js >= 22.13.0 is required (current: ${env.nodeVer}).`);
    process.exit(1);
  }

  const srcCore = path.join(__dirname, 'core');
  const srcUser = path.join(__dirname, 'user');
  const targetCore = path.join(targetDir, 'core');
  const targetUser = path.join(targetDir, 'user');
  const isInPlace = path.resolve(__dirname) === targetDir;
  const fromUpdater = hasFlag('--from-updater') || process.env.AGQ_FROM_DAEMON_UPDATER === '1';

  if (!isInPlace || (!fromUpdater && !fs.existsSync(path.join(srcCore, 'manifest.json')))) {
    buildManifest(__dirname);
  }

  if (!isInPlace) {
    fs.mkdirSync(targetDir, { recursive: true });
    if (fs.existsSync(targetCore)) {
      const targetPrev = path.join(targetDir, 'core.prev');
      const srcM = path.join(srcCore, 'manifest.json');
      const tgtM = path.join(targetCore, 'manifest.json');
      if (!fs.existsSync(tgtM) || sha256File(srcM) !== sha256File(tgtM)) {
        fs.rmSync(targetPrev, { recursive: true, force: true });
        copyDirRecursive(targetCore, targetPrev);
      }
    }
    fs.rmSync(targetCore, { recursive: true, force: true });
    copyDirRecursive(srcCore, targetCore);

    for (const subDir of ['assets', 'skills']) {
      const srcSub = path.join(__dirname, subDir);
      if (fs.existsSync(srcSub)) {
        copyDirRecursive(srcSub, path.join(targetDir, subDir));
      }
    }

    fs.mkdirSync(targetUser, { recursive: true });
    for (const item of fs.readdirSync(srcUser)) {
      const s = path.join(srcUser, item);
      const d = path.join(targetUser, item);
      if (syncUser || !fs.existsSync(d)) fs.copyFileSync(s, d);
    }

    for (const f of ['package.json', 'plugin.json', 'mcp_config.json', 'install.mjs', 'README.md', 'SKILL.md', 'LICENSE']) {
      const s = path.join(__dirname, f);
      if (fs.existsSync(s)) fs.copyFileSync(s, path.join(targetDir, f));
    }
  }

  const activeCfgPath = resolveConfigFilePath({ rootDir: targetDir });
  const seedCfgPath = path.join(targetUser, 'config.json');
  const existingCfg = fs.existsSync(activeCfgPath)
    ? JSON.parse(stripUtf8Bom(fs.readFileSync(activeCfgPath, 'utf8')))
    : fs.existsSync(seedCfgPath)
    ? JSON.parse(stripUtf8Bom(fs.readFileSync(seedCfgPath, 'utf8')))
    : {};
  const finalCfg = sanitizeConfigPatch({ ...(channel !== 'auto' ? { channel } : {}) }, existingCfg);
  fs.mkdirSync(path.dirname(activeCfgPath), { recursive: true });
  fs.writeFileSync(activeCfgPath, JSON.stringify(finalCfg, null, 2) + '\n', 'utf8');

  const argvResults = ensureArgvRemoteDebugging(channel);
  let serviceInfo = { mode: 'native-plugin-mcp', managedBy: 'antigravity-plugins' };

  if (withService) {
    const wrapperDaemon = path.join(targetDir, SERVICE_IDS.wrapperFileName);
    const realDaemonUrl = pathToFileURL(path.join(targetCore, 'daemon.mjs')).href;
    fs.writeFileSync(
      wrapperDaemon,
      `#!/usr/bin/env node\nimport { startDaemon } from ${JSON.stringify(realDaemonUrl)};\nawait startDaemon();\n`,
      'utf8'
    );
    serviceInfo = registerSystemService(targetDir, wrapperDaemon);
  } else {
    // Clean up legacy LaunchAgent/service if switching from standalone daemon to native plugin mode
    uninstallSystemService(targetDir);
  }

  const daemonPath = path.join(targetCore, 'daemon.mjs');
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', daemonPath, '--once'], {
    stdio: 'ignore',
    windowsHide: true
  });
  const live = await inspectLiveWindow(env);

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: withService ? 'system-service' : 'native-plugin',
        targetDir,
        configFile: activeCfgPath,
        service: serviceInfo,
        argvResults,
        cdpStatus: live.reachable ? 'ready' : env.cdpStatus,
        liveWindow: live
      },
      null,
      2
    )
  );
  if (!live.reachable && env.cdpStatus === 'missing_opt_in_flag') {
    console.log(
      `\n[NOTE] Antigravity is running without --remote-debugging-port=0.\nRun: node ${JSON.stringify(path.join(targetDir, 'install.mjs'))} relaunch`
    );
  }
}

async function runVerify() {
  const channel = getArg('--channel', 'auto');
  const targetDir = path.resolve(getArg('--target-dir', resolveDefaultTargetDir()));
  const env = await detectEnvironment(channel);
  const daemonPath = path.join(targetDir, 'core', 'daemon.mjs');
  if (!fs.existsSync(daemonPath)) {
    console.error(`[ERROR] Missing ${daemonPath}. Run install first.`);
    process.exit(1);
  }
  const runRes = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', daemonPath, '--once', ...(channel !== 'auto' ? [`--channel=${channel}`] : [])],
    { encoding: 'utf8' }
  );
  if (runRes.stdout) process.stdout.write(runRes.stdout);
  if (runRes.stderr) process.stderr.write(runRes.stderr);

  const live = await inspectLiveWindow(env);
  console.log(JSON.stringify({ ok: Boolean(live.reachable && live.state?.hasStyle), cdpStatus: env.cdpStatus, liveWindow: live }, null, 2));
  if (!live.reachable || !live.state?.hasStyle) process.exit(1);
}

async function runRelaunch() {
  const channel = getArg('--channel', 'auto');
  const force = hasFlag('--force');
  const targetDir = path.resolve(getArg('--target-dir', resolveDefaultTargetDir()));
  const res = await relaunchAntigravityWithCdp({ channel, force, targetDir, detectEnvironment, inspectLiveWindow });
  console.log(JSON.stringify(res.payload, null, 2));
  if (res.exitCode !== 0) process.exit(res.exitCode);
}

async function runUninstall() {
  const targetDir = path.resolve(getArg('--target-dir', resolveDefaultTargetDir()));
  const keepFiles = hasFlag('--keep-files');
  stopActiveSystemService();
  stopRunningDaemonProcesses();
  uninstallSystemService(targetDir);

  const cfgPath = resolveConfigFilePath({ rootDir: targetDir });
  const targetCfg = fs.existsSync(cfgPath) ? cfgPath : path.join(targetDir, 'user', 'config.json');
  if (fs.existsSync(targetCfg)) {
    const cfg = JSON.parse(stripUtf8Bom(fs.readFileSync(targetCfg, 'utf8')));
    cfg.enabled = false;
    fs.writeFileSync(targetCfg, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    const daemonPath = path.join(targetDir, 'core', 'daemon.mjs');
    if (fs.existsSync(daemonPath)) {
      spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', daemonPath, '--once'], { stdio: 'ignore' });
    }
  }
  if (!keepFiles && path.resolve(targetDir) !== path.resolve(__dirname) && fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ok: true, targetDir, filesRemoved: !keepFiles && path.resolve(targetDir) !== path.resolve(__dirname) }, null, 2));
}

async function runUpdate() {
  const checkOnly = hasFlag('--check');
  const refArg = getArg('--ref', null);
  const channel = getArg('--channel', 'auto');
  const withService = hasFlag('--with-service');
  const targetDir = path.resolve(getArg('--target-dir', resolveDefaultTargetDir()));

  const checkRes = await checkForUpdates({ targetDir });
  if (checkOnly) {
    console.log(JSON.stringify(checkRes, null, 2));
    if (!checkRes.ok) process.exit(1);
    return;
  }
  if (!refArg && checkRes.ok && !checkRes.updateAvailable && !checkRes.canSyncMain) {
    console.log(JSON.stringify({ ok: true, applied: false, message: 'Already up to date', check: checkRes }, null, 2));
    return;
  }

  const ref = refArg || (checkRes.ok ? checkRes.targetRef : 'main');
  const applyRes = await applyPluginUpdate({ targetDir, ref, scheduleRestart: false });
  if (!applyRes.ok) {
    console.error(JSON.stringify(applyRes, null, 2));
    process.exit(1);
  }

  let serviceInfo = { mode: 'native-plugin-mcp' };
  if (withService || fs.existsSync(path.join(targetDir, SERVICE_IDS.wrapperFileName))) {
    const wrapperDaemon = path.join(targetDir, SERVICE_IDS.wrapperFileName);
    const realDaemonUrl = pathToFileURL(path.join(targetDir, 'core', 'daemon.mjs')).href;
    fs.writeFileSync(
      wrapperDaemon,
      `#!/usr/bin/env node\nimport { startDaemon } from ${JSON.stringify(realDaemonUrl)};\nawait startDaemon();\n`,
      'utf8'
    );
    serviceInfo = registerSystemService(targetDir, wrapperDaemon);
  } else {
    // Stop old daemon so MCP supervisor respawns the updated core/daemon.mjs
    stopRunningDaemonProcesses();
  }
  const daemonPath = path.join(targetDir, 'core', 'daemon.mjs');
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', daemonPath, '--once'], {
    stdio: 'ignore',
    windowsHide: true
  });
  const env = await detectEnvironment(channel);
  const live = await inspectLiveWindow(env);

  console.log(JSON.stringify({ ...applyRes, service: serviceInfo, liveWindow: live }, null, 2));
}

async function runRollback() {
  const withService = hasFlag('--with-service');
  const targetDir = path.resolve(getArg('--target-dir', resolveDefaultTargetDir()));
  const targetCore = path.join(targetDir, 'core');
  const targetPrev = path.join(targetDir, 'core.prev');
  if (!fs.existsSync(targetPrev)) {
    console.error(`[ERROR] No rollback backup found at ${targetPrev}`);
    process.exit(1);
  }
  stopActiveSystemService();
  stopRunningDaemonProcesses();
  fs.rmSync(targetCore, { recursive: true, force: true });
  copyDirRecursive(targetPrev, targetCore);

  let serviceInfo = { mode: 'native-plugin-mcp' };
  if (withService || fs.existsSync(path.join(targetDir, SERVICE_IDS.wrapperFileName))) {
    const wrapperDaemon = path.join(targetDir, SERVICE_IDS.wrapperFileName);
    const realDaemonUrl = pathToFileURL(path.join(targetCore, 'daemon.mjs')).href;
    fs.writeFileSync(
      wrapperDaemon,
      `#!/usr/bin/env node\nimport { startDaemon } from ${JSON.stringify(realDaemonUrl)};\nawait startDaemon();\n`,
      'utf8'
    );
    serviceInfo = registerSystemService(targetDir, wrapperDaemon);
  }
  console.log(JSON.stringify({ ok: true, rolledBackFrom: targetPrev, targetDir, service: serviceInfo }, null, 2));
}

switch (subcommand) {
  case 'install':
    await runInstall();
    break;
  case 'update':
    await runUpdate();
    break;
  case 'rollback':
    await runRollback();
    break;
  case 'doctor':
    await runDoctor();
    break;
  case 'verify':
    await runVerify();
    break;
  case 'relaunch':
    await runRelaunch();
    break;
  case 'uninstall':
    await runUninstall();
    break;
  case 'build-manifest':
    console.log(JSON.stringify({ ok: true, count: Object.keys(buildManifest(__dirname).files).length }, null, 2));
    break;
  default:
    console.log(`antigravity-quota-bar CLI

Usage:
  node install.mjs install    [--channel auto|stable|insiders] [--target-dir <dir>] [--sync-user]
  node install.mjs update     [--check] [--ref <branch|tag>] [--channel auto|stable|insiders] [--target-dir <dir>]
  node install.mjs rollback   [--target-dir <dir>]
  node install.mjs doctor     [--channel auto|stable|insiders] [--target-dir <dir>]
  node install.mjs verify     [--channel auto|stable|insiders] [--target-dir <dir>]
  node install.mjs relaunch   [--channel auto|stable|insiders] [--force] [--target-dir <dir>]
  node install.mjs uninstall  [--target-dir <dir>]`);
    break;
}
