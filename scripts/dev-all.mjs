/**
 * Single-command full-stack dev launcher: runs SAP CAP backend (4004)
 * and React/Vite frontend (5173) together in one terminal.
 *
 * Usage:
 *   npm start
 *   npm run dev:all
 */
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = process.cwd();
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

// Auto-build shared contracts once if dist is missing so fresh clones just work
if (!existsSync(resolve(root, 'packages/contracts/dist/index.js'))) {
  console.log('[SRIA] Building @sria/contracts first...');
  const buildRes = spawnSync(npmCmd, ['run', 'build', '--workspace=packages/contracts'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (buildRes.status !== 0) {
    process.exit(buildRes.status ?? 1);
  }
}

const children = [];
let shuttingDown = false;

function pipePrefixed(stream, prefix, target) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length > 0) target.write(`${prefix} ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buf.length > 0) target.write(`${prefix} ${buf}\n`);
  });
}

function launch(label, args) {
  const child = spawn(npmCmd, args, {
    cwd: root,
    env: process.env,
    shell: process.platform === 'win32',
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  pipePrefixed(child.stdout, `[${label}]`, process.stdout);
  pipePrefixed(child.stderr, `[${label}]`, process.stderr);

  child.on('exit', (code) => {
    if (!shuttingDown) {
      shuttingDown = true;
      for (const c of children) {
        if (c !== child && !c.killed) c.kill('SIGTERM');
      }
      process.exit(code ?? 0);
    }
  });
  children.push(child);
  return child;
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[SRIA] Stopping CAP backend & Vite frontend...');
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 600);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('[SRIA] Launching CAP Backend (http://localhost:4004) + Vite UI (http://localhost:5173)...');
launch('CAP 4004', ['run', 'dev', '--workspace=apps/cap']);
launch('WEB 5173', ['run', 'dev', '--workspace=apps/web']);

