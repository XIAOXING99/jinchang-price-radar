import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(root);

function run(command, args, timeout = 90_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    let output = '';
    const timer = setTimeout(() => child.kill(), timeout);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', chunk => { output = (output + chunk.toString()).slice(-6000); });
    }
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve(output.trim()) : reject(new Error(`${command} ${args[0]} 失败 (${code}): ${output.trim()}`));
    });
  });
}

const remote = await run('git', ['remote', 'get-url', 'origin']);
if (!/^https:\/\/github\.com\/XIAOXING99\/jinchang-price-radar(?:\.git)?$/i.test(remote)) {
  throw new Error('GitHub 远程仓库与锦仓报价雷达不匹配，取消自动发布');
}
const branch = await run('git', ['branch', '--show-current']);
if (branch !== 'main') throw new Error('仅允许在 main 分支自动发布报价快照');

await run(process.execPath, ['scripts/build-pages.mjs']);
await run('git', ['add', '--', 'docs']);
const staged = await run('git', ['diff', '--cached', '--name-only']);
if (!staged) {
  console.log('报价快照没有变化，无需发布');
  process.exit(0);
}
if (staged.split(/\r?\n/).some(name => !name.startsWith('docs/'))) {
  throw new Error('Git 暂存区有其它文件，取消自动发布以免误提交');
}
await run('git', ['-c', 'user.name=Jinchang Price Radar', '-c', 'user.email=296357268+XIAOXING99@users.noreply.github.com',
  'commit', '-m', 'data: refresh public quote snapshot']);
await run('git', ['push', 'origin', 'main'], 120_000);
console.log(`报价快照已发布：${await run('git', ['rev-parse', '--short', 'HEAD'])}`);
