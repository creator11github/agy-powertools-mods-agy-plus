import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { htmlToMarkdown } from '../lib/html-to-markdown.mjs';
import {
  isSuspiciousTranslation,
  loadTranslationCache,
  parseAiTranslationJson,
  translateMarketplaceBatch
} from '../lib/marketplace-translator.mjs';
import { positionFixedOverlay } from '../lib/modules/dom-utils.js';
import { createContextMenuModule } from '../lib/modules/context-menu.js';
import { createMarketplaceTranslateModule } from '../lib/modules/marketplace-translate.js';
import { createPasteModeModule } from '../lib/modules/paste-mode.js';
import { createQuickPolishModule } from '../lib/modules/quick-polish.js';
import { createSettingsPageModule } from '../lib/modules/settings-page.js';
import { createSettingsUiKit } from '../lib/modules/settings-ui-kit.js';
import { createSidebarColoringModule } from '../lib/modules/sidebar-coloring.js';
import { createSidebarQuotaModule } from '../lib/modules/sidebar-quota.js';
import { createTitleRegeneratorModule } from '../lib/modules/title-regenerator.js';
import { shouldTranslateMarketplaceText, STATIC_MARKETPLACE_DICT } from '../lib/marketplace-shared.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs';
import {
  extractCompactTranscriptContext,
  loadPowertoolsProxyFetcher,
  regenerateConversationTitle,
  resolvePowertoolsTitleProvider,
  sanitizeGeneratedTitle
} from '../lib/title-generator.mjs';

test('title-generator: rejects overwrite when empty originalTitle is manually renamed during generation', async () => {
  const sampleJsonl = [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\n测试空原标题保护\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: '已完成处理。' })
  ].join('\n');

  let getCount = 0;
  let overwrote = false;
  let calledTemp = false;
  const res = await regenerateConversationTitle('c-empty', {
    callService: async (m, body) => {
      if (m === 'CreateConversation' || m === 'DeleteConversation') calledTemp = true;
      if (m === 'GetConversation' && body.conversationId === 'c-empty') {
        getCount += 1;
        return {
          state: { runState: 'RUN_STATE_IDLE' },
          annotations: { title: getCount === 1 ? '' : '用户刚起的新标题' }
        };
      }
      if (m === 'UpdateConversation') overwrote = true;
      return {};
    },
    readTranscript: () => sampleJsonl,
    resolveProvider: async () => ({
      ok: true,
      providerId: 'prov_test',
      providerName: 'Test Provider',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: '',
      model: 'gemini-4-hydrogen'
    }),
    completeFn: async () => 'AI 自动标题'
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'changed');
  assert.equal(overwrote, false);
  assert.equal(calledTemp, false);
});

test('marketplace-translator: trims in-memory cache to MAX_CACHE_ENTRIES', async () => {
  const mem = {};
  for (let i = 0; i < 4005; i++) mem[`Existing sentence number ${i}.`] = `已有句子 ${i}。`;
  const res = await translateMarketplaceBatch(
    ['Freshly added brand new marketplace description.'],
    {
      memoryCache: mem,
      fetcher: async () => ({
        ok: true,
        json: async () => [[['全新添加的插件市场简介。', 'Freshly added brand new marketplace description.']]]
      })
    }
  );
  assert.equal(res.translations['Freshly added brand new marketplace description.'], '全新添加的插件市场简介。');
  assert.ok(Object.keys(mem).length <= 4000, `Expected memory cache <= 4000, got ${Object.keys(mem).length}`);
});

test('dom-utils positionFixedOverlay clamps point & rect anchors cleanly inside viewport', () => {
  const origWin = globalThis.window;
  globalThis.window = { innerWidth: 800, innerHeight: 600 };
  try {
    const el = {
      style: {},
      getBoundingClientRect: () => ({ width: 200, height: 150 })
    };
    const p = positionFixedOverlay(el, { x: 790, y: 580 }, { pad: 8 });
    assert.deepEqual(p, { left: 592, top: 442 });
    assert.equal(el.style.left, '592px');
    assert.equal(el.style.top, '442px');

    const r = positionFixedOverlay(el, { left: 700, right: 780, top: 500, bottom: 530 }, { pad: 10, alignRight: true, gap: 6 });
    assert.equal(r.left, 580);
    assert.equal(r.top, 344);
  } finally {
    globalThis.window = origWin;
  }
});

test('title-generator: sanitizeGeneratedTitle preserves numeric titles, multi-segment wrappers, and strips wrapped prefixes', () => {
  assert.equal(sanitizeGeneratedTitle('2026 年度开发计划'), '2026 年度开发计划');
  assert.equal(sanitizeGeneratedTitle('2.0 界面与交互优化'), '2.0 界面与交互优化');
  assert.equal(sanitizeGeneratedTitle('3D 场景渲染修复'), '3D 场景渲染修复');
  assert.equal(sanitizeGeneratedTitle('**侧栏配色与额度环优化**'), '侧栏配色与额度环优化');
  assert.equal(sanitizeGeneratedTitle('**标题：项目清理计划**'), '项目清理计划');
  assert.equal(sanitizeGeneratedTitle('「标题：测试标题清洗」'), '测试标题清洗');
  assert.equal(sanitizeGeneratedTitle('**React** 与 **Vue**'), '**React** 与 **Vue**');
  assert.equal(sanitizeGeneratedTitle('「Agy++」与「Powertools」'), '「Agy++」与「Powertools」');
  assert.equal(sanitizeGeneratedTitle('"foo" 和 "bar"'), '"foo" 和 "bar"');
  assert.equal(sanitizeGeneratedTitle('1. 侧栏配色优化'), '侧栏配色优化');
  assert.equal(sanitizeGeneratedTitle('- **插件市场翻译修复**'), '插件市场翻译修复');
  assert.equal(sanitizeGeneratedTitle('### 标题生成模块清理'), '标题生成模块清理');
});

test('title-generator: resolvePowertoolsTitleProvider skips invalid endpoints and blank-model providers on auto fallback', async () => {
  const dir = join(tmpdir(), `agy-plus-pt-fallback-${Date.now()}`);
  const pluginLib = join(dir, 'plugin', 'lib');
  const ptData = join(dir, 'data');
  mkdirSync(pluginLib, { recursive: true });
  mkdirSync(ptData, { recursive: true });
  try {
    writeFileSync(join(pluginLib, 'ai-provider.mjs'), `
export function validateAiEndpoint({ baseUrl, apiKey }) {
  return { ok: Boolean(baseUrl && apiKey) };
}
export async function completeText() { return { text: 'ok' }; }
`, 'utf8');
    writeFileSync(join(pluginLib, 'ai-providers-store.mjs'), `
export function createAiProvidersStore() {
  return {
    list: () => [
      { id: 'p_bad_ep', name: 'BadEndpoint', protocol: 'openai', baseUrl: '', apiKey: '', models: ['gpt-4o-mini'] },
      { id: 'p_blank_models', name: 'BlankModels', protocol: 'openai', baseUrl: 'https://a.example', apiKey: 'sk-123456', models: ['   ', ''] },
      { id: 'p_good', name: 'GoodProvider', protocol: 'openai', baseUrl: 'https://b.example', apiKey: 'sk-abcdef', models: ['  ', 'gpt-4o-mini'] }
    ]
  };
}
`, 'utf8');

    const resolved = await resolvePowertoolsTitleProvider('', {
      ptPluginDir: join(dir, 'plugin'),
      ptDataDir: ptData
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.providerId, 'p_good');
    assert.equal(resolved.model, 'gpt-4o-mini');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('title-generator: rejects path traversal conversationId & clamps small maxChars safely', async () => {
  for (const badId of ['../secret', 'a/b', 'a\\b', '..', '.']) {
    const res = await regenerateConversationTitle(badId, {
      callService: async () => { throw new Error('should not be called'); }
    });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'invalid-conversation-id');
  }

  const jsonl = JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>这是一段超过十个字的测试内容</USER_REQUEST>' });
  const tiny = extractCompactTranscriptContext(jsonl, 10);
  assert.ok(tiny.length <= 10, `Expected <= 10 chars, got ${tiny.length}`);
});

test('htmlToMarkdown: avoids double-decoding entities, preserves literal <, and blocks obfuscated unsafe URLs', () => {
  assert.equal(htmlToMarkdown('<p>Use &amp;lt;div&amp;gt; and &amp;#65;</p>'), 'Use &lt;div&gt; and &#65;');
  assert.equal(htmlToMarkdown('<p>if (x < 10 && y > 0)</p>'), 'if (x < 10 && y > 0)');
  assert.equal(htmlToMarkdown('<pre><code class="language-js">if (a < b) return;</code></pre>'), '```js\nif (a < b) return;\n```');
  assert.equal(htmlToMarkdown('<a href="JAVASCRIPT:alert(1)">点击</a>'), '点击');
  assert.equal(htmlToMarkdown('<a href="java&#x09;script:alert(1)">点击</a>'), '点击');
  assert.equal(htmlToMarkdown('<a href="vbscript:msgbox(1)">点击</a>'), '点击');
  assert.equal(htmlToMarkdown('<a href="javascript:alert(1)"></a>'), '');
  assert.equal(htmlToMarkdown('<img alt="图标" src="DATA:image/png;base64,AAA" />'), '图标');
  assert.equal(htmlToMarkdown('<img alt="图标" src="da&#x0a;ta:image/png;base64,AAA" />'), '图标');
});

test('quick-polish: upgrades same-frame menu-only rAF to full pass and cancels pending rAF on disable', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const rafQueue = new Map();
  let nextRafId = 1;
  let mutationCb = null;
  let settings = normalizeSettings(DEFAULT_SETTINGS);
  let userStepQueries = 0;
  let dangerAttrSetCount = 0;

  const fakeDangerBtn = {
    textContent: '极速',
    attrs: new Map(),
    closest: () => null,
    setAttribute(k, v) { this.attrs.set(k, v); if (k === 'data-ptmod-danger-full-access') dangerAttrSetCount += 1; },
    removeAttribute(k) { this.attrs.delete(k); },
    hasAttribute(k) { return this.attrs.has(k); }
  };
  const fakeComposer = {
    querySelectorAll: sel => (sel === 'button' ? [fakeDangerBtn] : [])
  };

  globalThis.requestAnimationFrame = cb => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = id => {
    rafQueue.delete(id);
  };
  globalThis.document = {
    addEventListener() {},
    getElementById: () => null,
    querySelectorAll: sel => {
      if (sel === '[data-testid="user-input-step"]') {
        userStepQueries += 1;
        return [];
      }
      if (sel === '.surface-composer-card, [data-testid="agent-input-box"]') return [fakeComposer];
      return [];
    }
  };
  globalThis.window = { addEventListener() {} };

  try {
    const mod = createQuickPolishModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag() {},
      getSettings: () => settings,
      subscribeMutations: cb => {
        mutationCb = cb;
        return () => { mutationCb = null; };
      }
    });
    mod.mount();
    const initialQueries = userStepQueries;

    // 1. Composer attribute mutation schedules menu-only rAF, then same-frame full-pass node arrives
    mutationCb([{
      type: 'attributes',
      target: { nodeType: 1, closest: sel => sel.includes('surface-composer-card') }
    }]);
    assert.equal(rafQueue.size, 1);
    mutationCb([{
      type: 'childList',
      target: { nodeType: 1, closest: () => null },
      addedNodes: [{ nodeType: 1, closest: () => null }]
    }]);
    assert.equal(rafQueue.size, 1);

    // Flush the single rAF: must execute full pass (querying user-input-step)
    const [id1, cb1] = [...rafQueue.entries()][0];
    rafQueue.delete(id1);
    cb1();
    assert.equal(userStepQueries, initialQueries + 1);

    // 2. Queue menu-only rAF, then disable uiPolishEnabled before frame fires -> must cancel rAF cleanly
    dangerAttrSetCount = 0;
    mutationCb([{
      type: 'attributes',
      target: { nodeType: 1, closest: sel => sel.includes('surface-composer-card') }
    }]);
    assert.equal(rafQueue.size, 1);

    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { uiPolishEnabled: false } });
    mod.onSettingsChange(settings);
    assert.equal(rafQueue.size, 0);
    assert.equal(dangerAttrSetCount, 0);

    mod.dispose();
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

test('sidebar-coloring: disabling projectColoringEnabled stops mutation scheduling and cleans injected DOM', () => {
  const origDoc = globalThis.document;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const rafQueue = new Map();
  let nextRafId = 1;
  let mutationCb = null;
  let removedColorBar = false;
  let settings = normalizeSettings(DEFAULT_SETTINGS);

  globalThis.requestAnimationFrame = cb => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = id => { rafQueue.delete(id); };
  const fakeSidebar = {
    isConnected: true,
    children: [],
    contains: () => true,
    querySelectorAll: () => []
  };
  globalThis.document = {
    addEventListener() {},
    getElementById: () => null,
    querySelector: sel => (sel === '[data-testid="conversation-list-sidebar"]' ? fakeSidebar : null),
    querySelectorAll: sel => {
      if (sel.includes('data-ptmod-panel="color-bar"')) {
        return [{ remove() { removedColorBar = true; } }];
      }
      return [];
    }
  };

  let lastCss = '';
  try {
    const mod = createSidebarColoringModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag(_id, css) { if (css) lastCss = css; },
      getSettings: () => settings,
      getConversationMap: () => ({}),
      subscribeMutations: cb => {
        mutationCb = cb;
        return () => { mutationCb = null; };
      }
    });
    mod.mount();
    assert.ok(lastCss.includes('--ptmod-row-bg: var(--ptmod-project-bg) !important;'));
    assert.ok(lastCss.includes('--row-bg: var(--ptmod-row-bg) !important;'));
    assert.ok(lastCss.includes('background: linear-gradient(var(--ptmod-row-bg), var(--ptmod-row-bg)) !important;'));
    assert.ok(lastCss.includes('[data-ptmod-group-pos="mid"] .agy-sidebar-row[data-testid="conversation-row-sidebar"]:hover'));
    assert.ok(lastCss.includes('[data-ptmod-group-pos="bottom"] .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-selected="true"]'));
    assert.ok(lastCss.includes('[data-ptmod-conv-colored="1"]'));
    assert.ok(lastCss.includes('border-radius: 0 7px 7px 0 !important;'));

    // Disable projectColoringEnabled while master enabled stays true
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { projectColoringEnabled: false } });
    mod.onSettingsChange(settings);
    assert.equal(removedColorBar, true);

    // Sidebar mutation must NOT schedule any rAF while projectColoringEnabled is false
    mutationCb([{ type: 'childList', target: fakeSidebar, addedNodes: [] }]);
    assert.equal(rafQueue.size, 0);

    mod.dispose();
  } finally {
    globalThis.document = origDoc;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

test('title-regenerator: captures cid on right-click pointerdown and injects synchronously in mutation microtask', () => {
  const origDoc = globalThis.document;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const rafQueue = new Map();
  const listeners = new Map();
  let nextRafId = 1;
  let mutationCb = null;
  let styleInjected = false;
  let removedStyle = false;
  let settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { titleRegeneratorEnabled: false } });

  function makeEl(tag, attrs = {}) {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      children: [],
      textContent: '',
      className: '',
      getAttribute: k => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      appendChild: child => { el.children.push(child); return child; },
      addEventListener() {},
      matches: () => false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => []
    };
    return el;
  }

  globalThis.requestAnimationFrame = cb => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = id => { rafQueue.delete(id); };
  globalThis.document = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    getElementById: id => (id === 'ptmod-agy-plus-title-regen-style' ? { remove() { removedStyle = true; styleInjected = false; } } : null),
    querySelectorAll: () => []
  };

  let mod = null;
  try {
    mod = createTitleRegeneratorModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag() { styleInjected = true; },
      getSettings: () => settings,
      subscribeMutations: cb => {
        mutationCb = cb;
        return () => { mutationCb = null; };
      }
    });
    // Mounting while disabled must not inject STYLE_ID
    mod.mount();
    assert.equal(styleInjected, false);

    // Enabling injects STYLE_ID
    settings = normalizeSettings(DEFAULT_SETTINGS);
    mod.onSettingsChange(settings);
    assert.equal(styleInjected, true);

    // Simulate right-click pointerdown (button: 2) on a sidebar conversation row BEFORE contextmenu
    const convRow = {
      getAttribute: k => (k === 'data-cascade-id' ? 'conv-123' : null),
      closest: sel => (sel.includes('conversation-row-sidebar') ? convRow : null)
    };
    listeners.get('pointerdown')({ button: 2, target: convRow });

    // Unrelated DOM addition inside the 1200ms window must NOT schedule rAF or inject
    mutationCb([{
      type: 'childList',
      target: { nodeType: 1, closest: () => null },
      addedNodes: [{ nodeType: 1, matches: () => false, closest: () => null, querySelectorAll: () => [] }]
    }]);
    assert.equal(rafQueue.size, 0);

    // Self-injected extension node inside a menu must NOT trigger injection
    mutationCb([{
      type: 'childList',
      target: { nodeType: 1, closest: sel => sel.includes('[role="menu"]') },
      addedNodes: [{
        nodeType: 1,
        matches: sel => sel.includes('data-agy-ext-root'),
        closest: () => null,
        querySelectorAll: () => []
      }]
    }]);
    assert.equal(rafQueue.size, 0);

    // Detached child added under our own panel inside a menu must NOT trigger injection
    mutationCb([{
      type: 'childList',
      target: { nodeType: 1, closest: sel => sel.includes('data-agy-ext-root') || sel.includes('[role="menu"]') },
      addedNodes: [{
        nodeType: 1,
        matches: () => false,
        closest: () => null,
        querySelectorAll: () => []
      }]
    }]);
    assert.equal(rafQueue.size, 0);

    // Adding a conversation [role="menu"] with Rename item injects SYNCHRONOUSLY (no rAF needed)
    const inserted = [];
    const renameItem = {
      getAttribute: k => (k === 'role' ? 'menuitem' : k === 'data-testid' ? 'conversation-rename-menu-item' : null),
      textContent: '重命名',
      insertAdjacentElement(pos, el) {
        if (pos === 'afterend') inserted.push(el);
      }
    };
    const menuEl = {
      nodeType: 1,
      children: [renameItem],
      matches: sel => sel.includes('[role="menu"]'),
      closest: () => null,
      querySelector: sel => {
        if (sel.includes('title-regen-item')) return inserted[0] || null;
        if (sel.includes('conversation-rename-menu-item')) return renameItem;
        return null;
      },
      querySelectorAll: () => []
    };

    mutationCb([{
      type: 'childList',
      target: { nodeType: 1, closest: () => null },
      addedNodes: [menuEl]
    }]);
    assert.equal(rafQueue.size, 0);
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].getAttribute('data-ptmod-panel'), 'title-regen-item');

    // Repeating mutation on the same menu is idempotent (no duplicate item)
    mutationCb([{
      type: 'childList',
      target: { nodeType: 1, closest: () => null },
      addedNodes: [menuEl]
    }]);
    assert.equal(inserted.length, 1);

    // Disabling removes style tag
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { titleRegeneratorEnabled: false } });
    mod.onSettingsChange(settings);
    assert.equal(removedStyle, true);
  } finally {
    mod?.dispose();
    globalThis.document = origDoc;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

test('marketplace-translate: clearMemoryCache invalidates in-flight batch and disable removes STYLE_ID', async () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;
  const origNodeFilter = globalThis.NodeFilter;
  const origMO = globalThis.MutationObserver;

  const styleTags = new Map();
  let settings = normalizeSettings(DEFAULT_SETTINGS);
  const textNodeA = {
    isConnected: true,
    nodeValue: 'Install powerful extensions for your workspace',
    parentElement: { closest: () => null }
  };
  const textNodeB = {
    isConnected: true,
    nodeValue: 'Automatically sync custom commands across workspaces',
    parentElement: { closest: () => null }
  };
  const allTextNodes = [textNodeA, textNodeB];

  function makeFakeEl(tag) {
    const attrs = new Map();
    const children = [];
    return {
      tagName: tag.toUpperCase(),
      style: {},
      dataset: {},
      className: '',
      textContent: '',
      isConnected: false,
      parentElement: null,
      children,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(c) { c.parentElement = this; c.isConnected = true; children.push(c); return c; },
      addEventListener() {},
      querySelector(sel) {
        if (sel === '.ptmod-agy-plus-mp-pill-label') return children[1] || null;
        return null;
      },
      remove() { this.isConnected = false; this.parentElement = null; }
    };
  }

  const fakeMain = { querySelectorAll: () => [] };
  const fakeBody = makeFakeEl('body');
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.location = { pathname: '/customizations/plugins', search: '' };
  globalThis.document = {
    documentElement: {},
    body: fakeBody,
    createElement: tag => makeFakeEl(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector: sel => (sel === 'main' ? fakeMain : null),
    querySelectorAll: () => [],
    createTreeWalker() {
      let idx = 0;
      return { nextNode: () => (idx < allTextNodes.length ? allTextNodes[idx++] : null) };
    }
  };

  const calls = [];
  let resolveCall1;
  let resolveCall2;
  const mod = createMarketplaceTranslateModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    STATIC_MARKETPLACE_DICT: Object.freeze({}),
    shouldTranslateMarketplaceText,
    ensureStyleTag(id) {
      styleTags.set(id, { remove() { styleTags.delete(id); } });
    },
    getSettings: () => settings,
    translateMarketplaceBatch(batch) {
      calls.push([...batch]);
      if (calls.length === 1) {
        return new Promise(r => { resolveCall1 = r; });
      }
      return new Promise(r => { resolveCall2 = r; });
    }
  });

  try {
    mod.mount();
    // Wait for scanTimer (90ms) + batchTimer (180ms) to trigger batch #1
    await new Promise(r => setTimeout(r, 340));
    assert.equal(calls.length, 1);
    assert.ok(styleTags.has('ptmod-agy-plus-marketplace-i18n-style'));

    // Clear memory cache while batch #1 is still in flight
    mod.clearMemoryCache();

    // Batch #1 now resolves with a stale translation for A and missing (failed) B
    resolveCall1({
      translations: {
        'Install powerful extensions for your workspace': '旧的过期翻译'
      }
    });
    await new Promise(r => setTimeout(r, 20));
    // Stale result must NOT have been applied to DOM or cached
    assert.equal(textNodeA.nodeValue, 'Install powerful extensions for your workspace');

    // Wait for re-scan + batch #2 (both A and B must be re-requested because failedTexts wasn't polluted)
    await new Promise(r => setTimeout(r, 340));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].sort(), [
      'Automatically sync custom commands across workspaces',
      'Install powerful extensions for your workspace'
    ]);

    resolveCall2({
      translations: {
        'Install powerful extensions for your workspace': '为工作区安装强大的扩展',
        'Automatically sync custom commands across workspaces': '跨工作区自动同步自定义命令'
      }
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(textNodeA.nodeValue, '为工作区安装强大的扩展');
    assert.equal(textNodeB.nodeValue, '跨工作区自动同步自定义命令');

    // Disabling via onSettingsChange must restore nodes AND remove STYLE_ID
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { marketplaceTranslateEnabled: false } });
    mod.onSettingsChange(settings);
    assert.equal(textNodeA.nodeValue, 'Install powerful extensions for your workspace');
    assert.equal(textNodeB.nodeValue, 'Automatically sync custom commands across workspaces');
    assert.equal(styleTags.has('ptmod-agy-plus-marketplace-i18n-style'), false);

    // Re-enabling re-applies cached translations AND keeps nodes tracked so a second disable restores them too
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { marketplaceTranslateEnabled: true } });
    mod.onSettingsChange(settings);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(textNodeA.nodeValue, '为工作区安装强大的扩展');
    assert.equal(textNodeB.nodeValue, '跨工作区自动同步自定义命令');
    assert.equal(calls.length, 2); // served from warm memCache

    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { marketplaceTranslateEnabled: false } });
    mod.onSettingsChange(settings);
    assert.equal(textNodeA.nodeValue, 'Install powerful extensions for your workspace');
    assert.equal(textNodeB.nodeValue, 'Automatically sync custom commands across workspaces');

  } finally {
    mod?.dispose();
    globalThis.document = origDoc;
    globalThis.location = origLoc;
    globalThis.NodeFilter = origNodeFilter;
    globalThis.MutationObserver = origMO;
  }
});

test('marketplace-translate: post-translation clearMemoryCache re-fetches and stale rejection preserves concurrent batch state', async () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;
  const origNodeFilter = globalThis.NodeFilter;
  const origMO = globalThis.MutationObserver;

  const styleTags = new Map();
  let settings = normalizeSettings(DEFAULT_SETTINGS);
  const textNodeA = {
    isConnected: true,
    nodeValue: 'Install powerful extensions for your workspace',
    parentElement: { closest: () => null }
  };

  let createdPill = null;
  function makeFakeEl(tag) {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      dataset: {},
      className: '',
      textContent: '',
      isConnected: false,
      parentElement: null,
      children,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(c) { c.parentElement = this; c.isConnected = true; children.push(c); return c; },
      addEventListener() {},
      querySelector(sel) {
        if (sel === '.ptmod-agy-plus-mp-pill-label') return children[1] || null;
        return null;
      },
      remove() { this.isConnected = false; this.parentElement = null; }
    };
    if (tag === 'button') createdPill = el;
    return el;
  }

  const fakeMain = { querySelectorAll: () => [] };
  const fakeBody = makeFakeEl('body');
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.location = { pathname: '/customizations/plugins', search: '' };
  globalThis.document = {
    documentElement: {},
    body: fakeBody,
    createElement: tag => makeFakeEl(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector: sel => (sel === 'main' ? fakeMain : null),
    querySelectorAll: () => [],
    createTreeWalker() {
      let idx = 0;
      return { nextNode: () => (idx++ === 0 ? textNodeA : null) };
    }
  };

  const pendingCalls = [];
  const mod = createMarketplaceTranslateModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    STATIC_MARKETPLACE_DICT: Object.freeze({}),
    shouldTranslateMarketplaceText,
    ensureStyleTag(id) {
      styleTags.set(id, { remove() { styleTags.delete(id); } });
    },
    getSettings: () => settings,
    translateMarketplaceBatch(batch) {
      return new Promise((resolve, reject) => {
        pendingCalls.push({ batch: [...batch], resolve, reject });
      });
    }
  });

  try {
    mod.mount();
    await new Promise(r => setTimeout(r, 340));
    assert.equal(pendingCalls.length, 1);

    // Complete batch #1 so textNodeA is translated and tracked in nodeMeta
    pendingCalls[0].resolve({
      translations: { 'Install powerful extensions for your workspace': '旧翻译V1' }
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(textNodeA.nodeValue, '旧翻译V1');

    // Clear cache AFTER translation: must clear nodeMeta and re-fetch (batch #2)
    mod.clearMemoryCache();
    assert.equal(textNodeA.nodeValue, 'Install powerful extensions for your workspace');
    await new Promise(r => setTimeout(r, 340));
    assert.equal(pendingCalls.length, 2);

    // Clear cache AGAIN while batch #2 is in flight, let batch #3 start, then REJECT stale batch #2
    mod.clearMemoryCache();
    await new Promise(r => setTimeout(r, 340));
    assert.equal(pendingCalls.length, 3);
    assert.equal(createdPill.querySelector('.ptmod-agy-plus-mp-pill-label').textContent, '市场翻译：翻译中…');

    pendingCalls[1].reject(new Error('stale network failure'));
    await new Promise(r => setTimeout(r, 20));
    // Stale rejection must NOT reset pill status while batch #3 is still active
    assert.equal(createdPill.querySelector('.ptmod-agy-plus-mp-pill-label').textContent, '市场翻译：翻译中…');

    pendingCalls[2].resolve({
      translations: { 'Install powerful extensions for your workspace': '全新翻译V3' }
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(textNodeA.nodeValue, '全新翻译V3');
    assert.equal(createdPill.querySelector('.ptmod-agy-plus-mp-pill-label').textContent, '市场翻译：中文');

    // Clear cache, start batch #4, disable while in flight, reject batch #4, then re-enable -> must still request batch #5
    mod.clearMemoryCache();
    await new Promise(r => setTimeout(r, 340));
    assert.equal(pendingCalls.length, 4);

    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { marketplaceTranslateEnabled: false } });
    mod.onSettingsChange(settings);
    pendingCalls[3].reject(new Error('aborted on disable'));
    await new Promise(r => setTimeout(r, 20));

    settings = normalizeSettings({ ...DEFAULT_SETTINGS, betterUi: { marketplaceTranslateEnabled: true } });
    mod.onSettingsChange(settings);
    await new Promise(r => setTimeout(r, 340));
    assert.equal(pendingCalls.length, 5);
    pendingCalls[4].resolve({
      translations: { 'Install powerful extensions for your workspace': '重启用后翻译V5' }
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(textNodeA.nodeValue, '重启用后翻译V5');
  } finally {
    mod?.dispose();
    globalThis.document = origDoc;
    globalThis.location = origLoc;
    globalThis.NodeFilter = origNodeFilter;
    globalThis.MutationObserver = origMO;
  }
});

test('sidebar-quota: disabling clears manualGroupOverride and STYLE_ID so re-enable follows active model', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origLoc = globalThis.location;
  const origMO = globalThis.MutationObserver;

  const styleTags = new Map();
  const injectedPanels = [];
  let settings = normalizeSettings(DEFAULT_SETTINGS);
  let activeModelText = 'Gemini 2.5 Pro';

  function makeFakeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      style: {},
      dataset: {},
      textContent: '',
      isConnected: false,
      parentElement: null,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { c.parentElement = this; c.isConnected = this.isConnected; this.children.push(c); return c; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      trigger(type, ev = { preventDefault() {}, stopPropagation() {} }) { listeners.get(type)?.(ev); },
      contains(other) { return other === this || this.children.includes(other); },
      remove() {
        this.isConnected = false;
        const idx = injectedPanels.indexOf(this);
        if (idx >= 0) injectedPanels.splice(idx, 1);
      }
    };
    return node;
  }

  const fakeModelLabel = {
    isConnected: true,
    get textContent() { return activeModelText; }
  };
  const fakeSettingsRow = {
    className: 'flex items-center',
    getBoundingClientRect: () => ({ left: 8, top: 740, right: 248, bottom: 774, width: 240, height: 34 })
  };
  const fakeSettingsBtn = {
    parentElement: fakeSettingsRow,
    insertAdjacentElement(_pos, el) {
      el.isConnected = true;
      el.parentElement = fakeSettingsRow;
      injectedPanels.push(el);
    }
  };

  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.location = { pathname: '/', search: '' };
  globalThis.window = {
    addEventListener() {},
    innerWidth: 1280,
    innerHeight: 800
  };
  globalThis.document = {
    visibilityState: 'visible',
    body: makeFakeNode('body'),
    addEventListener() {},
    createElement: tag => makeFakeNode(tag),
    createElementNS: (_ns, tag) => makeFakeNode(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector(sel) {
      if (sel === '[data-testid="model-selector-trigger-label"]') return fakeModelLabel;
      if (sel === '[data-testid="settings-button"]') return fakeSettingsBtn;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('data-ptmod-panel="sidebar-quota"')) return [...injectedPanels];
      return [];
    }
  };

  const quotaSnap = {
    fetchedAt: Date.now(),
    groups: [
      { displayName: 'Gemini', buckets: [{ window: '5h', remainingPercent: 90 }, { window: 'weekly', remainingPercent: 80 }] },
      { displayName: 'Claude/GPT', buckets: [{ window: '5h', remainingPercent: 50 }, { window: 'weekly', remainingPercent: 40 }] }
    ]
  };

  let mod = null;
  try {
    mod = createSidebarQuotaModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag(id) {
        styleTags.set(id, { remove() { styleTags.delete(id); } });
      },
      getSettings: () => settings,
      getQuotaSnapshot: () => quotaSnap,
      subscribeMutations: () => () => {}
    });

    mod.mount();
    assert.equal(injectedPanels.length, 1);
    assert.equal(injectedPanels[0].dataset.group, 'gemini');
    assert.ok(styleTags.has('ptmod-agy-plus-sidebar-quota-style'));

    // User clicks ring to manually override to Claude/GPT
    injectedPanels[0].trigger('click');
    assert.equal(injectedPanels[0].dataset.group, 'claude');

    // Disable sidebarQuotaEnabled: must unmount ring, clear manualGroupOverride, and remove STYLE_ID
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: false });
    mod.onSettingsChange(settings);
    assert.equal(injectedPanels.length, 0);
    assert.equal(styleTags.has('ptmod-agy-plus-sidebar-quota-style'), false);

    // Switch active model while disabled, then re-enable: must display active model group (gemini), NOT stale override (claude)
    activeModelText = 'Gemini 2.5 Flash';
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: true });
    mod.onSettingsChange(settings);
    assert.equal(injectedPanels.length, 1);
    assert.equal(injectedPanels[0].dataset.group, 'gemini');
    assert.ok(styleTags.has('ptmod-agy-plus-sidebar-quota-style'));

    // Also verify override -> gemini while on Claude, then disable + switch/re-enable -> follows Claude
    activeModelText = 'Claude 3.7 Sonnet';
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: false });
    mod.onSettingsChange(settings);
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: true });
    mod.onSettingsChange(settings);
    assert.equal(injectedPanels[0].dataset.group, 'claude');

    injectedPanels[0].trigger('click'); // manual override -> gemini
    assert.equal(injectedPanels[0].dataset.group, 'gemini');
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: false });
    mod.onSettingsChange(settings);
    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: true });
    mod.onSettingsChange(settings);
    assert.equal(injectedPanels.length, 1);
    assert.equal(injectedPanels[0].dataset.group, 'claude');

  } finally {
    mod?.dispose();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.location = origLoc;
    globalThis.MutationObserver = origMO;
  }
});

test('sidebar-quota: does not duplicate 重置 when countdown is 即将重置', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origLoc = globalThis.location;
  const origMO = globalThis.MutationObserver;

  const injectedPanels = [];
  const metaTexts = [];
  const body = makeFakeNode('body');
  const styleTags = new Map();

  function makeFakeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      textContent: '',
      isConnected: false,
      parentElement: null,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      matches: sel => sel === ':focus-visible',
      closest: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 740, right: 140, bottom: 770, width: 130, height: 30 }),
      appendChild(c) {
        c.parentElement = this;
        c.isConnected = this.isConnected || this === body;
        this.children.push(c);
        return c;
      },
      addEventListener(type, fn) { listeners.set(type, fn); },
      trigger(type, ev = { preventDefault() {}, stopPropagation() {} }) { listeners.get(type)?.(ev); },
      contains(other) {
        if (other === this) return true;
        return this.children.some(c => c.contains?.(other));
      },
      querySelectorAll() { return []; },
      remove() {
        this.isConnected = false;
        const idx = injectedPanels.indexOf(this);
        if (idx >= 0) injectedPanels.splice(idx, 1);
      }
    };
    return node;
  }

  function collectMetaTexts(n) {
    if (n.className === 'ptmod-agy-plus-quota-pop-meta' && n.textContent) metaTexts.push(n.textContent);
    for (const c of n.children || []) collectMetaTexts(c);
  }

  const fakeSettingsRow = {
    className: 'flex items-center',
    getBoundingClientRect: () => ({ left: 8, top: 740, right: 248, bottom: 774, width: 240, height: 34 })
  };
  const fakeSettingsBtn = {
    parentElement: fakeSettingsRow,
    insertAdjacentElement(_pos, el) {
      el.isConnected = true;
      el.parentElement = fakeSettingsRow;
      injectedPanels.push(el);
    }
  };
  const fakeModelLabel = { isConnected: true, textContent: 'Gemini 2.5 Pro' };

  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.location = { pathname: '/', search: '' };
  globalThis.window = { addEventListener() {}, innerWidth: 1280, innerHeight: 800 };
  globalThis.document = {
    visibilityState: 'visible',
    body,
    addEventListener() {},
    createElement: tag => makeFakeNode(tag),
    createElementNS: (_ns, tag) => makeFakeNode(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector(sel) {
      if (sel === '[data-testid="model-selector-trigger-label"]') return fakeModelLabel;
      if (sel === '[data-testid="settings-button"]') return fakeSettingsBtn;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('data-ptmod-panel="sidebar-quota"')) return [...injectedPanels];
      return [];
    }
  };

  const now = Date.now();
  const quotaSnap = {
    fetchedAt: now,
    groups: [
      {
        displayName: 'Gemini',
        buckets: [
          { window: '5h', remainingPercent: 4, resetAt: now - 60_000 },
          { window: 'weekly', remainingPercent: 54, resetAt: now + 6 * 86_400_000 + 4 * 3_600_000 }
        ]
      }
    ]
  };

  let mod = null;
  try {
    mod = createSidebarQuotaModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag(id) { styleTags.set(id, { remove() { styleTags.delete(id); } }); },
      getSettings: () => normalizeSettings(DEFAULT_SETTINGS),
      getQuotaSnapshot: () => quotaSnap,
      subscribeMutations: () => () => {}
    });
    mod.mount();
    injectedPanels[0].trigger('focus');
    collectMetaTexts(body);

    assert.ok(metaTexts.some(t => t.startsWith('即将重置 · ')), `Expected 即将重置 · ..., got ${JSON.stringify(metaTexts)}`);
    assert.ok(metaTexts.every(t => !t.includes('重置重置')), `Unexpected duplicate 重置重置 in ${JSON.stringify(metaTexts)}`);
    assert.ok(metaTexts.some(t => t.includes('后重置 · ')), `Expected 后重置 · ..., got ${JSON.stringify(metaTexts)}`);
  } finally {
    mod?.dispose();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.location = origLoc;
    globalThis.MutationObserver = origMO;
  }
});

test('sidebar-quota: preserves raw precision for single Math.round (0.08475867 -> 8%) and omits alert dot', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origLoc = globalThis.location;
  const origMO = globalThis.MutationObserver;
  const origAdapter = globalThis.__agyNativeAdapter;

  const injectedPanels = [];
  const styleTags = new Map();
  const body = makeFakeNode('body');
  let activeModelText = 'Gemini 2.5 Pro';

  function makeFakeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      textContent: '',
      isConnected: false,
      parentElement: null,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      matches: () => false,
      closest: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 740, right: 140, bottom: 770, width: 130, height: 30 }),
      appendChild(c) { c.parentElement = this; c.isConnected = this.isConnected || this === body; this.children.push(c); return c; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      trigger(type, ev = { preventDefault() {}, stopPropagation() {} }) { listeners.get(type)?.(ev); },
      contains(other) { return other === this || this.children.some(c => c.contains?.(other)); },
      querySelectorAll() { return []; },
      remove() {
        this.isConnected = false;
        const idx = injectedPanels.indexOf(this);
        if (idx >= 0) injectedPanels.splice(idx, 1);
      }
    };
    return node;
  }

  const collectText = n => `${n?.textContent || ''}${(n?.children || []).map(collectText).join('')}`;
  const hasClass = (n, cls) => n?.className === cls || (n?.children || []).some(c => hasClass(c, cls));

  const fakeSettingsRow = {
    className: 'flex items-center',
    getBoundingClientRect: () => ({ left: 8, top: 740, right: 248, bottom: 774, width: 240, height: 34 })
  };
  const fakeSettingsBtn = {
    parentElement: fakeSettingsRow,
    insertAdjacentElement(_pos, el) {
      el.isConnected = true;
      el.parentElement = fakeSettingsRow;
      injectedPanels.push(el);
    }
  };
  const fakeModelLabel = { isConnected: true, get textContent() { return activeModelText; } };

  globalThis.__agyNativeAdapter = {
    retrieveUserQuotaSummary: async () => ({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'gemini-5h', window: '5h', remaining: { case: 'remainingFraction', value: 1 } },
              { bucketId: 'gemini-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 0.08475867 }, resetTimeMs: Date.now() + 86_400_000 }
            ]
          },
          {
            displayName: 'Claude and GPT models',
            buckets: [
              { bucketId: '3p-5h', window: '5h', remaining: { case: 'remainingFraction', value: 1 } },
              { bucketId: '3p-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 1 } }
            ]
          }
        ]
      }
    })
  };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.location = { pathname: '/', search: '' };
  globalThis.window = { addEventListener() {}, innerWidth: 1280, innerHeight: 800 };
  globalThis.document = {
    visibilityState: 'visible',
    body,
    addEventListener() {},
    createElement: tag => makeFakeNode(tag),
    createElementNS: (_ns, tag) => makeFakeNode(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector(sel) {
      if (sel === '[data-testid="model-selector-trigger-label"]') return fakeModelLabel;
      if (sel === '[data-testid="settings-button"]') return fakeSettingsBtn;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('data-ptmod-panel="sidebar-quota"')) return [...injectedPanels];
      return [];
    }
  };

  let mod = null;
  try {
    mod = createSidebarQuotaModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag(id) { styleTags.set(id, { remove() { styleTags.delete(id); } }); },
      getSettings: () => normalizeSettings(DEFAULT_SETTINGS),
      getQuotaSnapshot: () => null,
      subscribeMutations: () => () => {}
    });
    mod.mount();
    await new Promise(r => setTimeout(r, 20));
    const gemText = collectText(injectedPanels[0]);
    assert.ok(gemText.includes('8%'), `Expected 8% (single Math.round), got ${gemText}`);
    assert.equal(gemText.includes('9%'), false);

    // Switch to Claude/GPT 100% while Gemini is 8%: must NOT render alert dot
    injectedPanels[0].trigger('click');
    const claudeText = collectText(injectedPanels[0]);
    assert.ok(claudeText.includes('100%'), `Expected Claude/GPT 100%, got ${claudeText}`);
    assert.equal(hasClass(injectedPanels[0], 'ptmod-agy-plus-quota-alert-dot'), false);
  } finally {
    mod?.dispose();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.location = origLoc;
    globalThis.MutationObserver = origMO;
    if (origAdapter === undefined) delete globalThis.__agyNativeAdapter;
    else globalThis.__agyNativeAdapter = origAdapter;
  }
});

test('sidebar-quota: auto-refresh uses forceRefresh with cooldown and never stamps Date.now() on unchanged cached data', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origLoc = globalThis.location;
  const origMO = globalThis.MutationObserver;
  const origAdapter = globalThis.__agyNativeAdapter;
  const origDateNow = Date.now;

  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;

  const injectedPanels = [];
  const styleTags = new Map();
  const body = makeFakeNode('body');
  const rpcCalls = [];
  let refreshBtn = null;

  function makeFakeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      textContent: '',
      isConnected: false,
      parentElement: null,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      matches: sel => sel === ':focus-visible',
      closest: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 740, right: 140, bottom: 770, width: 130, height: 30 }),
      appendChild(c) {
        c.parentElement = this;
        c.isConnected = this.isConnected || this === body;
        this.children.push(c);
        if (c.className === 'ptmod-agy-plus-quota-refresh') refreshBtn = c;
        return c;
      },
      addEventListener(type, fn) { listeners.set(type, fn); },
      trigger(type, ev = { preventDefault() {}, stopPropagation() {} }) { listeners.get(type)?.(ev); },
      contains(other) {
        if (other === this) return true;
        return this.children.some(c => c.contains?.(other));
      },
      querySelectorAll() { return []; },
      remove() {
        this.isConnected = false;
        const idx = injectedPanels.indexOf(this);
        if (idx >= 0) injectedPanels.splice(idx, 1);
      }
    };
    return node;
  }

  const fakeSettingsRow = {
    className: 'flex items-center',
    getBoundingClientRect: () => ({ left: 8, top: 740, right: 248, bottom: 774, width: 240, height: 34 })
  };
  const fakeSettingsBtn = {
    parentElement: fakeSettingsRow,
    insertAdjacentElement(_pos, el) {
      el.isConnected = true;
      el.parentElement = fakeSettingsRow;
      injectedPanels.push(el);
    }
  };
  const fakeModelLabel = { isConnected: true, textContent: 'Gemini 2.5 Pro' };

  const mkResp = pct5h => ({
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-5h', window: '5h', remaining: { case: 'remainingFraction', value: pct5h / 100 }, resetTimeMs: fakeNow + 3_600_000 },
            { bucketId: 'gemini-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 0.5 }, resetTimeMs: fakeNow + 86_400_000 }
          ]
        }
      ]
    }
  });

  let nextPct = 65;
  let fallbackSnap = {
    observedAt: fakeNow - 10_000,
    groups: [
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingPercent: 65, resetAt: fakeNow + 3_600_000 }, { window: 'weekly', remainingPercent: 50, resetAt: fakeNow + 86_400_000 }] }
    ]
  };

  globalThis.__agyNativeAdapter = {
    retrieveUserQuotaSummary: async opts => {
      rpcCalls.push(Boolean(opts?.forceRefresh));
      return mkResp(nextPct);
    }
  };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.location = { pathname: '/', search: '' };
  globalThis.window = { addEventListener() {}, innerWidth: 1280, innerHeight: 800 };
  globalThis.document = {
    visibilityState: 'visible',
    body,
    addEventListener() {},
    createElement: tag => makeFakeNode(tag),
    createElementNS: (_ns, tag) => makeFakeNode(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector(sel) {
      if (sel === '[data-testid="model-selector-trigger-label"]') return fakeModelLabel;
      if (sel === '[data-testid="settings-button"]') return fakeSettingsBtn;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('data-ptmod-panel="sidebar-quota"')) return [...injectedPanels];
      return [];
    }
  };

  const collectText = n => `${n?.textContent || ''}${(n?.children || []).map(collectText).join('')}`;
  const flush = () => new Promise(r => setTimeout(r, 15));
  let mod = null;
  try {
    mod = createSidebarQuotaModule({
      AGY_PANEL_ATTR: 'data-agy-ext-root',
      AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
      ensureStyleTag(id) { styleTags.set(id, { remove() { styleTags.delete(id); } }); },
      getSettings: () => normalizeSettings(DEFAULT_SETTINGS),
      getQuotaSnapshot: () => fallbackSnap,
      subscribeMutations: () => () => {}
    });

    // 1. Mount triggers forceRefresh: true
    mod.mount();
    await flush();
    assert.deepEqual(rpcCalls, [true]);

    // 2. Opening popover immediately respects 30s auto-force cooldown (no duplicate RPC)
    injectedPanels[0].trigger('focus');
    await flush();
    assert.deepEqual(rpcCalls, [true]);

    // 3. Manual refresh button works immediately (NOT blocked by auto-force cooldown)
    //    and keeps data-loading="true" until the full 600ms spin cycle completes
    fakeNow += 1_000;
    nextPct = 62;
    refreshBtn.trigger('click');
    await flush();
    assert.deepEqual(rpcCalls, [true, true]);
    assert.equal(refreshBtn.getAttribute('data-loading'), 'true');
    const t3 = collectText(injectedPanels[0]);
    assert.ok(t3.includes('50%') || t3.includes('62%'), `Expected 50% or 62%, got ${t3}`);

    // Wait for full 600ms spin cycle to finish cleanly
    await new Promise(r => setTimeout(r, 650));
    assert.equal(refreshBtn.getAttribute('data-loading'), null);

    // 4. After 31s, opening popover triggers auto forceRefresh: true again
    fakeNow += 31_000;
    nextPct = 40;
    injectedPanels[0].trigger('focus');
    await flush();
    assert.deepEqual(rpcCalls, [true, true, true]);
    const t4 = collectText(injectedPanels[0]);
    assert.ok(t4.includes('40%'), `Expected updated 40%, got ${t4}`);
  } finally {
    mod?.dispose();
    Date.now = origDateNow;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.location = origLoc;
    globalThis.MutationObserver = origMO;
    if (origAdapter === undefined) delete globalThis.__agyNativeAdapter;
    else globalThis.__agyNativeAdapter = origAdapter;
  }
});

test('install.mjs: replaces array-valued plugin entry with clean object in non-dry-run mode', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'agy-plus-install-test-'));
  try {
    const cfgPath = join(tmpHome, '.gemini', 'config', 'config.json');
    mkdirSync(join(tmpHome, '.gemini', 'config'), { recursive: true });
    writeFileSync(cfgPath, JSON.stringify({
      keep: true,
      plugins: {
        other: { enabled: true },
        'agy-powertools-mods-agy-plus': ['bad', 'array']
      }
    }, null, 2), 'utf8');

    execFileSync(process.execPath, [join(process.cwd(), 'scripts', 'install.mjs')], {
      env: { ...process.env, USERPROFILE: tmpHome, HOME: tmpHome },
      encoding: 'utf8'
    });

    const written = JSON.parse(readFileSync(cfgPath, 'utf8'));
    assert.equal(written.keep, true);
    assert.deepEqual(written.plugins.other, { enabled: true });
    assert.deepEqual(written.plugins['agy-powertools-mods-agy-plus'], { enabled: true });
    assert.equal(existsSync(`${cfgPath}.bak`), true);
    assert.equal(existsSync(join(tmpHome, '.gemini', 'config', 'plugins', 'agy-powertools-mods-agy-plus', 'plugin.json')), true);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('context-menu: restricts web link menu to explicit external http(s) links and suppresses bare copy on non-menu elements', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origLoc = globalThis.location;
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const docListeners = new Map();
  const bodyChildren = [];
  const styleTags = new Map();
  const panels = [];

  function matchesSimple(el, part) {
    if (!el || el.nodeType !== 1) return false;
    let rest = part.trim();
    const attrRe = /\[([^\]=^$*]+)(?:(\^=|\*=|=)"([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(rest))) {
      const [, name, op, val] = m;
      const actual = el.getAttribute(name);
      if (!op) {
        if (actual === null || actual === undefined) return false;
      } else if (op === '=') {
        if (actual !== val) return false;
      } else if (op === '^=') {
        if (typeof actual !== 'string' || !actual.startsWith(val)) return false;
      } else if (op === '*=') {
        if (typeof actual !== 'string' || !actual.includes(val)) return false;
      }
    }
    rest = rest.replace(attrRe, '');
    const classes = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(x => x[1]);
    rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, '').trim();
    if (rest && el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
    if (classes.length) {
      const elClasses = String(el.className || '').split(/\s+/).filter(Boolean);
      if (!classes.every(c => elClasses.includes(c))) return false;
    }
    return true;
  }

  function matchesComplex(el, sel) {
    const parts = sel.trim().split(/\s+/);
    let cur = el;
    if (!matchesSimple(cur, parts[parts.length - 1])) return false;
    for (let i = parts.length - 2; i >= 0; i--) {
      cur = cur.parentElement;
      while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
    }
    return true;
  }

  function makeEl(tag, attrs = {}, parent = null) {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      parentElement: parent,
      children: [],
      style: {},
      isConnected: true,
      textContent: '',
      get className() { return attrMap.get('class') || ''; },
      set className(v) { attrMap.set('class', String(v || '')); },
      get href() {
        const raw = attrMap.get('href') || '';
        if (!raw) return '';
        try { return new URL(raw, globalThis.location.href).href; } catch { return raw; }
      },
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      removeAttribute(k) { attrMap.delete(k); },
      addEventListener() {},
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        if (el === fakeBody) {
          bodyChildren.push(child);
          if (child.getAttribute?.('data-ptmod-panel')) panels.push(child);
        }
        return child;
      },
      remove() {
        const idx = bodyChildren.indexOf(el);
        if (idx >= 0) bodyChildren.splice(idx, 1);
        const pIdx = panels.indexOf(el);
        if (pIdx >= 0) panels.splice(pIdx, 1);
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return { left: 10, top: 10, right: 200, bottom: 80, width: 190, height: 70 }; },
      closest(selector) {
        const list = String(selector).split(',').map(s => s.trim()).filter(Boolean);
        let cur = el;
        while (cur) {
          for (const item of list) {
            if (matchesComplex(cur, item)) return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      }
    };
    if (parent) parent.children.push(el);
    return el;
  }

  const fakeBody = makeEl('body');
  globalThis.location = { href: 'http://127.0.0.1:8562/c/active', origin: 'http://127.0.0.1:8562' };
  Object.defineProperty(globalThis, 'navigator', { value: { platform: 'Win32' }, configurable: true, writable: true });
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' })
  };
  globalThis.document = {
    body: fakeBody,
    addEventListener(type, fn) { docListeners.set(type, fn); },
    removeEventListener(type) { docListeners.delete(type); },
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    getElementById: id => styleTags.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => []
  };

  let settings = normalizeSettings({ ...DEFAULT_SETTINGS, enabled: true, codexEditExperienceEnabled: true });
  const mod = createContextMenuModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    AGY_COMPOSER_DIRECT: '[data-testid="composer"]',
    AGY_COMPOSER_EXCLUDED: '[data-testid="excluded"]',
    ensureStyleTag(id) { styleTags.set(id, { remove() { styleTags.delete(id); } }); },
    positionFixedOverlay(el, pt) {
      el.style.left = `${pt.x}px`;
      el.style.top = `${pt.y}px`;
      return { left: pt.x, top: pt.y };
    },
    getSettings: () => settings
  });

  function dispatchCtx(target, { defaultPrevented = false } = {}) {
    panels.slice().forEach(p => p.remove());
    let prevented = defaultPrevented;
    let stopped = false;
    docListeners.get('contextmenu')({
      target,
      clientX: 100,
      clientY: 100,
      shiftKey: false,
      altKey: false,
      get defaultPrevented() { return prevented; },
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; }
    });
    return {
      prevented,
      stopped,
      panel: panels[0]?.getAttribute('data-ptmod-panel') || null
    };
  }

  try {
    mod.mount();

    const main = makeEl('main', {}, fakeBody);
    const agentResp = makeEl('div', { 'data-testid': 'agent-response' }, main);
    const sidebar = makeEl('div', { class: 'bg-sidebar' }, fakeBody);
    const sidebarList = makeEl('div', { 'data-testid': 'conversation-list-sidebar' }, sidebar);
    const sidebarNav = makeEl('div', { 'data-testid': 'sidebar-navigation-items' }, sidebar);
    const convRow = makeEl('div', { 'data-testid': 'conversation-row-sidebar' }, sidebarList);
    const projectContainer = makeEl('div', { 'data-testid': 'project-header-container' }, sidebarList);
    const projectHeader = makeEl('button', { 'data-testid': 'project-header' }, projectContainer);
    const nav = makeEl('nav', {}, main);
    const ptRoot = makeEl('div', { 'data-agy-powertools-root': '1' }, fakeBody);

    // 1. Explicit external http(s) links open unified Codex-matched DOM web link menu
    assert.equal(dispatchCtx(makeEl('a', { href: 'https://github.com/example/repo' }, agentResp)).panel, 'link-context-menu');
    assert.equal(dispatchCtx(makeEl('a', { href: 'http://example.com/docs' }, agentResp)).panel, 'link-context-menu');

    // 2. Relative SPA links, same-origin, .invalid, non-http schemes, and sidebar external links stay suppressed (not native bare copy)
    const nonWebLinks = [
      makeEl('a', { href: '/customizations' }, sidebarNav),
      makeEl('a', { href: '/?project=1' }, sidebarList),
      makeEl('a', { href: '#section' }, agentResp),
      makeEl('a', { href: 'http://127.0.0.1:8562/c/other' }, agentResp),
      makeEl('a', { href: 'https://agy-loading.invalid/close' }, agentResp),
      makeEl('a', { href: 'customization://gdrive' }, agentResp),
      makeEl('a', { href: 'conversation://abc' }, agentResp),
      makeEl('a', { href: 'https://github.com/in-sidebar' }, sidebar),
      makeEl('a', { href: 'https://github.com/in-list' }, sidebarList)
    ];
    for (const el of nonWebLinks) {
      const res = dispatchCtx(el);
      assert.equal(res.panel, null, `Unexpected panel for ${el.getAttribute('href')}`);
      assert.equal(res.prevented, true, `Should suppress bare copy for ${el.getAttribute('href')}`);
    }

    // 3. Elements without dedicated menus suppress Antigravity's disabled "Copy" popup
    const suppressTargets = [
      makeEl('div', { 'data-testid': 'changed-files-card' }, main),
      makeEl('button', { 'data-testid': 'artifact-row' }, main),
      makeEl('button', { class: 'inline-pill' }, agentResp),
      makeEl('span', { 'data-uri': 'conversation://123' }, agentResp),
      makeEl('a', { href: '/c/nav-item' }, nav),
      makeEl('div', {}, ptRoot),
      makeEl('img', { src: 'https://example.com/avatar.png' }, main)
    ];
    for (const el of suppressTargets) {
      const res = dispatchCtx(el);
      assert.equal(res.prevented, true, `Should suppress bare copy for <${el.tagName}>`);
      assert.equal(res.panel, null, `Should not open custom menu for <${el.tagName}>`);
    }

    // 4. Dedicated-menu targets are preserved (not prevented, not hijacked)
    const preservedTargets = [
      makeEl('button', { class: 'inline-pill', 'data-uri': 'file:///c:/a.js' }, agentResp),
      makeEl('a', { href: '/c/123' }, convRow),
      projectHeader,
      makeEl('div', { role: 'treeitem' }, main),
      makeEl('img', { src: 'https://example.com/chat.png' }, agentResp)
    ];
    for (const el of preservedTargets) {
      const res = dispatchCtx(el);
      assert.equal(res.prevented, false, `Should preserve native menu for <${el.tagName}>`);
      assert.equal(res.stopped, false, `Should not stop propagation for <${el.tagName}>`);
      assert.equal(res.panel, null, `Should not open web link menu for <${el.tagName}>`);
    }

    // 5. Already defaultPrevented event is ignored
    const already = dispatchCtx(makeEl('a', { href: 'https://github.com/example/repo' }, agentResp), { defaultPrevented: true });
    assert.equal(already.stopped, false);
    assert.equal(already.panel, null);
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.location = origLoc;
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
  }
});

test('title-generator: requests >=2048 maxTokens with low reasoning on Gemini and retries on empty reply or unsupported effort', async () => {
  const sampleJsonl = [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\n测试思考模型空回复兜底\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: '已确认原因并修复。' })
  ].join('\n');

  // Case 1: empty reply triggers retry with 4096 and no reasoningEffort
  const calls = [];
  let updatedTitle = '';
  const res = await regenerateConversationTitle('c-thinking', {
    callService: async (method, body) => {
      if (method === 'GetConversation') {
        return { state: { runState: 'RUN_STATE_IDLE' }, annotations: { title: '旧标题' } };
      }
      if (method === 'UpdateConversation') {
        updatedTitle = body.annotations?.title || '';
      }
      return {};
    },
    readTranscript: () => sampleJsonl,
    resolveProvider: async () => ({
      ok: true,
      providerId: 'prov_gem',
      providerName: 'Default Gemini API Key',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret-test-key',
      model: 'gemini-4-hydrogen',
      runtime: {
        aiProvider: {
          lightweightReasoningEffort: () => undefined,
          aiAssistRequestOptions: (cfg, opts) => ({
            reasoningEffort: cfg.reasoningEffort,
            temperature: opts.temperature,
            maxTokens: Math.max(opts.maxTokens, 2048)
          }),
          completeText: async params => {
            calls.push(params);
            if (calls.length === 1) return { text: '', finishReason: 'MAX_TOKENS' };
            return { text: '修复思考模型空标题回复', finishReason: 'STOP' };
          }
        }
      }
    })
  });

  assert.equal(res.ok, true);
  assert.equal(res.outcome, 'updated');
  assert.equal(updatedTitle, '修复思考模型空标题回复');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].maxTokens >= 2048, `Expected first maxTokens >= 2048, got ${calls[0].maxTokens}`);
  assert.equal(calls[0].reasoningEffort, 'low');
  assert.equal(calls[1].maxTokens, 4096);
  assert.equal(calls[1].reasoningEffort, undefined);

  // Case 2: HTTP 400 unsupported thinking level falls back cleanly to attempt 2
  const fallbackCalls = [];
  let fallbackTitle = '';
  const res2 = await regenerateConversationTitle('c-thinking-400', {
    callService: async (method, body) => {
      if (method === 'GetConversation') {
        return { state: { runState: 'RUN_STATE_IDLE' }, annotations: { title: '旧标题' } };
      }
      if (method === 'UpdateConversation') {
        fallbackTitle = body.annotations?.title || '';
      }
      return {};
    },
    readTranscript: () => sampleJsonl,
    resolveProvider: async () => ({
      ok: true,
      providerId: 'prov_gem',
      providerName: 'Default Gemini API Key',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret-test-key',
      model: 'gemini-4-hydrogen',
      runtime: {
        aiProvider: {
          lightweightReasoningEffort: () => undefined,
          aiAssistRequestOptions: (cfg, opts) => ({
            reasoningEffort: cfg.reasoningEffort,
            temperature: opts.temperature,
            maxTokens: Math.max(opts.maxTokens, 2048)
          }),
          completeText: async params => {
            fallbackCalls.push(params);
            if (fallbackCalls.length === 1) {
              const err = new Error('HTTP 400: Thinking level LOW is not supported for this model.');
              err.status = 400;
              throw err;
            }
            return { text: '降级重试后成功生成标题', finishReason: 'STOP' };
          }
        }
      }
    })
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.outcome, 'updated');
  assert.equal(fallbackTitle, '降级重试后成功生成标题');
  assert.equal(fallbackCalls.length, 2);
  assert.equal(fallbackCalls[1].maxTokens, 4096);
  assert.equal(fallbackCalls[1].reasoningEffort, undefined);
});

test('paste-mode: dynamically yields to Powertools pasteCollapse toggle & configured threshold', () => {
  const origDoc = globalThis.document;
  const docListeners = new Map();
  globalThis.document = {
    addEventListener(type, fn) { docListeners.set(type, fn); },
    execCommand: () => true
  };

  const editable = {
    nodeType: 1,
    textContent: '',
    focus() {},
    closest(sel) {
      if (sel === '[contenteditable="true"]') return editable;
      if (sel === '[data-testid="composer"]') return editable;
      return null;
    }
  };
  let ptPasteConfig = { pasteCollapse: true, pasteCollapseThreshold: 1200 };
  const ctx = {
    AGY_COMPOSER_DIRECT: '[data-testid="composer"]',
    AGY_COMPOSER_EXCLUDED: '[data-testid="excluded"]',
    getSettings: () => normalizeSettings({ ...DEFAULT_SETTINGS, enabled: true, codexEditExperienceEnabled: true }),
    getPtPasteConfig: () => ptPasteConfig,
    hasRichMarkdownStructure: () => false,
    htmlToMarkdown: () => ''
  };
  const mod = createPasteModeModule(ctx);

  const firePaste = (plain, html) => {
    let prevented = false;
    let stopped = false;
    docListeners.get('paste')({
      target: editable,
      defaultPrevented: false,
      clipboardData: {
        files: [],
        items: [],
        getData: t => (t === 'text/plain' ? plain : (t === 'text/html' ? html : ''))
      },
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; }
    });
    return { prevented, stopped };
  };

  try {
    mod.mount();
    // With pasteCollapse=true & threshold=1200: 1199 flattened, 1200 yielded
    const belowCustom = firePaste('a'.repeat(1199), '<p>hello</p>');
    assert.equal(belowCustom.prevented, true);
    assert.equal(belowCustom.stopped, true);

    const atCustom = firePaste('a'.repeat(1200), '<p>hello</p>');
    assert.equal(atCustom.prevented, false);
    assert.equal(atCustom.stopped, false);

    // With pasteCollapse=false: even 5000-char rich HTML is flattened cleanly
    ptPasteConfig = { pasteCollapse: false, pasteCollapseThreshold: 1200 };
    const largeWhenDisabled = firePaste('a'.repeat(5000), '<p>hello</p>');
    assert.equal(largeWhenDisabled.prevented, true);
    assert.equal(largeWhenDisabled.stopped, true);
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
  }
});

test('marketplace-shared: no identity static dict entries and detail short terms are covered', () => {
  for (const [k, v] of Object.entries(STATIC_MARKETPLACE_DICT)) {
    assert.notEqual(v, k, `STATIC_MARKETPLACE_DICT must not contain identity entry "${k}"`);
  }
  assert.equal(shouldTranslateMarketplaceText('Google Workspace'), false);
  assert.equal(shouldTranslateMarketplaceText('Google Antigravity SDK'), false);
  assert.equal(shouldTranslateMarketplaceText('Google Drive'), false);
  assert.equal(shouldTranslateMarketplaceText('Chrome DevTools'), false);
  assert.equal(shouldTranslateMarketplaceText('See the'), true);
  assert.equal(shouldTranslateMarketplaceText('workflow guide'), true);
  assert.equal(shouldTranslateMarketplaceText('Learn more'), true);
  for (const term of ['File', 'Purpose', 'Maintain', 'Plugin icon', 'Generated from', 'Antigravity manifest']) {
    assert.equal(shouldTranslateMarketplaceText(term), true);
    assert.ok(STATIC_MARKETPLACE_DICT[term], `Missing static translation for "${term}"`);
  }
});

test('marketplace-translator: rejects half-translated outputs, switches to POST & cleans polluted cache', async () => {
  // Suspicious output detection catches half-translated English clauses
  assert.equal(
    isSuspiciousTranslation(
      'Researches questions across Notion sources and synthesizes cited briefs. Use when answering requires discovering and reconciling workspace information, optionally with external research.',
      '研究 Notion 来源的问题并综合引用的摘要。 Use when answering requires discovering and reconciling workspace information, optionally with external research.'
    ),
    true
  );
  // Normal technical Chinese with short English identifiers must NOT be flagged
  assert.equal(
    isSuspiciousTranslation(
      'Use Genie 4 (models/genie-4) with Live Interactions API (WebRTC or WebSocket interactions.connect) for apps.',
      '使用 Genie 4（models/genie-4）通过 Live Interactions API（WebRTC 或 WebSocket interactions.connect）构建应用。'
    ),
    false
  );

  // Polluted disk cache is auto-cleaned on load with persistIfCleaned: true
  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-mp-clean-'));
  const cachePath = join(tmpDir, 'cache.json');
  try {
    writeFileSync(cachePath, JSON.stringify({
      'Researches questions across Notion sources and synthesizes cited briefs. Use when answering requires discovering and reconciling workspace information.': '研究 Notion 来源的问题。 Use when answering requires discovering and reconciling workspace information.',
      'Deploy and host your apps, sites, and their backends.': '部署与托管你的应用、网站及后端服务。'
    }, null, 2), 'utf8');

    const loaded = loadTranslationCache(cachePath, { persistIfCleaned: true });
    assert.deepEqual(Object.keys(loaded), ['Deploy and host your apps, sites, and their backends.']);
    const persisted = JSON.parse(readFileSync(cachePath, 'utf8'));
    assert.deepEqual(Object.keys(persisted), ['Deploy and host your apps, sites, and their backends.']);

    // Batch returns a half-translated item -> automatically retried single-item; long payload uses POST
    const srcA = 'Researches questions across Notion sources and synthesizes cited briefs. Use when answering requires discovering and reconciling workspace information and returning findings.';
    const srcB = 'Reduce Antigravity task latency with batched search, atomic multi-hunk edits, symbol-aware slice reading, and concurrent checks.';
    const longPad = ' ' + 'extra '.repeat(180) + 'context for POST threshold testing.';
    const srcLong = `Manage your Cloudflare Workers and KV storage deployments reliably.${longPad}`;

    const methodsSeen = [];
    let singleRetryCount = 0;
    const mockFetcher = async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      methodsSeen.push(method);
      const q = method === 'POST'
        ? new URLSearchParams(String(init.body || '')).get('q') || ''
        : new URL(url).searchParams.get('q') || '';
      if (q.includes('###AGYSEP99###')) {
        const parts = q.split(/\n###AGYSEP99###\n/);
        const translatedParts = parts.map(part => {
          if (part.includes('Researches questions')) {
            return '研究 Notion 来源的问题。 Use when answering requires discovering and reconciling workspace information and returning findings.';
          }
          return '通过批量搜索和原子编辑来减少 Antigravity 任务延迟。';
        });
        return { ok: true, json: async () => [[[translatedParts.join('\n###AGYSEP99###\n'), q]]] };
      }
      singleRetryCount += 1;
      if (q.includes('Researches questions')) {
        return { ok: true, json: async () => [[['研究 Notion 来源的问题并综合引用的摘要，在需要整合工作区信息并返回结果时使用。', q]]] };
      }
      return { ok: true, json: async () => [[['可靠地管理您的 Cloudflare Workers 与 KV 存储部署。', q]]] };
    };

    const mem = {};
    const res = await translateMarketplaceBatch([srcA, srcB, srcLong], {
      cachePath,
      memoryCache: mem,
      fetcher: mockFetcher
    });
    assert.equal(res.ok, true);
    assert.equal(res.failedCount, 0);
    assert.ok(singleRetryCount >= 1, 'Half-translated batch item must trigger single-item retry');
    assert.ok(methodsSeen.includes('POST'), 'Long translation payload (>1200 chars) must use POST');
    assert.ok(res.translations[srcA].includes('Notion') && !res.translations[srcA].includes('Use when answering'));
    assert.ok(res.translations[srcB].includes('Antigravity'));

    // Upstream total failure returns ok: false + transientError: true and does NOT pollute cache
    const failRes = await translateMarketplaceBatch(
      ['Completely uncached plugin description that fails upstream.'],
      {
        memoryCache: mem,
        fetcher: async () => { throw new Error('network down'); }
      }
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.transientError, true);
    assert.equal(failRes.failedCount, 1);
    assert.equal(mem['Completely uncached plugin description that fails upstream.'], undefined);

    // HTTP 200 returning unchanged text must return ok: true WITHOUT transientError (prevents 3s retry loop)
    const unchangedRes = await translateMarketplaceBatch(
      ['Cloudflare Workers Durable Objects'],
      {
        memoryCache: mem,
        fetcher: async (url) => {
          const q = new URL(url).searchParams.get('q') || '';
          return { ok: true, json: async () => [[[q, q]]] };
        }
      }
    );
    assert.equal(unchangedRes.ok, true);
    assert.equal(unchangedRes.transientError, undefined);
    assert.equal(unchangedRes.failedCount, 1);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('marketplace-translate: recovers from cold-start ok:false via onEndpointReady, scans non-main + dialog together, skips split links & sidebar', async () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;
  const origNodeFilter = globalThis.NodeFilter;
  const origMO = globalThis.MutationObserver;

  const styleTags = new Map();
  const settings = normalizeSettings(DEFAULT_SETTINGS);

  function makeFakeEl(tag, { testId = null, role = null, cls = '' } = {}) {
    const attrs = new Map();
    if (testId) attrs.set('data-testid', testId);
    if (role) attrs.set('role', role);
    const children = [];
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: cls,
      style: {},
      dataset: {},
      textContent: '',
      isConnected: true,
      parentElement: null,
      children,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(c) { c.parentElement = this; c.isConnected = true; children.push(c); return c; },
      addEventListener() {},
      contains(other) { return other === this || children.includes(other); },
      closest(sel) {
        if (cls.includes('bg-sidebar') && sel.includes('.bg-sidebar')) return this;
        return this.parentElement?.closest?.(sel) || null;
      },
      querySelector(sel) {
        if (sel === '.ptmod-agy-plus-mp-pill-label') return children[1] || null;
        return null;
      },
      querySelectorAll: () => [],
      remove() { this.isConnected = false; this.parentElement = null; }
    };
    return el;
  }

  const mpContainer = makeFakeEl('div', { testId: 'customizations-marketplace' });
  const dialogContainer = makeFakeEl('div', { role: 'dialog' });
  const sidebarContainer = makeFakeEl('div', { cls: 'bg-sidebar' });

  // Split external link 1 (trailing icon split): "See the workflow guid" + <span>"e"</span>
  const linkEl = makeFakeEl('a');
  const tailSpan = makeFakeEl('span');
  const tailTextNode = { nodeType: 3, isConnected: true, nodeValue: 'e', parentElement: tailSpan };
  tailSpan.firstChild = tailTextNode;
  tailSpan.textContent = 'e';

  // Split external link 2 (GitHub leading + trailing icon split): <span><svg/>"h"</span> + "ttps://github.com/org/repo" + <span>"o"</span>
  const ghUrlLink = makeFakeEl('a');
  const ghLeadSpan = makeFakeEl('span');
  const ghLeadText = { nodeType: 3, isConnected: true, nodeValue: 'h', parentElement: ghLeadSpan };
  ghLeadSpan.lastChild = ghLeadText;
  const ghTailSpan = makeFakeEl('span');
  const ghTailText = { nodeType: 3, isConnected: true, nodeValue: 'o', parentElement: ghTailSpan };
  ghTailSpan.firstChild = ghTailText;

  const pageNode = {
    isConnected: true,
    nodeValue: 'Deploy full-stack web apps with zero configuration.',
    parentElement: mpContainer
  };
  const identityNode = {
    isConnected: true,
    nodeValue: 'Identity Stay Same',
    parentElement: mpContainer
  };
  const splitLinkNode = {
    isConnected: true,
    nodeValue: 'See the workflow guid',
    parentElement: linkEl,
    nextSibling: tailSpan
  };
  const splitGhUrlNode = {
    isConnected: true,
    nodeValue: 'ttps://github.com/org/rep',
    parentElement: ghUrlLink,
    previousSibling: ghLeadSpan,
    nextSibling: ghTailSpan
  };
  const dialogNode = {
    isConnected: true,
    nodeValue: 'Configure project workflows and review generated guides.',
    parentElement: dialogContainer
  };
  const sidebarNode = {
    isConnected: true,
    nodeValue: 'This sidebar conversation title must never be translated.',
    parentElement: sidebarContainer
  };

  const nodesByRoot = new Map([
    [mpContainer, [pageNode, identityNode, splitLinkNode, splitGhUrlNode, sidebarNode]],
    [dialogContainer, [dialogNode]]
  ]);

  const fakeBody = makeFakeEl('body');
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.location = { pathname: '/customizations', search: '' };
  globalThis.document = {
    documentElement: {},
    body: fakeBody,
    createElement: tag => makeFakeEl(tag),
    getElementById: id => styleTags.get(id) || null,
    // Simulate new Antigravity DOM: NO <main>, only [data-testid="customizations-marketplace"]
    querySelector: sel => (sel === '[data-testid="customizations-marketplace"]' ? mpContainer : null),
    querySelectorAll: sel => (sel.includes('[role="dialog"]') ? [dialogContainer] : []),
    createTreeWalker(root) {
      const list = nodesByRoot.get(root) || [];
      let idx = 0;
      return { nextNode: () => (idx < list.length ? list[idx++] : null) };
    }
  };

  let endpointReady = false;
  const batches = [];
  const mod = createMarketplaceTranslateModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    STATIC_MARKETPLACE_DICT: Object.freeze({ 'Identity Stay Same': 'Identity Stay Same' }),
    shouldTranslateMarketplaceText,
    ensureStyleTag(id) {
      styleTags.set(id, { remove() { styleTags.delete(id); } });
    },
    getSettings: () => settings,
    async translateMarketplaceBatch(batch) {
      batches.push([...batch]);
      if (!endpointReady) return { ok: false, translations: {} };
      return {
        ok: true,
        translations: {
          'Deploy full-stack web apps with zero configuration.': '零配置部署全栈 Web 应用。',
          'Configure project workflows and review generated guides.': '配置项目工作流并审阅生成的指南。',
          'See the workflow guide': '查看工作流指南'
        }
      };
    }
  });

  try {
    mod.mount();
    await new Promise(r => setTimeout(r, 340));

    // Cold start failed (ok: false) — should have attempted BOTH page + dialog + reassembled split link, excluding sidebar, split URL & identity dict
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].sort(), [
      'Configure project workflows and review generated guides.',
      'Deploy full-stack web apps with zero configuration.',
      'See the workflow guide'
    ]);
    assert.equal(pageNode.nodeValue, 'Deploy full-stack web apps with zero configuration.');
    assert.equal(dialogNode.nodeValue, 'Configure project workflows and review generated guides.');
    assert.equal(splitLinkNode.nodeValue, 'See the workflow guid');
    assert.equal(tailTextNode.nodeValue, 'e');

    // Sidecar endpoint becomes ready -> onEndpointReady must clear cooldown and immediately retry
    endpointReady = true;
    mod.onEndpointReady();
    await new Promise(r => setTimeout(r, 340));

    assert.equal(batches.length, 2);
    assert.equal(pageNode.nodeValue, '零配置部署全栈 Web 应用。');
    assert.equal(dialogNode.nodeValue, '配置项目工作流并审阅生成的指南。');
    // Reassembled split external link is translated cleanly while preserving the trailing nowrap span
    assert.equal(splitLinkNode.nodeValue, '查看工作流指');
    assert.equal(tailTextNode.nodeValue, '南');
    // Reassembled split GitHub URL is recognized as a URL and untouched
    assert.equal(ghLeadText.nodeValue, 'h');
    assert.equal(splitGhUrlNode.nodeValue, 'ttps://github.com/org/rep');
    assert.equal(ghTailText.nodeValue, 'o');
    assert.equal(sidebarNode.nodeValue, 'This sidebar conversation title must never be translated.');
    assert.equal(identityNode.nodeValue, 'Identity Stay Same');

    // Unchanged/untranslatable text returned under ok:true must NOT trigger periodic polling retries
    const unchangedNode = {
      isConnected: true,
      nodeValue: 'Cloudflare Workers Durable Objects',
      parentElement: mpContainer
    };
    nodesByRoot.get(mpContainer).push(unchangedNode);
    mod.onSettingsChange(settings);
    await new Promise(r => setTimeout(r, 340));
    const countAfterUnchanged = batches.length;
    assert.equal(countAfterUnchanged, 3);
    // Re-triggering scan must NOT re-request the skipped item
    mod.onSettingsChange(settings);
    await new Promise(r => setTimeout(r, 340));
    assert.equal(batches.length, countAfterUnchanged);

    // Dispose must cleanly restore the split external link back to its exact original head + tail
    mod.dispose();
    assert.equal(splitLinkNode.nodeValue, 'See the workflow guid');
    assert.equal(tailTextNode.nodeValue, 'e');
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
    globalThis.location = origLoc;
    globalThis.NodeFilter = origNodeFilter;
    globalThis.MutationObserver = origMO;
  }
});

test('marketplace-translator AI mode: strictly uses AI without Google fallback, isolates AI cache, and keeps product names verbatim', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-mp-ai-'));
  const googleCachePath = join(tmpDir, 'google-cache.json');
  const aiCachePath = join(tmpDir, 'ai-cache.json');
  try {
    const s1 = 'Build a populated engineering home in Notion where next actions are clear.';
    const s2 = 'Deploy and manage Cloudflare Workers with zero configuration.';

    // parseAiTranslationJson handles fenced markdown JSON and noisy wrappers
    assert.deepEqual(parseAiTranslationJson('```json\n{"0":"测试"}\n```'), { '0': '测试' });
    assert.deepEqual(parseAiTranslationJson('结果如下：{"0":"通过"} 完毕'), { '0': '通过' });

    const fakeResolved = {
      ok: true,
      providerId: 'prov_test',
      providerName: 'Test Gemini',
      protocol: 'gemini',
      model: 'gemini-4-hydrogen'
    };

    // 1. AI mode translates s1 via AI; omitted s2 does NOT fall back to Google Translate
    let aiCalls = 0;
    let googleFetchCalls = 0;
    const res1 = await translateMarketplaceBatch([s1, s2], {
      cachePath: googleCachePath,
      aiCachePath,
      translateModel: '',
      resolveProvider: async () => fakeResolved,
      completeFn: async () => {
        aiCalls += 1;
        return { text: JSON.stringify({ '0': '在 Notion 中构建内容充实、下一步行动清晰的工程主页。' }) };
      },
      fetcher: async () => {
        googleFetchCalls += 1;
        throw new Error('AI mode must never fall back to Google Translate');
      }
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.engine, 'ai');
    assert.equal(aiCalls, 1);
    assert.equal(googleFetchCalls, 0);
    assert.equal(res1.translations[s1], '在 Notion 中构建内容充实、下一步行动清晰的工程主页。');
    assert.equal(res1.translations[s2], undefined);

    // Verify AI cache stores ONLY AI-translated s1, and Google cache file was NOT created
    const persistedAi = loadTranslationCache(aiCachePath);
    assert.equal(persistedAi[s1], '在 Notion 中构建内容充实、下一步行动清晰的工程主页。');
    assert.equal(persistedAi[s2], undefined);
    assert.equal(existsSync(googleCachePath), false, 'AI mode must NOT create or write Google cache file');

    // 2. Second AI call for s1 hits AI disk cache with ZERO AI or Google calls
    const res2 = await translateMarketplaceBatch([s1], {
      cachePath: googleCachePath,
      aiCachePath,
      translateModel: '',
      resolveProvider: async () => fakeResolved,
      completeFn: async () => {
        aiCalls += 1;
        return { text: '{}' };
      }
    });
    assert.equal(res2.engine, 'ai');
    assert.equal(aiCalls, 1);
    assert.equal(res2.translations[s1], '在 Notion 中构建内容充实、下一步行动清晰的工程主页。');

    // 3. Explicit 'google' mode skips AI completely and writes/reads Google cache
    const resGoogle = await translateMarketplaceBatch([s1], {
      cachePath: googleCachePath,
      aiCachePath,
      translateModel: 'google',
      resolveProvider: async () => { throw new Error('must not resolve provider in google mode'); },
      fetcher: async () => ({
        ok: true,
        json: async () => [[['在 Notion 中构建清晰的工程主页。', s1]]]
      })
    });
    assert.equal(resGoogle.engine, 'google');
    assert.equal(resGoogle.translations[s1], '在 Notion 中构建清晰的工程主页。');
    assert.equal(existsSync(googleCachePath), true);

    // 4. AI intentionally keeping product/model names verbatim succeeds cleanly with ZERO Google calls
    let fallbackHit = 0;
    const resKept = await translateMarketplaceBatch(
      ['Gemini Live 1', 'Gemini Live Duplex 1', 'Build low-latency voice apps with'],
      {
        cachePath: googleCachePath,
        aiCachePath,
        translateModel: '',
        resolveProvider: async () => fakeResolved,
        completeFn: async () => ({
          text: JSON.stringify({
            '0': 'Gemini Live 1',
            '1': 'Gemini Live Duplex 1',
            '2': '构建低延迟语音应用，支持'
          })
        }),
        fetcher: async () => {
          fallbackHit += 1;
          throw new Error('kept-original product names must never fall back to Google');
        }
      }
    );
    assert.equal(resKept.ok, true);
    assert.equal(resKept.engine, 'ai');
    assert.equal(fallbackHit, 0);
    assert.equal(resKept.translations['Gemini Live 1'], undefined);
    assert.equal(resKept.translations['Build low-latency voice apps with'], '构建低延迟语音应用，支持');

    // 5. Settings validation accepts '', 'google', and 'prov::model', rejects invalid strings
    assert.equal(normalizeSettings({ betterUi: { marketplaceTranslateModel: '' } }).betterUi.marketplaceTranslateModel, '');
    assert.equal(normalizeSettings({ betterUi: { marketplaceTranslateModel: 'google' } }).betterUi.marketplaceTranslateModel, 'google');
    assert.equal(
      normalizeSettings({ betterUi: { marketplaceTranslateModel: 'prov_1::gemini-4-hydrogen' } }).betterUi.marketplaceTranslateModel,
      'prov_1::gemini-4-hydrogen'
    );
    assert.equal(
      normalizeSettings({ betterUi: { marketplaceTranslateModel: 'bad model without sep' } }).betterUi.marketplaceTranslateModel,
      ''
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('title-generator: loadPowertoolsProxyFetcher loads Powertools proxy fetcher or falls back cleanly to global fetch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pt-proxy-'));
  const libDir = join(dir, 'lib');
  mkdirSync(libDir, { recursive: true });
  try {
    // Missing proxy.mjs falls back cleanly to globalThis.fetch
    const fallbackFn = await loadPowertoolsProxyFetcher({ ptPluginDir: join(dir, 'nonexistent') });
    assert.equal(fallbackFn, globalThis.fetch);

    // Present proxy.mjs with createProxyFetcher returns custom proxy-aware fetcher
    writeFileSync(join(libDir, 'proxy.mjs'), `
export function createProxyFetcher() {
  return async url => ({ ok: true, json: async () => [[['代理翻译成功。', String(url)]]] });
}
`, 'utf8');
    const proxyFn = await loadPowertoolsProxyFetcher({ ptPluginDir: dir });
    assert.notEqual(proxyFn, globalThis.fetch);
    const res = await translateMarketplaceBatch(['Translate this sentence via proxy.'], {
      translateModel: 'google',
      ptPluginDir: dir
    });
    assert.equal(res.translations['Translate this sentence via proxy.'], '代理翻译成功。');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quick-polish: CSS clears native inline mask-image on non-collapsed user message bubbles', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  let injectedCss = '';
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    querySelectorAll: () => []
  };
  const mod = createQuickPolishModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    ensureStyleTag(_id, css) { injectedCss = css; },
    getSettings: () => normalizeSettings(DEFAULT_SETTINGS),
    subscribeMutations: () => () => {}
  });
  try {
    mod.mount();
    assert.match(injectedCss, /:not\(\[data-ptmod-collapsed="true"\]\)[\s\S]*mask-image:\s*none\s*!important/);
    assert.match(injectedCss, /\[data-ptmod-collapsed="true"\][\s\S]*mask-image:\s*linear-gradient/);
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});

test('sidebar-quota: does not hide Powertools overview-quota and stops polling timer when disabled', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origLoc = globalThis.location;
  const origSetInt = globalThis.setInterval;
  const origClearInt = globalThis.clearInterval;

  let activeIntervals = 0;
  let nextIntId = 1;
  const liveIntervals = new Set();
  globalThis.setInterval = () => {
    const id = nextIntId++;
    liveIntervals.add(id);
    activeIntervals = liveIntervals.size;
    return id;
  };
  globalThis.clearInterval = id => {
    liveIntervals.delete(id);
    activeIntervals = liveIntervals.size;
  };

  let injectedCss = '';
  globalThis.location = { pathname: '/c/1', search: '' };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  };

  let settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: true });
  const mod = createSidebarQuotaModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    ensureStyleTag(_id, css) { injectedCss = css; },
    walkReactFiber() {},
    getSettings: () => settings,
    getQuotaSnapshot: () => null,
    subscribeMutations: () => () => {}
  });
  try {
    mod.mount();
    assert.doesNotMatch(injectedCss, /overview-quota/);
    assert.equal(activeIntervals, 1, 'Should use a single consolidated 60s polling interval');

    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: false });
    mod.onSettingsChange(settings);
    assert.equal(activeIntervals, 0, 'Disabling sidebarQuotaEnabled must stop polling interval');

    settings = normalizeSettings({ ...DEFAULT_SETTINGS, sidebarQuotaEnabled: true });
    mod.onSettingsChange(settings);
    assert.equal(activeIntervals, 1, 'Re-enabling sidebarQuotaEnabled must restart polling interval');
  } finally {
    mod.dispose();
    assert.equal(activeIntervals, 0);
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.location = origLoc;
    globalThis.setInterval = origSetInt;
    globalThis.clearInterval = origClearInt;
  }
});

test('marketplace-translate: MutationObserver ignores sidebar & Powertools mutations on /customizations', async () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;
  const origNodeFilter = globalThis.NodeFilter;
  const origMO = globalThis.MutationObserver;

  let moCallback = null;
  let scanWalks = 0;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.MutationObserver = class {
    constructor(cb) { moCallback = cb; }
    observe() {}
    disconnect() {}
  };
  globalThis.location = { pathname: '/customizations', search: '' };
  const fakeBody = {
    nodeType: 1,
    tagName: 'BODY',
    children: [],
    appendChild(c) { this.children.push(c); return c; },
    querySelectorAll: () => []
  };
  globalThis.document = {
    documentElement: {},
    body: fakeBody,
    createElement: () => ({
      nodeType: 1, style: {}, dataset: {}, children: [],
      setAttribute() {}, getAttribute: () => null, removeAttribute() {}, hasAttribute: () => false,
      appendChild(c) { this.children.push(c); return c; },
      addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], remove() {},
      contains: () => false
    }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createTreeWalker() {
      scanWalks += 1;
      return { nextNode: () => null };
    }
  };

  const mod = createMarketplaceTranslateModule({
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    STATIC_MARKETPLACE_DICT: Object.freeze({}),
    shouldTranslateMarketplaceText,
    ensureStyleTag() {},
    getSettings: () => normalizeSettings(DEFAULT_SETTINGS),
    translateMarketplaceBatch: async () => ({ ok: true, translations: {} })
  });
  try {
    mod.mount();
    await new Promise(r => setTimeout(r, 150));
    const initialWalks = scanWalks;
    assert.ok(moCallback, 'MutationObserver should be active on /customizations');

    // Sidebar & Powertools mutations must NOT schedule extra scans
    const sidebarTarget = { nodeType: 1, closest: sel => (sel.includes('.bg-sidebar') ? {} : null) };
    const ptTarget = { nodeType: 1, closest: sel => (sel.includes('[data-agy-powertools-root]') ? {} : null) };
    moCallback([{ type: 'childList', target: sidebarTarget }, { type: 'characterData', target: ptTarget }]);
    await new Promise(r => setTimeout(r, 150));
    assert.equal(scanWalks, initialWalks, 'Ignored sidebar/Powertools mutations must not trigger re-scan');
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
    globalThis.location = origLoc;
    globalThis.NodeFilter = origNodeFilter;
    globalThis.MutationObserver = origMO;
  }
});

test('settings-page: mounts Agy++ tab and hides/restores native pane cleanly on dispose', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origCreateKit = globalThis.createSettingsUiKit;
  globalThis.createSettingsUiKit = createSettingsUiKit;

  function makeEl(tag, attrs = {}) {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const listeners = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      children: [],
      style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
      dataset: {},
      parentElement: null,
      isConnected: true,
      _text: '',
      value: '',
      disabled: false,
      get firstChild() { return el.children[0] || null; },
      get firstElementChild() { return el.children[0] || null; },
      get textContent() { return el._text; },
      set textContent(v) { el._text = String(v ?? ''); if (v === '') el.children.length = 0; },
      get className() { return attrMap.get('class') || ''; },
      set className(v) { attrMap.set('class', String(v || '')); },
      classList: {
        toggle(c, force) {
          const set = new Set((attrMap.get('class') || '').split(/\s+/).filter(Boolean));
          if (force === undefined ? !set.has(c) : force) set.add(c);
          else set.delete(c);
          attrMap.set('class', [...set].join(' '));
        }
      },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      removeAttribute(k) { attrMap.delete(k); },
      hasAttribute(k) { return attrMap.has(k); },
      appendChild(c) { c.parentElement = el; c.isConnected = true; el.children.push(c); return c; },
      removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentElement = null; },
      insertBefore(n, ref) {
        n.parentElement = el; n.isConnected = true;
        const i = el.children.indexOf(ref);
        if (i >= 0) el.children.splice(i, 0, n); else el.children.push(n);
        return n;
      },
      remove() { if (el.parentElement) el.parentElement.removeChild(el); el.isConnected = false; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
      click() { listeners.get('click')?.({ preventDefault() {}, stopPropagation() {}, target: el }); },
      contains(other) { let c = other; while (c) { if (c === el) return true; c = c.parentElement; } return false; },
      closest() { return null; },
      getBoundingClientRect() { return { width: 500, height: 600, left: 0, top: 0, right: 500, bottom: 600 }; },
      querySelector(sel) {
        if (sel.includes('settings-nav-item-AgyPlus')) {
          const walk = n => {
            if (n.getAttribute?.('data-testid') === 'settings-nav-item-AgyPlus') return n;
            for (const ch of n.children || []) { const r = walk(ch); if (r) return r; }
            return null;
          };
          return walk(el);
        }
        return null;
      },
      querySelectorAll: () => []
    };
    return el;
  }

  const rootWrap = makeEl('div');
  const sb = makeEl('div', { 'data-testid': 'settings-sidebar' });
  const scrollList = makeEl('div');
  sb.appendChild(scrollList);
  const rightPane = makeEl('div');
  const nativeContent = makeEl('div', { 'data-testid': 'native-settings-content' });
  rightPane.appendChild(nativeContent);
  rootWrap.appendChild(sb);
  rootWrap.appendChild(rightPane);

  globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  globalThis.document = {
    body: rootWrap,
    addEventListener() {},
    removeEventListener() {},
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    getElementById: () => null,
    querySelector: sel => (sel === '[data-testid="settings-sidebar"]' ? sb : null),
    querySelectorAll: () => []
  };

  const mod = createSettingsPageModule({
    version: '1.0.0',
    FONT_BOUNDS: { sans: { min: 11, max: 22, step: 0.5, default: 15 }, code: { min: 10, max: 20, step: 0.5, default: 13 } },
    AGY_PANEL_ATTR: 'data-agy-ext-root',
    AGY_PANEL_ID: 'agy-powertools-mods-agy-plus',
    ensureStyleTag() {},
    positionFixedOverlay() {},
    subscribeMutations: () => () => {},
    getSettings: () => normalizeSettings(DEFAULT_SETTINGS),
    getAvailableModels: () => [],
    updateSettings() {}
  });
  try {
    mod.mount();
    const navBtn = sb.querySelector('[data-testid="settings-nav-item-AgyPlus"]');
    assert.ok(navBtn, 'Should mount Agy++ settings nav button');
    navBtn.click();
    assert.equal(nativeContent.getAttribute('data-ptmod-native-pane-hidden'), '1');

    mod.dispose();
    assert.equal(nativeContent.getAttribute('data-ptmod-native-pane-hidden'), null);
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.createSettingsUiKit = origCreateKit;
  }
});
