import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDealer } from './src/collector.mjs';
import { discoverAuthorizedDealers, applyDealerDirectory } from './src/dealer-directory.mjs';
import { loadState, saveState, mergeQuotes } from './src/store.mjs';

process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const BASE = 'http://127.0.0.1:8675';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const scheduleState = loadState();
const lastRun = scheduleState.runs.at(-1);
const requiredHours = lastRun?.state === 'error' ? 1 : scheduleState.config.intervalHours;
if (lastRun && Date.now() - Date.parse(lastRun.at) < requiredHours * 3_600_000) {
  console.log(`距离上次采集不足 ${requiredHours} 小时，本次跳过。`);
  process.exit(0);
}

async function useRunningServer() {
  try {
    const response = await fetch(`${BASE}/api/state`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const state = await response.json();
    if (!state.syncing) await fetch(`${BASE}/api/sync`, { method: 'POST', signal: AbortSignal.timeout(1500) });
    const deadline = Date.now() + 8 * 60_000;
    while (Date.now() < deadline) {
      await wait(3000);
      const current = await (await fetch(`${BASE}/api/state`, { signal: AbortSignal.timeout(3000) })).json();
      if (!current.syncing) {
        const run = current.runs.at(-1);
        console.log(`网页服务采集完成：${run?.collected || 0} 条，成功 ${run?.successfulDealers || 0} 家，失败 ${run?.failedDealers || 0} 家。`);
        process.exitCode = run?.state === 'error' ? 1 : 0;
        return true;
      }
    }
    throw new Error('网页服务采集超时');
  } catch (error) {
    if (error.message === '网页服务采集超时') throw error;
    return false;
  }
}

async function collectDirectly() {
  const state = loadState();
  const run = { at: new Date().toISOString(), state: 'running', collected: 0, successfulDealers: 0, failedDealers: 0 };
  state.runs.push(run);
  state.runs = state.runs.slice(-30);
  applyDealerDirectory(state, await discoverAuthorizedDealers());
  saveState(state);
  for (const dealer of state.config.dealers) {
    if (dealer.platform === 'dongchedi') continue;
    const key = `${dealer.platform}:${dealer.id}`;
    try {
      const quotes = await collectDealer(dealer);
      const at = new Date().toISOString();
      mergeQuotes(state, dealer, quotes, at);
      state.sources[key] = { state: quotes.partialReason ? 'partial' : 'ok', dealerName: dealer.name,
        platform: dealer.platform, count: quotes.length, at, message: quotes.partialReason || '' };
      run.collected += quotes.length;
      run.successfulDealers++;
    } catch (error) {
      state.sources[key] = { state: 'error', dealerName: dealer.name, platform: dealer.platform,
        count: 0, at: new Date().toISOString(), message: error.message };
      run.failedDealers++;
    }
    saveState(state);
  }
  run.state = run.failedDealers ? (run.successfulDealers ? 'partial' : 'error') : 'ok';
  run.finishedAt = new Date().toISOString();
  saveState(state);
  console.log(`独立采集完成：${run.collected} 条，成功 ${run.successfulDealers} 家，失败 ${run.failedDealers} 家。`);
  process.exitCode = run.state === 'error' ? 1 : 0;
}

if (!(await useRunningServer())) await collectDirectly();
