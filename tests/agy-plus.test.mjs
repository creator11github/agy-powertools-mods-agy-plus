import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
import { hasRichMarkdownStructure, htmlToMarkdown } from '../lib/html-to-markdown.mjs';
import {
  formatI18nTemplate,
  isCorruptedIcuMessage,
  isIcuMessage,
  localizeInlineSubstitution,
  normalizeEnEntryToPositional,
  parseIcuMessage,
  protectIcuBranch,
  protectPlaceholders,
  rebuildIcuMessage,
  restoreAndVerifyPlaceholders,
  restoreIcuBranch,
  shouldSkipI18nOverlayEntry
} from '../lib/i18n-overlay.mjs';
import {
  clearTranslationCache,
  loadTranslationCache,
  shouldTranslateMarketplaceText,
  translateMarketplaceBatch
} from '../lib/marketplace-translator.mjs';
import { clampFontSize, DEFAULT_SETTINGS, normalizeSettings, PLUGIN_ID } from '../lib/settings.mjs';
import {
  extractCompactTranscriptContext,
  readLatestAssistantReply,
  regenerateConversationTitle,
  sanitizeGeneratedTitle
} from '../lib/title-generator.mjs';
import { buildTypographyCss, TYPOGRAPHY_STYLE_ID } from '../lib/typography-css.mjs';
import { buildRendererBundle, readLatestQuotaSnapshot } from '../sidecars/agy-plus/main.mjs';

test('settings: defaults, bounds clamping, betterUi sanitization, and legacy migration', () => {
  assert.equal(DEFAULT_SETTINGS.sansFontSize, 15);
  assert.equal(DEFAULT_SETTINGS.codeFontSize, 13);
  assert.equal(DEFAULT_SETTINGS.sidebarQuotaEnabled, true);
  assert.equal(DEFAULT_SETTINGS.codexEditExperienceEnabled, true);
  assert.equal(DEFAULT_SETTINGS.betterUi.titleModel, 'flash_lite');

  assert.equal(clampFontSize(5, 'sans'), 11);
  assert.equal(clampFontSize(40, 'sans'), 22);
  assert.equal(clampFontSize(15.3, 'sans'), 15.5);
  assert.equal(clampFontSize(4, 'code'), 10);
  assert.equal(clampFontSize(99, 'code'), 20);

  const normalized = normalizeSettings({
    sansFontSize: 16.2,
    codeFontSize: 12.6,
    betterUi: {
      projectColors: { projA: '#3A83F7', projB: 'blue', projC: 'none', bad: 'not-a-color' },
      autoProjectColors: { projD: 'purple', bad: '#123456' },
      convBarPx: 99,
      convBgAlpha: -5,
      projectRadiusPx: -3,
      titleModel: 'bad model with spaces!'
    }
  });
  assert.equal(normalized.sansFontSize, 16);
  assert.equal(normalized.codeFontSize, 12.5);
  assert.deepEqual(normalized.betterUi.projectColors, { projA: '#3a83f7', projB: 'blue', projC: 'none' });
  assert.deepEqual(normalized.betterUi.autoProjectColors, { projD: 'purple' });
  assert.equal(normalized.betterUi.convBarPx, 6);
  assert.equal(normalized.betterUi.convBgAlpha, 0);
  assert.equal(normalized.betterUi.projectRadiusPx, 0);
  assert.equal(normalized.betterUi.titleModel, 'flash_lite');

  const concreteModel = normalizeSettings({ betterUi: { titleModel: 'gemini-4-carbon-low' } });
  assert.equal(concreteModel.betterUi.titleModel, 'gemini-4-carbon-low');
});

test('typography CSS: font sizes only, zero color overrides, excludes xterm & icons', () => {
  const css = buildTypographyCss({ enabled: true, typographyEnabled: true, sansFontSize: 15, codeFontSize: 13 });
  assert.match(css, /--ptmod-sans-size:\s*15px;/);
  assert.match(css, /--ptmod-code-size:\s*13px;/);
  assert.match(css, /:not\(\.xterm/);
  assert.match(css, /\.google-symbols/);
  assert.equal(TYPOGRAPHY_STYLE_ID, 'ptmod-agy-plus-typography');
  assert.doesNotMatch(css, /--background\s*:|--foreground\s*:|--primary\s*:|--sidebar\s*:/);
  assert.equal(buildTypographyCss({ enabled: true, typographyEnabled: false }), '');
  assert.equal(buildTypographyCss({ enabled: false, typographyEnabled: true }), '');
});

test('htmlToMarkdown: converts headings, emphasis, links, code blocks, nested lists, blockquotes & GFM tables', () => {
  const richHtml = `<!--StartFragment-->
    <h2>项目计划</h2>
    <p>包含 <strong>加粗</strong>、<em>斜体</em>、<del>删除线</del>、<code>inline \`code\`</code> 和 <a href="https://example.com">官网</a>。</p>
    <blockquote><p>引用说明</p></blockquote>
    <ul>
      <li>第一项<ul><li>子项 A</li></ul></li>
      <li>第二项</li>
    </ul>
    <pre><code class="language-ts">const x = 1;\nconsole.log(x);</code></pre>
    <table>
      <thead><tr><th>名称</th><th>值</th></tr></thead>
      <tbody><tr><td>字号</td><td>15px</td></tr></tbody>
    </table>
  <!--EndFragment-->`;

  assert.equal(hasRichMarkdownStructure(richHtml), true);
  assert.equal(hasRichMarkdownStructure('<span>纯文本无结构</span>'), false);

  const md = htmlToMarkdown(richHtml);
  assert.match(md, /^## 项目计划/m);
  assert.match(md, /\*\*加粗\*\*、\*斜体\*、~~删除线~~、`` inline `code` `` 和 \[官网\]\(https:\/\/example\.com\)/);
  assert.match(md, /^> 引用说明/m);
  assert.match(md, /^- 第一项/m);
  assert.match(md, /^  - 子项 A/m);
  assert.match(md, /```ts\nconst x = 1;\nconsole\.log\(x\);\n```/);
  assert.match(md, /\| 名称 \| 值 \|\n\| --- \| --- \|\n\| 字号 \| 15px \|/);
});

test('title-generator: transcript extraction, title sanitization, and full state machine with guaranteed cleanup', async () => {
  const sampleJsonl = [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\n帮我优化 Antigravity 的侧栏配色和标题生成\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'GENERIC', content: 'tool noise ignored' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: '已完成侧栏着色与标题重新生成模块。' })
  ].join('\n');

  const ctxText = extractCompactTranscriptContext(sampleJsonl);
  assert.match(ctxText, /用户：帮我优化 Antigravity 的侧栏配色和标题生成/);
  assert.match(ctxText, /助手：已完成侧栏着色与标题重新生成模块/);
  assert.doesNotMatch(ctxText, /tool noise ignored/);

  assert.equal(readLatestAssistantReply(sampleJsonl), '已完成侧栏着色与标题重新生成模块。');
  assert.equal(sanitizeGeneratedTitle('标题：「侧栏配色与标题生成优化」。'), '侧栏配色与标题生成优化');
  assert.equal(sanitizeGeneratedTitle('""'), '');
  assert.equal(sanitizeGeneratedTitle('请根据以下对话摘要，生成一个简洁、准确的简体中文会话标题。'), '');

  // 1. Busy conversation must refuse cleanly without creating temp conversation
  let createdTemp = false;
  const busyRes = await regenerateConversationTitle('c1', {
    callService: async m => {
      if (m === 'GetConversation') return { state: { runState: 'RUN_STATE_RUNNING' }, annotations: { title: '旧标题' } };
      if (m === 'CreateConversation') createdTemp = true;
      return {};
    },
    readTranscript: () => sampleJsonl,
    sleep: async () => {}
  });
  assert.equal(busyRes.ok, false);
  assert.equal(busyRes.outcome, 'busy');
  assert.equal(createdTemp, false);

  // 2. Successful generation updates title and cleans up temp conversation
  let updatedTitle = '';
  let deletedId = '';
  const okRes = await regenerateConversationTitle('c2', {
    model: 'flash_lite',
    callService: async (m, body) => {
      if (m === 'GetConversation' && body.conversationId === 'c2') {
        return { state: { runState: 'RUN_STATE_IDLE' }, annotations: { title: 'Old English Title' } };
      }
      if (m === 'CreateConversation') return { conversation: { id: 'temp-1' } };
      if (m === 'GetConversation' && body.conversationId === 'temp-1') {
        return { state: { runState: 'RUN_STATE_IDLE' } };
      }
      if (m === 'UpdateConversation') { updatedTitle = body.annotations.title; return {}; }
      if (m === 'DeleteConversation') { deletedId = body.conversationId; return {}; }
      return {};
    },
    readTranscript: cid => cid === 'temp-1'
      ? JSON.stringify({ type: 'PLANNER_RESPONSE', content: '“Antigravity 侧栏着色与标题优化”' })
      : sampleJsonl,
    sleep: async () => {}
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.outcome, 'updated');
  assert.equal(updatedTitle, 'Antigravity 侧栏着色与标题优化');
  assert.equal(deletedId, 'temp-1');

  // 3. Interrupted temp conversation still deletes temp conversation cleanly
  let deletedOnInterrupt = '';
  const intRes = await regenerateConversationTitle('c3', {
    callService: async (m, body) => {
      if (m === 'GetConversation' && body.conversationId === 'c3') {
        return { state: { runState: 'RUN_STATE_IDLE' }, annotations: { title: 'Old' } };
      }
      if (m === 'CreateConversation') return { conversation: { id: 'temp-2' } };
      if (m === 'GetConversation' && body.conversationId === 'temp-2') {
        return { state: { runState: 'RUN_STATE_CANCELLING' } };
      }
      if (m === 'DeleteConversation') { deletedOnInterrupt = body.conversationId; return {}; }
      return {};
    },
    readTranscript: () => sampleJsonl,
    sleep: async () => {}
  });
  assert.equal(intRes.ok, false);
  assert.equal(intRes.outcome, 'interrupted');
  assert.equal(deletedOnInterrupt, 'temp-2');

  // 4. Changed source title during generation must NOT overwrite manual edit
  let overwrote = false;
  let getCount = 0;
  const changedRes = await regenerateConversationTitle('c4', {
    callService: async (m, body) => {
      if (m === 'GetConversation' && body.conversationId === 'c4') {
        getCount++;
        return { state: { runState: 'RUN_STATE_IDLE' }, annotations: { title: getCount === 1 ? '原标题' : '用户刚手动改的标题' } };
      }
      if (m === 'CreateConversation') return { conversation: { id: 'temp-3' } };
      if (m === 'GetConversation' && body.conversationId === 'temp-3') return { state: { runState: 'RUN_STATE_IDLE' } };
      if (m === 'UpdateConversation' && body.conversationId === 'c4') overwrote = true;
      return {};
    },
    readTranscript: cid => cid === 'temp-3'
      ? JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'AI 新标题' })
      : sampleJsonl,
    sleep: async () => {}
  });
  assert.equal(changedRes.ok, false);
  assert.equal(changedRes.outcome, 'changed');
  assert.equal(overwrote, false);
});

test('renderer bundle: generates valid JS syntax with all 7 Phase 1+2 modules', () => {
  const { hash, expr } = buildRendererBundle({
    apiOrigin: 'http://127.0.0.1:12345',
    apiToken: 'test-token',
    settings: DEFAULT_SETTINGS
  });
  assert.equal(hash.length, 16);
  assert.doesNotThrow(() => new Function(expr));
  assert.match(expr, /createQuickPolishModule/);
  assert.match(expr, /createSidebarColoringModule/);
  assert.match(expr, /createTitleRegeneratorModule/);
  assert.match(expr, /createMarketplaceTranslateModule/);
  assert.match(expr, /createSettingsPageModule/);
  assert.match(expr, /subscribeMutations/);
  assert.match(expr, /STATIC_MARKETPLACE_DICT/);
  assert.match(expr, /createNativeI18nOverlayModule/);
  assert.match(expr, /formatI18nTemplate/);
  assert.match(expr, /retrieveUserQuotaSummary/);
  assert.match(expr, /modelQuotaApi/);
  assert.match(expr, /Your plan's baseline quota will refresh on/);
  assert.match(expr, /queued-decorators/);
  assert.match(expr, /data-queued-action/);
  assert.doesNotMatch(expr, /粘贴（纯文本）/);
});

test('Powertools custom-i18n.json: loads cleanly via official Powertools loader with all fixes & thinking depths', async t => {
  const ptHostPath = join(homedir(), '.gemini', 'config', 'plugins', 'agy-powertools', 'lib', 'native-host.mjs');
  const ptDataDir = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
  if (!existsSync(ptHostPath) || !existsSync(join(ptDataDir, 'custom-i18n.json'))) {
    t.skip('本地未安装 agy-powertools，跳过集成测试');
    return;
  }

  const { loadCustomI18n } = await import(pathToFileURL(ptHostPath).href);
  const warnings = [];
  const pairs = loadCustomI18n(ptDataDir, 'zh-CN', { onWarn: msg => warnings.push(msg) });
  assert.equal(warnings.length, 0, `Unexpected warnings: ${warnings.join('; ')}`);

  const map = new Map(pairs);
  assert.equal(map.get('Mentions'), '提及');
  assert.equal(map.get('Browse'), '浏览');
  assert.equal(map.get('Browse rules'), '浏览规则');
  assert.equal(map.get('Turbo'), '完全访问');
  assert.equal(map.get('Low'), '低');
  assert.equal(map.get('Medium'), '中');
  assert.equal(map.get('High'), '高');
  assert.equal(map.get('Extra High'), '极高');
  assert.equal(map.get('Upgrade to AI Ultra'), '升级至 AI Ultra');
  assert.equal(map.get('Runs on this machine'), '在本机运行');
  assert.equal(map.get('Runs in a cloud environment'), '在云端环境中运行');
  assert.equal(map.get('SSH Host'), 'SSH 主机');
  assert.equal(map.get('Search Hosts...'), '搜索主机…');
  assert.equal(map.get('Search Hosts…'), '搜索主机…');
  assert.equal(map.get('No hosts in ~/.ssh/config yet'), '~/.ssh/config 中暂无主机');
  assert.equal(map.get('Select Project'), '选择项目');
  assert.equal(map.get('Worktrees are available for Git repositories'), '工作树仅适用于 Git 仓库');
  assert.equal(map.get('Select Environment (Ctrl+.)'), '选择环境 (Ctrl+.)');
  assert.equal(map.get('To continue using this model now, enable AI Credit overages.'), '如需立即继续使用此模型，请启用 AI 积分超额抵扣。');
  assert.equal(map.get('Started'), '已启动');
  assert.equal(map.get('Thinking…'), '思考中…');
  assert.equal(map.get('Thinking...'), '思考中…');
  assert.equal(map.get('Starting'), undefined);
});

test('Powertools companion-mods scanner recognizes agy-powertools-mods-agy-plus cleanly', async t => {
  const modPath = join(homedir(), '.gemini', 'config', 'plugins', 'agy-powertools', 'lib', 'companion-mods.mjs');
  if (!existsSync(modPath)) {
    t.skip('本地未安装 agy-powertools，跳过集成测试');
    return;
  }
  const { isValidCompanionModId, scanInstalledCompanionMods } = await import(pathToFileURL(modPath).href);
  assert.equal(isValidCompanionModId(PLUGIN_ID), true);
  if (typeof scanInstalledCompanionMods === 'function') {
    const scanned = scanInstalledCompanionMods({ pluginsDir: join(homedir(), '.gemini', 'config', 'plugins') });
    const list = scanned?.installed || [];
    const found = list.find(m => m.id === PLUGIN_ID);
    assert.ok(found, `${PLUGIN_ID} was not discovered by Powertools companion scanner`);
    assert.equal(scanned.skipped?.some(s => s.dir === PLUGIN_ID), false);
  }
});

test('quota snapshot reader parses Powertools read-only snapshot cleanly', () => {
  const snap = readLatestQuotaSnapshot();
  if (snap) {
    assert.ok(Array.isArray(snap.groups));
    assert.ok(snap.groups.length >= 1);
  }
});

test('marketplace translator: protects brands/code, batches translations, and persists disk cache', async () => {
  // Brand names, URLs, versions, code IDs must NOT be translated
  assert.equal(shouldTranslateMarketplaceText('Figma'), false);
  assert.equal(shouldTranslateMarketplaceText('Google Drive'), false);
  assert.equal(shouldTranslateMarketplaceText('v2.20.10'), false);
  assert.equal(shouldTranslateMarketplaceText('https://example.com/docs'), false);
  assert.equal(shouldTranslateMarketplaceText('antigravity-plugins-official/plugin/gdrive'), false);
  assert.equal(shouldTranslateMarketplaceText('已经是简体中文简介'), false);

  // Known shelves & natural English descriptions SHOULD be translated
  assert.equal(shouldTranslateMarketplaceText('Build with Google'), true);
  assert.equal(shouldTranslateMarketplaceText('Deploy and host your apps, sites, and their backends.'), true);
  assert.equal(shouldTranslateMarketplaceText('Search, upload, download, and share files.'), true);

  const tmpCache = join(tmpdir(), `agy-plus-mp-cache-${Date.now()}.json`);
  let fetchCalls = 0;
  const mockFetcher = async url => {
    fetchCalls++;
    const q = new URL(url).searchParams.get('q') || '';
    const translated = q
      .replace('Accept payments and grow your business.', '接受付款并拓展您的业务。')
      .replace('Automate workflows across 10,000+ apps.', '跨 10,000+ 应用自动化工作流。');
    return {
      ok: true,
      json: async () => [[[translated, q]]]
    };
  };

  try {
    const res1 = await translateMarketplaceBatch(
      ['Build with Google', 'Figma', 'Accept payments and grow your business.', 'Automate workflows across 10,000+ apps.'],
      { cachePath: tmpCache, fetcher: mockFetcher }
    );
    assert.equal(res1.ok, true);
    assert.equal(res1.translations['Build with Google'], 'Google 开发者生态');
    assert.equal(res1.translations['Figma'], undefined);
    assert.equal(res1.translations['Accept payments and grow your business.'], '接受付款并拓展您的业务。');
    assert.equal(res1.translations['Automate workflows across 10,000+ apps.'], '跨 10,000+ 应用自动化工作流。');
    assert.equal(fetchCalls, 1);

    // Second call must hit disk cache with ZERO extra network calls
    const res2 = await translateMarketplaceBatch(
      ['Accept payments and grow your business.'],
      { cachePath: tmpCache, fetcher: mockFetcher }
    );
    assert.equal(res2.translations['Accept payments and grow your business.'], '接受付款并拓展您的业务。');
    assert.equal(fetchCalls, 1);

    clearTranslationCache(tmpCache);
    assert.deepEqual(loadTranslationCache(tmpCache), {});
  } finally {
    try { rmSync(tmpCache, { force: true }); } catch {}
  }
});

test('i18n-overlay helpers: positional normalization, placeholder protection, verification, and template formatting', () => {
  // 1. Out-of-order named placeholders match native k7e mapping
  const entry = {
    message: 'Open image $IMAGE_INDEX$ of $TOTAL_IMAGES$, $EXTRA_COUNT$ more',
    placeholders: {
      EXTRA_COUNT: { content: '$1' },
      IMAGE_INDEX: { content: '$2' },
      TOTAL_IMAGES: { content: '$3' }
    }
  };
  assert.equal(normalizeEnEntryToPositional(entry), 'Open image $2 of $3, $1 more');

  // 2. Template formatting (normal, out-of-order, $$ escape, escapeLt)
  assert.equal(
    formatI18nTemplate('打开第 $2 / $3 张图片，另有 $1 张', ['3', '1', '5']),
    '打开第 1 / 5 张图片，另有 3 张'
  );
  assert.equal(formatI18nTemplate('Price $$5 for $1', ['Pro']), 'Price $5 for Pro');
  assert.equal(formatI18nTemplate('<b>$1</b>', ['x'], { escapeLt: true }), '&lt;b>x&lt;/b>');

  // 3. Skip rules protect badges/brands/pure symbols/shortcuts
  assert.equal(shouldSkipI18nOverlayEntry('New'), true);
  assert.equal(shouldSkipI18nOverlayEntry('Figma'), true);
  assert.equal(shouldSkipI18nOverlayEntry('$1h $2m'), true);
  assert.equal(shouldSkipI18nOverlayEntry('Ctrl+Shift+V'), true);
  assert.equal(shouldSkipI18nOverlayEntry('https://example.com'), true);
  assert.equal(shouldSkipI18nOverlayEntry('Select Environment ($1)'), false);
  assert.equal(shouldSkipI18nOverlayEntry("Your plan's baseline quota will refresh on $1."), false);

  // 4. Placeholder protection & strict verification reject corrupted outputs
  const p = protectPlaceholders('Show $1 of $2 ($$cost)');
  assert.equal(restoreAndVerifyPlaceholders('显示 xph1x / xph2x（x dollar xcost）', p.tokens, p.counts), '显示 $1 / $2（$cost）');
  assert.equal(restoreAndVerifyPlaceholders('显示 XPH1X 全部内容', p.tokens, p.counts), null);

  // 5. Inline substitution localization & $1s unit protection
  assert.equal(localizeInlineSubstitution('1 subagent'), '1 个子智能体');
  assert.equal(localizeInlineSubstitution('custom text'), 'custom text');
  assert.equal(formatI18nTemplate('等待 $1', ['1 subagent']), '等待 1 个子智能体');
  assert.equal(formatI18nTemplate('等待 $1', ['2 subagents, 1 background task']), '等待 2 个子智能体、1 个后台任务');
  const pSec = protectPlaceholders('Using browser ($1s)');
  assert.ok(pSec.tokens.includes('XPH1SECX'));
  assert.equal(restoreAndVerifyPlaceholders('使用浏览器 (XPH1SECX)', pSec.tokens, pSec.counts), '使用浏览器 ($1 秒)');

  // 6. ICU plural/select parse, branch protection, and safe rebuild
  const icuSrc = '{COUNT, plural, =1 {Show {batchCount} more (# left)} other {Show {batchCount} more (# left)}}';
  assert.equal(isIcuMessage(icuSrc), true);
  assert.equal(isCorruptedIcuMessage('{COUNT，复数，=1 {(# 子智能体)} other {(# 子智能体)}}'), true);
  const parsedIcu = parseIcuMessage(icuSrc);
  assert.ok(parsedIcu);
  assert.equal(parsedIcu.variable, 'COUNT');
  assert.equal(parsedIcu.kind, 'plural');
  assert.equal(parsedIcu.branches.length, 2);
  const bProt = protectIcuBranch(parsedIcu.branches[0].body);
  const bRestored = restoreIcuBranch('显示更多 xvar0x 个（剩余 xhashx 个）', bProt.tokens, bProt.counts, bProt.varList);
  assert.equal(bRestored, '显示更多 {batchCount} 个（剩余 # 个）');
  const rebuilt = rebuildIcuMessage(parsedIcu, [bRestored, bRestored]);
  assert.equal(rebuilt, '{COUNT, plural, =1 {显示更多 {batchCount} 个（剩余 # 个）} other {显示更多 {batchCount} 个（剩余 # 个）}}');
  assert.equal(isCorruptedIcuMessage(rebuilt), false);
});

test('i18n-overlay.json: exists, valid JSON, schema v3, zero Powertools clobbering, red flags, malformed placeholders or ICU', () => {
  const overlayPath = join(homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID, 'i18n-overlay.json');
  if (!existsSync(overlayPath)) return;
  const data = JSON.parse(readFileSync(overlayPath, 'utf8'));
  assert.equal(data.schemaVersion, 3);
  assert.ok(data.entries && typeof data.entries === 'object');
  const keys = Object.keys(data.entries);
  assert.ok(keys.length > 1000, `Expected >1000 overlay entries, got ${keys.length}`);
  assert.ok(data.entries['3668103636355890277']?.includes('$1'), 'Missing quota refresh dynamic template');
  assert.ok(data.entries['1578039729099391800']?.includes('$1'), 'Missing Select Environment dynamic template');
  assert.equal(data.entries['184321626656491481'], '已思考 $1 秒');
  assert.equal(data.entries['5961430860466365337'], '思考中 ($1 秒)');
  assert.equal(data.entries['2427213183171853286'], undefined, 'Worked for $1 should yield to Powertools');
  assert.equal(data.entries['8971539151558686018'], undefined, 'Worked for $1 should yield to Powertools');
  assert.equal(data.entries['2438941963566848969'], undefined, 'Home greeting should yield to Powertools');
  assert.equal(data.entries['7034146694548074304'], 'Gemini API 密钥');
  assert.equal(data.entries['7586191331379804952'], '导出产物');
  assert.equal(data.entries['2350538790840387996'], '模型选择');
  assert.equal(data.entries['8510920390062116456'], '查找');
  assert.equal(data.entries['8020515995033745951'], '等待 $1');
  const brokenIcu = Object.entries(data.entries).filter(([, v]) => /\{[A-Za-z0-9_]+[，,]\s*(?:复数|选择)/.test(v));
  assert.equal(brokenIcu.length, 0, `Found corrupted ICU entries: ${brokenIcu.slice(0, 3).map(([k, v]) => `${k}=${v}`).join('; ')}`);
  const serialized = JSON.stringify(data.entries);
  for (const bad of ['双子座', '反重力', '克劳德', '导出神器', '接车', '代理商', '思考努力', '附带问题', '正在思考', 'XPH1X', 'XPH1SECX', 'XDOLLARX', 'XHASHX']) {
    assert.ok(!serialized.includes(bad), `Found disallowed term/marker in overlay: ${bad}`);
  }
});

test('release bundle: bundled data/i18n-overlay.json, data/custom-i18n.preset.json & install.mjs --dry-run', () => {
  const bundledOverlayPath = join(REPO_ROOT, 'data', 'i18n-overlay.json');
  assert.equal(existsSync(bundledOverlayPath), true, 'Missing bundled data/i18n-overlay.json');
  const overlay = JSON.parse(readFileSync(bundledOverlayPath, 'utf8'));
  assert.equal(overlay.schemaVersion, 3);
  assert.ok(Object.keys(overlay.entries || {}).length > 1000);
  assert.equal(overlay.entries['184321626656491481'], '已思考 $1 秒');
  assert.equal(overlay.entries['5961430860466365337'], '思考中 ($1 秒)');
  assert.equal(overlay.entries['7034146694548074304'], 'Gemini API 密钥');
  assert.equal(overlay.entries['7586191331379804952'], '导出产物');
  assert.equal(overlay.entries['2350538790840387996'], '模型选择');
  assert.equal(overlay.entries['8510920390062116456'], '查找');
  assert.equal(overlay.entries['8020515995033745951'], '等待 $1');
  const brokenIcu = Object.entries(overlay.entries).filter(([, v]) => /\{[A-Za-z0-9_]+[，,]\s*(?:复数|选择)/.test(v));
  assert.equal(brokenIcu.length, 0);
  const serialized = JSON.stringify(overlay.entries);
  for (const bad of ['双子座', '反重力', '克劳德', '导出神器', '接车', '代理商', '思考努力', '附带问题', '正在思考', 'XPH1X', 'XPH1SECX', 'XDOLLARX', 'XHASHX']) {
    assert.ok(!serialized.includes(bad), `Found disallowed term/marker in bundled overlay: ${bad}`);
  }

  const presetPath = join(REPO_ROOT, 'data', 'custom-i18n.preset.json');
  assert.equal(existsSync(presetPath), true, 'Missing bundled data/custom-i18n.preset.json');
  const preset = JSON.parse(readFileSync(presetPath, 'utf8'));
  assert.equal(preset['zh-CN']?.Started, '已启动');
  assert.equal(preset['zh-CN']?.['Thinking…'], '思考中…');
  assert.equal(preset['zh-CN']?.Mentions, '提及');

  const dryRun = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'install.mjs'), '--dry-run'], {
    encoding: 'utf8'
  });
  assert.equal(dryRun.status, 0, `install.mjs --dry-run failed: ${dryRun.stderr}`);
  assert.match(dryRun.stdout, /预览完成/);
});
