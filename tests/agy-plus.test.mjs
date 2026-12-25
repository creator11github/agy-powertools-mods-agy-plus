import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
import { hasRichMarkdownStructure, htmlToMarkdown } from '../lib/html-to-markdown.mjs';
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

test('renderer bundle: generates valid JS syntax with all 9 active modules and no deprecated i18n overlay', () => {
  const { hash, expr } = buildRendererBundle({
    apiOrigin: 'http://127.0.0.1:12345',
    apiToken: 'test-token',
    settings: DEFAULT_SETTINGS
  });
  assert.equal(hash.length, 16);
  assert.doesNotThrow(() => new Function(expr));
  assert.match(expr, /createTypographyModule/);
  assert.match(expr, /createSettingsPageModule/);
  assert.match(expr, /createPasteModeModule/);
  assert.match(expr, /createContextMenuModule/);
  assert.match(expr, /createSidebarQuotaModule/);
  assert.match(expr, /createQuickPolishModule/);
  assert.match(expr, /createSidebarColoringModule/);
  assert.match(expr, /createTitleRegeneratorModule/);
  assert.match(expr, /createMarketplaceTranslateModule/);
  assert.match(expr, /subscribeMutations/);
  assert.match(expr, /STATIC_MARKETPLACE_DICT/);
  assert.match(expr, /retrieveUserQuotaSummary/);
  assert.match(expr, /modelQuotaApi/);
  assert.match(expr, /极速/);
  assert.match(expr, /queued-decorators/);
  assert.match(expr, /data-queued-action/);
  assert.doesNotMatch(expr, /createNativeI18nOverlayModule/);
  assert.doesNotMatch(expr, /formatI18nTemplate/);
  assert.doesNotMatch(expr, /Your plan's baseline quota will refresh on/);
  assert.doesNotMatch(expr, /粘贴（纯文本）/);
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

test('release bundle: deprecated overlay/preset artifacts removed & install.mjs --dry-run succeeds', () => {
  assert.equal(existsSync(join(REPO_ROOT, 'data', 'i18n-overlay.json')), false);
  assert.equal(existsSync(join(REPO_ROOT, 'data', 'custom-i18n.preset.json')), false);
  assert.equal(existsSync(join(REPO_ROOT, 'lib', 'modules', 'native-i18n-overlay.js')), false);
  assert.equal(existsSync(join(REPO_ROOT, 'lib', 'i18n-overlay.mjs')), false);

  const dryRun = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'install.mjs'), '--dry-run'], {
    encoding: 'utf8'
  });
  assert.equal(dryRun.status, 0, `install.mjs --dry-run failed: ${dryRun.stderr}`);
  assert.match(dryRun.stdout, /预览完成/);
});
