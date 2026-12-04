const platformNames = { yiche: '易车', autohome: '汽车之家', dongchedi: '懂车帝' };
const platformGlyphs = { yiche: '易', autohome: '家', dongchedi: '懂' };
const viewNames = { overview: '运营总览', compare: '报价对比', ranking: '市场排名', consistency: '平台一致性', sources: '采集状态', settings: '监测设置' };
const staticSnapshot = window.PRICE_RADAR_STATIC === true;
let data = null;
let activeView = 'overview';
let toastTimer;

const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const formatPrice = yuan => yuan == null ? '—' : `${(yuan / 10000).toFixed(2)}万`;
const formatYuan = yuan => `${Math.abs(yuan).toLocaleString('zh-CN')}元`;
const timeText = iso => iso ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '尚未采集';
const fullTimeText = iso => iso ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '未知';
const sourceUrl = url => /^https:\/\/(dealer\.yiche\.com|dealer\.autohome\.com\.cn|www\.dongchedi\.com)\//.test(url || '') ? escapeHtml(url) : '#';

function canonicalModelName(model) {
  const value = String(model || '').trim();
  return ({ '传祺E9 PHEV': '传祺E9' })[value] || value;
}

function crossPlatformMatchKey(quote) {
  const [model = '', trim = ''] = String(quote.matchKey || '').split('|');
  const canonicalModel = model === '传祺E9PHEV' ? '传祺E9' : model;
  return `${canonicalModel}|${trim}`;
}

function quoteIsStale(quote) {
  const collectedAt = Date.parse(quote?.collectedAt || 0);
  const allowedMinutes = Math.max(10, Number(data?.config?.intervalMinutes || 5) * 2);
  return !collectedAt || Date.now() - collectedAt > allowedMinutes * 60_000;
}

function consistencyRows() {
  if (!data) return [];
  const groups = new Map();
  for (const quote of data.quotes.filter(item => item.own && item.granularity !== 'series')) {
    const key = crossPlatformMatchKey(quote);
    if (!groups.has(key)) groups.set(key, { key, quotes: {} });
    const current = groups.get(key).quotes[quote.platform];
    if (!current || Date.parse(quote.collectedAt || 0) >= Date.parse(current.collectedAt || 0)) {
      groups.get(key).quotes[quote.platform] = quote;
    }
  }
  return [...groups.values()].map(group => {
    const quotes = Object.values(group.quotes);
    const representative = quotes[0];
    const prices = quotes.map(quote => quote.priceYuan).filter(Number.isFinite);
    const spread = prices.length > 1 ? Math.max(...prices) - Math.min(...prices) : null;
    const different = spread != null && spread >= data.config.thresholdYuan;
    const incomplete = quotes.length < 3;
    const stale = quotes.some(quoteIsStale);
    return { ...group, model: canonicalModelName(representative.model), trim: representative.trim,
      spread, different, incomplete, stale };
  }).sort((a, b) => Number(b.different) - Number(a.different) || Number(b.incomplete) - Number(a.incomplete) ||
    Number(b.stale) - Number(a.stale) || a.model.localeCompare(b.model, 'zh-CN') ||
    (a.spread ?? -1) - (b.spread ?? -1));
}

function latestQuoteByDealer(quotes) {
  const latest = new Map();
  for (const quote of quotes) {
    const dealerKey = String(quote.dealerId || quote.dealerName || 'unknown');
    const current = latest.get(dealerKey);
    if (!current || Date.parse(quote.collectedAt || 0) >= Date.parse(current.collectedAt || 0)) latest.set(dealerKey, quote);
  }
  return [...latest.values()];
}

function medianPrice(prices) {
  const sorted = prices.slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function rankingRows() {
  if (!data) return [];
  const concrete = data.quotes.filter(quote => quote.granularity !== 'series' && Number.isFinite(quote.priceYuan));
  const groups = new Map();
  for (const quote of concrete) {
    const key = `${quote.platform}|${quote.matchKey}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(quote);
  }
  const rows = [];
  for (const quotes of groups.values()) {
    const ownQuotes = quotes.filter(quote => quote.own);
    if (!ownQuotes.length) continue;
    const own = ownQuotes.sort((a, b) => Date.parse(b.collectedAt || 0) - Date.parse(a.collectedAt || 0))[0];
    const competitors = latestQuoteByDealer(quotes.filter(quote => !quote.own));
    const marketQuotes = [own, ...competitors];
    const prices = marketQuotes.map(quote => quote.priceYuan);
    const minimum = Math.min(...prices);
    const gap = own.priceYuan - minimum;
    const rank = 1 + prices.filter(price => price < own.priceYuan).length;
    const status = competitors.length === 0 ? 'unmatched' : gap === 0 ? 'leading' : gap >= data.config.thresholdYuan ? 'attention' : 'close';
    const minimumQuote = marketQuotes.slice().sort((a, b) => a.priceYuan - b.priceYuan || Date.parse(b.collectedAt || 0) - Date.parse(a.collectedAt || 0))[0];
    rows.push({ own, competitors, minimum, minimumQuote, median: medianPrice(prices), gap, rank,
      total: marketQuotes.length, status, stale: marketQuotes.some(quoteIsStale),
      model: canonicalModelName(own.model), trim: own.trim });
  }
  const order = { attention: 0, close: 1, leading: 2, unmatched: 3 };
  return rows.sort((a, b) => order[a.status] - order[b.status] || b.gap - a.gap ||
    a.model.localeCompare(b.model, 'zh-CN') || a.own.priceYuan - b.own.priceYuan);
}

function showToast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3500);
}

function setView(view) {
  activeView = view;
  document.querySelectorAll('.view').forEach(node => node.classList.toggle('hidden', node.id !== `view-${view}`));
  document.querySelectorAll('.nav-item').forEach(node => node.classList.toggle('active', node.dataset.view === view));
  $('#breadcrumb-current').textContent = viewNames[view];
  if (view === 'compare') renderCompare();
  if (view === 'ranking') renderRanking();
  if (view === 'consistency') renderConsistency();
  if (view === 'sources') renderSources();
  if (view === 'settings') renderSettings();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function sourceBadge(platform) {
  return `<span class="platform-mark ${platform}">${platformGlyphs[platform] || '?'}</span>`;
}

function statusLabel(status) {
  return ({ alert: '竞店更低', lower: '本店更低', aligned: '报价接近', unmatched: '暂无同款', pending: '待采集' })[status] || status;
}

function comparisons() {
  if (!data) return [];
  const all = data.quotes.filter(q => q.granularity !== 'series');
  const competitorMap = new Map();
  for (const quote of all.filter(q => !q.own)) {
    const key = `${quote.platform}|${quote.matchKey}`;
    if (!competitorMap.has(key)) competitorMap.set(key, []);
    competitorMap.get(key).push(quote);
  }
  return all.filter(q => q.own).map(quote => {
    const competitors = (competitorMap.get(`${quote.platform}|${quote.matchKey}`) || []).sort((a, b) => a.priceYuan - b.priceYuan);
    const competitor = competitors[0];
    const diff = competitor ? quote.priceYuan - competitor.priceYuan : null;
    const threshold = data.config.thresholdYuan;
    const status = diff == null ? 'unmatched' : diff >= threshold && diff > 0 ? 'alert' : diff <= -threshold && diff < 0 ? 'lower' : 'aligned';
    return { kind: 'configuration', quote, competitor, competitors, diff, status };
  }).sort((a, b) => ({ alert: 0, aligned: 1, lower: 2, unmatched: 3 })[a.status] - ({ alert: 0, aligned: 1, lower: 2, unmatched: 3 })[b.status] || a.quote.model.localeCompare(b.quote.model, 'zh-CN'));
}

function seriesComparisons() {
  if (!data) return [];
  const all = data.quotes.filter(q => q.granularity === 'series');
  const competitorMap = new Map();
  for (const quote of all.filter(q => !q.own)) {
    if (!competitorMap.has(quote.seriesId)) competitorMap.set(quote.seriesId, []);
    competitorMap.get(quote.seriesId).push(quote);
  }
  return all.filter(q => q.own).map(quote => {
    const competitors = (competitorMap.get(quote.seriesId) || []).sort((a, b) => a.priceYuan - b.priceYuan);
    const competitor = competitors[0];
    const diff = competitor ? quote.priceYuan - competitor.priceYuan : null;
    const threshold = data.config.thresholdYuan;
    const status = diff == null ? 'unmatched' : diff >= threshold && diff > 0 ? 'alert' : diff <= -threshold && diff < 0 ? 'lower' : 'aligned';
    return { kind: 'series', quote, competitor, competitors, diff, status };
  });
}

function pendingDongchediComparisons() {
  if (!data) return [];
  const concreteModels = new Set(data.quotes
    .filter(quote => quote.own && quote.platform === 'dongchedi' && quote.granularity !== 'series')
    .map(quote => canonicalModelName(quote.model)));
  return seriesComparisons()
    .filter(item => !concreteModels.has(canonicalModelName(item.quote.model)))
    .map(item => ({
      kind: 'pending',
      quote: { ...item.quote, trim: '具体配置采集中' },
      competitor: null,
      competitors: [],
      diff: null,
      status: 'pending',
    }));
}

function renderTable(rows, destination, limit = Infinity) {
  const node = $(destination);
  if (!rows.length) {
    if (node._renderSignature === 'empty') return;
    node._renderSignature = 'empty';
    node.innerHTML = `<div class="empty"><span class="empty-icon">◇</span>暂无可对比报价。点击右上角“立即采集”获取最新数据。</div>`;
    return;
  }
  const visibleRows = rows.slice(0, limit);
  const signature = JSON.stringify(visibleRows);
  if (node._renderSignature === signature) return;
  node._renderSignature = signature;
  const body = visibleRows.map(({ quote, competitor, competitors, diff, status }) => {
    const dropdown = competitors.length ? `<details class="competitor-dropdown" name="${destination.slice(1)}-competitors"><summary>查看 ${competitors.length} 家竞店 <span class="dropdown-chevron" aria-hidden="true">⌄</span></summary><div class="competitor-menu"><div class="competitor-menu-head"><b>同款竞店报价</b><small>${escapeHtml(quote.model)} · ${escapeHtml(quote.trim)}</small></div><div class="competitor-menu-list">${competitors.map((other, index) => `<div class="competitor-option"><div class="competitor-option-top"><b>${escapeHtml(other.dealerName)}</b><strong>${formatPrice(other.priceYuan)}</strong></div><div class="competitor-option-bottom"><span>${index === 0 ? '当前最低 · ' : ''}${timeText(other.collectedAt)}</span><a href="${sourceUrl(other.sourceUrl)}" target="_blank" rel="noopener noreferrer">查看原始报价 ↗</a></div></div>`).join('')}</div></div></details>` : '';
    return `<tr>
    <td><span class="model-name">${escapeHtml(quote.model)} <span class="model-platform">· ${platformNames[quote.platform]}</span></span><span class="trim-name" title="${escapeHtml(quote.trim)}">${escapeHtml(quote.trim)}</span></td>
    <td><span class="price-main">${formatPrice(quote.priceYuan)}</span><span class="trim-name">上海锦仓店 · 更新 ${timeText(quote.collectedAt)}</span></td>
    <td>${competitor ? `<span class="price-main price-low">${formatPrice(competitor.priceYuan)}</span><span class="trim-name" title="${escapeHtml(competitor.dealerName)}">${escapeHtml(competitor.dealerName)}</span>` : '<span class="trim-name">—</span>'}</td>
    <td>${diff == null ? '—' : `<span class="delta ${status}">${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${formatYuan(diff)}</span>`}</td>
    <td><span class="badge ${status}">${statusLabel(status)}</span><div class="source-actions"><a class="source-link" href="${sourceUrl(quote.sourceUrl)}" target="_blank" rel="noopener noreferrer">上海锦仓店报价 ↗</a>${dropdown}</div></td>
  </tr>`;
  }).join('');
  node.innerHTML = `<table class="quote-table"><thead><tr><th>车型与配置</th><th>锦仓店报价</th><th>其它店最低</th><th>差价</th><th>状态 / 来源</th></tr></thead><tbody>${body}</tbody></table>`;
}

function syncModelFilter() {
  const select = $('#model-filter');
  const current = select.value || 'all';
  const models = [...new Set(data.quotes.filter(q => q.own).map(q => canonicalModelName(q.model)))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const signature = models.join('|');
  if (select._modelSignature === signature) return;
  select._modelSignature = signature;
  select.innerHTML = `<option value="all">全部车型（${models.length}）</option>${models.map(model => `<option value="${escapeHtml(model)}">${escapeHtml(model)}</option>`).join('')}`;
  select.value = models.includes(current) ? current : 'all';
}

function modelShortName(model) {
  const short = model.replace(/^传祺/, '').replace(/^向往/, '').trim();
  return short.length <= 8 ? short : short.slice(0, 8);
}

function formatQuotePrice(quote, isSeries = false) {
  if (!isSeries) return formatPrice(quote.priceYuan);
  const max = quote.maxPriceYuan || quote.priceYuan;
  return max === quote.priceYuan ? formatPrice(quote.priceYuan) : `${formatPrice(quote.priceYuan)}–${formatPrice(max)}`;
}

function competitorDropdown(item, groupIndex, rowIndex) {
  const { quote, competitors } = item;
  if (!competitors.length) return '';
  const isSeries = item.kind === 'series';
  const title = isSeries ? '同车系竞店报价区间' : '同款竞店报价';
  const description = isSeries ? `${quote.model} · 具体配置可能不同` : `${quote.model} · ${quote.trim}`;
  return `<details class="competitor-dropdown" name="model-${groupIndex}-row-${rowIndex}"><summary>查看 ${competitors.length} 家竞店 <span class="dropdown-chevron" aria-hidden="true">⌄</span></summary><div class="competitor-menu"><div class="competitor-menu-head"><b>${escapeHtml(title)}</b><small>${escapeHtml(description)}</small></div><div class="competitor-menu-list">${competitors.map((other, index) => `<div class="competitor-option"><div class="competitor-option-top"><b>${escapeHtml(other.dealerName)}</b><strong>${formatQuotePrice(other, isSeries)}</strong></div><div class="competitor-option-bottom"><span>${index === 0 ? '当前最低 · ' : ''}${timeText(other.collectedAt)}</span><a href="${sourceUrl(other.sourceUrl)}" target="_blank" rel="noopener noreferrer">查看原始报价 ↗</a></div></div>`).join('')}</div></div></details>`;
}

function renderGroupedCompare(itemsToRender) {
  const node = $('#compare-table');
  if (!itemsToRender.length) {
    node._renderSignature = 'empty';
    node.innerHTML = `<div class="empty"><span class="empty-icon">◇</span>当前筛选下暂无可对比报价，请更换车型或筛选条件。</div>`;
    return;
  }
  const groups = new Map();
  for (const item of itemsToRender) {
    const key = canonicalModelName(item.quote.model);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const orderedGroups = [...groups.entries()].sort((a, b) => {
    const rank = group => Math.min(...group.map(item => ({ alert: 0, aligned: 1, lower: 2, unmatched: 3 })[item.status]));
    return rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0], 'zh-CN');
  });
  const signature = JSON.stringify(orderedGroups);
  if (node._renderSignature === signature) return;
  node._renderSignature = signature;
  const platformOrder = ['dongchedi', 'autohome', 'yiche'];
  const rowsHtml = orderedGroups.map(([model, items], groupIndex) => {
    const prices = items.filter(item => item.kind === 'configuration').map(item => item.quote.priceYuan).filter(Number.isFinite);
    const minPrice = prices.length ? Math.min(...prices) : null;
    const maxPrice = prices.length ? Math.max(...prices) : null;
    const alerts = items.filter(item => item.status === 'alert').length;
    const configurationCount = items.filter(item => item.kind === 'configuration').length;
    const pendingCount = items.filter(item => item.kind === 'pending').length;
    const countText = [configurationCount ? `${configurationCount} 款配置` : '', pendingCount ? '懂车帝待采集' : ''].filter(Boolean).join(' · ');
    const platformGroups = platformOrder
      .map(platform => [platform, items.filter(item => item.quote.platform === platform)])
      .filter(([, platformItems]) => platformItems.length);
    const totalRows = platformGroups.reduce((total, [, platformItems]) => total + platformItems.length, 0);
    let modelCellWritten = false;
    let rowIndex = 0;
    return platformGroups.map(([platform, platformItems], platformIndex) => {
      platformItems.sort((a, b) => a.quote.priceYuan - b.quote.priceYuan || a.quote.trim.localeCompare(b.quote.trim, 'zh-CN'));
      return platformItems.map((item, platformRowIndex) => {
        const { quote, competitor, diff, status } = item;
        const isPending = item.kind === 'pending';
        const firstModelRow = !modelCellWritten;
        const modelPrice = prices.length ? `${formatPrice(minPrice)}${maxPrice === minPrice ? '' : `–${formatPrice(maxPrice)}`}` : '等待具体报价';
        const modelCell = firstModelRow ? `<td class="model-group model-cell" rowspan="${totalRows}"><div class="model-cell-content"><span class="model-monogram" aria-hidden="true">${escapeHtml(modelShortName(model))}</span><div class="model-group-title"><h2>${escapeHtml(model)}</h2><span class="model-count">${countText}</span></div><span class="model-price-range">${modelPrice}</span>${alerts ? `<span class="model-alert-count">${alerts} 项竞店更低</span>` : '<span class="model-ok-count">报价平稳</span>'}</div></td>` : '';
        modelCellWritten = true;
        const platformCount = platformItems.every(entry => entry.kind === 'pending') ? '等待具体配置' : `${platformItems.length} 条`;
        const platformCell = platformRowIndex === 0 ? `<td class="platform-cell ${platform}" rowspan="${platformItems.length}"><div class="platform-cell-content"><span class="platform-mark ${platform}">${platformGlyphs[platform]}</span><strong>${platformNames[platform]}</strong><small>${platformCount}</small></div></td>` : '';
        const configLabel = isPending ? `<span>具体配置等待采集</span><small class="configuration-note">采集后将在这里逐条列出年款与配置</small>` : escapeHtml(quote.trim);
        const diffText = diff == null ? '—' : `<span class="delta ${status}">${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${formatYuan(diff)}</span>`;
        const classes = [firstModelRow && groupIndex > 0 ? 'model-start' : '', platformRowIndex === 0 && platformIndex > 0 ? 'platform-start' : '', isPending ? 'platform-pending-row' : ''].filter(Boolean).join(' ');
        const ownPrice = isPending ? '<span class="pending-copy">等待采集</span>' : `<span class="price-main">${formatQuotePrice(quote)}</span>`;
        const sourceLabel = isPending ? '打开懂车帝 ↗' : '上海锦仓店报价 ↗';
        const updatedLabel = isPending ? '' : `<span class="row-updated">采集 ${timeText(quote.collectedAt)}</span>`;
        const competitorPrice = isPending ? '<span class="trim-name">采集后显示</span>' : competitor ? `<span class="price-main price-low">${formatQuotePrice(competitor)}</span><span class="lowest-dealer" title="${escapeHtml(competitor.dealerName)}">${escapeHtml(competitor.dealerName)}</span>` : '<span class="trim-name">暂无同款</span>';
        const html = `<tr class="${classes}">${modelCell}${platformCell}<td class="configuration-column"><span class="configuration-name" title="${escapeHtml(quote.trim)}">${configLabel}</span></td><td>${ownPrice}<a class="row-source-link" href="${sourceUrl(quote.sourceUrl)}" target="_blank" rel="noopener noreferrer">${sourceLabel}</a>${updatedLabel}</td><td>${competitorPrice}</td><td>${diffText}</td><td><div class="row-status-actions"><span class="badge ${status}">${statusLabel(status)}</span>${competitorDropdown(item, groupIndex, rowIndex)}</div></td></tr>`;
        rowIndex += 1;
        return html;
      }).join('');
    }).join('');
  }).join('');
  node.innerHTML = `<div class="model-table-wrap"><table class="model-quote-table comparison-matrix"><thead><tr><th>车型</th><th>平台</th><th>年款与配置</th><th>本店报价</th><th>他店报价</th><th>差价</th><th>状态 / 明细</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
}

function renderStats(rows) {
  const models = new Set(data.quotes.filter(q => q.own && q.granularity !== 'series').map(q => canonicalModelName(q.model)));
  const alerts = rows.filter(x => x.status === 'alert').length;
  const platformCount = new Set(data.quotes.filter(q => q.granularity !== 'series').map(q => q.platform)).size;
  const cards = [
    ['在监测车系', models.size, '锦仓店三个平台展示', '▦', 'blue'],
    ['已采集报价', data.quotes.filter(q => q.granularity !== 'series').length, '三个平台的具体配置', '¥', 'green'],
    ['差价异常', alerts, `竞店低于本店 ≥ ${formatYuan(data.config.thresholdYuan)}`, '!', 'orange'],
    ['有效平台', `${platformCount} / 3`, '有成功采集结果', '◈', 'purple'],
  ];
  $('#stat-grid').innerHTML = cards.map(([label, value, sub, icon, color]) => `<div class="stat-card"><div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon ${color}">${icon}</span></div><div class="stat-value">${value}</div><div class="stat-sub">${sub}</div></div>`).join('');
}

function platformStatus(platform) {
  const dealers = data.config.dealers.filter(d => d.platform === platform);
  const sources = dealers.map(d => data.sources[`${platform}:${d.id}`]).filter(Boolean);
  const success = sources.filter(s => s.state === 'ok' || s.state === 'partial');
  const directory = data.directory?.[platform];
  const roster = directory?.state === 'ok' ? `官网在营 ${directory.officialCount} 家 · 平台可见 ${directory.count} 家 4S 店` :
    directory?.state === 'error' ? '店铺名单更新失败' : `已监测 ${dealers.length} 家店铺`;
  const label = `${success.length}/${dealers.length} 家已采集`;
  if (sources.some(s => s.state === 'running')) return { state: 'running', label, description: `${roster} · 采集中` };
  if (success.length) return { state: success.length === dealers.length ? 'ok' : 'partial', label,
    description: `${roster} · 最近采集 ${timeText(success.map(x => x.at).sort().at(-1))}` };
  if (sources.some(s => s.state === 'error')) return { state: 'error', label, description: `${roster} · ${sources.find(s => s.state === 'error').message}` };
  return { state: 'pending', label, description: `${roster} · 等待首次采集` };
}

function renderOverviewSources() {
  $('#overview-sources').innerHTML = ['yiche', 'autohome', 'dongchedi'].map(platform => {
    const status = platformStatus(platform);
    return `<div class="source-item">${sourceBadge(platform)}<div class="source-item-main"><b>${platformNames[platform]}</b><small title="${escapeHtml(status.description)}">${escapeHtml(status.description)}</small></div><span class="source-state ${status.state}">${escapeHtml(status.label)}</span></div>`;
  }).join('');
}

function renderChanges() {
  const changes = data.history.filter(h => h.oldPriceYuan != null).slice(-4).reverse();
  $('#overview-changes').innerHTML = changes.length ? changes.map(h => `<div class="change-item"><span class="change-marker"></span><div class="change-info"><b>${escapeHtml(h.model)} · ${escapeHtml(h.dealerName)}</b><small>${platformNames[h.platform]} · ${timeText(h.at)}</small></div><span class="change-price">${h.priceYuan > h.oldPriceYuan ? '+' : '−'}${formatYuan(h.priceYuan - h.oldPriceYuan)}</span></div>`).join('') : `<div class="empty">首次采集完成后，调价记录会显示在这里。</div>`;
}

function renderOverview() {
  const rows = comparisons();
  renderStats(rows);
  renderTable(rows, '#overview-table', 6);
  renderOverviewSources();
  renderChanges();
  const last = data.runs.at(-1);
  $('#hero-sync').textContent = staticSnapshot ? `快照发布 ${fullTimeText(data.publishedAt)}` : last ? `最近巡检 ${timeText(last.finishedAt || last.at)}` : '等待首次采集';
  $('#hero-interval').textContent = staticSnapshot ? '在线仅显示已发布数据' : `每 ${data.config.intervalMinutes} 分钟`;
  const button = $('#sync-button');
  const dongchediBusy = ['queued', 'running'].includes(data.extensionControl?.state);
  button.disabled = staticSnapshot || data.syncing || dongchediBusy;
  button.textContent = staticSnapshot ? '只读数据快照' : data.syncing || dongchediBusy ? '⏳ 三平台采集中…' : '↻ 立即采集';
}

function renderCompare() {
  if (!data) return;
  syncModelFilter();
  const search = $('#search-input').value.trim().toLowerCase();
  const model = $('#model-filter').value;
  const platform = $('#platform-filter').value;
  const status = $('#status-filter').value;
  const matchesFilters = item => (model === 'all' || canonicalModelName(item.quote.model) === model) &&
    (platform === 'all' || item.quote.platform === platform) &&
    (status === 'all' || item.status === status) &&
    (!search || `${item.quote.model} ${item.quote.trim} ${item.quote.dealerName} ${item.competitors.map(other => other.dealerName).join(' ')}`.toLowerCase().includes(search));
  const configurationRows = comparisons().filter(matchesFilters);
  const pendingRows = pendingDongchediComparisons().filter(matchesFilters);
  const combinedRows = [...configurationRows, ...pendingRows];
  const modelCount = new Set(combinedRows.map(item => canonicalModelName(item.quote.model))).size;
  $('#table-count').textContent = `显示 ${modelCount} 个车系 · ${configurationRows.length} 款配置${pendingRows.length ? ` · 懂车帝 ${pendingRows.length} 个车系等待具体配置` : ''} · 共 ${data.quotes.filter(q => q.granularity !== 'series').length} 条具体配置报价 · ${staticSnapshot ? `快照发布 ${fullTimeText(data.publishedAt)}` : '页面每 5 秒同步最新采集结果'}`;
  $('#model-scope-pill').textContent = `上海 · ${model === 'all' ? '全部车型' : model}`;
  renderGroupedCompare(combinedRows);
}

function syncRankingModelFilter(rows) {
  const select = $('#ranking-model-filter');
  const current = select.value || 'all';
  const models = [...new Set(rows.map(row => row.model))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const signature = models.join('|');
  if (select._modelSignature === signature) return;
  select._modelSignature = signature;
  select.innerHTML = `<option value="all">全部车型（${models.length}）</option>${models.map(model => `<option value="${escapeHtml(model)}">${escapeHtml(model)}</option>`).join('')}`;
  select.value = models.includes(current) ? current : 'all';
}

function rankingStatusBadge(row) {
  const label = ({ attention: '需要关注', close: '接近最低', leading: '最低或并列最低', unmatched: '暂无竞店同款' })[row.status];
  return `<div class="ranking-badges"><span class="ranking-badge ${row.status}">${label}</span>${row.stale ? '<span class="ranking-badge stale">数据已过期</span>' : ''}</div>`;
}

function renderRanking() {
  if (!data) return;
  const allRows = rankingRows();
  syncRankingModelFilter(allRows);
  const search = $('#ranking-search').value.trim().toLowerCase();
  const model = $('#ranking-model-filter').value;
  const platform = $('#ranking-platform-filter').value;
  const status = $('#ranking-status-filter').value;
  const rows = allRows.filter(row => (model === 'all' || row.model === model) &&
    (platform === 'all' || row.own.platform === platform) &&
    (status === 'all' || (status === 'stale' ? row.stale : row.status === status)) &&
    (!search || `${row.model} ${row.trim}`.toLowerCase().includes(search)));
  const rankable = allRows.filter(row => row.status !== 'unmatched').length;
  const leading = allRows.filter(row => row.status === 'leading').length;
  const attention = allRows.filter(row => row.status === 'attention').length;
  const unmatched = allRows.filter(row => row.status === 'unmatched').length;
  const maxGap = Math.max(0, ...allRows.map(row => row.gap));
  const stats = [
    ['可排名配置', rankable, '至少有 1 家竞店同款'],
    ['最低或并列最低', leading, '锦仓店当前价格领先'],
    ['需要关注', attention, `高于最低价至少 ${formatYuan(data.config.thresholdYuan)}`],
    ['暂无竞店同款', unmatched, '未发现精确匹配配置'],
    ['最大落后差额', formatYuan(maxGap), '锦仓店与市场最低价差'],
  ];
  $('#ranking-stats').innerHTML = stats.map(([label, value, note], index) => `<div class="ranking-stat-card tone-${index}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b><small>${escapeHtml(note)}</small></div>`).join('');
  $('#ranking-count').textContent = `显示 ${rows.length} 款配置 · ${allRows.filter(row => row.stale).length} 款含过期报价 · 同平台精确匹配 · ${staticSnapshot ? `快照发布 ${fullTimeText(data.publishedAt)}` : '页面每 5 秒同步最新采集结果'}`;
  $('#ranking-scope-pill').textContent = `上海锦仓店 · ${model === 'all' ? '全部车型' : model}`;
  if (!rows.length) {
    $('#ranking-table').innerHTML = '<div class="empty">当前筛选条件下没有配置。</div>';
    return;
  }
  const body = rows.map(row => {
    const minDealer = row.minimumQuote.own ? '上海锦仓店' : row.minimumQuote.dealerName;
    const rankText = row.status === 'unmatched' ? '—' : `第 ${row.rank} / ${row.total}`;
    return `<tr class="ranking-row ${row.status}"><td><strong>${escapeHtml(row.model)}</strong><span>${escapeHtml(row.trim)}</span></td><td><span class="platform-chip ${row.own.platform}">${platformNames[row.own.platform]}</span></td><td><a class="ranking-price" href="${sourceUrl(row.own.sourceUrl)}" target="_blank" rel="noopener noreferrer">${formatPrice(row.own.priceYuan)}</a><span class="ranking-time ${quoteIsStale(row.own) ? 'stale' : ''}">${quoteIsStale(row.own) ? '已过期 · ' : ''}${timeText(row.own.collectedAt)}</span></td><td><span class="ranking-low">${row.status === 'unmatched' ? '—' : formatPrice(row.minimum)}</span><span class="ranking-dealer">${row.status === 'unmatched' ? '暂无竞店同款' : escapeHtml(minDealer)}</span></td><td><span class="ranking-median">${row.status === 'unmatched' ? '—' : formatPrice(row.median)}</span></td><td><b class="ranking-position ${row.status}">${rankText}</b></td><td><b class="ranking-gap ${row.status}">${row.status === 'unmatched' ? '—' : row.gap === 0 ? '±0元' : `+${formatYuan(row.gap)}`}</b></td><td>${rankingStatusBadge(row)}</td></tr>`;
  }).join('');
  $('#ranking-table').innerHTML = `<div class="ranking-table-wrap"><table class="ranking-table"><thead><tr><th>车型与配置</th><th>平台</th><th>锦仓报价</th><th>市场最低</th><th>市场中位</th><th>锦仓排名</th><th>与最低价差额</th><th>状态</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function syncConsistencyModelFilter(rows) {
  const select = $('#consistency-model-filter');
  const current = select.value || 'all';
  const models = [...new Set(rows.map(row => row.model))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const signature = models.join('|');
  if (select._modelSignature === signature) return;
  select._modelSignature = signature;
  select.innerHTML = `<option value="all">全部车型（${models.length}）</option>${models.map(model => `<option value="${escapeHtml(model)}">${escapeHtml(model)}</option>`).join('')}`;
  select.value = models.includes(current) ? current : 'all';
}

function consistencyPriceCell(quote) {
  if (!quote) return '<span class="consistency-missing">暂无报价</span>';
  const stale = quoteIsStale(quote);
  return `<a class="consistency-price" href="${sourceUrl(quote.sourceUrl)}" target="_blank" rel="noopener noreferrer">${formatPrice(quote.priceYuan)}</a><span class="consistency-time ${stale ? 'stale' : ''}">${stale ? '已过期 · ' : ''}${timeText(quote.collectedAt)}</span>`;
}

function renderConsistency() {
  if (!data) return;
  const allRows = consistencyRows();
  syncConsistencyModelFilter(allRows);
  const search = $('#consistency-search').value.trim().toLowerCase();
  const model = $('#consistency-model-filter').value;
  const status = $('#consistency-status-filter').value;
  const matchesStatus = row => status === 'all' ||
    (status === 'different' && row.different) ||
    (status === 'aligned' && !row.different && row.spread != null) ||
    (status === 'incomplete' && row.incomplete) ||
    (status === 'stale' && row.stale);
  const rows = allRows.filter(row => (model === 'all' || row.model === model) && matchesStatus(row) &&
    (!search || `${row.model} ${row.trim}`.toLowerCase().includes(search)));
  const complete = allRows.filter(row => !row.incomplete).length;
  const different = allRows.filter(row => row.different).length;
  const incomplete = allRows.filter(row => row.incomplete).length;
  const stale = allRows.filter(row => row.stale).length;
  const maxSpread = Math.max(0, ...allRows.map(row => row.spread || 0));
  const stats = [
    ['本店配置', allRows.length, '跨平台归并后的配置'],
    ['三平台齐全', complete, '三个平台均有报价'],
    ['存在价差', different, `差价达到 ${formatYuan(data.config.thresholdYuan)}`],
    ['缺失或未匹配', incomplete, '平台缺失或配置名称不同'],
    ['最大价差', formatYuan(maxSpread), '同一配置跨平台差额'],
  ];
  $('#consistency-stats').innerHTML = stats.map(([label, value, note], index) => `<div class="consistency-stat-card tone-${index}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b><small>${escapeHtml(note)}</small></div>`).join('');
  $('#consistency-count').textContent = `显示 ${rows.length} 款配置 · ${stale} 款含过期报价 · 仅精确匹配 · 报价一致按差价低于 ${formatYuan(data.config.thresholdYuan)} 判断`;
  $('#consistency-scope-pill').textContent = `上海锦仓店 · ${model === 'all' ? '全部车型' : model}`;
  if (!rows.length) {
    $('#consistency-table').innerHTML = '<div class="empty">当前筛选条件下没有配置。</div>';
    return;
  }
  const body = rows.map(row => {
    const badges = [
      row.different ? '<span class="consistency-badge different">存在价差</span>' : row.spread != null ? '<span class="consistency-badge aligned">报价一致</span>' : '',
      row.incomplete ? '<span class="consistency-badge incomplete">缺失或未匹配</span>' : '',
      row.stale ? '<span class="consistency-badge stale">数据已过期</span>' : '',
    ].filter(Boolean).join('');
    return `<tr class="${row.different ? 'has-difference' : ''}"><td><strong>${escapeHtml(row.model)}</strong><span>${escapeHtml(row.trim)}</span></td><td>${consistencyPriceCell(row.quotes.dongchedi)}</td><td>${consistencyPriceCell(row.quotes.yiche)}</td><td>${consistencyPriceCell(row.quotes.autohome)}</td><td><b class="consistency-spread ${row.different ? 'different' : ''}">${row.spread == null ? '—' : formatYuan(row.spread)}</b></td><td><div class="consistency-badges">${badges}</div></td></tr>`;
  }).join('');
  $('#consistency-table').innerHTML = `<div class="consistency-table-wrap"><table class="consistency-table"><thead><tr><th>车型与配置</th><th>懂车帝</th><th>易车</th><th>汽车之家</th><th>最大价差</th><th>状态</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderSources() {
  if (!data) return;
  $('#source-overview').innerHTML = ['yiche', 'autohome', 'dongchedi'].map(platform => {
    const status = platformStatus(platform);
    return `<div class="summary-card"><div><span class="platform-mark ${platform}">${platformGlyphs[platform]}</span><small>${platformNames[platform]}</small></div><div style="text-align:right"><b>${escapeHtml(status.label)}</b><small>${escapeHtml(status.description)}</small></div></div>`;
  }).join('');
  const browserHelp = data.sources['dongchedi:227504']?.state === 'ok' ? '' : `<div class="source-help"><b>懂车帝需要在已登录的浏览器中采集</b><span>Edge 打开 edge://extensions/，Chrome 打开 chrome://extensions/；加载本项目的 chrome-collector 文件夹，再点击插件中的“立即采集懂车帝”。网页会自动接收具体年款、配置和店铺报价。</span></div>`;
  $('#source-list').innerHTML = browserHelp + data.config.dealers.map(dealer => {
    const source = data.sources[`${dealer.platform}:${dealer.id}`];
    const status = source?.state || 'pending';
    const label = ({ ok: '正常', partial: '部分成功', running: '采集中', error: '失败', pending: '待采集' })[status];
    return `<div class="source-detail"><span>${sourceBadge(dealer.platform)}</span><div class="dealer-title">${escapeHtml(dealer.name)}${dealer.own ? ' · 本店' : ''}<small>${platformNames[dealer.platform]} · ID ${escapeHtml(dealer.id)}</small></div><span class="source-state ${status}">${label}</span><span class="source-time">${timeText(source?.at)}</span><span class="source-message" title="${escapeHtml(source?.message || '')}">${source?.count || 0} 条报价${source?.message ? ` · ${escapeHtml(source.message)}` : ''}</span></div>`;
  }).join('');
  $('#run-list').innerHTML = data.runs.length ? data.runs.slice().reverse().map(run => `<div class="run-item"><b>${timeText(run.at)}</b><span class="source-state ${run.state === 'ok' ? 'ok' : run.state === 'running' ? 'running' : 'partial'}">${({ ok: '完成', partial: '部分成功', error: '失败', running: '采集中' })[run.state]}</span><span>成功 ${run.successfulDealers || 0} 家 · 失败 ${run.failedDealers || 0} 家</span><span>采集 ${run.collected || 0} 条</span></div>`).join('') : `<div class="empty">暂无采集记录。</div>`;
}

function renderSettings() {
  if (!data) return;
  $('#threshold-input').value = data.config.thresholdYuan;
  $('#interval-input').value = data.config.intervalMinutes;
  $('#dealer-list').innerHTML = data.config.dealers.map(dealer => {
    const directoryListed = data.directory?.[dealer.platform]?.ids?.includes(dealer.id);
    const action = dealer.own ? '<span></span>' : directoryListed ? '<span class="auto-label">自动同步</span>' :
      `<button data-remove="${dealer.platform}:${dealer.id}">移除</button>`;
    return `<div class="dealer-row"><span>${platformNames[dealer.platform]}</span><b>${escapeHtml(dealer.name)}${dealer.own ? ' · 本店' : ''}</b><small>ID ${escapeHtml(dealer.id)}</small>${action}</div>`;
  }).join('');
}

async function refresh() {
  try {
    const response = await fetch(staticSnapshot ? './snapshot.json' : '/api/state', { cache: 'no-store' });
    if (!response.ok) throw new Error('无法读取数据');
    data = await response.json();
    if (staticSnapshot) {
      const newestQuote = data.quotes.map(quote => quote.collectedAt).filter(Boolean).sort().at(-1);
      $('.snapshot-banner span').textContent = `快照发布：${fullTimeText(data.publishedAt)}；最近报价采集：${fullTimeText(newestQuote)}。网页每分钟检查是否发布了新快照。`;
    }
    renderOverview();
    if (activeView === 'compare') renderCompare();
    if (activeView === 'ranking') renderRanking();
    if (activeView === 'consistency') renderConsistency();
    if (activeView === 'sources') renderSources();
  } catch (error) { showToast(error.message); }
}

async function postJson(url, payload) {
  if (staticSnapshot) throw new Error('在线版为只读快照，请在本机报价雷达中执行采集或修改设置');
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || result.message || '操作失败');
  return result;
}

async function saveConfig(config) {
  try {
    await postJson('/api/config', config);
    showToast('设置已保存，下次采集生效');
    await refresh();
    renderSettings();
  } catch (error) { showToast(error.message); }
}

document.addEventListener('click', async event => {
  if (!event.target.closest('.competitor-dropdown')) {
    document.querySelectorAll('.competitor-dropdown[open]').forEach(menu => { menu.open = false; });
  }
  const view = event.target.closest('[data-view]')?.dataset.view;
  if (view) return setView(view);
  const remove = event.target.closest('[data-remove]')?.dataset.remove;
  if (remove && data) {
    const dealers = data.config.dealers.filter(d => `${d.platform}:${d.id}` !== remove);
    return saveConfig({ ...data.config, dealers });
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') document.querySelectorAll('.competitor-dropdown[open]').forEach(menu => { menu.open = false; });
});
document.addEventListener('toggle', event => {
  const dropdown = event.target;
  if (!dropdown.matches?.('.competitor-dropdown')) return;
  if (!dropdown.open) return dropdown.classList.remove('open-up');
  const panelHeight = dropdown.querySelector('.competitor-menu').offsetHeight;
  const rect = dropdown.getBoundingClientRect();
  dropdown.classList.toggle('open-up', window.innerHeight - rect.bottom < panelHeight + 12 && rect.top > window.innerHeight - rect.bottom);
}, true);
$('#sync-button').addEventListener('click', async () => {
  if (staticSnapshot) return showToast('在线版为只读快照，实时采集请打开本机报价雷达');
  try { await postJson('/api/sync', {}); showToast('三个平台已开始或排队采集，懂车帝扩展将在 1 分钟内响应'); await refresh(); }
  catch (error) { showToast(error.message); }
});
$('#save-settings').addEventListener('click', () => {
  if (!data) return;
  saveConfig({ ...data.config, thresholdYuan: Number($('#threshold-input').value), intervalMinutes: Number($('#interval-input').value) });
});
$('#add-dealer').addEventListener('click', () => {
  if (!data) return;
  const platform = $('#dealer-platform').value, name = $('#dealer-name').value.trim();
  const input = $('#dealer-id').value.trim();
  let id = input, url;
  if (input.startsWith('https://')) {
    try {
      const parsed = new URL(input);
      const hosts = { yiche: 'dealer.yiche.com', autohome: 'dealer.autohome.com.cn', dongchedi: 'www.dongchedi.com' };
      if (parsed.hostname !== hosts[platform]) throw new Error('网址与平台不匹配');
      id = parsed.pathname.match(platform === 'dongchedi' ? /^\/agent\/(\d+)/ : /^\/(\d+)/)?.[1] || '';
      if (platform === 'dongchedi') url = input;
    } catch { return showToast('店铺网址与所选平台不匹配'); }
  }
  const validId = platform === 'dongchedi' ? /^\d{1,12}$/ : /^\d{4,12}$/;
  if (!name || !validId.test(id)) return showToast('请填写店铺名称和正确的数字 ID');
  if (data.config.dealers.some(d => d.platform === platform && d.id === id)) return showToast('这家店铺已在监测中');
  saveConfig({ ...data.config, dealers: [...data.config.dealers, { platform, id, name, own: false, ...(url ? { url } : {}) }] });
  $('#dealer-name').value = ''; $('#dealer-id').value = '';
});
['#search-input', '#model-filter', '#platform-filter', '#status-filter'].forEach(selector => $(selector).addEventListener('input', renderCompare));
['#ranking-search', '#ranking-model-filter', '#ranking-platform-filter', '#ranking-status-filter'].forEach(selector => $(selector).addEventListener('input', renderRanking));
['#consistency-search', '#consistency-model-filter', '#consistency-status-filter'].forEach(selector => $(selector).addEventListener('input', renderConsistency));
$('#today').textContent = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
if (staticSnapshot) {
  document.documentElement.classList.add('static-snapshot');
  document.querySelector('.topbar').insertAdjacentHTML('afterend', '<div class="snapshot-banner"><b>在线只读版</b><span>展示最近一次发布的数据快照；五分钟自动采集和设置修改仍在上海锦仓店本机运行。</span></div>');
}
refresh();
setInterval(refresh, staticSnapshot ? 60_000 : 5000);
