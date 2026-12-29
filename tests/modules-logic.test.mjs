import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { htmlToMarkdown } from '../lib/html-to-markdown.mjs';
import { translateMarketplaceBatch } from '../lib/marketplace-translator.mjs';
import { positionFixedOverlay } from '../lib/modules/dom-utils.js';
import { createContextMenuModule } from '../lib/modules/context-menu.js';
import { createMarketplaceTranslateModule } from '../lib/modules/marketplace-translate.js';
import { createPasteModeModule } from '../lib/modules/paste-mode.js';
import { createQuickPolishModule } from '../lib/modules/quick-polish.js';
import { createSidebarColoringModule } from '../lib/modules/sidebar-coloring.js';
import { createSidebarQuotaModule } from '../lib/modules/sidebar-quota.js';
import { createTitleRegeneratorModule } from '../lib/modules/title-regenerator.js';
import { shouldTranslateMarketplaceText } from '../lib/marketplace-shared.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs';
import {
  extractCompactTranscriptContext,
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

    // 1. Explicit external http(s) links open unified web link menu
    assert.equal(dispatchCtx(makeEl('a', { href: 'https://github.com/example/repo' }, agentResp)).panel, 'link-context-menu');
    assert.equal(dispatchCtx(makeEl('a', { href: 'http://example.com/docs' }, agentResp)).panel, 'link-context-menu');

    // 2. Relative SPA links, same-origin, .invalid, non-http schemes, and sidebar external links NEVER open web link menu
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

test('paste-mode: yields >=2000-char rich HTML pastes to Powertools pasteCollapse while flattening shorter ones', () => {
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
  const ctx = {
    AGY_COMPOSER_DIRECT: '[data-testid="composer"]',
    AGY_COMPOSER_EXCLUDED: '[data-testid="excluded"]',
    getSettings: () => normalizeSettings({ ...DEFAULT_SETTINGS, enabled: true, codexEditExperienceEnabled: true }),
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
    const short = firePaste('a'.repeat(1999), '<p>hello</p>');
    assert.equal(short.prevented, true);
    assert.equal(short.stopped, true);

    const exact = firePaste('a'.repeat(2000), '<p>hello</p>');
    assert.equal(exact.prevented, false);
    assert.equal(exact.stopped, false);

    const medium = firePaste('a'.repeat(5000), '<p>hello</p>');
    assert.equal(medium.prevented, false);
    assert.equal(medium.stopped, false);
  } finally {
    mod.dispose();
    globalThis.document = origDoc;
  }
});
