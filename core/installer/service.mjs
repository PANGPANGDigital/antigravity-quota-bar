/**
 * core/installer/service.mjs — Cross-Platform Daemon Service Manager (isolated for quota-bar)
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync, spawn, spawnSync } from 'node:child_process';
import {
  findRunningDaemonPids,
  getDaemonPidCandidateDirs,
  inspectDaemonPidStatus,
  isPidAlive,
  resolveStableNodeExecPath,
  sleepSync,
  terminateDaemonPids
} from '../shared.mjs';

export const SERVICE_IDS = Object.freeze({
  installDirName: 'quota-bar',
  wrapperFileName: 'antigravity-quota-daemon.mjs',
  pidPrefix: 'ag-quota-daemon-',
  macLabel: 'com.antigravity.quota-bar',
  macLogOut: '/tmp/antigravity-quota-daemon.log',
  macLogErr: '/tmp/antigravity-quota-daemon.err',
  linuxUnit: 'antigravity-quota-bar.service',
  winTaskName: 'AntigravityQuotaBarDaemon',
  winVbsName: 'AntigravityQuotaBarDaemon.vbs'
});

const EXTRA_PATTERNS = ['antigravity-quota-daemon.mjs', 'quota-bar'];

function bootoutMacLabel(uid, label) {
  try {
    execSync(`launchctl bootout gui/${uid}/${label} 2>/dev/null || true`);
  } catch {}
  for (let i = 0; i < 12; i += 1) {
    try {
      execSync(`launchctl print gui/${uid}/${label} >/dev/null 2>&1`);
      sleepSync(150);
    } catch {
      break;
    }
  }
}

export function stopActiveSystemService() {
  if (process.platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    bootoutMacLabel(uid, SERVICE_IDS.macLabel);
  } else if (process.platform === 'linux') {
    try { execSync(`systemctl --user stop ${SERVICE_IDS.linuxUnit} 2>/dev/null || true`); } catch {}
  } else if (process.platform === 'win32') {
    try { spawnSync('schtasks', ['/End', '/TN', SERVICE_IDS.winTaskName], { stdio: 'ignore', windowsHide: true, timeout: 4000 }); } catch {}
  }
}

export function stopRunningDaemonProcesses({ excludePids = [process.pid] } = {}) {
  const pidDirs = getDaemonPidCandidateDirs();
  const excludeSet = new Set(excludePids.map(Number).filter((p) => Number.isInteger(p) && p > 0));
  const pidEntries = [];
  for (const dir of pidDirs) {
    try {
      if (!dir || !fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith(SERVICE_IDS.pidPrefix) && f.endsWith('.pid')) {
          const pidPath = path.join(dir, f);
          const pid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10);
          pidEntries.push({ pidPath, pid });
        }
      }
    } catch {}
  }

  const targetPids = new Set(
    findRunningDaemonPids({ excludePids: [...excludeSet], extraPatterns: EXTRA_PATTERNS })
  );
  for (const entry of pidEntries) {
    if (!Number.isInteger(entry.pid) || entry.pid <= 0 || excludeSet.has(entry.pid)) continue;
    if (!targetPids.has(entry.pid) && inspectDaemonPidStatus(entry.pid, EXTRA_PATTERNS, { excludePids: [...excludeSet] }) === 'daemon') {
      targetPids.add(entry.pid);
    }
  }

  const termRes = terminateDaemonPids([...targetPids], { excludePids: [...excludeSet] });
  const stillAlive = new Set(termRes.stillAlive || []);
  for (const { pidPath, pid } of pidEntries) {
    if (excludeSet.has(pid)) continue;
    if (!Number.isInteger(pid) || pid <= 0 || (!stillAlive.has(pid) && !isPidAlive(pid))) {
      try { fs.unlinkSync(pidPath); } catch {}
    }
  }
  return termRes.stopped || [];
}

export function registerSystemService(targetDir, wrapperDaemon) {
  const home = os.homedir();
  const nodeExecPath = resolveStableNodeExecPath();
  const fromManagedService =
    process.env.AGQ_FROM_DAEMON_UPDATER === '1' || process.argv.includes('--from-updater');
  if (!fromManagedService) {
    stopActiveSystemService();
    stopRunningDaemonProcesses();
  }

  if (process.platform === 'darwin') {
    const launchAgentsDir = path.join(home, 'Library', 'LaunchAgents');
    fs.mkdirSync(launchAgentsDir, { recursive: true });
    const label = SERVICE_IDS.macLabel;
    const activePlist = path.join(launchAgentsDir, `${label}.plist`);
    const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${nodeExecPath}</string>
        <string>--disable-warning=ExperimentalWarning</string>
        <string>${wrapperDaemon}</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>AbandonProcessGroup</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>2</integer>
    <key>StandardOutPath</key>
    <string>${SERVICE_IDS.macLogOut}</string>
    <key>StandardErrorPath</key>
    <string>${SERVICE_IDS.macLogErr}</string>
</dict>
</plist>
`;
    fs.writeFileSync(activePlist, plistContent, 'utf8');
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    if (fromManagedService) {
      try {
        execSync(`launchctl print gui/${uid}/${label} >/dev/null 2>&1`);
        const kick = spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${label}`], { stdio: 'ignore', timeout: 5000 });
        if (!kick?.error && kick?.status === 0) {
          return { platform: 'darwin', serviceFile: activePlist, label, nodeExecPath, restartedInPlace: true, runningNow: true };
        }
      } catch {}
      stopRunningDaemonProcesses();
    }
    bootoutMacLabel(uid, label);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        execSync(`launchctl bootstrap gui/${uid} "${activePlist}" 2>/dev/null || launchctl load -w "${activePlist}" 2>/dev/null`);
        break;
      } catch {
        sleepSync(250);
      }
    }
    try { execSync(`launchctl kickstart -k gui/${uid}/${label} 2>/dev/null || true`); } catch {}
    return { platform: 'darwin', serviceFile: activePlist, label, nodeExecPath, runningNow: true };
  }

  if (process.platform === 'linux') {
    const systemdDir = path.join(home, '.config', 'systemd', 'user');
    fs.mkdirSync(systemdDir, { recursive: true });
    const serviceFile = path.join(systemdDir, SERVICE_IDS.linuxUnit);
    const unitContent = `[Unit]
Description=Antigravity Quota Bar Daemon
After=default.target

[Service]
ExecStart="${nodeExecPath}" --disable-warning=ExperimentalWarning "${wrapperDaemon}"
Restart=always
RestartSec=3
KillMode=process

[Install]
WantedBy=default.target
`;
    fs.writeFileSync(serviceFile, unitContent, 'utf8');
    try {
      execSync(`systemctl --user daemon-reload && systemctl --user enable --now ${SERVICE_IDS.linuxUnit} && systemctl --user restart ${SERVICE_IDS.linuxUnit} 2>/dev/null || true`);
    } catch {}
    return { platform: 'linux', serviceFile, nodeExecPath, runningNow: true };
  }

  if (process.platform === 'win32') {
    const localVbsFile = path.join(targetDir, SERVICE_IDS.winVbsName);
    const cmd = `""${nodeExecPath}"" --disable-warning=ExperimentalWarning ""${wrapperDaemon}""`;
    try {
      fs.writeFileSync(localVbsFile, `\uFEFFSet WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "${cmd}", 0, False\r\n`, 'utf16le');
    } catch {}
    let scheduled = false;
    try {
      const r = spawnSync('schtasks', ['/Create', '/TN', SERVICE_IDS.winTaskName, '/SC', 'ONLOGON', '/TR', `wscript.exe //B //NoLogo "${localVbsFile}"`, '/F'], { stdio: 'ignore', windowsHide: true });
      if (r?.status === 0) {
        scheduled = true;
        spawnSync('schtasks', ['/Run', '/TN', SERVICE_IDS.winTaskName], { stdio: 'ignore', windowsHide: true });
      }
    } catch {}
    if (!scheduled) {
      try {
        const child = spawn(nodeExecPath, ['--disable-warning=ExperimentalWarning', wrapperDaemon], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref?.();
      } catch {}
    }
    return { platform: 'win32', serviceFile: localVbsFile, runningNow: true };
  }

  return { platform: process.platform, serviceFile: null };
}

export function uninstallSystemService(targetDir) {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    bootoutMacLabel(uid, SERVICE_IDS.macLabel);
    const plistFile = path.join(home, 'Library', 'LaunchAgents', `${SERVICE_IDS.macLabel}.plist`);
    try { if (fs.existsSync(plistFile)) fs.unlinkSync(plistFile); } catch {}
  } else if (process.platform === 'linux') {
    try {
      execSync(`systemctl --user disable --now ${SERVICE_IDS.linuxUnit} 2>/dev/null || true`);
      const serviceFile = path.join(home, '.config', 'systemd', 'user', SERVICE_IDS.linuxUnit);
      if (fs.existsSync(serviceFile)) fs.unlinkSync(serviceFile);
      execSync('systemctl --user daemon-reload 2>/dev/null || true');
    } catch {}
  } else if (process.platform === 'win32') {
    stopActiveSystemService();
    try { spawnSync('schtasks', ['/Delete', '/TN', SERVICE_IDS.winTaskName, '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
    try {
      const localVbs = path.join(targetDir, SERVICE_IDS.winVbsName);
      if (fs.existsSync(localVbs)) fs.unlinkSync(localVbs);
    } catch {}
  }
  stopRunningDaemonProcesses();
}
