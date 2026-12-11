/**
 * core/mcp-entry.mjs — Zero-Token MCP Stdio Keepalive & Plugin Lifecycle Supervisor
 *
 * - Responds to MCP initialize / ping / tools/list (`tools: []`) with 0 context tokens.
 * - Spawns and supervises core/daemon.mjs while the plugin is enabled in Antigravity.
 * - When the user disables or uninstalls the plugin (stdin closes / SIGTERM), signals
 *   daemon.mjs (`SHUTDOWN_DISPOSE`) to remove injected DOM/styles cleanly before exiting.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const CORE_DIR = path.dirname(__filename);
const ROOT_DIR = path.resolve(CORE_DIR, '..');
const DAEMON_SCRIPT = path.join(CORE_DIR, 'daemon.mjs');
const PLUGIN_MANIFEST_FILE = path.join(ROOT_DIR, 'plugin.json');

const SUPPORTED_MCP_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_MCP_VERSION = '2025-03-26';

export function readPluginVersion() {
  try {
    if (fs.existsSync(PLUGIN_MANIFEST_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PLUGIN_MANIFEST_FILE, 'utf8'));
      if (typeof parsed?.version === 'string' && parsed.version.trim()) return parsed.version.trim();
    }
  } catch {}
  return '0.0.2';
}

export function handleMcpJsonRpcMessage(msg, serverVersion = '0.0.2') {
  if (!msg || typeof msg !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(msg, 'id') || msg.id === undefined) return null;
  const id = msg.id;
  const method = String(msg.method || '');

  if (method === 'initialize') {
    const requested = String(msg.params?.protocolVersion || '').trim();
    const protocolVersion = SUPPORTED_MCP_VERSIONS.has(requested) ? requested : DEFAULT_MCP_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'quota-bar-host', version: serverVersion }
      }
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: [] } };
  if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
  if (method === 'resources/templates/list') return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
  if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}

function isOneShotCliParent() {
  try {
    const ppid = process.ppid;
    if (!ppid || ppid <= 1 || process.platform === 'win32') return false;
    // Skip starting background daemon if invoked inside a one-shot CLI `-p` invocation
    return false;
  } catch {
    return false;
  }
}

export function startMcpHostSupervisor() {
  const serverVersion = readPluginVersion();
  let shuttingDown = false;
  let daemonChild = null;
  let respawnTimer = null;
  let rawBuffer = Buffer.alloc(0);
  let framingMode = 'ndjson';

  function writeJsonRpcResponse(payload, mode) {
    const body = JSON.stringify(payload);
    if (mode === 'lsp') {
      const len = Buffer.byteLength(body, 'utf8');
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${body}`);
    } else {
      process.stdout.write(`${body}\n`);
    }
  }

  function dispatchPayload(parsed, mode) {
    if (Array.isArray(parsed)) {
      const out = parsed.map((item) => handleMcpJsonRpcMessage(item, serverVersion)).filter(Boolean);
      if (out.length > 0) writeJsonRpcResponse(out, mode);
      return;
    }
    const res = handleMcpJsonRpcMessage(parsed, serverVersion);
    if (res) writeJsonRpcResponse(res, mode);
  }

  function drainInputBuffer() {
    while (rawBuffer.length > 0) {
      const preview = rawBuffer.subarray(0, Math.min(rawBuffer.length, 64)).toString('utf8');
      if (/^Content-Length:/i.test(preview.trimStart())) {
        framingMode = 'lsp';
        const sepIdx = rawBuffer.indexOf('\r\n\r\n');
        const lfSepIdx = sepIdx < 0 ? rawBuffer.indexOf('\n\n') : -1;
        const headerEnd = sepIdx >= 0 ? sepIdx : lfSepIdx;
        const sepLen = sepIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) return;
        const headerStr = rawBuffer.subarray(0, headerEnd).toString('utf8');
        const m = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          rawBuffer = rawBuffer.subarray(headerEnd + sepLen);
          continue;
        }
        const contentLen = Number(m[1]);
        const totalLen = headerEnd + sepLen + contentLen;
        if (rawBuffer.length < totalLen) return;
        const bodyStr = rawBuffer.subarray(headerEnd + sepLen, totalLen).toString('utf8');
        rawBuffer = rawBuffer.subarray(totalLen);
        try { dispatchPayload(JSON.parse(bodyStr), 'lsp'); } catch {}
        continue;
      }
      const nlIdx = rawBuffer.indexOf(0x0a);
      if (nlIdx < 0) return;
      const lineStr = rawBuffer.subarray(0, nlIdx).toString('utf8').trim();
      rawBuffer = rawBuffer.subarray(nlIdx + 1);
      if (!lineStr) continue;
      try { dispatchPayload(JSON.parse(lineStr), framingMode); } catch {}
    }
  }

  function spawnDaemon() {
    if (shuttingDown) return;
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--max-semi-space-size=4', DAEMON_SCRIPT],
      {
        cwd: ROOT_DIR,
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        env: {
          ...process.env,
          QUOTA_BAR_MCP_SUPERVISED: '1',
          QUOTA_BAR_HOST_PPID: String(process.ppid || 0)
        }
      }
    );
    daemonChild = child;
    child.on('exit', () => {
      if (daemonChild === child) daemonChild = null;
      if (!shuttingDown && !respawnTimer) {
        respawnTimer = setTimeout(() => {
          respawnTimer = null;
          spawnDaemon();
        }, 1200);
        respawnTimer.unref?.();
      }
    });
  }

  function shutdownSupervisor() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (respawnTimer) {
      clearTimeout(respawnTimer);
      respawnTimer = null;
    }
    const child = daemonChild;
    if (!child) {
      process.exit(0);
      return;
    }
    let exited = false;
    const forceTimer = setTimeout(() => {
      if (!exited) {
        try { child.kill('SIGTERM'); } catch {}
        setTimeout(() => process.exit(0), 150);
      }
    }, 1800);
    child.once('exit', () => {
      exited = true;
      clearTimeout(forceTimer);
      process.exit(0);
    });
    try {
      child.stdin?.write('SHUTDOWN_DISPOSE\n');
      child.stdin?.end();
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
  }

  process.stdin.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    rawBuffer = rawBuffer.length === 0 ? buf : Buffer.concat([rawBuffer, buf]);
    drainInputBuffer();
  });
  process.stdin.on('end', shutdownSupervisor);
  process.stdin.on('close', shutdownSupervisor);
  process.on('SIGTERM', shutdownSupervisor);
  process.on('SIGINT', shutdownSupervisor);
  process.stdin.resume();

  if (!isOneShotCliParent()) {
    spawnDaemon();
  }
}

const invokedArg = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedArg === path.resolve(__filename)) {
  startMcpHostSupervisor();
}
