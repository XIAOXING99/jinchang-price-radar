const BASE = 'http://127.0.0.1:8675';
const ALARM = 'collect-dongchedi-quotes';
const COMMAND_ALARM = 'poll-price-radar-command';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function reportCommandComplete(state, message, collected = 0) {
  try {
    await fetch(`${BASE}/api/extension/complete`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state, message, collected }) });
  } catch { /* 本地报价雷达关闭时保留浏览器内结果 */ }
}

async function getConfig() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(`${BASE}/api/extension/config`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`本地服务 HTTP ${response.status}`);
      const config = await response.json();
      if (!Array.isArray(config.dealers) || !config.dealers.length) throw new Error('本地服务未返回店铺列表');
      chrome.storage.local.set({ cachedConfig: config }).catch(() => {});
      return config;
    } catch (error) { lastError = error; await delay(500); }
  }
  const { cachedConfig } = await chrome.storage.local.get('cachedConfig');
  if (cachedConfig) return { ...cachedConfig, configWarning: `本地配置获取失败，使用上次名单：${lastError.message}` };
  throw new Error(`本地配置获取失败：${lastError.message}`);
}

function extractSeriesFromPage() {
  const rows = new Map();
  const rangePattern = /(\d{1,3}(?:\.\d{1,2})?)\s*万?\s*[-~～—–至]\s*(\d{1,3}(?:\.\d{1,2})?)\s*万/;
  const singlePattern = /(\d{1,3}(?:\.\d{1,2})?)\s*万/;
  let seriesLinks = 0;
  for (const anchor of document.querySelectorAll('a[href*="/auto/series/"]')) {
    const match = anchor.href.match(/\/auto\/series\/(\d+)/);
    if (!match) continue;
    seriesLinks++;
    let context = anchor;
    let text = '';
    for (let i = 0; i < 5 && context; i++, context = context.parentElement) {
      const candidate = (context.innerText || '').trim();
      if (candidate.length < 200 && (rangePattern.test(candidate) || singlePattern.test(candidate))) { text = candidate; break; }
    }
    if (!text) continue;
    const price = text.match(rangePattern) || text.match(singlePattern);
    if (!price) continue;
    const lines = text.split(/\n/).map(x => x.trim()).filter(Boolean);
    let model = (anchor.innerText || '').split(/\n/)[0].trim();
    if (!model || /\d+(?:\.\d+)?\s*万/.test(model)) {
      model = lines.find(line => line.length <= 24 && !/万|￥|¥|优惠|指导价/.test(line)) || '';
    }
    if (!model) model = anchor.querySelector('img[alt]')?.alt || '';
    model = model.replace(/\s+/g, ' ').trim();
    if (!model || model.length > 40) continue;
    const min = Math.round(Number(price[1]) * 10000);
    const max = Math.round(Number(price[2] || price[1]) * 10000);
    if (min < 10000 || max < min || max > 2000000) continue;
    if (!rows.has(match[1])) rows.set(match[1], { seriesId: match[1], model, priceYuan: min, maxPriceYuan: max });
  }
  return { rows: [...rows.values()], seriesLinks, title: document.title, url: location.href };
}

function expandSeriesSpecs() {
  for (const element of document.querySelectorAll('button, [role="button"], div, span')) {
    if ((element.innerText || '').trim() === '点击展示更多') element.click();
  }
}

function extractSpecsFromSeriesPage(seriesId, model) {
  const specs = new Map();
  const pricePattern = /(\d{1,3}(?:\.\d{1,2})?)\s*万/g;
  for (const anchor of document.querySelectorAll(`a[href*="/auto/series/${seriesId}/model-"]`)) {
    const match = anchor.href.match(new RegExp(`/auto/series/${seriesId}/model-(\\d+)`));
    if (!match) continue;
    const trim = (anchor.innerText || anchor.textContent || '').split('\n')[0].replace(/\s+/g, ' ').trim();
    if (!trim || trim.length > 100 || !/\d{4}款/.test(trim)) continue;
    let context = anchor;
    let text = '';
    for (let depth = 0; depth < 7 && context; depth++, context = context.parentElement) {
      const candidate = (context.innerText || '').trim();
      if (candidate.length < 1800 && /指导价/.test(candidate) && /经销商报价/.test(candidate)) { text = candidate; break; }
    }
    const prices = [...text.matchAll(pricePattern)].map(item => Math.round(Number(item[1]) * 10000))
      .filter(price => price >= 10000 && price <= 2000000);
    specs.set(match[1], { seriesId: String(seriesId), specId: match[1], model, trim,
      guideYuan: prices[0] || null });
  }
  return { loaded: !!document.querySelector('script#__NEXT_DATA__') || document.body.innerText.length > 500,
    specs: [...specs.values()], title: document.title, url: location.href };
}

function extractDealerQuotesForSpec(spec, allowedDealerIds) {
  const script = document.querySelector('script#__NEXT_DATA__');
  const allowed = new Set((allowedDealerIds || []).map(String));
  const rows = new Map();
  const parsePrice = raw => {
    if (raw == null) return null;
    if (typeof raw === 'object') {
      for (const value of Object.values(raw)) {
        const price = parsePrice(value);
        if (price) return price;
      }
      return null;
    }
    const text = String(raw).replaceAll(',', '').trim();
    const wan = text.match(/(\d{1,3}(?:\.\d{1,2})?)\s*万/);
    if (wan) return Math.round(Number(wan[1]) * 10000);
    const yuan = text.match(/[¥￥]\s*(\d{4,7})/);
    if (yuan) return Number(yuan[1]);
    if (/^\d+(?:\.\d+)?$/.test(text)) {
      const number = Number(text);
      return Math.round(number < 1000 ? number * 10000 : number);
    }
    return null;
  };
  const addDealer = dealer => {
    if (!dealer || typeof dealer !== 'object') return false;
    const dealerId = String(dealer.dealer_id ?? dealer.dealerId ?? dealer.dealer_id_v2 ??
      dealer.agent_id ?? dealer.agentId ?? dealer.shop_id ?? dealer.shopId ?? '').replace(/^dcd_/, '');
    if (!allowed.has(dealerId)) return false;
    const rawPrice = dealer.dealer_price ?? dealer.dealerPrice ?? dealer.dealer_price_text ??
      dealer.price ?? dealer.price_value ?? dealer.final_price ?? dealer.sale_price ??
      dealer.min_price ?? dealer.low_price ?? dealer.quotation;
    const priceYuan = parsePrice(rawPrice);
    if (!Number.isInteger(priceYuan) || priceYuan < 10000 || priceYuan > 2000000) return false;
    rows.set(dealerId, { dealerId, seriesId: spec.seriesId, specId: spec.specId, model: spec.model,
      trim: spec.trim, priceYuan, guideYuan: spec.guideYuan, sourceUrl: location.href });
    return true;
  };
  let pageProps = {};
  let parseError = '';
  if (script?.textContent) {
    try { pageProps = JSON.parse(script.textContent).props?.pageProps || {}; }
    catch { parseError = '页面数据格式无法识别'; }
  }
  const seen = new WeakSet();
  let candidateCount = 0;
  const walk = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 10 || seen.has(value)) return;
    seen.add(value);
    if (!Array.isArray(value)) {
      const keys = Object.keys(value);
      if (keys.some(key => /^(?:dealer|agent|shop)_?id(?:_v2)?$/i.test(key))) {
        candidateCount++;
        addDealer(value);
      }
    }
    for (const child of Object.values(value)) walk(child, depth + 1);
  };
  walk(pageProps);
  let domDealerCount = 0;
  for (const anchor of document.querySelectorAll('a[href*="/agent/"]')) {
    const match = anchor.href.match(/\/agent\/(\d+)/);
    if (!match || !allowed.has(match[1])) continue;
    domDealerCount++;
    let context = anchor;
    let text = anchor.innerText || '';
    for (let depth = 0; depth < 6 && context; depth++, context = context.parentElement) {
      const candidate = (context.innerText || '').trim();
      if (candidate.length < 1600 && /(?:万|[¥￥]\s*\d{4,})/.test(candidate)) { text = candidate; break; }
    }
    addDealer({ dealer_id: match[1], dealer_price: text });
  }
  return { loaded: document.readyState === 'complete' || document.body.innerText.length > 500,
    rows: [...rows.values()], candidateCount, domDealerCount,
    rootKeys: Object.keys(pageProps).slice(0, 30), error: parseError, title: document.title, url: location.href };
}

function isDealerTab(tab, id) {
  try { return new URL(tab.url).pathname === `/agent/${id}`; } catch { return false; }
}

function extractDealerCandidatesFromSeries() {
  const script = document.querySelector('script#__NEXT_DATA__');
  if (!script?.textContent) return { error: '车系页面没有经销商数据', url: location.href };
  let pageProps;
  try { pageProps = JSON.parse(script.textContent).props?.pageProps || {}; }
  catch { return { error: '车系页面数据格式无法识别', url: location.href }; }
  const dealers = pageProps.allDealerList || [];
  const entries = dealers.slice(0, 80).map(dealer => {
    const identity = {};
    for (const [key, value] of Object.entries(dealer)) {
      if (/(?:^|_)(?:id|url|href|link)(?:$|_)/i.test(key) && (typeof value === 'string' || typeof value === 'number')) {
        identity[key] = String(value).slice(0, 180);
      }
    }
    return { name: String(dealer.dealer_name || dealer.name || dealer.dealerName || '').trim(),
      price: String(dealer.dealer_price || ''), address: String(dealer.address || '').slice(0, 100), identity };
  }).filter(dealer => dealer.name);
  return { url: location.href, seriesName: pageProps.seriesHomeHead?.series_name || pageProps.seriesName || '',
    count: dealers.length, entries, fields: dealers[0] ? Object.keys(dealers[0]).filter(key => !/phone|mobile|token|cookie/i.test(key)) : [] };
}

async function discoverCompetitors() {
  const seriesIds = ['9187', '616', '1794', '617', '9184', '26071'];
  await chrome.storage.local.set({ lastDiscovery: {
    at: new Date().toISOString(), error: '正在查找多个车系，请稍后重新打开扩展查看结果',
  } });
  const found = new Map();
  const checked = [];
  for (const seriesId of seriesIds) {
    let tab, existing;
    let result = { error: '车系页面尚未载入' };
    try {
      const tabs = await chrome.tabs.query({});
      existing = tabs.find(item => {
        try { return new URL(item.url).pathname === `/auto/series/${seriesId}`; } catch { return false; }
      });
      tab = existing || await chrome.tabs.create({ url: `https://www.dongchedi.com/auto/series/${seriesId}?_r=${Date.now()}`, active: false });
      for (let attempt = 0; attempt < 7; attempt++) {
        await delay(attempt === 0 ? (existing ? 700 : 3500) : 2200);
        try {
          const injected = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractDealerCandidatesFromSeries });
          result = injected[0]?.result || result;
          if (result.entries?.length) break;
        } catch { /* 页面加载中 */ }
      }
      for (const item of result.entries || []) {
        const id = item.identity.dealer_id || item.identity.dealer_id_v2?.replace(/^dcd_/, '');
        if (/^\d{1,12}$/.test(id || '') && item.name.includes('上海')) found.set(id, { ...item, id });
      }
      checked.push(result.entries?.length ? `${seriesId}：${result.entries.length}家` : `${seriesId}：${result.error || '无结果'}`);
    } catch (error) {
      checked.push(`${seriesId}：${error.message}`);
    } finally {
      if (!existing && tab?.id) await chrome.tabs.remove(tab.id).catch(() => {});
      await chrome.storage.local.set({ lastDiscovery: { at: new Date().toISOString(),
        error: `正在查找竞店（${checked.length}/${seriesIds.length}）\n${checked.join('；')}` } });
    }
  }
  let registered = null, registerError = '';
  if (found.size) {
    try {
      const response = await fetch(`${BASE}/api/extension/discover`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dealers: [...found.values()].map(item => ({ id: item.id, name: item.name })) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      registered = body;
    } catch (error) { registerError = `找到店铺，但加入报价雷达失败：${error.message}`; }
  }
  const result = { at: new Date().toISOString(), seriesName: '多车系', count: found.size,
    entries: [...found.values()], checked, registered, error: found.size ? registerError : '未找到上海店铺' };
  await chrome.storage.local.set({ lastDiscovery: result });
  await chrome.action.setBadgeText({ text: found.size ? '店' : '!' });
  await chrome.action.setBadgeBackgroundColor({ color: found.size ? '#2d6deb' : '#d65b49' });
  if (registered?.added?.length && !running) collectAll(false).catch(() => {});
  return result;
}

async function loadAndExtract(tabId, url, func, args, ready, initialWait = 2800) {
  await chrome.tabs.update(tabId, { url, active: false });
  let result;
  for (let attempt = 0; attempt < 7; attempt++) {
    await delay(attempt === 0 ? initialWait : 1600);
    try {
      const injected = await chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] });
      result = injected[0]?.result;
      if (result && ready(result)) return result;
    } catch { /* 页面仍在加载时重试 */ }
  }
  return result || {};
}

async function updateProgress(results, total, configWarning, progress) {
  await chrome.storage.local.set({ lastResult: { at: new Date().toISOString(), results, total,
    complete: false, progress, configWarning: configWarning || '' } });
}

let running = false;
async function collectAll(interactive = false) {
  if (running) return { ok: false, message: '采集正在进行' };
  running = true;
  const results = [];
  let workTab;
  try {
    const config = await getConfig();
    const dealers = config.dealers || [];
    const total = dealers.length;
    const ownDealer = dealers.find(dealer => dealer.own) || dealers[0];
    if (!ownDealer) throw new Error('本地服务未返回懂车帝店铺');
    await updateProgress(results, total, config.configWarning, '正在读取锦仓店在售车系…');
    workTab = await chrome.tabs.create({ url: 'about:blank', active: false });
    const seriesResult = await loadAndExtract(workTab.id,
      ownDealer.url || `https://www.dongchedi.com/agent/${ownDealer.id}`, extractSeriesFromPage, [],
      result => result.rows?.length >= 3, interactive ? 2500 : 3500);
    if (!isDealerTab({ url: seriesResult.url }, ownDealer.id)) {
      throw new Error('店铺页面跳转到了其它地址，请检查懂车帝登录状态');
    }
    const seriesList = seriesResult.rows || [];
    if (seriesList.length < 3) throw new Error(`未读到在售车系：只找到 ${seriesList.length} 个`);
    const quotesByDealer = new Map(dealers.map(dealer => [String(dealer.id), new Map()]));
    const configuredIds = dealers.map(dealer => String(dealer.id));
    let completedSeries = 0;
    const warnings = [];
    const quoteDiagnostics = [];
    for (const series of seriesList) {
      await updateProgress(results, total, config.configWarning,
        `正在采集具体配置（${completedSeries + 1}/${seriesList.length}）：${series.model}`);
      const seriesUrl = `https://www.dongchedi.com/auto/series/${series.seriesId}?_r=${Date.now()}`;
      await chrome.tabs.update(workTab.id, { url: seriesUrl, active: false });
      await delay(2800);
      await chrome.scripting.executeScript({ target: { tabId: workTab.id }, func: expandSeriesSpecs }).catch(() => {});
      await delay(500);
      let specResult;
      try {
        const injected = await chrome.scripting.executeScript({ target: { tabId: workTab.id },
          func: extractSpecsFromSeriesPage, args: [series.seriesId, series.model] });
        specResult = injected[0]?.result || {};
      } catch { specResult = {}; }
      if (!specResult.specs?.length) {
        warnings.push(`${series.model}：未读到在售配置`);
        completedSeries++;
        continue;
      }
      for (const spec of specResult.specs) {
        const quoteUrl = `https://www.dongchedi.com/dealer/${series.seriesId}?carId=${spec.specId}&link_source=dcd_pc_car_series_page&type=0`;
        const dealerResult = await loadAndExtract(workTab.id, quoteUrl, extractDealerQuotesForSpec,
          [spec, configuredIds], result => result.loaded && result.rows?.length, 2300);
        if (!dealerResult.rows?.length && quoteDiagnostics.length < 5) {
          quoteDiagnostics.push(`${series.model}/${spec.trim}：数据对象 ${dealerResult.candidateCount || 0}，页面店铺 ${dealerResult.domDealerCount || 0}`);
        }
        for (const quote of dealerResult.rows || []) {
          const dealerQuotes = quotesByDealer.get(String(quote.dealerId));
          if (dealerQuotes) dealerQuotes.set(`${quote.seriesId}:${quote.specId}`, quote);
        }
      }
      completedSeries++;
    }
    for (const dealer of dealers) {
      const quotes = [...(quotesByDealer.get(String(dealer.id))?.values() || [])];
      try {
        if (!quotes.length) throw new Error(`没有读到该店的具体配置报价${quoteDiagnostics.length ? `；${quoteDiagnostics.join('；')}` : ''}`);
        await chrome.storage.local.set({ [`pending_${dealer.id}`]: quotes });
        const response = await fetch(`${BASE}/api/extension/ingest`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dealerId: dealer.id, quotes }),
        });
        const responseBody = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(`报价雷达未接收数据：${responseBody.error || `HTTP ${response.status}`}`);
        await chrome.storage.local.remove(`pending_${dealer.id}`);
        results.push({ dealer: dealer.name, state: 'ok', count: quotes.length,
          message: warnings.length && dealer.own ? warnings.join('；') : '' });
      } catch (error) { results.push({ dealer: dealer.name, state: 'error', message: error.message }); }
      await updateProgress(results, total, config.configWarning, '正在同步到报价雷达…');
    }
    const lastResult = { at: new Date().toISOString(), results, total, complete: true,
      configWarning: config.configWarning || '' };
    await chrome.storage.local.set({ lastResult });
    const count = results.filter(item => item.state === 'ok').reduce((sum, item) => sum + item.count, 0);
    await chrome.action.setBadgeText({ text: count ? String(count) : '!' });
    await chrome.action.setBadgeBackgroundColor({ color: count ? '#16a085' : '#d65b49' });
    await chrome.action.setTitle({ title: count ? `懂车帝已采集 ${count} 条配置报价，点击查看` : '懂车帝采集失败，点击查看原因' });
    await setupAlarm();
    const ok = results.some(x => x.state === 'ok');
    await reportCommandComplete(ok ? 'ok' : 'error', ok ? `懂车帝采集完成：${count} 条配置报价` : '懂车帝采集未取得有效报价', count);
    return { ok, ...lastResult };
  } catch (error) {
    const lastResult = { at: new Date().toISOString(), results: [...results,
      { dealer: '采集', state: 'error', message: error.message }], complete: true };
    await chrome.storage.local.set({ lastResult });
    await reportCommandComplete('error', error.message, 0);
    return { ok: false, ...lastResult };
  } finally {
    if (workTab?.id) await chrome.tabs.remove(workTab.id).catch(() => {});
    running = false;
  }
}

async function retryPending(updateStatus = false) {
  const config = await getConfig();
  const pending = [];
  for (const dealer of config.dealers || []) {
    const key = `pending_${dealer.id}`;
    const stored = await chrome.storage.local.get(key);
    if (stored[key]?.length) pending.push({ dealer, key, quotes: stored[key] });
  }
  const results = [];
  const writeProgress = async progress => {
    if (!updateStatus) return;
    await chrome.storage.local.set({ lastResult: { at: new Date().toISOString(), results: [...results],
      total: pending.length, complete: false, progress } });
  };
  if (pending.length) await writeProgress(`发现 ${pending.length} 家缓存数据，正在重新提交…`);
  for (const { dealer, key, quotes } of pending) {
    const concrete = quotes.every(quote => /^\d{2,12}$/.test(String(quote.specId || '')) &&
      String(quote.trim || '').trim() && String(quote.model || '').trim());
    if (!concrete) {
      await chrome.storage.local.remove(key);
      results.push({ dealer: dealer.name, state: 'stale',
        message: '已清除旧版车系区间缓存，准备重新采集具体配置' });
      await writeProgress(`正在清理旧缓存（${results.length}/${pending.length} 家）…`);
      continue;
    }
    try {
      const response = await fetch(`${BASE}/api/extension/ingest`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dealerId: dealer.id, quotes }),
      });
      const responseBody = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(responseBody.error || `HTTP ${response.status}`);
      await chrome.storage.local.remove(key);
      results.push({ dealer: dealer.name, state: 'ok', count: quotes.length, message: '已从缓存重新提交' });
    } catch (error) {
      results.push({ dealer: dealer.name, state: 'error', message: `缓存重试失败：${error.message}` });
    }
    await writeProgress(`正在重新提交缓存（${results.length}/${pending.length} 家）…`);
  }
  const result = { at: new Date().toISOString(), results, total: results.length, complete: true,
    retried: true, ok: results.length > 0 && results.every(item => item.state === 'ok') };
  if (updateStatus && results.length) await chrome.storage.local.set({ lastResult: result });
  return result;
}

async function setupAlarm() {
  const config = await getConfig();
  await chrome.alarms.create(ALARM, { periodInMinutes: Math.max(5, Math.min(4320, Number(config.intervalMinutes || 360))) });
  await chrome.alarms.create(COMMAND_ALARM, { periodInMinutes: 1 });
}

async function pollCommand() {
  if (running) return;
  const response = await fetch(`${BASE}/api/extension/command`, { cache: 'no-store' });
  if (!response.ok) return;
  const command = await response.json();
  if (!command.collect) return;
  const retry = await retryPending(true);
  if (retry.ok) {
    const count = retry.results.reduce((sum, item) => sum + Number(item.count || 0), 0);
    await reportCommandComplete('ok', `懂车帝缓存同步完成：${count} 条配置报价`, count);
    return;
  }
  await collectAll(false);
}

chrome.runtime.onInstalled.addListener(() => {
  setupAlarm();
  retryPending(true).then(retry => retry.ok ? retry : pollCommand()).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  setupAlarm();
  retryPending(true).then(retry => retry.ok ? retry : pollCommand()).catch(() => {});
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) retryPending().then(retry => retry.ok ? retry : collectAll(false)).catch(() => {});
  if (alarm.name === COMMAND_ALARM) pollCommand().catch(() => {});
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === 'collect') {
    retryPending(true).then(retry => retry.ok ? retry : collectAll(true)).then(sendResponse)
      .catch(error => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.action === 'discover') { discoverCompetitors().then(sendResponse).catch(error => sendResponse({ error: error.message })); return true; }
});
