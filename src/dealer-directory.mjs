import { cleanText, fetchHtml } from './collector.mjs';

export const DIRECTORY_URLS = {
  yiche: 'https://dealer.yiche.com/shanghai/gq/?cId=2401',
  autohome: 'https://dealer.autohome.com.cn/shanghai/0_82_0_0_1.html',
};
const OFFICIAL_API = 'https://www.gacmotor.com/admin_api/get_dealer_list';

function displayName(value) {
  return cleanText(value).replace(/^4S-\s*/, '').replace(/^广汽传祺/, '').replace(/\s*\(浦东\)$/, '').trim();
}

export function parseYicheDirectory(html) {
  const dealers = [];
  for (const match of html.matchAll(/<h3>\s*<a[^>]*href="(?:https?:)?\/\/dealer\.yiche\.com\/(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const name = cleanText(match[2]);
    if (!/^4S-\s*广汽传祺/.test(name)) continue;
    dealers.push({ platform: 'yiche', id: match[1], name: displayName(name), own: match[1] === '100265749' });
  }
  return [...new Map(dealers.map(dealer => [dealer.id, dealer])).values()];
}

export function parseAutohomeDirectory(html) {
  const dealers = [];
  for (const match of html.matchAll(/<a\b[^>]*href="\/(\d+)\/#pvareaid=2113601"[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!/4S店\s*$/.test(cleanText(html.slice(Math.max(0, match.index - 100), match.index)))) continue;
    const name = cleanText(match[2]);
    if (!name.startsWith('广汽传祺上海')) continue;
    dealers.push({ platform: 'autohome', id: match[1], name: displayName(name), own: match[1] === '2244670' });
  }
  return [...new Map(dealers.map(dealer => [dealer.id, dealer])).values()];
}

export async function fetchOfficialShanghaiDealers() {
  const response = await fetch(OFFICIAL_API, {
    method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
    body: JSON.stringify({ lng: '121.4737', lat: '31.2304' }), signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`官网 HTTP ${response.status}`);
  const body = await response.json();
  const dealers = body?.data?.list?.filter(item => item.cityName === '上海' && item.isActive === 1 && item.shortName);
  if (body.code !== 0 || !Array.isArray(dealers) || !dealers.some(item => item.shortName === '上海锦仓')) {
    throw new Error('官网未返回有效的上海授权店名单');
  }
  return new Set(dealers.map(item => item.shortName.trim()));
}

function officialName(dealer) {
  return dealer.name.replace(/^上海浦东锦仓店$/, '上海锦仓').replace(/店$/, '');
}

export async function discoverAuthorizedDealers() {
  const [officialResult, ...entries] = await Promise.allSettled([
    fetchOfficialShanghaiDealers(),
    ...Object.entries(DIRECTORY_URLS).map(async ([platform, url]) => {
    const html = await fetchHtml(url);
    const dealers = platform === 'yiche' ? parseYicheDirectory(html) : parseAutohomeDirectory(html);
    if (!dealers.length || !dealers.some(dealer => dealer.own)) throw new Error('未读到锦仓店，店铺名单校验失败');
    return { platform, url, dealers };
    }),
  ]);
  return Object.keys(DIRECTORY_URLS).map((platform, index) => {
    if (officialResult.status === 'rejected') return { platform, url: DIRECTORY_URLS[platform],
      error: `官网授权名单校验失败：${officialResult.reason.message}` };
    if (entries[index].status === 'rejected') return { platform, url: DIRECTORY_URLS[platform], error: entries[index].reason.message };
    const result = entries[index].value;
    const dealers = result.dealers.filter(dealer => officialResult.value.has(officialName(dealer)));
    if (!dealers.some(dealer => dealer.own)) return { platform, url: result.url, error: '锦仓店不在官网授权名单中' };
    return { ...result, dealers, officialCount: officialResult.value.size };
  });
}

export function applyDealerDirectory(state, results, at = new Date().toISOString()) {
  state.directory ||= {};
  for (const result of results) {
    if (result.error) {
      state.directory[result.platform] = { ...state.directory[result.platform], state: 'error', checkedAt: at, message: result.error };
      continue;
    }
    state.directory[result.platform] = { state: 'ok', checkedAt: at, count: result.dealers.length,
      officialCount: result.officialCount,
      ids: result.dealers.map(dealer => dealer.id), url: result.url, message: '' };
    for (const dealer of result.dealers) {
      const existing = state.config.dealers.find(item => item.platform === dealer.platform && item.id === dealer.id);
      if (!existing) state.config.dealers.push(dealer);
    }
  }
}
