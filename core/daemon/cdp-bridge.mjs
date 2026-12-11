/**
 * core/daemon/cdp-bridge.mjs — Lightweight CDP Target Manager & Dual-Source Quota Pusher
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  isAllowedOrigin as sharedIsAllowedOrigin,
  readPortFromFile,
  fetchTargetsFromPort,
  isConfirmedDaemonPid,
  isPidAlive,
  findRunningDaemonPids,
  getDaemonPidCandidateDirs,
  terminateDaemonPids
} from '../shared.mjs';
import { createCdpRelaunchController } from './cdp-relaunch.mjs';
import { ROOT_DIR } from './paths.mjs';
import { checkForUpdates, applyPluginUpdate } from './updater.mjs';

const DAEMON_EXTRA_PATTERNS = ['antigravity-quota-daemon.mjs'];
const DAEMON_PID_PREFIX = 'ag-quota-daemon-';

export function acquireDaemonPidLock(cliChannel = null, runOnce = false, onShutdown = null) {
  if (runOnce) {
    return { pidFile: null, ownerPid: process.pid, isOwner: () => true, release: () => {} };
  }
  const pidDir = os.tmpdir();
  const pidFile = path.join(pidDir, `${DAEMON_PID_PREFIX}${cliChannel || 'default'}.pid`);
  const scanDirs = getDaemonPidCandidateDirs({ platform: process.platform, tmpDir: pidDir });

  const selfExclude = [process.pid, process.ppid].filter((p) => Number.isInteger(p) && p > 0);
  try {
    const oldPids = new Set();
    for (const dir of scanDirs) {
      if (!dir || !fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith(DAEMON_PID_PREFIX) && f.endsWith('.pid')) {
          const p = parseInt(fs.readFileSync(path.join(dir, f), 'utf8').trim(), 10);
          if (Number.isInteger(p) && p > 0 && !selfExclude.includes(p) && isConfirmedDaemonPid(p, DAEMON_EXTRA_PATTERNS, { excludePids: selfExclude })) {
            oldPids.add(p);
          }
        }
      }
    }
    for (const p of findRunningDaemonPids({ excludePids: selfExclude, extraPatterns: DAEMON_EXTRA_PATTERNS })) {
      oldPids.add(p);
    }
    if (oldPids.size > 0) terminateDaemonPids([...oldPids], { excludePids: selfExclude });
    fs.writeFileSync(pidFile, String(process.pid), 'utf8');
  } catch {}

  const isOwner = () => {
    try {
      return parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10) === process.pid;
    } catch {
      return false;
    }
  };
  const release = () => {
    try {
      if (isOwner()) fs.unlinkSync(pidFile);
    } catch {}
  };
  const shutdown = () => {
    try { if (typeof onShutdown === 'function') onShutdown(); } catch {}
    release();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', release);

  return { pidFile, ownerPid: process.pid, isOwner, release };
}

export function trimDaemonLogsIfNeeded(runOnce = false) {
  if (runOnce) return;
  for (const logPath of ['/tmp/antigravity-quota-daemon.log', '/tmp/antigravity-quota-daemon.err']) {
    try {
      const st = fs.statSync(logPath, { throwIfNoEntry: false });
      if (st && st.size > 2 * 1024 * 1024) {
        const raw = fs.readFileSync(logPath, 'utf8');
        fs.writeFileSync(logPath, raw.slice(-128 * 1024), 'utf8');
      }
    } catch {}
  }
}

export function createCdpManager({ bundleCtrl, runOnce = false, getPidLock = () => null, onSuperseded = null }) {
  const attachedTargets = new Map();
  const attachingTargets = new Set();
  const skippedTargets = new Map();
  const cdpRelaunchCtrl = createCdpRelaunchController();
  let lastUsageMonitorSig = '';
  let cachedUmSnapshot = null;

  const checkLockOwnership = () => {
    if (runOnce) return true;
    const lock = typeof getPidLock === 'function' ? getPidLock() : null;
    if (lock && !lock.isOwner()) {
      if (typeof onSuperseded === 'function') onSuperseded();
      return false;
    }
    return true;
  };

  function closeAll() {
    for (const entry of attachedTargets.values()) {
      try { entry.ws.close(); } catch {}
    }
    attachedTargets.clear();
  }

  async function disposeAll() {
    const tasks = [];
    for (const entry of attachedTargets.values()) {
      if (entry.hostConfirmed && typeof entry.dispose === 'function') {
        tasks.push(entry.dispose().catch(() => {}));
      }
    }
    await Promise.race([Promise.all(tasks), new Promise((r) => setTimeout(r, 1200))]);
    closeAll();
  }

  function attachTarget(target, endpoint) {
    if (!target?.id || !target?.webSocketDebuggerUrl) return Promise.resolve(false);
    if (attachedTargets.has(target.id) || attachingTargets.has(target.id)) return Promise.resolve(false);
    attachingTargets.add(target.id);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        attachingTargets.delete(target.id);
        resolve(ok);
      };
      const attachTimeout = setTimeout(() => finish(false), 6000);

      try {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        let msgId = 1;
        let evalScriptId = null;
        let hostConfirmed = false;
        const pendingCallbacks = new Map();

        const send = (method, params = {}) =>
          new Promise((res) => {
            if (ws.readyState !== WebSocket.OPEN) return res(null);
            const id = msgId++;
            const t = setTimeout(() => {
              pendingCallbacks.delete(id);
              res(null);
            }, 2500);
            pendingCallbacks.set(id, (m) => {
              clearTimeout(t);
              res(m);
            });
            ws.send(JSON.stringify({ id, method, params }));
          });

        const verifyHostTarget = async () => {
          const probe = await send('Runtime.evaluate', {
            expression: `(() => Boolean(
              (window.location && window.location.protocol === 'vscode-file:') ||
              (window.__APP_CONFIG__ && window.__APP_CONFIG__.productName === 'antigravity') ||
              (window.electronNative && (
                typeof window.electronNative.setTitleBarOverlay === 'function' ||
                typeof window.electronNative.getZoomLevel === 'function'
              )) ||
              document.querySelector('[data-testid="settings-button"], [id="antigravity.agentSidePanelInputBox"]')
            ))()`,
            returnByValue: true
          });
          if (!probe) return { isHost: false, timedOut: true };
          return { isHost: probe?.result?.result?.value === true, timedOut: false };
        };

        const updateNewDocScript = async () => {
          if (!hostConfirmed) return;
          const { activeConfig, cachedInjectScript } = bundleCtrl.getState();
          if (evalScriptId) {
            await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: evalScriptId });
            evalScriptId = null;
          }
          if (activeConfig.enabled) {
            const r = await send('Page.addScriptToEvaluateOnNewDocument', { source: cachedInjectScript });
            if (r?.result?.identifier) evalScriptId = r.result.identifier;
          }
        };

        const inject = async () => {
          if (!hostConfirmed || !checkLockOwnership()) return false;
          const { cachedInjectScript, cachedPatchVersion } = bundleCtrl.getState();
          const res = await send('Runtime.evaluate', { expression: cachedInjectScript, returnByValue: true });
          if (res?.error || res?.result?.exceptionDetails) {
            console.error(`[QuotaBar] Injection failed on ${target.id}:`, res?.error || res?.result?.exceptionDetails);
            return false;
          }
          console.log(`[QuotaBar] Injected (${cachedPatchVersion}) into ${target.id} [${endpoint.channel}]`);
          return true;
        };

        const pushUsageMonitorSnapshot = async (snap) => {
          if (!hostConfirmed || !snap || ws.readyState !== WebSocket.OPEN) return;
          const payload = JSON.stringify(snap).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
          await send('Runtime.evaluate', {
            expression: `if (typeof window.__agq_on_usage_monitor_snapshot === 'function') { window.__agq_on_usage_monitor_snapshot(${payload}); }`,
            returnByValue: false
          });
        };

        const dispose = async () => {
          if (!hostConfirmed || ws.readyState !== WebSocket.OPEN) return;
          if (evalScriptId) {
            await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: evalScriptId });
            evalScriptId = null;
          }
          await send('Runtime.evaluate', {
            expression: `(() => {
              if (Array.isArray(window.__agq_cleanup_fns)) {
                for (const fn of window.__agq_cleanup_fns.splice(0)) {
                  try { if (typeof fn === 'function') fn(); } catch {}
                }
              }
              for (const id of ['agq-quota-style', 'agq-quota', 'agq-quota-popover']) {
                document.getElementById(id)?.remove();
              }
              window.__agq_body_ready = false;
              window.__agq_patch_version = null;
            })()`,
            returnByValue: false
          });
        };

        const checkAndInject = async () => {
          if (!hostConfirmed || !checkLockOwnership()) return;
          const { activeConfig, cachedPatchVersion } = bundleCtrl.getState();
          const checkRes = await send('Runtime.evaluate', {
            expression: `(window.__agq_patch_version === ${JSON.stringify(cachedPatchVersion)} && (${JSON.stringify(!activeConfig.enabled)} || (window.__agq_body_ready === true && !!document.getElementById("agq-quota-style"))))`,
            returnByValue: true
          });
          if (checkRes?.result?.result?.value !== true) {
            await inject();
          }
        };

        ws.addEventListener('open', async () => {
          await send('Page.enable');
          await send('Runtime.enable');
          const { isHost, timedOut } = await verifyHostTarget();
          if (!isHost) {
            skippedTargets.set(target.id, { atMs: Date.now(), timedOut });
            try { ws.close(); } catch {}
            clearTimeout(attachTimeout);
            finish(false);
            return;
          }
          skippedTargets.delete(target.id);
          hostConfirmed = true;
          const ref = attachedTargets.get(target.id);
          if (ref) ref.hostConfirmed = true;
          cdpRelaunchCtrl.markCdpAttached();

          await send('Runtime.addBinding', { name: '__agqUpdateConfig' });
          await send('Runtime.addBinding', { name: '__agqRequestUsageMonitorQuota' });
          await send('Runtime.addBinding', { name: '__agqCheckUpdate' });
          await send('Runtime.addBinding', { name: '__agqApplyUpdate' });
          await updateNewDocScript();
          const ok = await inject();
          if (cachedUmSnapshot && cachedUmSnapshot.ok) {
            await pushUsageMonitorSnapshot(cachedUmSnapshot);
          }
          clearTimeout(attachTimeout);
          finish(ok);
        });

        ws.addEventListener('message', (event) => {
          try {
            const msg = JSON.parse(String(event.data));
            if (msg.id && pendingCallbacks.has(msg.id)) {
              const cb = pendingCallbacks.get(msg.id);
              pendingCallbacks.delete(msg.id);
              cb(msg);
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && hostConfirmed) {
              if (msg.params?.name === '__agqUpdateConfig') {
                let req = {};
                try { req = JSON.parse(String(msg.params.payload || '{}')); } catch {}
                const reqId = String(req.reqId || '');
                const patch = req.patch && typeof req.patch === 'object' ? req.patch : {};
                const wasEnabled = bundleCtrl.getState().activeConfig.enabled;
                const writeRes = bundleCtrl.updateUserConfig(patch);
                void (async () => {
                  if (writeRes.ok) {
                    const nextEnabled = bundleCtrl.getState().activeConfig.enabled;
                    for (const entry of attachedTargets.values()) {
                      if (!entry.hostConfirmed) continue;
                      await entry.updateNewDocScript();
                      if (wasEnabled !== nextEnabled) {
                        await entry.inject();
                      }
                    }
                  }
                  const outJson = JSON.stringify(writeRes).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
                  await send('Runtime.evaluate', {
                    expression: `if (typeof window.__agq_on_config_saved === 'function') { window.__agq_on_config_saved(${JSON.stringify(reqId)}, ${outJson}); }`,
                    returnByValue: false
                  });
                })();
                return;
              }
              if (msg.params?.name === '__agqRequestUsageMonitorQuota') {
                const snap = bundleCtrl.getUsageMonitorSnapshot();
                cachedUmSnapshot = snap;
                lastUsageMonitorSig = snap.sig;
                void pushUsageMonitorSnapshot(snap);
                return;
              }
              if (msg.params?.name === '__agqCheckUpdate') {
                let req = {};
                try { req = JSON.parse(String(msg.params.payload || '{}')); } catch {}
                const reqId = String(req.reqId || '');
                void (async () => {
                  const res = await checkForUpdates({ targetDir: ROOT_DIR });
                  const outJson = JSON.stringify(res).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
                  await send('Runtime.evaluate', {
                    expression: `if (typeof window.__agq_on_update_checked === 'function') { window.__agq_on_update_checked(${JSON.stringify(reqId)}, ${outJson}); }`,
                    returnByValue: false
                  });
                })();
                return;
              }
              if (msg.params?.name === '__agqApplyUpdate') {
                let req = {};
                try { req = JSON.parse(String(msg.params.payload || '{}')); } catch {}
                const reqId = String(req.reqId || '');
                const ref = typeof req.ref === 'string' && req.ref.trim() ? req.ref.trim() : undefined;
                void (async () => {
                  const res = await applyPluginUpdate({ targetDir: ROOT_DIR, ref, scheduleRestart: true });
                  const outJson = JSON.stringify(res).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
                  await send('Runtime.evaluate', {
                    expression: `if (typeof window.__agq_on_update_applied === 'function') { window.__agq_on_update_applied(${JSON.stringify(reqId)}, ${outJson}); }`,
                    returnByValue: false
                  });
                })();
                return;
              }
            }
            if (msg.method === 'Page.frameNavigated' && !msg.params?.frame?.parentId && hostConfirmed) {
              setTimeout(() => { void inject(); }, 180);
            }
          } catch {}
        });

        ws.addEventListener('close', () => {
          clearTimeout(attachTimeout);
          attachedTargets.delete(target.id);
          finish(false);
        });
        ws.addEventListener('error', () => {
          clearTimeout(attachTimeout);
          attachedTargets.delete(target.id);
          finish(false);
        });

        attachedTargets.set(target.id, {
          ws,
          endpoint,
          hostConfirmed: false,
          inject,
          dispose,
          updateNewDocScript,
          checkAndInject,
          pushUsageMonitorSnapshot
        });
      } catch {
        clearTimeout(attachTimeout);
        finish(false);
      }
    });
  }

  async function sync() {
    if (!checkLockOwnership()) return;
    const bundleChanged = bundleCtrl.rebuildBundleIfNeeded();
    const { activeConfig } = bundleCtrl.getState();

    // Poll usage-monitor snapshot file for updates
    const umSnap = bundleCtrl.getUsageMonitorSnapshot();
    const umChanged = umSnap.sig !== lastUsageMonitorSig;
    if (umChanged) {
      lastUsageMonitorSig = umSnap.sig;
      cachedUmSnapshot = umSnap;
    }

    if (bundleChanged) {
      for (const entry of attachedTargets.values()) {
        if (!entry.hostConfirmed) continue;
        await entry.updateNewDocScript();
        await entry.inject();
      }
    } else if (umChanged && umSnap.ok) {
      for (const entry of attachedTargets.values()) {
        if (!entry.hostConfirmed) continue;
        await entry.pushUsageMonitorSnapshot(umSnap);
      }
    }

    const reachableChannels = new Set();
    const allDiscovered = [];
    for (const ep of activeConfig.endpoints || []) {
      const ports = [];
      const pfPort = readPortFromFile(ep.portFile);
      if (pfPort) ports.push(pfPort);
      if (ep.fallbackPort && !ports.includes(ep.fallbackPort)) ports.push(ep.fallbackPort);

      for (const port of ports) {
        const targets = await fetchTargetsFromPort(port);
        if (!Array.isArray(targets) || targets.length === 0) continue;
        reachableChannels.add(ep.channel);
        for (const t of targets) {
          if (
            t &&
            t.type === 'page' &&
            t.webSocketDebuggerUrl &&
            t.url &&
            !t.url.startsWith('devtools://') &&
            !(t.title || '').includes('Launchpad') &&
            sharedIsAllowedOrigin(t.url, activeConfig.allowedOrigins)
          ) {
            allDiscovered.push({ target: t, endpoint: ep });
          }
        }
        break;
      }
    }

    if (!runOnce) {
      await cdpRelaunchCtrl.maybeRelayColdStart(activeConfig, activeConfig.endpoints || [], reachableChannels);
    }

    for (const { target, endpoint } of allDiscovered) {
      const skipped = skippedTargets.get(target.id);
      if (skipped && Date.now() - skipped.atMs < 15000) continue;
      if (!attachedTargets.has(target.id)) {
        await attachTarget(target, endpoint);
      } else {
        const entry = attachedTargets.get(target.id);
        if (entry?.hostConfirmed) await entry.checkAndInject();
      }
    }
  }

  return {
    sync,
    closeAll,
    disposeAll,
    getNextSyncDelayMs: () => (attachedTargets.size > 0 ? 3000 : 2000)
  };
}
