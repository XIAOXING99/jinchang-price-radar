import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const endpoint = 'http://127.0.0.1:8675/api/state';
const logDir = path.join(root, '.research');

async function isRunning() {
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(2000) });
    return response.ok && response.headers.get('content-type')?.includes('application/json');
  } catch {
    return false;
  }
}

if (!(await isRunning())) {
  fs.mkdirSync(logDir, { recursive: true });
  const stdout = fs.openSync(path.join(logDir, 'server-stdout.log'), 'a');
  const stderr = fs.openSync(path.join(logDir, 'server-stderr.log'), 'a');
  try {
    const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', stdout, stderr],
      env: { ...process.env, PRICE_RADAR_OPEN_BROWSER: '0' },
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
  } finally {
    fs.closeSync(stdout);
    fs.closeSync(stderr);
  }
  for (let attempt = 0; attempt < 12; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    if (await isRunning()) break;
  }
  if (!(await isRunning())) {
    fs.appendFileSync(path.join(logDir, 'ensure-server.log'),
      `${new Date().toISOString()} 本机服务启动后未响应，请查看 server-stderr.log\n`);
    process.exitCode = 1;
  }
}
