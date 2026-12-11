/**
 * core/installer/env.mjs — Antigravity Environment Detection, argv.json Patcher & Live CDP Probe
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  isAllowedOrigin,
  fetchTargetsFromPort,
  inspectJsoncRootObject
} from '../shared.mjs';
import { readHostVersionAndProcesses } from './cdp-launch.mjs';

export function resolveCdpStatus({ runningProcesses = [], channels = {}, portFileExists = false }) {
  if (runningProcesses.length > 0) {
    const anyReady = runningProcesses.some(
      (p) => p.hasCdpFlag || Boolean(channels[p.channel]?.portFileExists)
    );
    return anyReady ? 'ready' : 'missing_opt_in_flag';
  }
  if (portFileExists) return 'stale_port_file';
  return 'app_not_running';
}

export async function detectEnvironment(channel = 'auto') {
  const nodeVer = process.versions.node;
  const [major, minor] = nodeVer.split('.').map((n) => parseInt(n, 10));
  const nodeMinOk = major > 22 || (major === 22 && minor >= 13);

  const home = os.homedir();
  const checkSingleChannel = (ch) => {
    const isInsiders = ch === 'insiders';
    const appDirName = isInsiders ? 'Antigravity - Insiders' : 'Antigravity';
    const dotDir = path.join(home, isInsiders ? '.antigravity-insiders' : '.antigravity');
    let portFile;
    let appPath;
    if (process.platform === 'darwin') {
      portFile = path.join(home, 'Library/Application Support', appDirName, 'DevToolsActivePort');
      appPath = isInsiders ? '/Applications/Antigravity - Insiders.app' : '/Applications/Antigravity.app';
    } else if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData/Roaming');
      portFile = path.join(appData, appDirName, 'DevToolsActivePort');
      appPath = '';
    } else {
      const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
      portFile = path.join(xdg, appDirName, 'DevToolsActivePort');
      appPath = '';
    }
    const portFileExists = fs.existsSync(portFile);
    const appExists = appPath
      ? fs.existsSync(appPath)
      : portFileExists || fs.existsSync(path.dirname(portFile)) || fs.existsSync(dotDir);
    return { channel: ch, appExists, portFile, portFileExists };
  };

  const primaryChannel = channel === 'insiders' ? 'insiders' : 'stable';
  const stableInfo = checkSingleChannel('stable');
  const insidersInfo = checkSingleChannel('insiders');
  const chInfo = primaryChannel === 'insiders' ? insidersInfo : stableInfo;
  const channelsMap = { stable: stableInfo, insiders: insidersInfo };

  const hostRuntime = readHostVersionAndProcesses(channel);
  const portFileExists =
    channel === 'stable'
      ? stableInfo.portFileExists
      : channel === 'insiders'
      ? insidersInfo.portFileExists
      : hostRuntime.runningProcesses.length > 0
      ? hostRuntime.runningProcesses.some((p) => channelsMap[p.channel]?.portFileExists)
      : stableInfo.portFileExists || insidersInfo.portFileExists;

  const cdpStatus = resolveCdpStatus({
    runningProcesses: hostRuntime.runningProcesses,
    channels: channelsMap,
    portFileExists
  });

  const activeRunningChannel = hostRuntime.runningProcesses[0]?.channel || primaryChannel;
  const preferredPortFile =
    channelsMap[activeRunningChannel]?.portFile ||
    (chInfo.portFileExists ? chInfo.portFile : insidersInfo.portFileExists ? insidersInfo.portFile : chInfo.portFile);

  return {
    nodeVer,
    major,
    minor,
    nodeMinOk,
    channel,
    appExists: chInfo.appExists || insidersInfo.appExists || hostRuntime.runningProcesses.length > 0,
    appVersion: hostRuntime.appVersion,
    cdpStatus,
    runningProcesses: hostRuntime.runningProcesses,
    portFile: preferredPortFile,
    portFileExists,
    channels: channelsMap
  };
}

export function ensureArgvRemoteDebugging(channel = 'auto') {
  const home = os.homedir();
  const dirs =
    channel === 'insiders'
      ? ['.antigravity-insiders']
      : channel === 'stable'
      ? ['.antigravity']
      : ['.antigravity', '.antigravity-insiders'];

  const results = [];
  for (const d of dirs) {
    const defaultPort = d === '.antigravity-insiders' ? 9223 : 9222;
    const argvDir = path.join(home, d);
    const argvPath = path.join(argvDir, 'argv.json');
    if (!fs.existsSync(argvDir)) continue;
    try {
      if (!fs.existsSync(argvPath)) {
        fs.writeFileSync(argvPath, JSON.stringify({ 'remote-debugging-port': defaultPort }, null, 2) + '\n', 'utf8');
        results.push({ path: argvPath, port: defaultPort, action: 'created' });
        continue;
      }
      const raw = fs.readFileSync(argvPath, 'utf8');
      const parsedInfo = inspectJsoncRootObject(raw);
      if (parsedInfo.hasRemoteDebuggingPort) {
        results.push({ path: argvPath, action: 'already-present' });
        continue;
      }
      if (parsedInfo.openBraceIdx !== -1 && parsedInfo.closeBraceIdx > parsedInfo.openBraceIdx) {
        const afterOpen = raw.slice(parsedInfo.openBraceIdx + 1);
        const comma = parsedInfo.hasTopProps ? ',' : '';
        const trailingNl = afterOpen.startsWith('\n') || afterOpen.startsWith('\r') ? '' : '\n';
        const patched =
          raw.slice(0, parsedInfo.openBraceIdx + 1) +
          `\n\t"remote-debugging-port": ${defaultPort}${comma}${trailingNl}` +
          afterOpen;
        fs.writeFileSync(argvPath, patched, 'utf8');
        results.push({ path: argvPath, port: defaultPort, action: 'patched' });
      }
    } catch (e) {
      results.push({ path: argvPath, action: 'skipped', error: e.message });
    }
  }
  return results;
}

export async function inspectLiveWindow(portFileOrEnv, fallbackPort = 9222) {
  const candidateFiles = [];
  const candidatePorts = [];

  if (portFileOrEnv && typeof portFileOrEnv === 'object' && portFileOrEnv.channels) {
    if (portFileOrEnv.portFile) candidateFiles.push(portFileOrEnv.portFile);
    if (portFileOrEnv.channels.stable?.portFile) candidateFiles.push(portFileOrEnv.channels.stable.portFile);
    if (portFileOrEnv.channels.insiders?.portFile) candidateFiles.push(portFileOrEnv.channels.insiders.portFile);
    if (portFileOrEnv.channels.stable?.appExists !== false) candidatePorts.push(9222);
    if (portFileOrEnv.channels.insiders?.appExists) candidatePorts.push(9223);
  } else if (typeof portFileOrEnv === 'string' && portFileOrEnv) {
    candidateFiles.push(portFileOrEnv);
    if (fallbackPort > 0) candidatePorts.push(fallbackPort);
  } else if (fallbackPort > 0) {
    candidatePorts.push(fallbackPort);
  }

  for (const pf of candidateFiles) {
    try {
      if (pf && fs.existsSync(pf)) {
        const p = parseInt(fs.readFileSync(pf, 'utf8').trim().split(/\r?\n/)[0], 10);
        if (Number.isFinite(p) && p > 0) candidatePorts.unshift(p);
      }
    } catch {}
  }

  const ports = [...new Set(candidatePorts)];
  for (const port of ports) {
    const targets = await fetchTargetsFromPort(port, 600);
    if (!Array.isArray(targets) || targets.length === 0) continue;
    const pages = targets.filter(
      (t) =>
        t &&
        t.type === 'page' &&
        t.webSocketDebuggerUrl &&
        t.url &&
        !t.url.startsWith('devtools://') &&
        !(t.title || '').includes('Launchpad') &&
        isAllowedOrigin(t.url)
    );
    for (const candidate of pages) {
      const state = await new Promise((resolve) => {
        const ws = new WebSocket(candidate.webSocketDebuggerUrl);
        const timer = setTimeout(() => {
          try { ws.close(); } catch {}
          resolve(null);
        }, 2000);
        ws.addEventListener('open', () => {
          ws.send(
            JSON.stringify({
              id: 1,
              method: 'Runtime.evaluate',
              params: {
                expression: `(() => ({
                  __isHost: !!(
                    (window.location && window.location.protocol === 'vscode-file:') ||
                    (window.__APP_CONFIG__ && window.__APP_CONFIG__.productName === 'antigravity') ||
                    (window.electronNative && (
                      typeof window.electronNative.setTitleBarOverlay === 'function' ||
                      typeof window.electronNative.getZoomLevel === 'function'
                    )) ||
                    document.querySelector('[data-testid="settings-button"], [id="antigravity.agentSidePanelInputBox"]')
                  ),
                  version: window.__agq_patch_version || null,
                  bodyReady: window.__agq_body_ready === true,
                  hasStyle: !!document.getElementById('agq-quota-style'),
                  quotaMounted: !!document.getElementById('agq-quota'),
                  quotaInfo: typeof window.__agq_quota_status === 'function' ? window.__agq_quota_status() : null
                }))()`,
                returnByValue: true
              }
            })
          );
        });
        ws.addEventListener('message', (ev) => {
          try {
            const msg = JSON.parse(String(ev.data));
            if (msg.id === 1) {
              clearTimeout(timer);
              ws.close();
              resolve(msg.result?.result?.value || null);
            }
          } catch {}
        });
        ws.addEventListener('error', () => {
          clearTimeout(timer);
          resolve(null);
        });
      });
      if (state && state.__isHost) {
        return {
          reachable: true,
          port,
          targetId: candidate.id,
          title: candidate.title || '',
          url: candidate.url || '',
          state
        };
      }
    }
  }
  return { reachable: false };
}
