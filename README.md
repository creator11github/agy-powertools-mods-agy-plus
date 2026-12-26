# Agy++ (`agy-powertools-mods-agy-plus`)

面向 **Google Antigravity 2.0** 的独立第三方增强伴生插件（兼容 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 伴生 Mod 机制）。

> **非官方免责声明**：本项目为独立的第三方社区开源插件，**与 Google LLC 或 Antigravity 官方无关，未获官方背书或赞助**。本插件仅用于本地界面排版与输入交互体验增强，不修改官方程序文件或安装目录，不绕过任何额度、权限、沙盒、付费或鉴权限制。插件依赖客户端运行态界面结构与本地 DevTools 接口，官方版本更新可能导致部分功能失效，请自行评估并承担使用风险（Use at your own risk）。

- **零侵入**：绝不修改 Antigravity 客户端或 `agy-powertools` 的任何源码文件。
- **聚焦增量价值**：Antigravity `v2.43.1+` 已内置官方简体中文（`zh-CN.json`），Powertools `v2.20+` 也已适配官方多语言。本项目已废除重复的离线汉化词典、预注入拦截与 DOM 补译逻辑，专注提供官方与 Powertools 尚未覆盖的排版、交互与插件市场简介翻译增强。
- **可随时卸载**：通过 Sidecar + CDP 动态注入，支持热重载与一键干净卸载。

---

## 功能模块（9 大内置模块）

| 模块 ID | 功能说明 |
| --- | --- |
| `typography` | 界面正文 / 代码双字号精细调节（11–22px / 10–20px，0.5px 步进；官方仅提供 12/14/16px 全局三档且无独立代码字号；自动排除 `.xterm` 与图标字体） |
| `settings-page` | 在设置页挂载独立 **Agy++** 分区，支持各模块开关、配色、标题模型与译文缓存管理 |
| `paste-mode` | Codex 风格智能粘贴：富文本自动转干净 GFM Markdown（大文本自动礼让 Powertools） |
| `context-menu` | 输入框与消息右键菜单增强（无损保留 Powertools 原生菜单项） |
| `sidebar-quota` | 左侧栏底部设置行实时额度环（零额外占高）：自动跟随当前模型、点击切组、悬停查看 5h/周限额与重置倒计时，直连官方 Redux `modelQuotaApi` 与 `cloudCodeService.retrieveUserQuotaSummary` |
| `quick-polish` | UI 精修：长消息折叠（>12 行）、模型与 `+` 菜单加宽、附件缩略图 88×88、「极速 / 完全访问」危险红警示、排队消息按钮放大（28×28px）、收紧侧栏冗余留白、补译相对时间标签与项目拖拽槽位 0 修复 |
| `sidebar-coloring` | 侧栏项目 / 会话着色与圆角微调，支持自定义颜色与自动分配 |
| `title-regenerator` | 会话标题一键重新生成（直接调用 Powertools 自定义 AI 供应商，无需隐藏临时会话或拦截通知，并防止覆盖手动修改） |
| `marketplace-translate` | 插件市场第三方插件简介与详情正文批量翻译（内置常用词典 + 磁盘缓存 + 保护品牌与代码标识符） |

> **附带规则 `rules/AGENTS.md`**：安装后默认启用简体中文过程状态（`update_focus`/`update_steps`/`toolSummary`）与新会话自动起中文标题规则。如不需要，可直接删除安装目录下的 `rules/AGENTS.md`。

---

## 环境要求

- **Node.js** `>= 22.13`
- **Antigravity 2.0** 桌面客户端（推荐 `v2.43.1+`，原生内置官方简体中文）
- 可选搭配 **`agy-powertools`**（本插件可独立运行，也可作为伴生 Mod 协同工作）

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

# 正式安装并自动注册插件
.\install.ps1
```

**跨平台（Windows / macOS / Linux）：**

```bash
# 预览模式
node scripts/install.mjs --dry-run

# 正式安装（或使用 npm run install:plugin）
node scripts/install.mjs
```

> 安装脚本执行原子写入（`.tmp` + `rename`），修改 `~/.gemini/config/config.json` 前会自动备份 `.bak`。安装完成后重启 Antigravity（或等待数秒让 Sidecar 自动加载）。

### 2. 卸载（Windows）

```powershell
# 完整卸载（移除插件目录与插件数据，不改动 agy-powertools 或其他插件）
.\uninstall.ps1

# 卸载但保留个人设置
.\uninstall.ps1 -KeepSettings
```

macOS / Linux 可从 `~/.gemini/config/config.json` 的 `plugins` 中移除 `"agy-powertools-mods-agy-plus"` 后删除 `~/.gemini/config/plugins/agy-powertools-mods-agy-plus`。

---

## 常用命令

```bash
# 运行全部单元测试
npm test
```

## 目录结构

```text
.
├── lib/
│   ├── marketplace-shared.mjs    # 插件市场静态词典与过滤规则
│   ├── marketplace-translator.mjs# 插件市场批量翻译与磁盘缓存
│   ├── html-to-markdown.mjs      # 富文本粘贴转 GFM Markdown
│   ├── settings.mjs              # 设置默认值、校验与迁移
│   ├── title-generator.mjs       # 会话标题重新生成状态机
│   ├── typography-css.mjs        # 双字号样式生成
│   ├── renderer.js               # 统一渲染层入口、MutationHub 与热重载
│   └── modules/                  # 9 个独立功能模块 + dom-utils / settings-ui-kit
├── rules/AGENTS.md               # 中文过程状态与自动中文标题规则（可选）
├── scripts/
│   └── install.mjs               # 跨平台安装脚本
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
- 仅在用户开启插件市场简介实时翻译时，才会向 Google Translate 公开接口发送待翻译的英文插件简介短语。

## 致谢与第三方许可声明（Acknowledgments）

- 感谢 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)（`MIT License`，`Copyright (c) 2026 WhiteBr1ck and contributors`）开放了 `agy-powertools-mods-*` 伴生扩展机制。完整版权与许可保留声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## License

[MIT](./LICENSE)
