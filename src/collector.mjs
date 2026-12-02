const HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml',
  'accept-language': 'zh-CN,zh;q=0.9',
};

export const PLATFORM_NAMES = { yiche: '易车', autohome: '汽车之家', dongchedi: '懂车帝' };

export function dealerUrl(dealer) {
  const roots = {
    yiche: 'https://dealer.yiche.com/',
    autohome: 'https://dealer.autohome.com.cn/',
    dongchedi: 'https://www.dongchedi.com/agent/',
  };
  return roots[dealer.platform] + dealer.id + '/';
}

export function decodeHtml(value) {
  return String(value ?? '').replace(/&(?:nbsp|amp|lt|gt|quot|#39|#x27);/gi, entity => ({
    '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'",
  })[entity.toLowerCase()] ?? entity);
}

export function cleanText(html) {
  return decodeHtml(String(html ?? '').replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

export function yuanFromWan(value) {
  const match = String(value ?? '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*万/);
  return match ? Math.round(Number(match[1]) * 10000) : null;
}

export function normalizeName(value) {
  return String(value ?? '').toUpperCase().replace(/\s|[·・\-—_（）()（）.+]/g, '').replace(/PLUS/g, '+');
}

export function quoteKey(quote) {
  return `${quote.platform}:${quote.dealerId}:${quote.model}:${quote.trim}`;
}

export function parseYiche(html, dealer) {
  const result = [];
  const sections = html.split(/<div class="car_list_item\b[^>]*>/i).slice(1);
  for (const section of sections) {
    const model = cleanText(section.match(/<div class="car_top"[\s\S]*?<h3>\s*<a[^>]*>([\s\S]*?)<\/a>/i)?.[1]);
    if (!model) continue;
    for (const row of section.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? []) {
      const anchor = row.match(/<a\b(?=[^>]*\bclass="carname")([^>]*)>/i)?.[1];
      if (!anchor) continue;
      const trim = cleanText(anchor.match(/\btitle="([^"]+)"/i)?.[1]);
      const specId = anchor.match(/price_detail\/(\d+)\.html/i)?.[1];
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x => cleanText(x[1]));
      const priceYuan = yuanFromWan(cells[3]);
      if (!trim || !priceYuan) continue;
      result.push({
        platform: 'yiche', dealerId: dealer.id, dealerName: dealer.name,
        own: !!dealer.own, city: '上海', model, trim, priceYuan,
        guideYuan: yuanFromWan(cells[1]), condition: cells[2] || '',
        sourceUrl: specId ? `https://dealer.yiche.com/${dealer.id}/price_detail/${specId}.html` : dealerUrl(dealer),
        matchKey: `${normalizeName(model)}|${normalizeName(trim)}`,
      });
    }
  }
  return [...new Map(result.map(q => [quoteKey(q), q])).values()];
}

export function parseYicheSeriesLinks(html, dealer) {
  const links = new Map();
  for (const anchor of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attributes = anchor[1];
    const href = attributes.match(/\bhref="([^"]+)"/i)?.[1] || '';
    const match = href.match(new RegExp(`^/${dealer.id}/cars_(\\d+)\\.html(?:\\?|$)`));
    if (!match) continue;
    const title = cleanText(attributes.match(/\btitle="([^"]+)"/i)?.[1]);
    const model = title || cleanText(anchor[2]);
    if (!model || model.length > 30 || /车型报价|查看全部/.test(model)) continue;
    links.set(match[1], { id: match[1], model });
  }
  return [...links.values()];
}

export function parseAutohomeSeriesLinks(html, dealer) {
  const links = new Map();
  const regex = new RegExp(`<a\\b[^>]*href="/${dealer.id}/b_(\\d+)\\.html"[^>]*>([\\s\\S]*?)<\\/a>`, 'gi');
  for (const match of html.matchAll(regex)) {
    const name = cleanText(match[2]);
    if (!name || name.includes('款') || name.length > 16) continue;
    const current = links.get(match[1]);
    if (!current || name.length < current.length) links.set(match[1], name);
  }
  return [...links].map(([id, model]) => ({ id, model }));
}

export function parseAutohome(html, dealer, model, seriesId) {
  const result = [];
  for (const row of html.match(/<tr data-row-key="\d+"[\s\S]*?<\/tr>/gi) ?? []) {
    const specId = row.match(/data-row-key="(\d+)"/)?.[1];
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x => cleanText(x[1]));
    const trim = cells[0];
    const priceYuan = yuanFromWan(cells[2]);
    if (!specId || !trim || !priceYuan) continue;
    result.push({
      platform: 'autohome', dealerId: dealer.id, dealerName: dealer.name,
      own: !!dealer.own, city: '上海', model, trim, priceYuan,
      guideYuan: yuanFromWan(cells[1]), condition: '',
      sourceUrl: `https://dealer.autohome.com.cn/${dealer.id}/spec_${specId}.html`,
      matchKey: `${normalizeName(model)}|${normalizeName(trim)}`,
      seriesId,
    });
  }
  return [...new Map(result.map(q => [quoteKey(q), q])).values()];
}

export async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const response = await fetch(url, { headers: HEADERS, signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally { clearTimeout(timer); }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function collectDealer(dealer) {
  if (dealer.platform === 'yiche') {
    const index = await fetchHtml(`https://dealer.yiche.com/${dealer.id}/cars.html`);
    const series = parseYicheSeriesLinks(index, dealer);
    const collected = [];
    const emptySeries = [];
    const failedSeries = [];
    if (series.length) {
      for (const item of series) {
        await pause(120);
        try {
          const html = await fetchHtml(`https://dealer.yiche.com/${dealer.id}/cars_${item.id}.html`);
          const rows = parseYiche(html, dealer);
          if (!rows.length) emptySeries.push(item.model);
          else collected.push(...rows);
        } catch { failedSeries.push(item.model); }
      }
    } else {
      collected.push(...parseYiche(index, dealer));
    }
    const quotes = [...new Map(collected.map(quote => [quoteKey(quote), quote])).values()];
    if (!quotes.length) throw new Error('页面已打开，但没有读到配置报价');
    const partialReasons = [
      emptySeries.length ? `${emptySeries.join('、')} 当前未提供配置报价` : '',
      failedSeries.length ? `${failedSeries.join('、')} 请求失败` : '',
    ].filter(Boolean);
    if (partialReasons.length) quotes.partialReason = partialReasons.join('；');
    return quotes;
  }
  if (dealer.platform === 'autohome') {
    const home = await fetchHtml(dealerUrl(dealer));
    const series = parseAutohomeSeriesLinks(home, dealer);
    if (!series.length) throw new Error('店铺页面未提供车系列表');
    const quotes = [];
    const failures = [];
    for (const item of series) {
      await pause(180);
      try {
        const html = await fetchHtml(`https://dealer.autohome.com.cn/${dealer.id}/b_${item.id}.html`);
        quotes.push(...parseAutohome(html, dealer, item.model, item.id));
      } catch (error) { failures.push(item.model); }
    }
    if (!quotes.length) throw new Error('车系页面未提供配置报价');
    if (failures.length) quotes.partialReason = `${failures.join('、')} 读取失败`;
    return quotes;
  }
  if (dealer.platform === 'dongchedi') {
    throw new Error('等待已登录浏览器采集插件同步车系报价');
  }
  throw new Error('不支持的平台');
}
