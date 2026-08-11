// popup.js - 弹窗逻辑
// 按域名分组展示标签页，并提供智能“建议关闭”与批量关闭功能

const state = {
  groups: [],           // 后台返回的域分组数据
  settings: null,       // 当前设置
  searchText: '',       // 搜索关键字
  onlySuggested: false, // 只显示建议关闭
  collapseWhitelist: true, // 是否折叠白名单域（UI 级别开关，默认由设置决定）
  collapsedDomains: new Set(), // 用户手动折叠/展开的域
  selectedTabIds: new Set(),   // 当前选中的标签 ID
  memoryMap: {},        // tabId -> { usedJSHeapSize, totalJSHeapSize } | null
  sortBy: 'default'     // 当前排序方式
};

const SUGGESTION_REASON_LABELS = {
  duplicate: '重复',
  inactive: '长时闲置',
  blacklist: '黑名单'
};

// --- 工具：格式化字节数为人类可读的字符串 ---
function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function updateSummary() {
  const totalTabs = state.groups.reduce((sum, group) => sum + group.tabs.length, 0);
  const suggestedTabs = state.groups.reduce((sum, group) => sum + group.suggestedCloseCount, 0);
  const values = {
    totalTabsStat: totalTabs,
    totalDomainsStat: state.groups.length,
    suggestedTabsStat: suggestedTabs
  };
  Object.entries(values).forEach(([id, value]) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value);
  });
}

function updateSelectionState() {
  const selectedCount = state.selectedTabIds.size;
  const closeButton = document.getElementById('closeSelectedBtn');
  const closeLabel = document.getElementById('closeSelectedLabel');
  const clearButton = document.getElementById('clearSelectionBtn');
  if (closeLabel) closeLabel.textContent = selectedCount ? `关闭选中 · ${selectedCount}` : '关闭选中';
  if (closeButton) closeButton.disabled = selectedCount === 0;
  if (clearButton) clearButton.disabled = selectedCount === 0;
}

// --- 工具：播放一个简短的“关闭”音效（Web Audio API 合成） ---
let _audioCtx = null;
function getAudioContext() {
  if (_audioCtx) return _audioCtx;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    _audioCtx = new AC();
  } catch (e) {
    _audioCtx = null;
  }
  return _audioCtx;
}

function playCloseSound() {
  if (!state.settings || state.settings.enableCloseSound === false) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume();
    }
    const now = ctx.currentTime;
    // 两段下滑的小合成音，模拟“pop / 关闭”的清脆反馈
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(260, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  } catch (e) {
    // 静默失败
  }
}

// --- 工具：基于域名生成一个稳定的 HSL 色值，用作 favicon 色块背景 ---
function domainToColor(domain) {
  const str = String(domain || '');
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 55%, 52%)`;
}

// --- 工具：从域名中取一个"显示用缩写"作为色块内的字母 ---
function domainToInitial(domain) {
  const str = String(domain || '').replace(/^www\./i, '');
  const ch = str.charAt(0) || '?';
  return ch.toUpperCase();
}

function loadCollapsedDomains() {
  try {
    const saved = JSON.parse(localStorage.getItem('dtm_collapsedDomains') || '[]');
    state.collapsedDomains = new Set(Array.isArray(saved) ? saved : []);
  } catch (error) {
    state.collapsedDomains = new Set();
  }
}

function saveCollapsedDomains() {
  try {
    localStorage.setItem('dtm_collapsedDomains', JSON.stringify(Array.from(state.collapsedDomains)));
  } catch (error) {
    // 本地存储不可用时保持当前会话状态即可
  }
}

function activateTab(tab) {
  if (!tab || typeof tab.id !== 'number') return;
  chrome.tabs.update(tab.id, { active: true }, () => {
    if (chrome.runtime.lastError) {
      setStatus('无法切换到该标签页。', true);
      return;
    }
    if (typeof tab.windowId === 'number' && chrome.windows && chrome.windows.update) {
      chrome.windows.update(tab.windowId, { focused: true });
    }
    if (!document.body.classList.contains('fullpage-body')) window.close();
  });
}

// --- 工具：获取当前所有标签的内存数据 ---
function fetchMemoryForCurrentTabs() {
  const tabIds = [];
  state.groups.forEach((g) => g.tabs.forEach((t) => {
    if (typeof t.id === 'number') tabIds.push(t.id);
  }));
  if (!tabIds.length) return;
  chrome.runtime.sendMessage({ type: 'GET_TABS_MEMORY', payload: { tabIds } }, (response) => {
    if (!response || !response.success) return;
    state.memoryMap = response.memoryMap || {};
    renderGroups();
  });
}

// 工具函数：显示状态消息
function setStatus(message, isError = false) {
  const statusBar = document.getElementById('statusBar');
  if (!statusBar) return;
  statusBar.textContent = message || '';
  statusBar.classList.toggle('is-error', Boolean(message) && isError);
  statusBar.classList.toggle('is-success', Boolean(message) && !isError);
}

// 从后台请求最新的分组数据
function fetchGroups() {
  setStatus('加载中…');
  chrome.runtime.sendMessage({ type: 'GET_GROUPED_TABS' }, (response) => {
    if (!response || !response.success) {
      setStatus(response && response.error ? response.error : '加载失败，请稍后重试。', true);
      return;
    }
    state.groups = response.groups || [];
    state.settings = response.settings || {};
    // 根据设置初始化“折叠白名单域”选项
    const collapseByDefault = !!(state.settings && state.settings.collapseWhitelistDomainsByDefault);
    state.collapseWhitelist = collapseByDefault;

    const collapseCheckbox = document.getElementById('collapseWhitelistCheckbox');
    if (collapseCheckbox) {
      collapseCheckbox.checked = state.collapseWhitelist;
    }

    // 清理已选中但已不存在的标签 ID
    const allTabIds = new Set();
    state.groups.forEach((g) => g.tabs.forEach((t) => allTabIds.add(t.id)));
    for (const id of Array.from(state.selectedTabIds)) {
      if (!allTabIds.has(id)) {
        state.selectedTabIds.delete(id);
      }
    }

    renderGroups();
    updateSummary();
    setStatus('');
    // 异步拉取每个 tab 的内存使用情况（受限页面会返回 null）
    fetchMemoryForCurrentTabs();
  });
}

// 计算某个分组的总内存（已加载的 tab 求和，未取到的按 0 计）
function getGroupTotalMemory(group) {
  if (!group || !Array.isArray(group.tabs)) return 0;
  let total = 0;
  group.tabs.forEach((t) => {
    const info = state.memoryMap ? state.memoryMap[t.id] : null;
    if (info && typeof info.usedJSHeapSize === 'number') {
      total += info.usedJSHeapSize;
    }
  });
  return total;
}

// 按当前 sortBy 排序分组
function sortGroups(groups) {
  const arr = groups.slice();
  const sortBy = state.sortBy || 'default';

  const byDomainAsc = (a, b) => String(a.domain).localeCompare(String(b.domain));
  const byDomainDesc = (a, b) => String(b.domain).localeCompare(String(a.domain));

  switch (sortBy) {
    case 'memoryDesc':
      arr.sort((a, b) => (getGroupTotalMemory(b) - getGroupTotalMemory(a)) || byDomainAsc(a, b));
      break;
    case 'memoryAsc':
      arr.sort((a, b) => (getGroupTotalMemory(a) - getGroupTotalMemory(b)) || byDomainAsc(a, b));
      break;
    case 'countDesc':
      arr.sort((a, b) => (b.count - a.count) || byDomainAsc(a, b));
      break;
    case 'countAsc':
      arr.sort((a, b) => (a.count - b.count) || byDomainAsc(a, b));
      break;
    case 'inactiveDesc':
      arr.sort((a, b) => (b.lastActiveRangeMinutes.max - a.lastActiveRangeMinutes.max) || byDomainAsc(a, b));
      break;
    case 'inactiveAsc':
      arr.sort((a, b) => (a.lastActiveRangeMinutes.min - b.lastActiveRangeMinutes.min) || byDomainAsc(a, b));
      break;
    case 'domainAsc':
      arr.sort(byDomainAsc);
      break;
    case 'domainDesc':
      arr.sort(byDomainDesc);
      break;
    case 'default':
    default:
      // 后端已经按 "黑名单置顶 + 数量降序 + 字母升序" 排好，不再重排
      break;
  }
  return arr;
}

// 计算当前过滤条件下的可见分组与标签
function getVisibleGroups() {
  const search = state.searchText.trim().toLowerCase();
  const onlySuggested = state.onlySuggested;

  const filtered = state.groups
    .map((group) => {
      const domainMatch = group.domain.toLowerCase().includes(search);
      const filteredTabs = group.tabs.filter((tab) => {
        if (search) {
          const title = (tab.title || '').toLowerCase();
          const url = (tab.url || '').toLowerCase();
          const domain = (tab.domain || '').toLowerCase();
          if (!title.includes(search) && !url.includes(search) && !domain.includes(search)) {
            return false;
          }
        }
        if (onlySuggested && !tab.suggestedClose) {
          return false;
        }
        return true;
      });

      if (!filteredTabs.length && !domainMatch) {
        return null;
      }

      return {
        ...group,
        tabs: filteredTabs
      };
    })
    .filter(Boolean);

  return sortGroups(filtered);
}

// 渲染整个域分组列表
function renderGroups() {
  const container = document.getElementById('groupsContainer');
  if (!container) return;
  container.innerHTML = '';
  updateSelectionState();

  const visibleGroups = getVisibleGroups();
  if (!visibleGroups.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = state.searchText || state.onlySuggested
      ? '没有符合当前筛选条件的标签页。'
      : '暂时没有可管理的标签页。';
    container.appendChild(empty);
    return;
  }

  visibleGroups.forEach((group) => {
    const groupEl = document.createElement('div');
    groupEl.className = 'domain-group';

    const headerEl = document.createElement('div');
    headerEl.className = 'domain-header';

    const headerLeft = document.createElement('div');
    headerLeft.className = 'domain-header-left';

    const toggleIcon = document.createElement('span');
    toggleIcon.className = 'domain-toggle-icon';

    const isCollapsedByUser = state.collapsedDomains.has(group.domain);
    const isCollapsedByWhitelist = state.collapseWhitelist && group.isWhitelisted;
    const isCollapsed = isCollapsedByUser || isCollapsedByWhitelist;
    headerEl.tabIndex = 0;
    headerEl.setAttribute('role', 'button');
    headerEl.setAttribute('aria-expanded', String(!isCollapsed));
    headerEl.setAttribute('aria-label', `${group.domain}，${isCollapsed ? '展开' : '折叠'}分组`);
    toggleIcon.textContent = isCollapsed ? '▶' : '▼';

    // 彩色 favicon 色块，让每个域名一眼可辨
    const faviconEl = document.createElement('span');
    faviconEl.className = 'domain-favicon';
    faviconEl.style.backgroundColor = domainToColor(group.domain);
    faviconEl.textContent = domainToInitial(group.domain);

    // 右侧的标题 + 副标题（元信息）容器
    const infoEl = document.createElement('div');
    infoEl.className = 'domain-info';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'domain-title';
    titleSpan.textContent = group.domain;
    titleSpan.title = group.domain;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'domain-meta';
    const min = group.lastActiveRangeMinutes.min;
    const max = group.lastActiveRangeMinutes.max;
    const rangeText = min === max ? `${min} 分钟未活跃` : `${min}-${max} 分钟未活跃`;
    const totalMem = getGroupTotalMemory(group);
    const memText = totalMem > 0 ? ` · 内存 ${formatBytes(totalMem)}` : '';
    metaSpan.textContent = `${group.count} 个标签 · ${rangeText}${memText}`;

    infoEl.appendChild(titleSpan);
    infoEl.appendChild(metaSpan);

    headerLeft.appendChild(toggleIcon);
    headerLeft.appendChild(faviconEl);
    headerLeft.appendChild(infoEl);

    const headerRight = document.createElement('div');
    headerRight.className = 'domain-header-right';

    const tagsEl = document.createElement('div');
    tagsEl.className = 'domain-tags';

    if (group.isWhitelisted) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-whitelist';
      tag.textContent = '白名单';
      tagsEl.appendChild(tag);
    }
    if (group.isBlacklisted) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-blacklist';
      tag.textContent = '黑名单';
      tagsEl.appendChild(tag);
    }
    if (group.hasPinned) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-pinned';
      tag.textContent = '有固定标签';
      tagsEl.appendChild(tag);
    }
    if (group.hasAudible) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-audible';
      tag.textContent = '有正在发声';
      tagsEl.appendChild(tag);
    }
    if (group.suggestedCloseCount > 0) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-suggested';
      tag.textContent = `建议关闭 ${group.suggestedCloseCount}`;
      tagsEl.appendChild(tag);
    }

    const actionsEl = document.createElement('div');
    actionsEl.className = 'domain-actions';

    const btnCloseSelectedInDomain = document.createElement('button');
    btnCloseSelectedInDomain.className = 'btn btn-secondary';
    btnCloseSelectedInDomain.textContent = '关闭选中';
    btnCloseSelectedInDomain.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSelectedInDomain(group.domain);
    });

    const btnSmartCloseInactive = document.createElement('button');
    btnSmartCloseInactive.className = 'btn btn-danger';
    btnSmartCloseInactive.textContent = '智能关闭本域';
    if (group.isWhitelisted) {
      // 白名单域默认不执行“智能关闭本域”
      btnSmartCloseInactive.disabled = true;
      btnSmartCloseInactive.title = '该域在白名单中，默认不执行批量关闭';
    }
    btnSmartCloseInactive.addEventListener('click', (e) => {
      e.stopPropagation();
      smartCloseDomain(group);
    });

    actionsEl.appendChild(btnCloseSelectedInDomain);
    actionsEl.appendChild(btnSmartCloseInactive);

    headerRight.appendChild(tagsEl);
    headerRight.appendChild(actionsEl);

    headerEl.appendChild(headerLeft);
    headerEl.appendChild(headerRight);

    // 点击整个 header 折叠/展开域
    const toggleGroup = () => {
      if (state.collapsedDomains.has(group.domain)) {
        state.collapsedDomains.delete(group.domain);
      } else {
        state.collapsedDomains.add(group.domain);
      }
      saveCollapsedDomains();
      renderGroups();
    };
    headerEl.addEventListener('click', toggleGroup);
    headerEl.addEventListener('keydown', (event) => {
      if (event.target !== headerEl) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleGroup();
      }
    });

    const bodyEl = document.createElement('div');
    bodyEl.className = 'domain-body';
    if (isCollapsed) {
      bodyEl.classList.add('collapsed');
    }

    group.tabs.forEach((tab) => {
      const tabEl = document.createElement('div');
      tabEl.className = 'tab-item';
      tabEl.tabIndex = 0;
      tabEl.setAttribute('role', 'button');
      tabEl.setAttribute('aria-label', `切换到标签页：${tab.title}`);
      if (tab.suggestedClose) {
        tabEl.classList.add('suggested');
      }

      const checkboxWrapper = document.createElement('div');
      checkboxWrapper.className = 'tab-checkbox';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.selectedTabIds.has(tab.id);
      checkbox.setAttribute('aria-label', `选择标签页：${tab.title}`);
      checkbox.addEventListener('click', (e) => e.stopPropagation());
      checkbox.addEventListener('change', (e) => {
        if (e.target.checked) {
          state.selectedTabIds.add(tab.id);
        } else {
          state.selectedTabIds.delete(tab.id);
        }
        updateSelectionState();
      });
      checkboxWrapper.appendChild(checkbox);

      const mainEl = document.createElement('div');
      mainEl.className = 'tab-main';

      const titleEl = document.createElement('div');
      titleEl.className = 'tab-title';
      titleEl.textContent = tab.title;
      titleEl.title = tab.title;

      const urlEl = document.createElement('div');
      urlEl.className = 'tab-url';
      urlEl.textContent = tab.url;
      urlEl.title = tab.url;

      mainEl.appendChild(titleEl);
      mainEl.appendChild(urlEl);

      const metaEl = document.createElement('div');
      metaEl.className = 'tab-meta';
      const memInfo = state.memoryMap ? state.memoryMap[tab.id] : null;
      const memText = memInfo && typeof memInfo.usedJSHeapSize === 'number'
        ? `内存 ${formatBytes(memInfo.usedJSHeapSize)}`
        : '内存 -';
      metaEl.innerHTML = '';
      const inactiveSpan = document.createElement('span');
      inactiveSpan.textContent = `最近活跃：约 ${tab.inactiveMinutes} 分钟前`;
      const sepSpan = document.createElement('span');
      sepSpan.className = 'meta-sep';
      sepSpan.textContent = '·';
      const memSpan = document.createElement('span');
      memSpan.className = 'tab-mem';
      memSpan.textContent = memText;
      if (!memInfo) memSpan.title = '无法获取（可能为受限页面，或页面尚未加载）';
      metaEl.appendChild(inactiveSpan);
      metaEl.appendChild(sepSpan);
      metaEl.appendChild(memSpan);

      const actionsCol = document.createElement('div');
      actionsCol.className = 'tab-actions';

      const badges = document.createElement('div');
      badges.className = 'tab-badges';

      if (tab.suggestedClose) {
        const reasons = Array.isArray(tab.suggestionReasons) && tab.suggestionReasons.length
          ? tab.suggestionReasons
          : ['inactive'];
        reasons.forEach((reason) => {
          const badge = document.createElement('span');
          badge.className = 'badge badge-suggested';
          badge.textContent = SUGGESTION_REASON_LABELS[reason] || '建议关闭';
          badges.appendChild(badge);
        });
      }
      if (tab.pinned) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-pinned';
        badge.textContent = '固定';
        badges.appendChild(badge);
      }
      if (tab.audible) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-audible';
        badge.textContent = '发声中';
        badges.appendChild(badge);
      }
      if (tab.active) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-active';
        badge.textContent = '当前窗口活动';
        badges.appendChild(badge);
      }

      const closeBtn = document.createElement('button');
      closeBtn.className = 'btn-close-tab';
      closeBtn.textContent = '关闭';
      closeBtn.setAttribute('aria-label', `关闭标签页：${tab.title}`);
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTabs([tab.id]);
      });

      actionsCol.appendChild(badges);
      actionsCol.appendChild(closeBtn);

      tabEl.appendChild(checkboxWrapper);
      tabEl.appendChild(mainEl);
      tabEl.appendChild(actionsCol);
      tabEl.appendChild(metaEl);
      tabEl.addEventListener('click', () => activateTab(tab));
      tabEl.addEventListener('keydown', (event) => {
        if (event.target !== tabEl) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateTab(tab);
        }
      });

      bodyEl.appendChild(tabEl);
    });

    groupEl.appendChild(headerEl);
    groupEl.appendChild(bodyEl);
    container.appendChild(groupEl);
  });
}

// 关闭指定 ID 列表的标签
function closeTabs(tabIds) {
  const ids = Array.isArray(tabIds) ? tabIds : [];
  if (!ids.length) {
    setStatus('没有可关闭的标签。');
    return;
  }
  setStatus('正在关闭选中的标签…');
  chrome.runtime.sendMessage({ type: 'CLOSE_TABS', payload: { tabIds: ids } }, (response) => {
    if (!response || !response.success) {
      setStatus(response && response.error ? response.error : '关闭失败，请稍后重试。', true);
      return;
    }
    // 播放关闭音效
    playCloseSound();
    // 从选中集合中移除已关闭的 ID，随后重新加载列表
    ids.forEach((id) => state.selectedTabIds.delete(id));
    fetchGroups();
  });
}

// 全局：关闭所有当前选中的标签
function closeAllSelected() {
  const ids = Array.from(state.selectedTabIds);
  closeTabs(ids);
}

// 域级：关闭该域下当前选中的标签
function closeSelectedInDomain(domain) {
  const domainStr = String(domain || '');
  const ids = [];
  state.groups.forEach((group) => {
    if (group.domain !== domainStr) return;
    group.tabs.forEach((tab) => {
      if (state.selectedTabIds.has(tab.id)) {
        ids.push(tab.id);
      }
    });
  });
  closeTabs(ids);
}

// 域级：“智能关闭本域”：
// 关闭该域所有未活跃、非固定、非发声、非当前活动且不在白名单内的标签
function smartCloseDomain(groupFromView) {
  if (!groupFromView) return;
  if (!state.settings) {
    setStatus('尚未加载配置，无法执行智能关闭。', true);
    return;
  }

  // 始终基于完整分组数据进行计算，而不是仅基于当前筛选后的可见子集
  const fullGroup = state.groups.find((g) => g.domain === groupFromView.domain) || groupFromView;
  if (!fullGroup || !Array.isArray(fullGroup.tabs)) return;

  const settings = state.settings;
  const threshold = Number(settings.inactiveThresholdMinutes) || 60;

  const whitelistSet = new Set((settings.domainWhitelist || []).map((d) => String(d).trim().toLowerCase()));
  const domainNorm = String(fullGroup.domain || '').trim().toLowerCase();
  if (whitelistSet.has(domainNorm)) {
    setStatus('白名单域默认不执行智能关闭。');
    return;
  }

  const ids = fullGroup.tabs
    .filter((tab) => {
      if (tab.inactiveMinutes < threshold) return false;
      if (settings.excludePinned && tab.pinned) return false;
      if (settings.excludeAudible && tab.audible) return false;
      if (settings.excludeActive && tab.active) return false;
      return true;
    })
    .map((tab) => tab.id);

  if (!ids.length) {
    setStatus('本域没有符合条件的未活跃标签。');
    return;
  }

  closeTabs(ids);
}

// 撤销最近关闭（使用 sessions）
function restoreLastSession() {
  setStatus('正在恢复最近关闭的标签/窗口…');
  chrome.runtime.sendMessage({ type: 'RESTORE_LAST_SESSION' }, (response) => {
    if (!response || !response.success) {
      setStatus(response && response.error ? response.error : '没有可恢复的最近关闭项。', true);
      return;
    }
    setStatus('已尝试恢复最近关闭的标签/窗口。');
    // 恢复后刷新一次列表
    setTimeout(fetchGroups, 500);
  });
}

// 绑定顶部工具栏事件
function bindToolbarEvents() {
  const searchInput = document.getElementById('searchInput');
  const onlySuggestedCheckbox = document.getElementById('onlySuggestedCheckbox');
  const collapseWhitelistCheckbox = document.getElementById('collapseWhitelistCheckbox');
  const refreshBtn = document.getElementById('refreshBtn');
  const selectAllBtn = document.getElementById('selectAllBtn');
  const clearSelectionBtn = document.getElementById('clearSelectionBtn');
  const closeSelectedBtn = document.getElementById('closeSelectedBtn');
  const restoreLastSessionBtn = document.getElementById('restoreLastSessionBtn');
  const openOptionsLink = document.getElementById('openOptionsLink');

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchText = e.target.value || '';
      renderGroups();
    });
    document.addEventListener('keydown', (event) => {
      const isShortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      if (isShortcut) {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      if (event.key === 'Escape' && document.activeElement === searchInput) {
        searchInput.value = '';
        state.searchText = '';
        searchInput.blur();
        renderGroups();
      }
    });
  }

  if (onlySuggestedCheckbox) {
    onlySuggestedCheckbox.addEventListener('change', (e) => {
      state.onlySuggested = !!e.target.checked;
      renderGroups();
    });
  }

  if (collapseWhitelistCheckbox) {
    collapseWhitelistCheckbox.addEventListener('change', (e) => {
      state.collapseWhitelist = !!e.target.checked;
      renderGroups();
    });
  }

  const sortSelect = document.getElementById('sortSelect');
  if (sortSelect) {
    // 还原上次选择
    try {
      const saved = localStorage.getItem('dtm_sortBy');
      if (saved) {
        state.sortBy = saved;
        sortSelect.value = saved;
      }
    } catch (e) { /* ignore */ }

    sortSelect.addEventListener('change', (e) => {
      state.sortBy = e.target.value || 'default';
      try { localStorage.setItem('dtm_sortBy', state.sortBy); } catch (err) { /* ignore */ }
      renderGroups();
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      fetchGroups();
    });
  }

  if (selectAllBtn) {
    selectAllBtn.addEventListener('click', () => {
      const visibleGroups = getVisibleGroups();
      visibleGroups.forEach((group) => {
        group.tabs.forEach((tab) => {
          state.selectedTabIds.add(tab.id);
        });
      });
      renderGroups();
    });
  }

  if (clearSelectionBtn) {
    clearSelectionBtn.addEventListener('click', () => {
      state.selectedTabIds.clear();
      renderGroups();
    });
  }

  if (closeSelectedBtn) {
    closeSelectedBtn.addEventListener('click', () => {
      closeAllSelected();
    });
  }

  if (restoreLastSessionBtn) {
    restoreLastSessionBtn.addEventListener('click', () => {
      restoreLastSession();
    });
  }

  if (openOptionsLink) {
    openOptionsLink.addEventListener('click', (e) => {
      e.preventDefault();
      if (chrome.runtime.openOptionsPage) {
        chrome.runtime.openOptionsPage();
      } else {
        // 兼容旧版本
        window.open(chrome.runtime.getURL('options.html'));
      }
    });
  }

  // 全屏按钮：在新标签页打开 fullpage.html（仅 popup 中存在）
  const openFullpageBtn = document.getElementById('openFullpageBtn');
  if (openFullpageBtn) {
    openFullpageBtn.addEventListener('click', () => {
      const url = chrome.runtime.getURL('fullpage.html');
      if (chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url });
        // 打开后关闭 popup，避免两个视图同时出现
        window.close();
      } else {
        window.open(url, '_blank');
      }
    });
  }
}

// 初始化入口
window.addEventListener('DOMContentLoaded', () => {
  loadCollapsedDomains();
  bindToolbarEvents();
  updateSelectionState();
  fetchGroups();
});
