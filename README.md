# Agy++ (`agy-powertools-mods-agy-plus`)

面向 **Google Antigravity 2.0** 的独立第三方增强伴生插件（兼容 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 伴生 Mod 机制）。

> **非官方免责声明**：本项目为独立的第三方社区开源插件，**与 Google LLC 或 Antigravity 官方无关，未获官方背书或赞助**。本插件仅用于本地界面排版与输入交互体验增强，不修改官方程序文件或安装目录，不绕过任何额度、权限、沙盒、付费或鉴权限制。插件依赖客户端运行态界面结构与本地 DevTools 接口，官方版本更新可能导致部分功能失效，请自行评估并承担使用风险（Use at your own risk）。

- **零侵入**：绝不修改 Antigravity 客户端或 `agy-powertools` 的任何源码文件。
- **开箱即用**：仓库内置预构建的 `data/i18n-overlay.json`（4,663 条经 AI 审校与 ICU/占位符校验的离线补译词典）及 `data/custom-i18n.preset.json`。
- **可随时卸载**：通过 Sidecar + CDP 动态注入，支持热重载与一键干净卸载。

---

## 功能模块（10 大内置模块）

| 模块 ID | 功能说明 |
| --- | --- |
| `typography` | 界面正文 / 代码双字号精细调节（仅改字号与行高，不覆盖主题颜色，自动排除 `.xterm` 与图标字体） |
| `settings-page` | 在设置页挂载独立 **Agy++** 分区，支持各模块开关、配色、标题模型与译文缓存管理 |
| `paste-mode` | Codex 风格智能粘贴：富文本自动转干净 GFM Markdown（大文本自动礼让 Powertools） |
| `context-menu` | 输入框与消息右键菜单增强（无损保留 Powertools 原生菜单项） |
| `sidebar-quota` | 左侧栏实时额度卡片：直连官方 Redux `modelQuotaApi` 与 `cloudCodeService.retrieveUserQuotaSummary` |
| `quick-polish` | UI 精修：长消息折叠（>12 行）、模型与 `+` 菜单加宽、附件缩略图 88×88、「完全访问」危险红警示、排队消息按钮放大（28×28px）、拖拽修复与局部文案润色 |
| `sidebar-coloring` | 侧栏项目 / 会话着色与圆角微调，支持自定义颜色与自动分配 |
| `title-regenerator` | 会话标题一键重新生成（基于本地会话记录与轻量模型，自动清理临时会话并防止覆盖手动修改） |
| `marketplace-translate` | 插件市场描述与货架名批量翻译（内置常用词典 + 磁盘缓存 + 保护品牌与代码标识符） |
| `native-i18n-overlay` | 源头拦截 `chrome.i18n.getMessage`，O(1) 内存查找补全原生漏译，自动避让 Powertools 静态/归一化词条与正则 |

> **附带规则 `rules/AGENTS.md`**：安装后默认启用简体中文过程状态（`update_focus`/`update_steps`/`toolSummary`）与新会话自动起中文标题规则。如不需要，可直接删除安装目录下的 `rules/AGENTS.md`。

---

## 环境要求

- **Node.js** `>= 22.13`
- **Antigravity 2.0** 桌面客户端
- 推荐同时安装 **`agy-powertools`**（未安装时 `install.mjs` 会自动跳过 `custom-i18n.json` 预设词条合并，其余核心模块仍可独立工作）

---

## 安装与卸载

### 1. 安装

先克隆仓库：

```bash
git clone https://github.com/creator11github/agy-powertools-mods-agy-plus.git
cd agy-powertools-mods-agy-plus
```

**Windows（PowerShell）：**

```powershell
# 预览安装操作（不写入磁盘）
.\install.ps1 -DryRun

# 正式安装（自动注册插件并无损追加缺失的 Powertools 预设词条）
.\install.ps1

# 跳过合并 Powertools custom-i18n.json 预设词条
.\install.ps1 -NoCustomI18n
```

**跨平台（Windows / macOS / Linux）：**

```bash
# 预览模式
node scripts/install.mjs --dry-run

# 正式安装（或使用 npm run install:plugin）
node scripts/install.mjs

# 跳过合并 Powertools 预设词条
node scripts/install.mjs --no-custom-i18n
```

> 安装脚本执行原子写入（`.tmp` + `rename`），修改 `~/.gemini/config/config.json` 与 `custom-i18n.json` 前会自动备份 `.bak`，且**不会覆盖**你已手动修改过的自定义词条。安装完成后重启 Antigravity（或等待数秒让 Sidecar 自动加载）。

### 2. 卸载（Windows）

```powershell
# 完整卸载（移除插件目录与插件数据，不改动 agy-powertools 或其他插件）
.\uninstall.ps1

# 卸载但保留个人设置
.\uninstall.ps1 -KeepSettings
```

macOS / Linux 可从 `~/.gemini/config/config.json` 的 `plugins` 中移除 `"agy-powertools-mods-agy-plus"` 后删除 `~/.gemini/config/plugins/agy-powertools-mods-agy-plus`。

---

## 离线汉化词典架构与维护

- **`data/i18n-overlay.json`**：内置预构建的 `schemaVersion: 3` 离线词典（4,663 条），覆盖原生 `en.json` 中 Powertools 未涵盖的静态与动态模板；Sidecar 优先读取用户目录 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-agy-plus/i18n-overlay.json`，缺失、损坏或版本较旧时自动回退到内置词典。
- **`lib/i18n-overlay-reviewed.json`**：持久化的 AI 人工级审校词表（2,225 条），运行同步脚本时优先复用。
- **`data/custom-i18n.preset.json`**：精选的 Powertools `custom-i18n.json` 补充预设（349 条，含 `Started` / `Thinking…` / `Mentions` / 思考深度等）。
- 词条风格与主流中文 AI 客户端对齐：**完成态 `已思考 X 秒`，进行态 `思考中 (X 秒)` / `思考中…`，工作耗时交回 Powertools 显示 `用时 X秒`**。

常用维护命令：

```bash
# 运行全部单元测试
npm test

# 基于运行中的 Antigravity 重新增量同步用户目录词典（需客户端运行）
npm run sync:i18n

# 同步并同时更新仓库内置的 data/i18n-overlay.json（发版用）
npm run sync:i18n:bundled
```

---

## 目录结构

```text
.
├── data/
│   ├── custom-i18n.preset.json   # Powertools 自定义补充词条预设
│   └── i18n-overlay.json         # 内置预构建离线补译词典（v3）
├── lib/
│   ├── i18n-overlay.mjs          # 占位符保护、ICU 安全解析/重建与行内替换
│   ├── i18n-overlay-reviewed.json# 持久化 AI 审校词表
│   ├── marketplace-shared.mjs    # 插件市场静态词典与过滤规则
│   ├── marketplace-translator.mjs# 插件市场批量翻译与磁盘缓存
│   ├── html-to-markdown.mjs      # 富文本粘贴转 GFM Markdown
│   ├── settings.mjs              # 设置默认值、校验与迁移
│   ├── title-generator.mjs       # 会话标题重新生成状态机
│   ├── typography-css.mjs        # 双字号样式生成
│   ├── renderer.js               # 统一渲染层入口、MutationHub 与热重载
│   └── modules/                  # 10 个独立功能模块 + dom-utils / settings-ui-kit
├── rules/AGENTS.md               # 中文过程状态与自动中文标题规则（可选）
├── scripts/
│   ├── install.mjs               # 跨平台安装脚本
│   └── sync-i18n-overlay.mjs     # 离线词典增量同步脚本
├── sidecars/agy-plus/            # Node Sidecar 服务（HTTP API + CDP 注入）
├── tests/                        # Node 原生单元测试套件
├── install.ps1                   # Windows 安装入口
├── uninstall.ps1                 # Windows 卸载入口
├── package.json
└── plugin.json
```

---

## 隐私与发布说明

- 插件主服务仅监听本地回环地址（`127.0.0.1`），通过随机 Token 鉴权，不上传任何会话内容。
- 仅在用户开启插件市场实时翻译或手动执行 `npm run sync:i18n` 时，才会向 Google Translate 公开接口发送待翻译的界面/插件英文短语。

## 致谢与第三方许可声明（Acknowledgments）

- 感谢 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)（`MIT License`，`Copyright (c) 2026 WhiteBr1ck and contributors`）开放了 `agy-powertools-mods-*` 伴生扩展机制与 `custom-i18n.json` 自定义词典接口。
- 本项目内置的 `data/i18n-overlay.json` 中，部分受限标签与大小写/省略号变体词条（约 202 条）复用了 `agy-powertools` 的 MIT 协议中文译文，以避免机翻覆盖其精校译文。完整版权与许可保留声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## License

[MIT](./LICENSE)
