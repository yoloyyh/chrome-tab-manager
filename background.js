// background.js - MV3 Service Worker
// 维护每个标签页的最近活跃时间，并对外提供分组与“建议关闭”计算接口

const SETTINGS_KEY = 'dtm_settings';
const LAST_ACTIVE_KEY = 'dtm_lastActiveMap';

// 默认配置（需与 options.js 中保持一致）
const DEFAULT_SETTINGS = {
  inactiveThresholdMinutes: 60, // 未活跃阈值（分钟）
  excludePinned: true,          // 是否排除固定标签
  excludeAudible: true,         // 是否排除正在发声的标签
  excludeActive: true,          // 是否排除当前活动标签
  domainWhitelist: [],          // 域名白名单
  domainBlacklist: [],          // 域名黑名单
  collapseWhitelistDomainsByDefault: true, // 默认折叠白名单域
  enableDuplicateRule: true,    // 是否启用重复标签建议关闭
  enableInactiveRule: true,     // 是否启用未活跃标签建议关闭
  enableBlacklistRule: true,    // 是否启用黑名单域建议关闭
  enableCloseSound: true        // 是否在关闭标签时播放音效
};

// 工具函数：从 storage 读取设置
function getSettings(callback) {
  chrome.storage.local.get(SETTINGS_KEY, (result) => {
    const stored = result[SETTINGS_KEY] || {};
    const settings = { ...DEFAULT_SETTINGS, ...stored };
    callback(settings);
  });
}

// 工具函数：从 storage 读取 lastActive 映射
function getLastActiveMap(callback) {
  chrome.storage.local.get(LAST_ACTIVE_KEY, (result) => {
    const map = result[LAST_ACTIVE_KEY] || {};
    callback(map);
  });
}

// 更新指定 tab 的 lastActive 时间戳（毫秒）
function updateLastActive(tabId, timestamp) {
  if (typeof tabId !== 'number') return;
  const ts = typeof timestamp === 'number' ? timestamp : Date.now();
  chrome.storage.local.get(LAST_ACTIVE_KEY, (result) => {
    const map = result[LAST_ACTIVE_KEY] || {};
    map[tabId] = ts;
    chrome.storage.local.set({ [LAST_ACTIVE_KEY]: map });
  });
}

// 删除已经不存在的 tab 对应的 lastActive 记录
function removeLastActive(tabId) {
  chrome.storage.local.get(LAST_ACTIVE_KEY, (result) => {
    const map = result[LAST_ACTIVE_KEY] || {};
    if (tabId in map) {
      delete map[tabId];
      chrome.storage.local.set({ [LAST_ACTIVE_KEY]: map });
    }
  });
}

// 初始化当前所有标签页的 lastActive（在安装/启动时调用）
function initializeLastActiveForAllTabs() {
  chrome.tabs.query({}, (tabs) => {
    chrome.storage.local.get(LAST_ACTIVE_KEY, (result) => {
      const map = result[LAST_ACTIVE_KEY] || {};
      const now = Date.now();
      tabs.forEach((tab) => {
        if (!tab || typeof tab.id !== 'number') return;
        if (!map[tab.id]) {
          // 优先使用 Chrome 提供的 lastAccessed，缺省则使用当前时间
          const base = typeof tab.lastAccessed === 'number' ? tab.lastAccessed : now;
          map[tab.id] = base;
        }
      });
      chrome.storage.local.set({ [LAST_ACTIVE_KEY]: map });
    });
  });
}

// 正规化域名：统一小写，去掉前后空白
function normalizeDomain(domain) {
  if (!domain) return '';
  return String(domain).trim().toLowerCase();
}

// 根据 URL 提取域名（hostname），失败时给出通用分组名
function extractDomain(url) {
  if (!url) return '其他';
  try {
    const u = new URL(url);
    return u.hostname || u.protocol || '其他';
  } catch (e) {
    // 对于无法被 URL 解析的情况（如 chrome://、about:blank 等）
    if (url.startsWith('chrome://')) return 'chrome://';
    if (url.startsWith('about:')) return 'about:blank';
    return '其他';
  }
}

// 判断某个标签在当前设置下是否应该被排除在“建议关闭”之外
function isProtectedTab(tabInfo, settings, whitelistSet) {
  const domainNorm = normalizeDomain(tabInfo.domain);
  if (whitelistSet.has(domainNorm)) {
    // 白名单域默认不建议关闭
    return true;
  }
  if (settings.excludePinned && tabInfo.pinned) return true;
  if (settings.excludeAudible && tabInfo.audible) return true;
  if (settings.excludeActive && tabInfo.active) return true;
  return false;
}

// 构建按域名分组的标签数据，并根据设置计算“建议关闭”
function buildGroupedTabs(tabs, settings, lastActiveMap) {
  const now = Date.now();
  const domainMap = {}; // domain -> 分组信息
  const urlMap = {};    // url -> TabInfo 列表，用于重复标签检测

  const whitelistSet = new Set((settings.domainWhitelist || []).map(normalizeDomain));
  const blacklistSet = new Set((settings.domainBlacklist || []).map(normalizeDomain));

  tabs.forEach((tab) => {
    if (!tab || typeof tab.id !== 'number') return;

    // 扩展自身页面（popup 实际不会变成 tab，这里主要是 fullpage / options），
    // 以及浏览器特权页（chrome://、edge://、about: 等）都应排除在域分组外。
    const rawUrl = tab.url || tab.pendingUrl || '';
    if (isSelfUrl(rawUrl)) return;

    const domain = extractDomain(rawUrl);
    if (isSelfDomain(domain)) return;
    const lastActiveTs = lastActiveMap[tab.id] || tab.lastAccessed || now;
    let inactiveMinutes = Math.floor((now - lastActiveTs) / 60000);
    if (!Number.isFinite(inactiveMinutes) || inactiveMinutes < 0) inactiveMinutes = 0;

    const tabInfo = {
      id: tab.id,
      windowId: tab.windowId,
      title: tab.title || '(无标题标签页)',
      url: tab.url || '',
      domain,
      pinned: Boolean(tab.pinned),
      audible: Boolean(tab.audible),
      active: Boolean(tab.active),
      lastActiveTimestamp: lastActiveTs,
      inactiveMinutes,
      suggestedClose: false,
      suggestionReasons: [] // ['duplicate', 'inactive', 'blacklist']
    };

    // 初始化域分组
    if (!domainMap[domain]) {
      domainMap[domain] = {
        domain,
        tabs: [],
        count: 0,
        suggestedCloseCount: 0,
        hasPinned: false,
        hasAudible: false,
        lastActiveRangeMinutes: {
          min: inactiveMinutes,
          max: inactiveMinutes
        },
        isWhitelisted: false,
        isBlacklisted: false
      };
    }

    const group = domainMap[domain];
    group.tabs.push(tabInfo);
    group.count += 1;
    if (tabInfo.pinned) group.hasPinned = true;
    if (tabInfo.audible) group.hasAudible = true;
    // 维护该域下未活跃分钟数范围
    if (inactiveMinutes < group.lastActiveRangeMinutes.min) {
      group.lastActiveRangeMinutes.min = inactiveMinutes;
    }
    if (inactiveMinutes > group.lastActiveRangeMinutes.max) {
      group.lastActiveRangeMinutes.max = inactiveMinutes;
    }

    // URL -> list，用于后续重复标签检测
    const urlKey = tabInfo.url || `tab-${tabInfo.id}`;
    if (!urlMap[urlKey]) urlMap[urlKey] = [];
    urlMap[urlKey].push(tabInfo);
  });

  // 标记黑白名单域
  Object.values(domainMap).forEach((group) => {
    const norm = normalizeDomain(group.domain);
    group.isWhitelisted = whitelistSet.has(norm);
    group.isBlacklisted = blacklistSet.has(norm);
  });

  // 规则 1：重复标签（保留一个，其余建议关闭）
  if (settings.enableDuplicateRule !== false) {
    Object.values(urlMap).forEach((list) => {
      if (!Array.isArray(list) || list.length <= 1) return;
      // 选择一个“保留”的标签：默认保留最近活跃的那个
      const sorted = list.slice().sort((a, b) => b.lastActiveTimestamp - a.lastActiveTimestamp);
      const keeperId = sorted[0].id;
      list.forEach((tabInfo) => {
        if (tabInfo.id === keeperId) return;
        if (isProtectedTab(tabInfo, settings, whitelistSet)) return;
        tabInfo.suggestedClose = true;
        if (!tabInfo.suggestionReasons.includes('duplicate')) {
          tabInfo.suggestionReasons.push('duplicate');
        }
      });
    });
  }

  // 规则 2：长时间未活跃
  if (settings.enableInactiveRule !== false) {
    const threshold = Number(settings.inactiveThresholdMinutes) || DEFAULT_SETTINGS.inactiveThresholdMinutes;
    Object.values(domainMap).forEach((group) => {
      group.tabs.forEach((tabInfo) => {
        if (tabInfo.inactiveMinutes >= threshold) {
          if (isProtectedTab(tabInfo, settings, whitelistSet)) return;
          tabInfo.suggestedClose = true;
          if (!tabInfo.suggestionReasons.includes('inactive')) {
            tabInfo.suggestionReasons.push('inactive');
          }
        }
      });
    });
  }

  // 规则 3：黑名单域默认建议关闭
  if (settings.enableBlacklistRule !== false) {
    Object.values(domainMap).forEach((group) => {
      const isBlack = blacklistSet.has(normalizeDomain(group.domain));
      if (!isBlack) return;
      group.tabs.forEach((tabInfo) => {
        if (isProtectedTab(tabInfo, settings, whitelistSet)) return;
        tabInfo.suggestedClose = true;
        if (!tabInfo.suggestionReasons.includes('blacklist')) {
          tabInfo.suggestionReasons.push('blacklist');
        }
      });
    });
  }

  // 统计每个域分组的建议关闭数量
  Object.values(domainMap).forEach((group) => {
    group.suggestedCloseCount = group.tabs.filter((t) => t.suggestedClose).length;
  });

  // 将分组结果按一定顺序排序：黑名单优先、再按标签数量降序
  const groups = Object.values(domainMap).sort((a, b) => {
    if (a.isBlacklisted && !b.isBlacklisted) return -1;
    if (!a.isBlacklisted && b.isBlacklisted) return 1;
    if (a.count !== b.count) return b.count - a.count;
    return a.domain.localeCompare(b.domain);
  });

  return groups;
}

// ====================================================================
// 内部页过滤工具 —— 把扩展自身及浏览器特权页排除在分组/建议关闭逻辑外
// ====================================================================

// 判断一个 URL/域名是否属于扩展自身或浏览器内部页，用于把它们排除在
// 域分组、建议关闭等逻辑之外。
//
// 过滤范围：
// 1. 扩展自身（Chrome / Firefox 两种 scheme）
// 2. Chrome/Edge/Brave 等 Chromium 内核浏览器的内部页（chrome://、edge://、brave://...）
// 3. about:、view-source:、devtools:、chrome-search:、chrome-untrusted: 等特权协议
// 这些页面扩展大多无法 executeScript，也不属于"用户浏览习惯"的一部分，统一剔除。
const INTERNAL_URL_PREFIXES = [
  'chrome-extension://',
  'moz-extension://',
  'chrome://',
  'chrome-search://',
  'chrome-untrusted://',
  'edge://',
  'brave://',
  'opera://',
  'vivaldi://',
  'about:',
  'view-source:',
  'devtools://'
];

function isSelfUrl(url) {
  const s = String(url || '').toLowerCase();
  if (!s) return false;
  return INTERNAL_URL_PREFIXES.some((p) => s.startsWith(p));
}

function isSelfDomain(domain) {
  const d = String(domain || '').toLowerCase();
  if (!d) return false;
  // chrome-extension:// 经 extractDomain 后得到的 hostname 就是扩展 id
  if (chrome && chrome.runtime && chrome.runtime.id) {
    if (d === String(chrome.runtime.id).toLowerCase()) return true;
  }
  // chrome:// / edge:// 等经 new URL 解析后 hostname 会是 "extensions"、"settings"、"newtab" 等
  // 它们本身就不是合法域名，这里一并剔除。
  const INTERNAL_HOSTS = new Set([
    'extensions', 'settings', 'newtab', 'history', 'downloads', 'bookmarks',
    'flags', 'version', 'about', 'inspect', 'apps', 'password-manager',
    'system', 'net-internals', 'gpu'
  ]);
  if (INTERNAL_HOSTS.has(d)) return true;
  return false;
}

// 监听标签激活事件，更新 lastActive
chrome.tabs.onActivated.addListener((activeInfo) => {
  if (!activeInfo || typeof activeInfo.tabId !== 'number') return;
  updateLastActive(activeInfo.tabId, Date.now());
});

// 监听标签更新事件：当标签加载完成时，也认为是一次活跃
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab || typeof tabId !== 'number') return;
  if (changeInfo.status === 'complete') {
    updateLastActive(tabId, Date.now());
  }
});

// 监听标签关闭事件，清理 lastActive
chrome.tabs.onRemoved.addListener((tabId) => {
  removeLastActive(tabId);
});

// 安装或更新时，初始化默认设置与现有标签的 lastActive
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get([SETTINGS_KEY, LAST_ACTIVE_KEY], (result) => {
    const existingSettings = result[SETTINGS_KEY] || {};
    const mergedSettings = { ...DEFAULT_SETTINGS, ...existingSettings };
    const existingMap = result[LAST_ACTIVE_KEY] || {};
    chrome.storage.local.set({
      [SETTINGS_KEY]: mergedSettings,
      [LAST_ACTIVE_KEY]: existingMap
    }, () => {
      initializeLastActiveForAllTabs();
    });
  });
});

// 浏览器启动时也尝试初始化一次 lastActive（防止长时间未使用扩展）
chrome.runtime.onStartup.addListener(() => {
  initializeLastActiveForAllTabs();
});

// 统一的消息处理入口，供 popup/options 调用
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { type, payload } = message || {};

  if (type === 'GET_GROUPED_TABS') {
    // 弹窗请求当前的分组数据与建议关闭结果
    getSettings((settings) => {
      getLastActiveMap((lastActiveMap) => {
        chrome.tabs.query({}, (tabs) => {
          const groups = buildGroupedTabs(tabs, settings, lastActiveMap);
          sendResponse({
            success: true,
            groups,
            settings
          });
        });
      });
    });
    return true; // 异步响应
  }

  if (type === 'CLOSE_TABS') {
    const tabIds = Array.isArray(payload && payload.tabIds) ? payload.tabIds : [];
    if (!tabIds.length) {
      sendResponse({ success: false, error: '没有可关闭的标签。' });
      return true;
    }
    chrome.tabs.remove(tabIds, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ success: true });
      }
    });
    return true;
  }

  if (type === 'GET_TABS_MEMORY') {
    // 通过向每个可注入的 tab 执行 performance.memory 读取 JS 堆内存
    const tabIds = Array.isArray(payload && payload.tabIds) ? payload.tabIds : [];
    if (!tabIds.length) {
      sendResponse({ success: true, memoryMap: {} });
      return true;
    }

    const memoryMap = {};
    let remaining = tabIds.length;

    const finish = () => {
      remaining -= 1;
      if (remaining <= 0) {
        sendResponse({ success: true, memoryMap });
      }
    };

    tabIds.forEach((tabId) => {
      if (typeof tabId !== 'number') {
        finish();
        return;
      }
      try {
        chrome.scripting.executeScript(
          {
            target: { tabId },
            func: () => {
              try {
                const m = performance && performance.memory;
                if (m && typeof m.usedJSHeapSize === 'number') {
                  return {
                    usedJSHeapSize: m.usedJSHeapSize,
                    totalJSHeapSize: m.totalJSHeapSize || 0
                  };
                }
              } catch (e) {
                // 忽略
              }
              return null;
            },
            world: 'MAIN'
          },
          (results) => {
            if (chrome.runtime.lastError) {
              // 受限页面（chrome://、Web Store 等）无法注入，忽略
              memoryMap[tabId] = null;
            } else if (results && results[0] && results[0].result) {
              memoryMap[tabId] = results[0].result;
            } else {
              memoryMap[tabId] = null;
            }
            finish();
          }
        );
      } catch (e) {
        memoryMap[tabId] = null;
        finish();
      }
    });

    return true;
  }

  if (type === 'RESTORE_LAST_SESSION') {
    // 使用 chrome.sessions 恢复最近关闭的一个会话（标签或窗口）
    chrome.sessions.getRecentlyClosed({ maxResults: 1 }, (sessions) => {
      if (chrome.runtime.lastError) {
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
        return;
      }
      if (!sessions || !sessions.length) {
        sendResponse({ success: false, error: '没有可恢复的最近关闭项。' });
        return;
      }
      const session = sessions[0];
      chrome.sessions.restore(session.sessionId, () => {
        if (chrome.runtime.lastError) {
          sendResponse({ success: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ success: true });
        }
      });
    });
    return true;
  }

  // 其他消息类型目前暂不处理
  return false;
});
