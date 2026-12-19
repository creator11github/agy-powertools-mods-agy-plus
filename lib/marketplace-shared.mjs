// Pure ESM shared marketplace dictionary & filter (zero Node.js dependencies).
// Single source of truth for both Sidecar translator and renderer module.

export const STATIC_MARKETPLACE_DICT = Object.freeze({
  'Agent Marketplace': '智能体插件市场',
  'Featured': '精选推荐',
  'Featured Plugins': '精选插件',
  'Discover': '探索发现',
  'Installed': '已安装',
  'Browse': '浏览',
  'Browse all': '浏览全部',
  'Browse All': '浏览全部',
  'See all': '查看全部',
  'See All': '查看全部',
  'View all': '查看全部',
  'View All': '查看全部',
  'More Plugins': '更多插件',
  'Explore other marketplace plugins': '探索更多插件市场扩展',
  'Google Workspace': 'Google Workspace',
  'Connect to Google Workspace, including Docs, Sheets, Slides, Drive, Calendar, and Gmail.': '连接 Google Workspace，涵盖文档、表格、幻灯片、云端硬盘、日历与 Gmail。',
  'Build with Google': 'Google 开发者生态',
  "Build on Google's developer platforms, including Android, Chrome, Gemini, and Google Cloud.": '基于 Google 开发者平台构建应用，包括 Android、Chrome、Gemini 与 Google Cloud。',
  'Design, Creative & Media': '设计、创意与媒体',
  'Design, creative, and media tools.': '设计、创意与多媒体工具集。',
  'Robotics & Hardware Engineering': '机器人与硬件工程',
  'Robot simulation, planning and control, human-robot interaction, and hardware engineering.': '机器人仿真、规划与控制、人机交互及硬件工程工具。',
  'Science': '科学研究',
  'Agent skills, databases, and interactive viewers for scientific research.': '面向科学研究的智能体技能、数据库与交互式查看器。',
  'Productivity & Project Management': '效率与项目管理',
  'Plan work, track issues, sign documents, and manage your notes and files.': '规划工作、跟踪任务问题、签署文档并管理笔记与文件。',
  'Cloud Hosting & Deployment': '云托管与部署',
  'Deploy and host your apps, sites, and their backends.': '部署与托管你的应用、网站及后端服务。',
  'Developer Tools': '开发者工具',
  'APIs, services, and tools to build, test, secure, and run your apps.': '用于构建、测试、加固和运行应用的 API、服务与工具。',
  'Business': '商业与企业服务',
  'Payments, CRM, accounting, data, identity, customer support, marketing, and workflow automation.': '支付、CRM、财务、数据、身份认证、客服、营销与工作流自动化。',
  'Data & Analytics': '数据与分析',
  'Communication & Collaboration': '沟通与协作',
  'Security & Compliance': '安全与合规',
  'Official': '官方',
  'Partner': '合作伙伴',
  'Community': '社区',
  'Third-party': '第三方',
  'Verified': '已认证',
  'Requires sign-in': '需要登录',
  'Sign in to connect': '登录后连接',
  'Connected': '已连接',
  'Not connected': '未连接',
  'Connect': '连接',
  'Disconnect': '断开连接',
  'Install': '安装',
  'Uninstall': '卸载',
  'Update': '更新',
  'Enable': '启用',
  'Disable': '禁用',
  'Enabled': '已启用',
  'Disabled': '已禁用',
  'Overview': '概览',
  'Details': '详情',
  'Permissions': '权限',
  'Skills': '技能',
  'MCP Servers': 'MCP 服务器',
  'Rules': '规则',
  'Hooks': '钩子',
  'Agents': '智能体',
  'What is included': '包含内容',
  "What's included": '包含内容',
  'Included in this plugin': '此插件包含的内容',
  'Search plugins': '搜索插件',
  'Search plugins...': '搜索插件…',
  'Search plugins…': '搜索插件…',
  'Search marketplace': '搜索插件市场',
  'Search plugins and skills': '搜索插件与技能',
  'No plugins found': '未找到匹配的插件',
  'Load more': '加载更多',
  'Show more': '显示更多',
  'Show less': '收起'
});

// Determine whether an English marketplace string should be translated (protecting brand names, code & identifiers)
export function shouldTranslateMarketplaceText(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.length < 2 || text.length > 1500) return false;
  if (Object.prototype.hasOwnProperty.call(STATIC_MARKETPLACE_DICT, text)) return true;

  // Skip if already mostly Chinese/CJK
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinCount = (text.match(/[A-Za-z]/g) || []).length;
  if (latinCount < 3) return false;
  if (cjkCount >= 2 && cjkCount * 2 >= latinCount) return false;

  // Skip URLs, emails, file paths, versions, package IDs, slash commands, CLI flags
  if (/^(?:https?:\/\/|file:\/\/|mailto:|customization:\/\/)/i.test(text)) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return false;
  if (/^v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/i.test(text)) return false;
  if (/^[@/.~\\][\w./:@-]+$/.test(text)) return false;
  if (/^[a-z0-9]+(?:[-_/][a-z0-9]+)+$/i.test(text) && !text.includes(' ')) return false;
  if (/^[A-Z0-9_]{2,}$/.test(text)) return false;
  if (/^[a-z]+(?:[A-Z][a-z0-9]+)+$/.test(text) && !text.includes(' ')) return false;

  const words = text.split(/\s+/).filter(Boolean);
  // Protect 1-2 word proper nouns / brand names (e.g. "Figma", "Cloudflare", "Google Drive", "Chrome DevTools")
  if (words.length <= 2) {
    if (/[.!?:;]$/.test(text) && text.length >= 10) return true;
    return false;
  }

  return true;
}
