import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererRuntime } from '../lib/renderer.js';
import { DEFAULT_SETTINGS, FONT_BOUNDS, normalizeSettings } from '../lib/settings.mjs';

test('settings migration: legacy split toggles migrate to codexEditExperienceEnabled', () => {
  assert.equal(normalizeSettings({ codexContextMenuEnabled: false, pasteModeEnabled: false }).codexEditExperienceEnabled, false);
  assert.equal(normalizeSettings({ codexContextMenuEnabled: true, pasteModeEnabled: false }).codexEditExperienceEnabled, true);
  assert.equal(Object.hasOwn(normalizeSettings({}).betterUi, 'nativeI18nOverlayEnabled'), false);
});

test('renderer runtime: incremental betterUi merge, dispose keepalive flush & stale response guard', async () => {
  const fetchCalls = [];
  let resolveFirst;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: JSON.parse(opts.body || '{}'), keepalive: Boolean(opts.keepalive) });
    if (fetchCalls.length === 1) {
      return new Promise(res => {
        resolveFirst = res;
      });
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({
        settings: normalizeSettings({
          ...DEFAULT_SETTINGS,
          sansFontSize: 18,
          betterUi: { projectColoringEnabled: false, uiPolishEnabled: false }
        })
      })
    });
  };

  try {
    const rt = createRendererRuntime({
      version: '1.0.0',
      initialSettings: DEFAULT_SETTINGS,
      apiOrigin: 'http://127.0.0.1:19999',
      apiToken: 'tok',
      FONT_BOUNDS,
      TYPOGRAPHY_STYLE_ID: 'ptmod-test-typo',
      normalizeSettings,
      buildTypographyCss: () => '',
      hasRichMarkdownStructure: () => false,
      htmlToMarkdown: () => '',
      moduleFactories: []
    });

    // Incremental betterUi updates must merge without wiping sibling keys
    rt.updateSettings({ betterUi: { projectColoringEnabled: false } });
    rt.updateSettings({ betterUi: { uiPolishEnabled: false } });
    assert.equal(rt.getSettings().betterUi.projectColoringEnabled, false);
    assert.equal(rt.getSettings().betterUi.uiPolishEnabled, false);
    assert.equal(rt.getSettings().betterUi.titleRegeneratorEnabled, true);

    // Wait for debounced first persist to fire
    await new Promise(r => setTimeout(r, 200));
    assert.equal(fetchCalls.length, 1);
    assert.deepEqual(fetchCalls[0].body.betterUi, {
      projectColoringEnabled: false,
      uiPolishEnabled: false
    });

    // While first request is still in-flight, user updates sansFontSize
    rt.updateSettings({ sansFontSize: 18 });

    // Stale first response arrives returning old sansFontSize=15; must NOT roll back to 15
    resolveFirst({
      ok: true,
      json: async () => ({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, sansFontSize: 15 }) })
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(rt.getSettings().sansFontSize, 18);

    // dispose() must flush pendingPatch immediately with keepalive: true
    rt.dispose();
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].keepalive, true);
    assert.equal(fetchCalls[1].body.sansFontSize, 18);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('renderer runtime: applyRemoteSettings invalidates stale in-flight persist responses', async () => {
  let resolvePersist;
  const origFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise(res => { resolvePersist = res; });

  try {
    const rt = createRendererRuntime({
      version: '1.0.0',
      initialSettings: DEFAULT_SETTINGS,
      apiOrigin: 'http://127.0.0.1:19999',
      apiToken: 'tok',
      FONT_BOUNDS,
      TYPOGRAPHY_STYLE_ID: 'ptmod-test-typo',
      normalizeSettings,
      buildTypographyCss: () => '',
      hasRichMarkdownStructure: () => false,
      htmlToMarkdown: () => '',
      moduleFactories: []
    });

    rt.updateSettings({ sansFontSize: 16 });
    await new Promise(r => setTimeout(r, 200));
    assert.equal(typeof resolvePersist, 'function');

    // Newer remote settings arrive while the earlier persist request is still in-flight
    rt.applyRemoteSettings({ ...DEFAULT_SETTINGS, sansFontSize: 20 });
    assert.equal(rt.getSettings().sansFontSize, 20);

    // Stale persist response returning sansFontSize=16 must NOT overwrite 20
    resolvePersist({
      ok: true,
      json: async () => ({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, sansFontSize: 16 }) })
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(rt.getSettings().sansFontSize, 20);

    // Unsaved local pendingPatch must not snap back when an older remote broadcast arrives
    rt.updateSettings({ sansFontSize: 18 });
    rt.applyRemoteSettings({ ...DEFAULT_SETTINGS, sansFontSize: 16, codeFontSize: 14 });
    assert.equal(rt.getSettings().sansFontSize, 18);
    assert.equal(rt.getSettings().codeFontSize, 14);

    rt.dispose();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('renderer runtime: shared MutationHub dispatches to subscribers and disconnects on dispose', () => {
  const origMO = globalThis.MutationObserver;
  const origDoc = globalThis.document;
  let disconnected = false;
  let moCallback = null;
  let instanceCount = 0;

  globalThis.MutationObserver = class MockMO {
    constructor(cb) {
      instanceCount += 1;
      moCallback = cb;
    }
    observe() {}
    disconnect() { disconnected = true; }
  };
  globalThis.document = { documentElement: {} };

  try {
    const received = [];
    const rt = createRendererRuntime({
      version: '1.0.0',
      initialSettings: DEFAULT_SETTINGS,
      apiOrigin: '',
      apiToken: '',
      FONT_BOUNDS,
      TYPOGRAPHY_STYLE_ID: 'ptmod-test-typo',
      normalizeSettings,
      buildTypographyCss: () => '',
      hasRichMarkdownStructure: () => false,
      htmlToMarkdown: () => '',
      moduleFactories: [
        ctx => {
          let unsub = null;
          return {
            id: 'sub-a',
            mount() { unsub = ctx.subscribeMutations(r => received.push(['a', r.length])); },
            dispose() { unsub?.(); }
          };
        },
        ctx => {
          let unsub = null;
          return {
            id: 'sub-b',
            mount() { unsub = ctx.subscribeMutations(r => received.push(['b', r.length])); },
            dispose() { unsub?.(); }
          };
        }
      ]
    });

    assert.equal(instanceCount, 1);
    moCallback([{}, {}]);
    assert.deepEqual(received, [['a', 2], ['b', 2]]);
    rt.dispose();
    assert.equal(disconnected, true);
  } finally {
    globalThis.MutationObserver = origMO;
    globalThis.document = origDoc;
  }
});
