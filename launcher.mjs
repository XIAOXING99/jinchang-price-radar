import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const url = 'http://127.0.0.1:8675/';

function openBrowser() {
  const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

let running = false;
try {
  const response = await fetch(`${url}api/state`, { signal: AbortSignal.timeout(1200) });
  running = response.ok;
} catch { /* 需要启动本机服务 */ }

if (running) {
  console.log('报价雷达服务已在运行，正在打开网页。');
  openBrowser();
} else {
  process.env.PRICE_RADAR_OPEN_BROWSER = '1';
  await import('./server.mjs');
}
