const status = document.querySelector('#status');
const button = document.querySelector('#collect');
const discovery = document.querySelector('#discovery');
const discoverButton = document.querySelector('#discover');
const copyButton = document.querySelector('#copy-discovery');
let discoveryResult = null;
document.querySelector('#version').textContent = `v${chrome.runtime.getManifest().version}`;
function show(result) {
  if (!result) return status.textContent = '尚未采集。';
  const date = new Date(result.at).toLocaleString('zh-CN');
  const progress = Number.isInteger(result.total) ? `${result.complete ? '采集完成' : '正在采集'}：${result.results.length}/${result.total} 家` : '';
  status.textContent = `${date}${progress ? `\n${progress}` : ''}${result.progress ? `\n${result.progress}` : ''}${result.configWarning ? `\n${result.configWarning}` : ''}\n${result.results.map(x => x.state === 'ok' ? `${x.dealer}：${x.count} 条配置报价${x.message ? `（${x.message}）` : ''}` : `${x.dealer}：${x.message}`).join('\n')}`;
  status.style.whiteSpace = 'pre-line';
}
chrome.storage.local.get('lastResult').then(x => show(x.lastResult));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.lastResult?.newValue) show(changes.lastResult.newValue);
});
function showDiscovery(result) {
  discoveryResult = result;
  if (!result) { discovery.textContent = '尚未查找竞店。'; copyButton.hidden = true; return; }
  if (!result.entries?.length) { discovery.textContent = result.error || '页面没有返回竞店列表。'; copyButton.hidden = true; return; }
  const registration = result.registered ? `\n报价雷达已监测 ${result.registered.total} 家懂车帝授权店，本次新增 ${result.registered.added.length} 家。` : '';
  discovery.textContent = `${new Date(result.at).toLocaleString('zh-CN')} · ${result.seriesName || '车系'}\n懂车帝页面找到 ${result.count} 家上海店铺${registration}${result.error ? `\n${result.error}` : ''}\n${result.entries.map(item => `${item.name} ${item.price} ${Object.entries(item.identity).map(([key, value]) => `${key}=${value}`).join(' ')}`).join('\n')}`;
  copyButton.hidden = false;
}
chrome.storage.local.get('lastDiscovery').then(x => showDiscovery(x.lastDiscovery));
button.addEventListener('click', async () => {
  button.disabled = true; button.textContent = '正在检查缓存…';
  status.textContent = '正在检查上次失败的缓存数据，请不要关闭此弹窗…';
  try {
    const result = await chrome.runtime.sendMessage({ action: 'collect' });
    show(result.results ? result : { at: new Date().toISOString(), results: [{ dealer: '采集', state: 'error', message: result.message }] });
  } catch (error) { status.textContent = error.message; }
  button.disabled = false; button.textContent = '重试缓存 / 采集懂车帝';
});
discoverButton.addEventListener('click', async () => {
  discoverButton.disabled = true; discoverButton.textContent = '正在查找…';
  const progress = { at: new Date().toISOString(), error: '正在查找竞店，请等待结果' };
  await chrome.storage.local.set({ lastDiscovery: progress });
  showDiscovery(progress);
  try { showDiscovery(await chrome.runtime.sendMessage({ action: 'discover' })); }
  catch (error) {
    const failure = { at: new Date().toISOString(), error: `查找失败：${error.message}` };
    await chrome.storage.local.set({ lastDiscovery: failure });
    showDiscovery(failure);
  }
  discoverButton.disabled = false; discoverButton.textContent = '查找懂车帝竞店';
});
copyButton.addEventListener('click', async () => {
  if (!discoveryResult?.entries?.length) return;
  await navigator.clipboard.writeText(JSON.stringify(discoveryResult));
  copyButton.textContent = '已复制，可粘贴到对话中';
});
