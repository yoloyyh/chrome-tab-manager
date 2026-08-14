<div align="center">

<img src="./icons/icon128.png" width="80" alt="Domain Tab Manager Logo">

# Domain Tab Manager

**按域名聚合管理你的标签页 · 告别标签页混乱**

[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-4285F4?logo=googlechrome&logoColor=white)](https://github.com/yoloyyh/chrome-tab-manager)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/Version-1.1.0-blue.svg)](./manifest.json)

<img src="./screenshots/promo.png" width="440" alt="Domain Tab Manager Promo">

</div>

---

## ✨ 一句话介绍

Domain Tab Manager 是一个 Chrome 浏览器扩展，它将你所有打开的标签页**按域名自动分组**，并通过智能规则帮你识别和批量清理不再需要的页面——让你的浏览器始终保持清爽高效。

## 📸 效果预览

### 弹窗主界面 — 一键掌控所有标签

<div align="center">
<img src="./screenshots/popup-overview.png" width="720" alt="弹窗主界面">
</div>

> 按域名分组显示所有标签页，支持搜索筛选、批量选中、内存占用展示，一目了然。

### 全屏工作台 — 大量标签从容管理

<div align="center">
<img src="./screenshots/fullpage-workspace.png" width="720" alt="全屏工作台">
</div>

> 在新标签页中以网格卡片布局展示所有域名分组，适合同时管理上百个标签的场景。

### 设置页 — 完全可自定义的规则

<div align="center">
<img src="./screenshots/settings.png" width="720" alt="设置页">
</div>

> 自由调整未活跃时间阈值、黑白名单、排除策略和界面行为，让清理规则完全适配你的习惯。

---

## 🚀 核心功能

| 功能 | 说明 |
|------|------|
| 🗂️ 按域名分组 | 自动将所有标签按网站聚合，显示数量与状态 |
| 🧠 智能建议关闭 | 自动标记重复标签、长时间未活跃标签、黑名单域标签 |
| 📊 内存可视化 | 直接显示每个标签的 JS 堆内存占用，找出"吃内存大户" |
| ⚡ 批量操作 | 全选/反选 → 一键关闭；或按域智能清理 |
| 🖥️ 全屏工作台 | 多列网格布局，适合管理 100+ 标签 |
| 🔍 搜索 & 筛选 | 按标题/URL/域名关键词过滤，支持快捷键 `Cmd/Ctrl+K` |
| 🔊 音效反馈 | 关闭标签时的轻量提示音（可关闭） |
| ↩️ 撤销关闭 | 误关后可一键恢复最近关闭的标签 |
| 🔒 隐私友好 | 纯本地计算，不收集/不上传任何数据 |

---

## 📦 安装方式

### 方式一：开发者模式加载（推荐）

1. 下载本仓库：点击右上角绿色 **Code** 按钮 → **Download ZIP**，解压到本地
2. 打开 Chrome，地址栏输入 `chrome://extensions` 回车
3. 右上角打开 **"开发者模式"**
4. 点击 **"加载已解压的扩展程序"**
5. 选择解压后的 `chrome-tab-manager` 文件夹
6. 完成！点击工具栏图标即可使用 🎉

### 方式二：Chrome Web Store（即将上线）

> 正在提交 Chrome Web Store 审核中，敬请期待。

---

## 🎯 使用指引

### 基本操作

- **打开**：点击浏览器工具栏上的扩展图标
- **切换标签**：点击列表中的标签项可直接切换过去
- **折叠/展开**：点击域名分组头部可折叠或展开
- **全屏**：点击左上角 ⛶ 按钮进入全屏工作台

### 智能清理

- **全局关闭选中**：勾选标签 → 点击顶部"关闭选中"
- **域内智能关闭**：在分组头部点击"智能关闭"，一键清理该域下未活跃标签
- **只看建议关闭**：勾选筛选项，聚焦需要清理的标签

### 排序方式

支持多种排序：默认（黑名单置顶）、总内存高→低、标签数多→少、未活跃时间从久到近、域名字母序等。

---

## ⚙️ 配置说明

| 配置项 | 说明 |
|--------|------|
| 未活跃阈值 | 超过 N 分钟未访问即视为未活跃（默认 60 分钟） |
| 排除策略 | 固定标签 / 正在发声标签 / 当前活动标签 可豁免 |
| 重复标签规则 | 同一 URL 打开多次时建议关闭多余的 |
| 域名黑名单 | 容易堆积的网站，标签默认被建议关闭 |
| 域名白名单 | 重要网站，永不被建议关闭 |
| 关闭音效 | 开启/关闭关闭标签时的提示音 |

---

## 🔐 权限说明

| 权限 | 用途 |
|------|------|
| `tabs` | 获取标签页信息（URL、标题、状态）以进行分组管理 |
| `storage` | 本地保存你的配置（阈值、黑白名单等） |
| `sessions` | 支持"撤销关闭"功能 |
| `scripting` + `http/https` | 读取标签内存占用（仅读取数值，不访问页面内容） |

---

## ❓ FAQ

<details>
<summary><b>为什么某个标签没被建议关闭？</b></summary>

检查：① 是否为固定/发声/活动标签（默认排除）；② 域名是否在白名单中；③ 未活跃时间是否未达阈值；④ 对应规则是否关闭。
</details>

<details>
<summary><b>为什么内存显示为 "-"？</b></summary>

Chrome 不允许向 `chrome://` 等受限页面注入脚本，或标签未加载完成/被冻结时无法读取内存。
</details>

<details>
<summary><b>会收集我的浏览数据吗？</b></summary>

**绝对不会**。所有计算严格在本地浏览器中完成，不存在任何外部数据传输。
</details>

<details>
<summary><b>全屏视图和弹窗有什么区别？</b></summary>

功能完全一致，仅布局不同。全屏视图支持多列网格，适合一次性管理大量标签。
</details>

---

## 🗺️ 未来规划

- [ ] 快捷键支持（一键打开/清理）
- [ ] 浏览习惯仪表盘（域统计 & 趋势图）
- [ ] 最近关闭列表 & 选择性恢复
- [ ] 仅当前窗口筛选模式
- [ ] 配置导入/导出

---

## 📄 隐私政策

查看完整隐私政策：[Privacy Policy](https://yoloyyh.github.io/chrome-tab-manager/privacy-policy/)

---

<div align="center">

**如果觉得好用，欢迎 ⭐ Star 支持！**

Made with ❤️ for tab hoarders everywhere

</div>
