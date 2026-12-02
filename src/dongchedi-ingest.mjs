import { normalizeName } from './collector.mjs';

export function normalizeDongchediQuotes(rows, dealer) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) throw new Error(`配置报价数量不正确：${Array.isArray(rows) ? rows.length : '非数组'} 条`);
  return rows.map((row, index) => {
    const model = String(row.model || '').trim();
    const trim = String(row.trim || '').trim();
    const priceYuan = Number(row.priceYuan);
    const guideYuan = row.guideYuan == null ? null : Number(row.guideYuan);
    const seriesId = String(row.seriesId || '');
    const specId = String(row.specId || '');
    if (!model || model.length > 40 || !trim || trim.length > 100 || !/^\d{2,10}$/.test(seriesId) ||
      !/^\d{2,12}$/.test(specId) || !Number.isInteger(priceYuan) || priceYuan < 10000 || priceYuan > 2000000 ||
      (guideYuan != null && (!Number.isInteger(guideYuan) || guideYuan < 10000 || guideYuan > 2000000))) {
      throw new Error(`第 ${index + 1} 条配置报价数据不正确：车系=${seriesId || '空'}，配置=${specId || '空'}，报价=${String(row.priceYuan)}`);
    }
    const requestedSourceUrl = String(row.sourceUrl || '');
    const sourceUrl = new RegExp(`^https://www\\.dongchedi\\.com/dealer/${seriesId}\\?[^#]*\\bcarId=${specId}(?:&|$)`).test(requestedSourceUrl) ?
      requestedSourceUrl : `https://www.dongchedi.com/dealer/${seriesId}?carId=${specId}`;
    return { platform: 'dongchedi', dealerId: dealer.id, dealerName: dealer.name, own: dealer.own, city: '上海',
      model, trim, priceYuan, guideYuan, condition: guideYuan && priceYuan < guideYuan ? `↓ ${((guideYuan - priceYuan) / 10000).toFixed(2)}万` : '',
      sourceUrl, matchKey: `${normalizeName(model)}|${normalizeName(trim)}`, seriesId, specId };
  });
}
