const api = window.wegetDesktop;
const form = document.querySelector('#parse-form');
const urlInput = document.querySelector('#article-url');
const pasteButton = document.querySelector('#paste-button');
const parseButton = document.querySelector('#parse-button');
const commandSection = document.querySelector('#command-section');
const loading = document.querySelector('#loading');
const loadingCopy = document.querySelector('#loading-copy');
const results = document.querySelector('#results');
const filters = document.querySelector('#filters');
const grid = document.querySelector('#resource-grid');
const emptyFilter = document.querySelector('#empty-filter');
const selectAllButton = document.querySelector('#select-all');
const exportButton = document.querySelector('#export-button');
const selectedCount = document.querySelector('#selected-count');
const progress = document.querySelector('#progress');
const progressBar = document.querySelector('#progress-bar');
const progressCopy = document.querySelector('#progress-copy');
const toast = document.querySelector('#toast');

const typeOrder = ['all', 'head', 'card', 'image', 'video', 'audio', 'file'];
const typeNames = { all:'全部', head:'头图', card:'卡片图', image:'正文图', video:'视频', audio:'音频', file:'其他' };
let data = null;
let activeType = 'all';
let selected = new Set();

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.className = 'toast'; }, 2800);
}

function friendlyError(error, fallback) {
  return String(error?.message || fallback)
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^[A-Za-z]*Error:\s*/, '');
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' })[char]);
}

function setStep(number) {
  document.querySelectorAll('.step').forEach(step => step.classList.toggle('active', Number(step.dataset.step) === number));
}

// 与主进程 localPathFromInput 的判断保持一致：盘符路径、UNC 路径、file://、~/ 和 / 开头的路径。
function looksLocal(value) {
  const text = String(value).trim().replace(/^["']|["']$/g, '');
  return /^(file:|[a-z]:([\\/]|$)|\\\\|~([\\/]|$)|\/(?!\/))/i.test(text);
}

function setLoading(on, local = false) {
  loading.hidden = !on;
  parseButton.disabled = on;
  parseButton.querySelector('span').textContent = on ? '正在解析' : '开始解析';
  if (on) {
    setStep(1);
    loadingCopy.textContent = local ? '正在读取…' : '正在解析…';
  }
}

function formatDate(iso) {
  return iso ? new Intl.DateTimeFormat('zh-CN', { year:'numeric', month:'long', day:'numeric' }).format(new Date(iso)) : '';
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
  try { const url = new URL(resource.url); return (url.searchParams.get('wx_fmt') || url.pathname.split('.').pop() || resource.type).slice(0,5).toUpperCase(); }
  catch { return resource.type.toUpperCase(); }
}

// 本地文件不需要另存，按钮改为在资源管理器中显示。
function actionHtml(resource) {
  const name = escapeHtml(resource.name);
  if (/^file:/i.test(resource.url)) {
    return `<button class="save-button reveal-button" type="button" title="打开所在文件夹" aria-label="打开 ${name} 所在文件夹"><svg viewBox="0 0 24 24"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg></button>`;
  }
  return `<button class="save-button" type="button" title="另存为" aria-label="保存 ${name}"><svg viewBox="0 0 24 24"><path d="M12 3v12m-4-4 4 4 4-4M5 20h14"/></svg></button>`;
}

function cardHtml(resource) {
  const visual = resource.previewUrl
    ? `<img src="${escapeHtml(resource.previewUrl)}" alt="${escapeHtml(resource.alt || resource.name)}" loading="lazy">`
    : `<span class="file-glyph">${escapeHtml(fileKind(resource))}</span>`;
  return `<article class="resource-card${selected.has(resource.id) ? ' selected' : ''}" data-id="${resource.id}">
    <div class="resource-preview"><input class="resource-check" type="checkbox" aria-label="选择 ${escapeHtml(resource.name)}" ${selected.has(resource.id) ? 'checked' : ''}><span class="type-tag">${escapeHtml(resource.typeLabel)}</span>${visual}</div>
    <div class="resource-info"><div><p class="resource-name" title="${escapeHtml(resource.name)}">${escapeHtml(resource.name)}</p><p class="resource-origin">${escapeHtml(resource.source || '')}</p></div>${actionHtml(resource)}</div>
  </article>`;
}

function updateSelection() {
  selectedCount.textContent = selected.size;
  exportButton.disabled = selected.size === 0;
  const visible = data?.resources.filter(item => activeType === 'all' || item.type === activeType) || [];
  selectAllButton.textContent = visible.length && visible.every(item => selected.has(item.id)) ? '取消全选' : '全选';
}

function renderGrid() {
  const visible = data.resources.filter(item => activeType === 'all' || item.type === activeType);
  grid.innerHTML = visible.map(cardHtml).join('');
  grid.hidden = visible.length === 0; emptyFilter.hidden = visible.length !== 0; updateSelection();
}

function renderResult(payload) {
  data = payload; activeType = 'all'; selected = new Set(); setStep(2);
  document.querySelector('#article-title').textContent = data.article.title;
  const local = Boolean(data.article.local);
  document.querySelector('#article-meta').textContent = [data.article.author, local ? data.article.localPath : '', formatDate(data.article.publishedAt)].filter(Boolean).join(' · ');
  document.querySelector('#source-button').textContent = local ? '在资源管理器中打开 ↗' : '在浏览器中查看原文 ↗';
  document.querySelector('#total-count').textContent = data.total;
  document.querySelector('#rail-total').textContent = data.total;
  const cover = data.resources.find(item => item.type === 'head') || data.resources.find(item => ['image','card'].includes(item.type));
  document.querySelector('#summary-cover').innerHTML = cover ? `<img src="${escapeHtml(cover.previewUrl)}" alt="封面">` : '<span>WG</span>';
  renderFilters(); renderGrid(); results.hidden = false;
  commandSection.classList.add('has-results');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const url = urlInput.value.trim(); if (!url) return;
  setLoading(true, looksLocal(url)); results.hidden = true;
  try {
    const payload = await api.parseArticle(url);
    renderResult(payload);
    showToast(payload.article.truncated ? `文件较多，已列出前 ${payload.total} 项` : `解析完成，共找到 ${payload.total} 项资源`);
  } catch (error) {
    showToast(friendlyError(error, '解析失败，请稍后重试'), true);
  } finally { setLoading(false); }
});

pasteButton.addEventListener('click', async () => {
  try { urlInput.value = await api.readClipboard(); urlInput.focus(); }
  catch { showToast('无法读取剪贴板，请手动粘贴', true); }
});

document.querySelector('#source-button').addEventListener('click', () => data && api.openSource(data.article.sourceUrl));

filters.addEventListener('click', event => {
  const button = event.target.closest('[data-type]'); if (!button) return;
  activeType = button.dataset.type; renderFilters(); renderGrid();
});

grid.addEventListener('change', event => {
  const checkbox = event.target.closest('.resource-check'); if (!checkbox) return;
  const card = checkbox.closest('.resource-card');
  checkbox.checked ? selected.add(card.dataset.id) : selected.delete(card.dataset.id);
  card.classList.toggle('selected', checkbox.checked); updateSelection();
});

grid.addEventListener('click', async event => {
  const saveButton = event.target.closest('.save-button');
  const card = event.target.closest('.resource-card'); if (!card) return;
  const resource = data.resources.find(item => item.id === card.dataset.id);
  if (saveButton?.classList.contains('reveal-button')) {
    try { await api.revealResource(resource); } catch (error) { showToast(friendlyError(error, '打开文件夹失败'), true); }
    return;
  }
  if (saveButton) {
    saveButton.disabled = true;
    try { const result = await api.saveResource(resource); if (!result.canceled) showToast(`已保存到 ${result.path}`); }
    catch (error) { showToast(friendlyError(error, '保存失败'), true); }
    finally { saveButton.disabled = false; }
    return;
  }
  if (event.target.closest('input')) return;
  const checkbox = card.querySelector('.resource-check'); checkbox.checked = !checkbox.checked;
  checkbox.dispatchEvent(new Event('change', { bubbles:true }));
});

selectAllButton.addEventListener('click', () => {
  const visible = data.resources.filter(item => activeType === 'all' || item.type === activeType);
  const allSelected = visible.every(item => selected.has(item.id));
  visible.forEach(item => allSelected ? selected.delete(item.id) : selected.add(item.id)); renderGrid();
});

api.onDownloadProgress(payload => {
  progress.hidden = false; progressBar.style.width = `${Math.round(payload.current / payload.total * 100)}%`;
  progressCopy.textContent = `${payload.current} / ${payload.total} · ${payload.name}`;
});

exportButton.addEventListener('click', async () => {
  const resources = data.resources.filter(item => selected.has(item.id));
  exportButton.disabled = true; setStep(3);
  try {
    const result = await api.saveArchive({ articleTitle:data.article.title, resources });
    if (!result.canceled) {
      const note = result.failed ? `，${result.failed} 项未能下载（见包内清单）` : '';
      showToast(`资源包已导出到 ${result.path}${note}`, Boolean(result.failed));
    }
  } catch (error) { showToast(friendlyError(error, '导出失败'), true); }
  finally { progress.hidden = true; exportButton.disabled = false; setStep(2); }
});
