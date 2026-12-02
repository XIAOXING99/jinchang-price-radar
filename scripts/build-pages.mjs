import fs from 'node:fs';
import path from 'node:path';
import { loadState, publicState } from '../src/store.mjs';

const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'public');
const output = path.join(root, 'docs');
if (path.dirname(output) !== root || path.basename(output) !== 'docs') throw new Error('发布目录校验失败');

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
for (const name of ['styles.css', 'details.css', 'readability.css', 'app.js']) {
  fs.copyFileSync(path.join(source, name), path.join(output, name));
}

let html = fs.readFileSync(path.join(source, 'index.html'), 'utf8');
html = html
  .replaceAll('href="/styles.css"', 'href="./styles.css"')
  .replaceAll('href="/details.css"', 'href="./details.css"')
  .replaceAll('href="/readability.css"', 'href="./readability.css"')
  .replace('href="/api/export.csv"', 'href="./quotes.csv"')
  .replace('<script src="/app.js" type="module"></script>', '<script>window.PRICE_RADAR_STATIC = true;</script>\n  <script src="./app.js" type="module"></script>');
fs.writeFileSync(path.join(output, 'index.html'), html);

const state = loadState();
const snapshot = publicState(state);
snapshot.syncing = false;
snapshot.publishedAt = new Date().toISOString();
fs.writeFileSync(path.join(output, 'snapshot.json'), JSON.stringify(snapshot));
fs.writeFileSync(path.join(output, '.nojekyll'), '');

const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
const header = ['平台', '店铺', '本店', '城市', '车型', '配置', '报价(元)', '指导价(元)', '优惠信息', '采集时间', '原始链接'];
const platformNames = { yiche: '易车', autohome: '汽车之家', dongchedi: '懂车帝' };
const rows = snapshot.quotes.filter(quote => quote.granularity !== 'series').map(quote => [
  platformNames[quote.platform], quote.dealerName, quote.own ? '是' : '否', quote.city,
  quote.model, quote.trim, quote.priceYuan, quote.guideYuan, quote.condition, quote.collectedAt, quote.sourceUrl,
]);
fs.writeFileSync(path.join(output, 'quotes.csv'), '\ufeff' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'));
console.log(JSON.stringify({ output, quotes: snapshot.quotes.length, publishedAt: snapshot.publishedAt }));
