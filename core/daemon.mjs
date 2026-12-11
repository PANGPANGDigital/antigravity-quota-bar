#!/usr/bin/env node
/**
 * antigravity-quota-bar · Lightweight CDP Sidebar Quota Daemon (core/daemon.mjs)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDaemonCliArgs, createBundleController } from './daemon/paths.mjs';
import { acquireDaemonPidLock, trimDaemonLogsIfNeeded, createCdpManager } from './daemon/cdp-bridge.mjs';

const __filename = fileURLToPath(import.meta.url);
const cliOpts = parseDaemonCliArgs(process.argv.slice(2));
const bundleCtrl = createBundleController({ cliChannel: cliOpts.cliChannel });

let activePidLock = null;
let syncTimer = null;
let daemonStopping = false;

function stopSyncLoop() {
  daemonStopping = true;
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
}

const cdpManager = createCdpManager({
  bundleCtrl,
  runOnce: cliOpts.runOnce,
  getPidLock: () => activePidLock,
  onSuperseded: () => {
    stopSyncLoop();
    process.exit(0);
  }
});

function scheduleNextSync() {
  if (daemonStopping || cliOpts.runOnce) return;
  const delay = cdpManager.getNextSyncDelayMs();
  syncTimer = setTimeout(async () => {
    syncTimer = null;
    if (daemonStopping) return;
    try {
      await cdpManager.sync();
    } finally {
      scheduleNextSync();
    }
  }, delay);
}

export async function startDaemon() {
  if (globalThis.__agq_daemon_started) return;
  globalThis.__agq_daemon_started = true;

  activePidLock = acquireDaemonPidLock(cliOpts.cliChannel, cliOpts.runOnce, () => {
    stopSyncLoop();
    cdpManager.closeAll();
  });
  trimDaemonLogsIfNeeded(cliOpts.runOnce);
  bundleCtrl.rebuildBundleIfNeeded();

  if (!cliOpts.runOnce && process.env.QUOTA_BAR_MCP_SUPERVISED === '1' && process.stdin) {
    let stdinBuf = '';
    const handleDispose = () => {
      stopSyncLoop();
      void cdpManager.disposeAll().finally(() => {
        activePidLock?.release?.();
        process.exit(0);
      });
    };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      stdinBuf += chunk;
      if (stdinBuf.includes('SHUTDOWN_DISPOSE')) {
        handleDispose();
      }
    });
    process.stdin.on('end', handleDispose);
    process.stdin.resume();
  }

  const { activeConfig, cachedPatchVersion } = bundleCtrl.getState();
  console.log(
    `[Antigravity Quota Bar] Started (${cachedPatchVersion}) | style=${activeConfig.quotaStyle}/${activeConfig.quotaOtherStyle} | source=${activeConfig.quotaSource} | lang=${activeConfig.language}`
  );

  await cdpManager.sync();
  if (cliOpts.runOnce) {
    cdpManager.closeAll();
    process.exit(0);
  } else {
    scheduleNextSync();
  }
}

const invokedArg = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isDirectDaemon =
  invokedArg === path.resolve(__filename) || path.basename(invokedArg) === 'antigravity-quota-daemon.mjs';

if (process.env.AGQ_DAEMON_LIBRARY !== '1' && isDirectDaemon) {
  await startDaemon();
}
