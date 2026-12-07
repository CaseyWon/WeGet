const form = document.querySelector('#parse-form');
const urlInput = document.querySelector('#article-url');
const pasteButton = document.querySelector('#paste-button');
const parseButton = document.querySelector('#parse-button');
const loading = document.querySelector('#loading');
const loadingCopy = document.querySelector('#loading-copy');
const results = document.querySelector('#results');
const filters = document.querySelector('#filters');
const grid = document.querySelector('#resource-grid');
const emptyFilter = document.querySelector('#empty-filter');
const selectAllButton = document.querySelector('#select-all');
const downloadButton = document.querySelector('#download-selected');
const selectedCount = document.querySelector('#selected-count');
const toast = document.querySelector('#toast');

const typeOrder = ['all', 'head', 'card', 'image', 'video', 'audio', 'file'];
const typeNames = { all: '全部', head: '头图', card: '卡片图', image: '正文图', video: '视频', audio: '音频', file: '其他' };
let data = null;
let activeType = 'all';
let selected = new Set();

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.className = 'toast'; }, 2800);
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}

// 服务端异常时响应体可能不是 JSON（如网关返回的 HTML），不能直接 response.json()。
async function readJson(response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

function errorMessage(response, payload, fallback) {
  if (payload.error) return payload.error;
  if (response.status === 429) return '请求过于频繁，请稍后再试';
  if (response.status >= 500) return `服务暂时不可用（${response.status}），请稍后重试`;
  return fallback;
}

function safeFilename(value) {
  return String(value).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || 'WeGet';
}

function formatDate(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(iso));
}

// 与服务端 localPathFromInput 的判断保持一致：盘符路径、UNC 路径、file://、~/ 和 / 开头的路径。
function looksLocal(value) {
  const text = String(value).trim().replace(/^["']|["']$/g, '');
  return /^(file:|[a-z]:([\\/]|$)|\\\\|~([\\/]|$)|\/(?!\/))/i.test(text);
}

function setLoading(on, local = false) {
  loading.hidden = !on;
  parseButton.disabled = on;
  parseButton.querySelector('span').textContent = on ? '正在解析' : '开始解析';
  if (on) {
    loadingCopy.textContent = local ? '正在读取…' : '正在解析…';
    loading.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function renderFilters() {
  filters.innerHTML = typeOrder.map(type => {
    const count = type === 'all' ? data.total : (data.counts[type] || 0);
    if (type !== 'all' && count === 0) return '';
    const label = type === 'image' && data.article.local ? '图片' : typeNames[type];
    return `<button class="filter${activeType === type ? ' active' : ''}" type="button" data-type="${type}" role="tab">${label} <span>${count}</span></button>`;
  }).join('');
}

function fileKind(resource) {
  try {
    const url = new URL(resource.url);
    return (url.searchParams.get('wx_fmt') || url.pathname.split('.').pop() || resource.type).slice(0, 5).toUpperCase();
  } catch { return resource.type.toUpperCase(); }
}

function isLocalResource(resource) {
  return /^file:/i.test(resource.url);
}

// 本地文件不需要下载，按钮改为打开它所在的文件夹。
function actionHtml(resource) {
  const name = escapeHtml(resource.name);
  if (isLocalResource(resource)) {
    return `<button class="single-download reveal-button" type="button" title="打开所在文件夹" aria-label="打开 ${name} 所在文件夹"><svg viewBox="0 0 24 24"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg></button>`;
  }
  return `<a class="single-download" href="${escapeHtml(resource.downloadUrl)}" title="下载 ${name}" aria-label="下载 ${name}">
        <svg viewBox="0 0 24 24"><path d="M12 3v12m-4-4 4 4 4-4M5 20h14"/></svg>
      </a>`;
}

async function revealOnServer(url, token) {
  try {
    const response = await fetch('/api/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token }) });
    if (!response.ok) throw new Error(errorMessage(response, await readJson(response), '打开文件夹失败'));
    showToast('已打开所在文件夹');
  } catch (error) { showToast(error.message || '打开文件夹失败', true); }
}

function cardHtml(resource) {
  const visual = resource.previewUrl
    ? `<img src="${escapeHtml(resource.previewUrl)}" alt="${escapeHtml(resource.alt || resource.name)}" loading="lazy">`
    : `<span class="file-glyph">${escapeHtml(fileKind(resource))}</span>`;
  return `<article class="resource-card${selected.has(resource.id) ? ' selected' : ''}" data-id="${resource.id}">
    <div class="resource-preview">
      <input class="resource-check" type="checkbox" aria-label="选择 ${escapeHtml(resource.name)}" ${selected.has(resource.id) ? 'checked' : ''}>
      <span class="type-tag">${escapeHtml(resource.typeLabel)}</span>
      ${visual}
    </div>
    <div class="resource-info">
      <div><p class="resource-name" title="${escapeHtml(resource.name)}">${escapeHtml(resource.name)}</p><p class="resource-origin">${escapeHtml(resource.source || '')}</p></div>
      ${actionHtml(resource)}
    </div>
  </article>`;
}

function renderGrid() {
  const visible = data.resources.filter(item => activeType === 'all' || item.type === activeType);
  grid.innerHTML = visible.map(cardHtml).join('');
  grid.hidden = visible.length === 0;
  emptyFilter.hidden = visible.length !== 0;
  updateSelection();
}

function updateSelection() {
  selectedCount.textContent = selected.size;
  downloadButton.disabled = selected.size === 0;
  const visible = data?.resources.filter(item => activeType === 'all' || item.type === activeType) || [];
  const allSelected = visible.length > 0 && visible.every(item => selected.has(item.id));
  selectAllButton.textContent = allSelected ? '取消全选' : '全选';
}

function renderResult(payload) {
  data = payload;
  activeType = 'all';
  selected = new Set();
  document.querySelector('#article-title').textContent = data.article.title;
  const local = Boolean(data.article.local);
  document.querySelector('#article-meta').textContent = [data.article.author, local ? data.article.localPath : '', formatDate(data.article.publishedAt)].filter(Boolean).join(' · ');
  // 浏览器不能直接打开 file:// 地址，本地来源改为请求服务端打开所在文件夹。
  const sourceLink = document.querySelector('#source-link');
  sourceLink.firstChild.textContent = local ? '打开文件夹 ' : '查看原文 ';
  sourceLink.href = local ? '#' : data.article.sourceUrl;
  document.querySelector('#total-count').textContent = data.total;
  const cover = data.resources.find(item => item.type === 'head') || data.resources.find(item => ['image', 'card'].includes(item.type));
  document.querySelector('#summary-cover').innerHTML = cover ? `<img src="${escapeHtml(cover.previewUrl)}" alt="封面">` : '<span>WG</span>';
  renderFilters();
  renderGrid();
  results.hidden = false;
  setTimeout(() => results.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;
  setLoading(true, looksLocal(url));
  results.hidden = true;
  try {
    const response = await fetch('/api/parse', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    const payload = await readJson(response);
    if (!response.ok) throw new Error(errorMessage(response, payload, '解析失败'));
    renderResult(payload);
    showToast(payload.article.truncated
      ? `文件较多，已列出前 ${payload.total} 项`
      : `解析完成，共找到 ${payload.total} 项资源`);
  } catch (error) {
    results.hidden = true;
    showToast(error.message || '解析失败，请稍后重试', true);
  } finally { setLoading(false); }
});

pasteButton.addEventListener('click', async () => {
  try { urlInput.value = await navigator.clipboard.readText(); urlInput.focus(); }
  catch { showToast('浏览器未允许读取剪贴板，请手动粘贴', true); }
});

filters.addEventListener('click', event => {
  const button = event.target.closest('[data-type]');
  if (!button) return;
  activeType = button.dataset.type;
  renderFilters(); renderGrid();
});

grid.addEventListener('change', event => {
  const checkbox = event.target.closest('.resource-check');
  if (!checkbox) return;
  const card = checkbox.closest('.resource-card');
  checkbox.checked ? selected.add(card.dataset.id) : selected.delete(card.dataset.id);
  card.classList.toggle('selected', checkbox.checked);
  updateSelection();
});

document.querySelector('#source-link').addEventListener('click', event => {
  if (!data?.article.local) return;
  event.preventDefault();
  revealOnServer(data.article.sourceUrl, data.article.revealToken);
});

grid.addEventListener('click', event => {
  const card = event.target.closest('.resource-card');
  if (!card) return;
  if (event.target.closest('.reveal-button')) {
    const resource = data.resources.find(item => item.id === card.dataset.id);
    if (resource) revealOnServer(resource.url, resource.token);
    return;
  }
  if (event.target.closest('a, input')) return;
  const checkbox = card.querySelector('.resource-check');
  checkbox.checked = !checkbox.checked;
  checkbox.dispatchEvent(new Event('change', { bubbles: true }));
});

selectAllButton.addEventListener('click', () => {
  const visible = data.resources.filter(item => activeType === 'all' || item.type === activeType);
  const allSelected = visible.every(item => selected.has(item.id));
  visible.forEach(item => allSelected ? selected.delete(item.id) : selected.add(item.id));
  renderGrid();
});

downloadButton.addEventListener('click', async () => {
  const resources = data.resources.filter(item => selected.has(item.id)).map(({ url, token, name }) => ({ url, token, name }));
  downloadButton.disabled = true;
  downloadButton.firstElementChild.style.animation = 'spin 1s linear infinite';
  try {
    const response = await fetch('/api/download', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resources }) });
    if (!response.ok) throw new Error(errorMessage(response, await readJson(response), '打包失败'));
    const blob = await response.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${safeFilename(data.article.title)}-资源.zip`;
    document.body.append(link); link.click(); link.remove();
    // 立即 revoke 会让部分浏览器（如 Firefox）取消下载，稍后再释放。
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    showToast(`资源包已开始下载，共选择 ${resources.length} 项；未能获取的资源会列在包内清单中`);
  } catch (error) { showToast(error.message || '打包下载失败', true); }
  finally { downloadButton.disabled = false; downloadButton.firstElementChild.style.animation = ''; }
});
