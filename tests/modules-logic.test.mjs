import assert from 'node:assert/strict';
import test from 'node:test';
import { formatI18nTemplate } from '../lib/i18n-overlay.mjs';
import { translateMarketplaceBatch } from '../lib/marketplace-translator.mjs';
import { positionFixedOverlay } from '../lib/modules/dom-utils.js';
import { createNativeI18nOverlayModule } from '../lib/modules/native-i18n-overlay.js';
import { DEFAULT_SETTINGS } from '../lib/settings.mjs';
import { regenerateConversationTitle } from '../lib/title-generator.mjs';
import { buildI18nPreloadScript, buildRendererBundle } from '../sidecars/agy-plus/main.mjs';

test('title-generator: rejects overwrite when empty originalTitle is manually renamed during generation', async () => {
  const sampleJsonl = [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\n测试空原标题保护\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: '已完成处理。' })
  ].join('\n');

  let getCount = 0;
  let overwrote = false;
  let deleted = false;
  const res = await regenerateConversationTitle('c-empty', {
    callService: async (m, body) => {
      if (m === 'GetConversation' && body.conversationId === 'c-empty') {
        getCount += 1;
        return {
          state: { runState: 'RUN_STATE_IDLE' },
          annotations: { title: getCount === 1 ? '' : '用户刚起的新标题' }
        };
      }
      if (m === 'CreateConversation') return { conversation: { id: 'temp-empty' } };
      if (m === 'GetConversation' && body.conversationId === 'temp-empty') {
        return { state: { runState: 'RUN_STATE_IDLE' } };
      }
      if (m === 'UpdateConversation') overwrote = true;
      if (m === 'DeleteConversation' && body.conversationId === 'temp-empty') deleted = true;
      return {};
    },
    readTranscript: cid => cid === 'temp-empty'
      ? JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'AI 自动标题' })
      : sampleJsonl,
    sleep: async () => {}
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'changed');
  assert.equal(overwrote, false);
  assert.equal(deleted, true);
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

test('native-i18n-overlay: wraps chrome.i18n.getMessage, respects custom-i18n priority, and restores descriptor on dispose', async () => {
  const origChrome = globalThis.chrome;
  const origCustom = globalThis.__agyCustomI18n;
  const origLang = globalThis.__agyInitialSettings;

  const baseMessages = {
    '100': 'Original dynamic $1',
    '200': 'Runs on this machine'
  };
  const origGetMessage = (id, subs) => {
    const raw = baseMessages[id] || '';
    return Array.isArray(subs) ? raw.replace('$1', subs[0] || '') : raw;
  };
  globalThis.chrome = { i18n: { getMessage: origGetMessage } };
  globalThis.__agyCustomI18n = [['Runs on this machine', '自定义本机运行']];
  globalThis.__agyInitialSettings = { language: 'zh-CN' };

  try {
    const mod = createNativeI18nOverlayModule({
      getSettings: () => DEFAULT_SETTINGS,
      formatI18nTemplate,
      fetchI18nOverlay: async () => ({
        ok: true,
        entries: {
          '100': '中文动态 $1！',
          '200': '在本机运行'
        }
      })
    });
    mod.mount();
    await mod.reloadOverlay();

    assert.equal(globalThis.chrome.i18n.getMessage('100', ['ABC']), '中文动态 ABC！');
    assert.equal(globalThis.chrome.i18n.getMessage('200'), '自定义本机运行');

    mod.dispose();
    assert.equal(globalThis.chrome.i18n.getMessage, origGetMessage);
    assert.equal(globalThis.chrome.i18n.getMessage('100', ['ABC']), 'Original dynamic ABC');
  } finally {
    globalThis.chrome = origChrome;
    globalThis.__agyCustomI18n = origCustom;
    globalThis.__agyInitialSettings = origLang;
  }
});

test('native-i18n-overlay: uses getInitialI18nOverlay synchronously without calling fetchI18nOverlay', () => {
  const origChrome = globalThis.chrome;
  const origLang = globalThis.__agyInitialSettings;
  let fetchCalls = 0;

  globalThis.chrome = { i18n: { getMessage: id => (id === '8510920390062116456' ? 'Find' : '') } };
  globalThis.__agyInitialSettings = { language: 'zh-CN' };

  try {
    const mod = createNativeI18nOverlayModule({
      getSettings: () => DEFAULT_SETTINGS,
      formatI18nTemplate,
      getInitialI18nOverlay: () => ({ '8510920390062116456': '查找' }),
      fetchI18nOverlay: async () => { fetchCalls += 1; return { ok: true, entries: {} }; }
    });
    mod.mount();
    assert.equal(globalThis.chrome.i18n.getMessage('8510920390062116456'), '查找');
    assert.equal(fetchCalls, 0);
    mod.dispose();
  } finally {
    globalThis.chrome = origChrome;
    globalThis.__agyInitialSettings = origLang;
  }
});

test('buildI18nPreloadScript: intercepts chrome.i18n assignment, hands off cleanly without double-wrap, and restores original on dispose', () => {
  const origChrome = globalThis.chrome;
  const origInstalled = globalThis.__agyPlusPreloadInstalled;
  const origLang = globalThis.__agyInitialSettings;

  delete globalThis.__agyPlusPreloadInstalled;
  globalThis.chrome = {};
  globalThis.__agyInitialSettings = { language: 'zh-CN' };

  try {
    assert.equal(buildI18nPreloadScript({}, true), '');
    assert.equal(buildI18nPreloadScript({ '8510920390062116456': '查找' }, false), '');

    const preloadSrc = buildI18nPreloadScript({
      '8510920390062116456': '查找',
      '8020515995033745951': '等待 $1'
    }, true);
    assert.doesNotThrow(() => new Function(preloadSrc));
    new Function(preloadSrc)();

    const rawOrig = (id, subs) => {
      if (id === '8510920390062116456') return 'Find';
      if (id === '8020515995033745951') return `Waiting on ${subs?.[0] || ''}`;
      return '';
    };
    globalThis.chrome.i18n = { getMessage: rawOrig };

    // Preload wrapper intercepts immediately on assignment
    assert.equal(globalThis.chrome.i18n.getMessage('8510920390062116456'), '查找');
    assert.equal(globalThis.chrome.i18n.getMessage('8020515995033745951', ['1 subagent']), '等待 1 个子智能体');
    assert.equal(globalThis.chrome.i18n.getMessage.__agyPlusPreloadOrig, rawOrig);

    // Formal module unwraps preload marker and restores true rawOrig on dispose
    const mod = createNativeI18nOverlayModule({
      getSettings: () => DEFAULT_SETTINGS,
      formatI18nTemplate,
      getInitialI18nOverlay: () => ({ '8510920390062116456': '查找', '8020515995033745951': '等待 $1' })
    });
    mod.mount();
    assert.equal(globalThis.chrome.i18n.getMessage.name, 'agyPlusGetMessage');
    assert.equal(globalThis.chrome.i18n.getMessage('8510920390062116456'), '查找');

    mod.dispose();
    assert.equal(globalThis.chrome.i18n.getMessage, rawOrig);
    assert.equal(globalThis.chrome.i18n.getMessage('8510920390062116456'), 'Find');
  } finally {
    globalThis.chrome = origChrome;
    globalThis.__agyPlusPreloadInstalled = origInstalled;
    globalThis.__agyInitialSettings = origLang;
  }
});

test('buildRendererBundle: compiles valid JS when initialI18nOverlay is inlined', () => {
  const { hash, expr } = buildRendererBundle({
    apiOrigin: 'http://127.0.0.1:12345',
    apiToken: 'test-token',
    settings: DEFAULT_SETTINGS,
    initialI18nOverlay: { '8510920390062116456': '查找' }
  });
  assert.equal(hash.length, 16);
  assert.doesNotThrow(() => new Function(expr));
  assert.match(expr, /initialI18nOverlay:\s*\{"8510920390062116456":"查找"\}/);
});
