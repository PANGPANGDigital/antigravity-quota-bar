/**
 * core/daemon/cdp-relaunch.mjs — M2 Cold-Start Opt-In CDP Relay for Antigravity 2.33.0+
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  NON_HOST_CMD_RE,
  isPidAlive,
  parsePosixEtimeSeconds,
  readPortFromFile,
  sleepSync,
  stripUtf8Bom
} from '../shared.mjs';

export const CDP_RELAUNCH_GUARD_FILE = path.join(os.tmpdir(), 'ag-quota-cdp-relaunch-guard.json');

function readJsonGuardSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return {};
  }
}

export function evaluateColdStartDecision({
  proc,
  hasActivePort = false,
  hasActiveWal = false,
  guard = {},
  nowMs = Date.now(),
  isIgnored = false
}) {
  if (!proc || proc.hasCdpFlag || isIgnored || hasActivePort) {
    return { action: 'skip', reason: 'already-ready-or-ignored' };
  }
  const maxWindowSec = proc.hasUpdatedFlag ? 25 : 12;
  if (!Number.isFinite(proc.elapsedSec) || proc.elapsedSec > maxWindowSec) {
    return { action: 'exempt', reason: 'uptime-exceeded', maxWindowSec };
  }
  if (hasActiveWal) {
    return { action: 'exempt', reason: 'active-wal-write' };
  }
  const handledPids = Array.isArray(guard.handledPids) ? guard.handledPids.map(Number).filter(Boolean) : [];
  const lastAt = Number(guard.lastRelaunchAtMs) || 0;
  const lastAttachedAt = Number(guard.lastAttachedAtMs) || 0;
  const cooldownMs = lastAt > 0 && lastAttachedAt >= lastAt ? 3000 : 60000;
  if (handledPids.includes(proc.pid) || (lastAt > 0 && nowMs - lastAt < cooldownMs)) {
    return { action: 'exempt', reason: 'cooldown-active' };
  }
  return { action: 'relaunch', reason: proc.hasUpdatedFlag ? 'cold-start-post-update' : 'cold-start-unflagged' };
}

export function isActiveWalForProcess(conversationsDir, { windowSec = 15, procElapsedSec = Infinity, nowMs = Date.now() } = {}) {
  if (!conversationsDir || (Number.isFinite(procElapsedSec) && procElapsedSec < 4)) return false;
  const windowMs = windowSec * 1000;
  const procStartMs = Number.isFinite(procElapsedSec) ? nowMs - procElapsedSec * 1000 : 0;
  try {
    if (!fs.existsSync(conversationsDir)) return false;
    for (const name of fs.readdirSync(conversationsDir)) {
      if (!name.endsWith('.db-wal')) continue;
      const st = fs.statSync(path.join(conversationsDir, name), { throwIfNoEntry: false });
      if (!st || st.size <= 4096 || nowMs - st.mtimeMs >= windowMs) continue;
      if (procStartMs > 0 && st.mtimeMs <= procStartMs + 2500) continue;
      return true;
    }
  } catch {}
  return false;
}

export function createCdpRelaunchController() {
  const ignoredUnflaggedHostPids = new Set();
  const exemptedHostPidByChannel = new Map();
  let isCdpRelaunching = false;

  function pruneStalePids() {
    for (const pid of [...ignoredUnflaggedHostPids]) {
      if (!isPidAlive(pid)) ignoredUnflaggedHostPids.delete(pid);
    }
    for (const [ch, pid] of [...exemptedHostPidByChannel.entries()]) {
      if (!isPidAlive(pid)) exemptedHostPidByChannel.delete(ch);
    }
  }

  function probeRunningHostProcesses(channelMode = 'auto') {
    const allowStable = channelMode !== 'insiders';
    const allowInsiders = channelMode !== 'stable';
    if (process.platform === 'darwin') {
      const res = spawnSync('ps', ['-axo', 'pid=,etime=,command='], { encoding: 'utf8', timeout: 2500 });
      if (res.status !== 0 || !res.stdout) return [];
      const found = [];
      for (const line of String(res.stdout).split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
        if (!m) continue;
        const pid = parseInt(m[1], 10);
        const etimeRaw = m[2];
        const cmd = m[3];
        if (!pid || NON_HOST_CMD_RE.test(cmd) || /Helper(?:\s|\.|\/)/i.test(cmd)) continue;
        const appMatch = cmd.match(
          /^(\S.*?\/Antigravity(?:\s-\sInsiders)?\.app)\/Contents\/MacOS\/(Antigravity(?:\s-\sInsiders)?)(?:\s|$)/
        );
        if (!appMatch) continue;
        const ch = /Insiders/i.test(appMatch[2]) ? 'insiders' : 'stable';
        if ((ch === 'stable' && !allowStable) || (ch === 'insiders' && !allowInsiders)) continue;
        found.push({
          pid,
          channel: ch,
          elapsedSec: parsePosixEtimeSeconds(etimeRaw),
          appPath: appMatch[1],
          exePath: `${appMatch[1]}/Contents/MacOS/${appMatch[2]}`,
          hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/.test(cmd),
          hasUpdatedFlag: /--updated(?:\s|$)/.test(cmd)
        });
      }
      return found;
    }
    return [];
  }

  function markCdpAttached() {
    try {
      const guard = readJsonGuardSafe(CDP_RELAUNCH_GUARD_FILE);
      guard.lastAttachedAtMs = Date.now();
      fs.writeFileSync(CDP_RELAUNCH_GUARD_FILE, JSON.stringify(guard, null, 2) + '\n', 'utf8');
    } catch {}
  }

  async function maybeRelayColdStart(activeConfig, endpoints, reachableChannels) {
    if (isCdpRelaunching || !activeConfig.enabled) return false;
    pruneStalePids();
    const procs = probeRunningHostProcesses(activeConfig.channel);
    if (procs.length === 0) return false;

    const guard = readJsonGuardSafe(CDP_RELAUNCH_GUARD_FILE);
    for (const proc of procs) {
      const ep = endpoints.find((e) => e.channel === proc.channel);
      const hasActivePort = Boolean((reachableChannels && reachableChannels.has(proc.channel)) || (ep && readPortFromFile(ep.portFile)));
      const hasActiveWal = ep ? isActiveWalForProcess(ep.conversationsDir, { procElapsedSec: proc.elapsedSec }) : false;
      const decision = evaluateColdStartDecision({
        proc,
        hasActivePort,
        hasActiveWal,
        guard,
        isIgnored: ignoredUnflaggedHostPids.has(proc.pid)
      });
      if (decision.action === 'exempt') {
        ignoredUnflaggedHostPids.add(proc.pid);
        exemptedHostPidByChannel.set(proc.channel, proc.pid);
        continue;
      }
      if (decision.action !== 'relaunch') continue;
      if (process.platform === 'darwin' && proc.appPath) {
        isCdpRelaunching = true;
        try {
          const nextHandled = Array.from(new Set([...(Array.isArray(guard.handledPids) ? guard.handledPids.slice(-15) : []), proc.pid]));
          fs.writeFileSync(
            CDP_RELAUNCH_GUARD_FILE,
            JSON.stringify({ lastRelaunchAtMs: Date.now(), lastChannel: proc.channel, reason: decision.reason, handledPids: nextHandled }, null, 2) + '\n',
            'utf8'
          );
          spawnSync('osascript', ['-e', `tell application "${proc.appPath}" to quit`], { stdio: 'ignore', timeout: 3000 });
          for (let i = 0; i < 20 && isPidAlive(proc.pid); i++) sleepSync(100);
          if (isPidAlive(proc.pid)) {
            try { process.kill(proc.pid, 'SIGTERM'); } catch {}
            for (let i = 0; i < 25 && isPidAlive(proc.pid); i++) sleepSync(100);
          }
          sleepSync(200);
          spawnSync('/usr/bin/open', ['-a', proc.appPath, '--args', '--remote-debugging-port=0'], { stdio: 'ignore', timeout: 5000 });
          return true;
        } finally {
          isCdpRelaunching = false;
        }
      }
    }
    return false;
  }

  return { maybeRelayColdStart, markCdpAttached };
}
