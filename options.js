// options.js - 选项页逻辑
// 负责加载/保存 Domain Tab Manager 的配置

const SETTINGS_KEY = 'dtm_settings';

// 与 background.js 中保持一致的默认设置
const DEFAULT_SETTINGS = {
  inactiveThresholdMinutes: 60,
  excludePinned: true,
  excludeAudible: true,
  excludeActive: true,
  domainWhitelist: [],
  domainBlacklist: [],
  collapseWhitelistDomainsByDefault: true,
  enableDuplicateRule: true,
  enableInactiveRule: true,
  enableBlacklistRule: true,
  enableCloseSound: true
};

function $(id) {
  return document.getElementById(id);
}

function showStatus(message, isError = false) {
  const el = $('statusText');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(message) && isError);
}

// 将域名数组渲染到 textarea（一行一个）
function domainsToTextarea(domains) {
  if (!Array.isArray(domains)) return '';
  return domains.join('\n');
}

// 从 textarea 读取域名数组
function textareaToDomains(text) {
  if (!text) return [];
  return text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// 从 storage 加载配置并填充表单
function loadSettings() {
  chrome.storage.local.get(SETTINGS_KEY, (result) => {
    const stored = result[SETTINGS_KEY] || {};
    const settings = { ...DEFAULT_SETTINGS, ...stored };

    $('inactiveThreshold').value = settings.inactiveThresholdMinutes;
    $('enableInactiveRule').checked = !!settings.enableInactiveRule;

    $('excludePinned').checked = !!settings.excludePinned;
    $('excludeAudible').checked = !!settings.excludeAudible;
    $('excludeActive').checked = !!settings.excludeActive;

    $('enableDuplicateRule').checked = !!settings.enableDuplicateRule;
    $('enableBlacklistRule').checked = !!settings.enableBlacklistRule;

    $('whitelist').value = domainsToTextarea(settings.domainWhitelist);
    $('blacklist').value = domainsToTextarea(settings.domainBlacklist);

    $('collapseWhitelistDomainsByDefault').checked = !!settings.collapseWhitelistDomainsByDefault;
    $('enableCloseSound').checked = settings.enableCloseSound !== false;

    showStatus('');
  });
}

// 从表单收集配置对象
function collectSettingsFromForm() {
  const threshold = parseInt($('inactiveThreshold').value, 10);
  const inactiveThresholdMinutes = Number.isFinite(threshold) && threshold > 0 ? threshold : DEFAULT_SETTINGS.inactiveThresholdMinutes;

  const domainWhitelist = textareaToDomains($('whitelist').value);
  const domainBlacklist = textareaToDomains($('blacklist').value);

  return {
    inactiveThresholdMinutes,
    excludePinned: $('excludePinned').checked,
    excludeAudible: $('excludeAudible').checked,
    excludeActive: $('excludeActive').checked,
    domainWhitelist,
    domainBlacklist,
    collapseWhitelistDomainsByDefault: $('collapseWhitelistDomainsByDefault').checked,
    enableDuplicateRule: $('enableDuplicateRule').checked,
    enableInactiveRule: $('enableInactiveRule').checked,
    enableBlacklistRule: $('enableBlacklistRule').checked,
    enableCloseSound: $('enableCloseSound').checked
  };
}

// 保存配置到 storage
function saveSettings() {
  const settings = collectSettingsFromForm();
  chrome.storage.local.set({ [SETTINGS_KEY]: settings }, () => {
    if (chrome.runtime.lastError) {
      showStatus(`保存失败：${chrome.runtime.lastError.message}`, true);
      return;
    }
    showStatus('设置已保存。');
  });
}

// 恢复默认配置
function resetToDefault() {
  chrome.storage.local.set({ [SETTINGS_KEY]: DEFAULT_SETTINGS }, () => {
    if (chrome.runtime.lastError) {
      showStatus(`恢复默认设置失败：${chrome.runtime.lastError.message}`, true);
      return;
    }
    loadSettings();
    showStatus('已恢复默认设置。');
  });
}

window.addEventListener('DOMContentLoaded', () => {
  $('saveBtn').addEventListener('click', () => {
    saveSettings();
  });

  $('resetBtn').addEventListener('click', () => {
    resetToDefault();
  });

  loadSettings();
});
