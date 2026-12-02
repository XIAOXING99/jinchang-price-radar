import fs from 'node:fs';
import path from 'node:path';
import { quoteKey } from './collector.mjs';

const DATA_DIR = path.resolve('data');
const FILE = path.join(DATA_DIR, 'radar.json');

export const DEFAULT_DEALERS = [
  { platform: 'yiche', id: '100265749', name: '上海锦仓店', own: true },
  { platform: 'yiche', id: '100242779', name: '上海罗多福店', own: false },
  { platform: 'yiche', id: '100116356', name: '上海举福店', own: false },
  { platform: 'yiche', id: '100100908', name: '上海赛路丰湘祺店', own: false },
  { platform: 'yiche', id: '100128532', name: '上海晟福店', own: false },
  { platform: 'autohome', id: '2244670', name: '上海锦仓店', own: true },
  { platform: 'autohome', id: '2183650', name: '上海罗多福店', own: false },
  { platform: 'autohome', id: '2028337', name: '上海举福店', own: false },
  { platform: 'autohome', id: '2092992', name: '上海晟福店', own: false },
  { platform: 'autohome', id: '2088792', name: '上海赛路丰湘祺店', own: false },
  { platform: 'autohome', id: '2019466', name: '上海中春店', own: false },
  { platform: 'dongchedi', id: '227504', name: '上海锦仓店', own: true,
    url: 'https://www.dongchedi.com/agent/227504?link_source=dcd_pc_page_car_style_home_dealer_card&carId=262730' },
  { platform: 'dongchedi', id: '1785', name: '上海举福店', own: false,
    url: 'https://www.dongchedi.com/agent/1785' },
  { platform: 'dongchedi', id: '20345', name: '上海晟福店', own: false,
    url: 'https://www.dongchedi.com/agent/20345' },
  { platform: 'dongchedi', id: '334', name: '上海中春店', own: false,
    url: 'https://www.dongchedi.com/agent/334' },
  { platform: 'dongchedi', id: '48145', name: '上海楷轶店', own: false,
    url: 'https://www.dongchedi.com/agent/48145' },
  { platform: 'dongchedi', id: '56841', name: '上海罗多福店', own: false,
    url: 'https://www.dongchedi.com/agent/56841' },
  { platform: 'dongchedi', id: '23011', name: '上海赛路丰湘祺店', own: false,
    url: 'https://www.dongchedi.com/agent/23011' },
];

const initialState = () => ({
  version: 1,
  config: { city: '上海', thresholdYuan: 1000, intervalMinutes: 360, dealers: DEFAULT_DEALERS },
  latest: {}, history: [], runs: [], sources: {}, directory: {}, syncing: false,
  extensionControl: { requestedAt: null, claimedAt: null, completedAt: null, state: 'idle', message: '' },
});

export function loadState() {
  if (!fs.existsSync(FILE)) return initialState();
  try {
    const base = initialState();
    const state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const storedConfig = state.config || {};
    const config = { ...base.config, ...storedConfig };
    const storedMinutes = Number(storedConfig.intervalMinutes);
    const legacyHours = Number(storedConfig.intervalHours);
    config.intervalMinutes = Number.isInteger(storedMinutes)
      ? Math.max(5, Math.min(4320, storedMinutes))
      : Number.isFinite(legacyHours)
        ? Math.max(5, Math.min(4320, Math.round(legacyHours * 60)))
        : base.config.intervalMinutes;
    delete config.intervalHours;
    return { ...base, ...state, config, syncing: false };
  } catch (error) {
    throw new Error(`数据文件无法读取：${error.message}`);
  }
}

export function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE);
}

export function mergeQuotes(state, dealer, quotes, collectedAt) {
  const seen = new Set();
  for (const quote of quotes) {
    const key = quoteKey(quote);
    seen.add(key);
    const prior = state.latest[key];
    if (!prior || prior.priceYuan !== quote.priceYuan) {
      state.history.push({ key, at: collectedAt, oldPriceYuan: prior?.priceYuan ?? null, priceYuan: quote.priceYuan,
        platform: quote.platform, dealerName: quote.dealerName, model: quote.model, trim: quote.trim, own: quote.own });
    }
    state.latest[key] = { ...quote, collectedAt };
  }
  for (const [key, quote] of Object.entries(state.latest)) {
    if (quote.platform === dealer.platform && quote.dealerId === dealer.id && !seen.has(key)) delete state.latest[key];
  }
  state.history = state.history.slice(-2000);
  saveState(state);
}

export function publicState(state) {
  return { config: state.config, quotes: Object.values(state.latest), history: state.history.slice(-100),
    runs: state.runs.slice(-20), sources: state.sources, directory: state.directory, syncing: state.syncing,
    extensionControl: state.extensionControl };
}
