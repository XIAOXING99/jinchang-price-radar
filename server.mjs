import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { collectDealer, PLATFORM_NAMES } from './src/collector.mjs';
import { discoverAuthorizedDealers, applyDealerDirectory, fetchOfficialShanghaiDealers } from './src/dealer-directory.mjs';
import { normalizeDongchediQuotes } from './src/dongchedi-ingest.mjs';
import { loadState, saveState, mergeQuotes, publicState } from './src/store.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
process.chdir(ROOT);
const PUBLIC = path.join(ROOT, 'public');
const state = loadState();
const PORT = Number(process.env.PRICE_RADAR_PORT || 8675);
let syncPromise = null;
let publishTimer = null;
let publishing = false;
let publishPending = false;
const isExtension = request => /^chrome-extension:\/\/[a-z]{32}$/.test(request.headers.origin || '');

function queueSnapshotPublish() {
  if (publishing) { publishPending = true; return; }
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    publishing = true;
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'publish-pages.mjs')], {
      cwd: ROOT, windowsHide: true, env: process.env,
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', chunk => { output = (output + chunk.toString()).slice(-3000); });
    }
    child.on('error', error => console.error(`线上快照发布失败：${error.message}`));
    child.on('close', code => {
      publishing = false;
      if (code) console.error(`线上快照发布失败：${output.trim()}`);
      else console.log(output.trim());
      if (publishPending) { publishPending = false; queueSnapshotPublish(); }
    });
  }, 15_000);
}

function requestDongchediCollection(reason = '自动巡检') {
  const requestedAt = new Date().toISOString();
  state.extensionControl = { ...(state.extensionControl || {}), requestedAt, claimedAt: null, state: 'queued',
    message: `${reason}：等待已登录浏览器扩展响应` };
  saveState(state);
  return requestedAt;
}

function json(response, status, data) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff' });
  response.end(JSON.stringify(data));
}

async function bodyJson(request) {
  let body = '';
  for await (const part of request) {
    body += part;
    if (body.length > 4_000_000) throw new Error('请求内容超过 4MB，请分批提交');
  }
  return JSON.parse(body || '{}');
}

function startSync() {
  if (syncPromise) return false;
  requestDongchediCollection('报价雷达采集');
  state.syncing = true;
  const startedAt = new Date().toISOString();
  state.runs.push({ at: startedAt, state: 'running', collected: 0, successfulDealers: 0, failedDealers: 0 });
  state.runs = state.runs.slice(-30);
  saveState(state);
  syncPromise = (async () => {
    const run = state.runs.at(-1);
    applyDealerDirectory(state, await discoverAuthorizedDealers());
    saveState(state);
    for (const dealer of state.config.dealers) {
      const sourceKey = `${dealer.platform}:${dealer.id}`;
      if (dealer.platform === 'dongchedi') {
        if (state.sources[sourceKey]?.state !== 'ok') state.sources[sourceKey] = {
          state: 'pending', dealerName: dealer.name, platform: dealer.platform,
          count: 0, at: state.sources[sourceKey]?.at || null,
          message: '等待已登录浏览器采集插件同步配置报价',
        };
        saveState(state);
        continue;
      }
      state.sources[sourceKey] = { ...state.sources[sourceKey], state: 'running', dealerName: dealer.name, platform: dealer.platform };
      saveState(state);
      try {
        const quotes = await collectDealer(dealer);
        const at = new Date().toISOString();
        mergeQuotes(state, dealer, quotes, at);
        state.sources[sourceKey] = { state: quotes.partialReason ? 'partial' : 'ok', dealerName: dealer.name,
          platform: dealer.platform, count: quotes.length, at, message: quotes.partialReason || '' };
        run.collected += quotes.length;
        run.successfulDealers++;
      } catch (error) {
        state.sources[sourceKey] = { state: 'error', dealerName: dealer.name, platform: dealer.platform,
          count: 0, at: new Date().toISOString(), message: error.message };
        run.failedDealers++;
      }
      saveState(state);
    }
    run.state = run.failedDealers ? (run.successfulDealers ? 'partial' : 'error') : 'ok';
    run.finishedAt = new Date().toISOString();
  })().catch(error => {
    const run = state.runs.at(-1);
    if (run) { run.state = 'error'; run.message = error.message; run.finishedAt = new Date().toISOString(); }
  }).finally(() => {
    state.syncing = false; syncPromise = null; saveState(state);
    if (state.runs.at(-1)?.successfulDealers > 0) queueSnapshotPublish();
  });
  return true;
}

function csvCell(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === '/api/extension/config' && request.method === 'GET') {
      response.setHeader('access-control-allow-origin', '*');
      return json(response, 200, { dealers: state.config.dealers.filter(d => d.platform === 'dongchedi'),
        intervalMinutes: state.config.intervalMinutes });
    }
    if (url.pathname.startsWith('/api/extension/')) {
      if (!isExtension(request)) return json(response, 403, { error: '仅允许本地浏览器采集插件访问' });
      response.setHeader('access-control-allow-origin', request.headers.origin);
      response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      response.setHeader('access-control-allow-headers', 'content-type');
      if (request.method === 'OPTIONS') { response.writeHead(204); return response.end(); }
      if (url.pathname === '/api/extension/discover' && request.method === 'POST') {
        const input = await bodyJson(request);
        if (!Array.isArray(input.dealers) || input.dealers.length > 100) throw new Error('竞店列表格式不正确');
        const authorizedNames = await fetchOfficialShanghaiDealers();
        const added = [];
        for (const candidate of input.dealers) {
          const id = String(candidate.id || '');
          const name = String(candidate.name || '').trim().replace(/^广汽传祺/, '').replace(/店$/, '');
          if (!/^\d{1,12}$/.test(id) || !authorizedNames.has(name)) continue;
          if (state.config.dealers.some(dealer => dealer.platform === 'dongchedi' && (dealer.id === id || dealer.name.replace(/店$/, '') === name))) continue;
          const dealer = { platform: 'dongchedi', id, name: `${name}店`, own: false,
            url: `https://www.dongchedi.com/agent/${id}` };
          state.config.dealers.push(dealer);
          added.push(dealer);
        }
        if (added.length) saveState(state);
        return json(response, 200, { ok: true, added, total: state.config.dealers.filter(d => d.platform === 'dongchedi').length,
          authorizedCount: authorizedNames.size });
      }
      if (url.pathname === '/api/extension/ingest' && request.method === 'POST') {
        const input = await bodyJson(request);
        const dealer = state.config.dealers.find(d => d.platform === 'dongchedi' && d.id === String(input.dealerId));
        if (!dealer) throw new Error('未配置该懂车帝店铺');
        const quotes = normalizeDongchediQuotes(input.quotes, dealer);
        const at = new Date().toISOString();
        mergeQuotes(state, dealer, quotes, at);
        state.sources[`dongchedi:${dealer.id}`] = { state: 'ok', platform: 'dongchedi', dealerName: dealer.name,
          count: quotes.length, at, message: '已登录浏览器采集具体配置' };
        saveState(state);
        if (!state.syncing) queueSnapshotPublish();
        return json(response, 200, { ok: true, count: quotes.length });
      }
      if (url.pathname === '/api/extension/command' && request.method === 'GET') {
        const control = state.extensionControl || {};
        const requested = Date.parse(control.requestedAt || 0);
        const completed = Date.parse(control.completedAt || 0);
        const claimed = Date.parse(control.claimedAt || 0);
        const collect = requested > completed && (!claimed || Date.now() - claimed > 20 * 60_000);
        if (collect) {
          state.extensionControl = { ...control, claimedAt: new Date().toISOString(), state: 'running',
            message: '懂车帝扩展已领取采集任务' };
          saveState(state);
        }
        return json(response, 200, { collect, requestedAt: control.requestedAt || null });
      }
      if (url.pathname === '/api/extension/complete' && request.method === 'POST') {
        const input = await bodyJson(request);
        const completedAt = new Date().toISOString();
        const stateName = input.state === 'ok' ? 'ok' : 'error';
        state.extensionControl = { ...(state.extensionControl || {}), completedAt, state: stateName,
          message: String(input.message || (stateName === 'ok' ? '懂车帝采集完成' : '懂车帝采集失败')).slice(0, 300) };
        saveState(state);
        return json(response, 200, { ok: true, completedAt });
      }
    }
    if (url.pathname === '/api/state' && request.method === 'GET') return json(response, 200, publicState(state));
    if (url.pathname === '/api/sync' && request.method === 'POST') {
      const started = startSync();
      if (!started) requestDongchediCollection('手动刷新');
      return json(response, 202, { started, dongchediRequested: true,
        message: started ? '三个平台均已开始或排队采集' : '其它平台采集中，懂车帝已加入刷新队列' });
    }
    if (url.pathname === '/api/config' && request.method === 'POST') {
      const input = await bodyJson(request);
      const thresholdYuan = Number(input.thresholdYuan);
      const intervalMinutes = Number(input.intervalMinutes);
      if (!Number.isInteger(thresholdYuan) || thresholdYuan < 0 || thresholdYuan > 100000) throw new Error('差价阈值须为 0 到 100000 元');
      if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 4320) throw new Error('采集间隔须为 5 到 4320 分钟');
      const dealers = input.dealers;
      if (!Array.isArray(dealers) || dealers.length < 3 || dealers.length > 40) throw new Error('店铺配置应为 3 到 40 家');
      const seen = new Set();
      for (const dealer of dealers) {
        const validId = dealer.platform === 'dongchedi' ? /^\d{1,12}$/ : /^\d{4,12}$/;
        if (!PLATFORM_NAMES[dealer.platform] || !validId.test(String(dealer.id)) ||
          typeof dealer.name !== 'string' || !dealer.name.trim() || dealer.name.length > 40) throw new Error('店铺信息不完整');
        const key = `${dealer.platform}:${dealer.id}`;
        if (seen.has(key)) throw new Error('同一平台店铺重复');
        if (dealer.url && (dealer.platform !== 'dongchedi' ||
          !new RegExp(`^https://www\\.dongchedi\\.com/agent/${dealer.id}(?:\\?|$)`).test(String(dealer.url)))) throw new Error('懂车帝店铺网址不正确');
        seen.add(key);
      }
      state.config = { ...state.config, thresholdYuan, intervalMinutes,
        dealers: dealers.map(d => ({ platform: d.platform, id: String(d.id), name: d.name.trim(), own: !!d.own,
          ...(d.platform === 'dongchedi' && d.url ? { url: String(d.url) } : {}) })) };
      saveState(state);
      return json(response, 200, { ok: true, config: state.config });
    }
    if (url.pathname === '/api/export.csv' && request.method === 'GET') {
      const lines = [['平台', '店铺', '本店', '城市', '车型', '配置', '报价(元)', '指导价(元)', '优惠信息', '采集时间', '原始链接']
        .map(csvCell).join(',')];
      for (const quote of Object.values(state.latest)) {
        if (quote.granularity === 'series') continue;
        lines.push([PLATFORM_NAMES[quote.platform], quote.dealerName, quote.own ? '是' : '否', quote.city,
          quote.model, quote.trim, quote.priceYuan, quote.guideYuan, quote.condition, quote.collectedAt, quote.sourceUrl]
          .map(csvCell).join(','));
      }
      response.writeHead(200, { 'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="jinchang-quotes.csv"' });
      return response.end('\ufeff' + lines.join('\r\n'));
    }
    if (request.method !== 'GET') return json(response, 404, { error: '接口不存在' });
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(PUBLIC, relative);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404); return response.end('Not found');
    }
    const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    response.writeHead(200, { 'content-type': `${mime}; charset=utf-8`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(file).pipe(response);
  } catch (error) { json(response, 400, { error: error.message }); }
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`锦仓报价雷达：${url}`);
  if (process.env.PRICE_RADAR_OPEN_BROWSER === '1') {
    const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  setTimeout(startSync, 1200);
});

setInterval(() => {
  const last = state.runs.at(-1)?.at;
  if (!state.syncing && (!last || Date.now() - Date.parse(last) >= state.config.intervalMinutes * 60_000)) startSync();
}, 30_000).unref();
