import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadTranslationCache, translateMarketplaceBatch } from '../lib/marketplace-translator.mjs';
import { shouldTranslateMarketplaceText, STATIC_MARKETPLACE_DICT } from '../lib/marketplace-shared.mjs';
import { DEFAULT_SETTINGS } from '../lib/settings.mjs';
import {
  buildRendererBundle,
  createSidecarApiServer,
  loadSettings,
  readLatestQuotaSnapshot,
  readPowertoolsPasteConfig,
  saveSettings
} from '../sidecars/agy-plus/main.mjs';

test('sidecar settings: atomic save auto-creates missing dataDir + fallback to .bak when primary is corrupted', () => {
  const dir = join(tmpdir(), `agy-plus-settings-test-${Date.now()}`, 'nested');
  try {
    const saved = saveSettings({ sansFontSize: 17, betterUi: { titleModel: 'prov_demo::gemini-4-hydrogen' } }, dir);
    assert.equal(saved.sansFontSize, 17);
    assert.equal(saved.betterUi.titleModel, 'prov_demo::gemini-4-hydrogen');
    assert.equal(loadSettings(dir).sansFontSize, 17);

    // Corrupt primary file; loadSettings must fall back cleanly to .bak
    writeFileSync(join(dir, 'settings.json'), '{not valid json', 'utf8');
    const recovered = loadSettings(dir);
    assert.equal(recovered.sansFontSize, 17);
    assert.equal(recovered.betterUi.titleModel, 'prov_demo::gemini-4-hydrogen');
  } finally {
    rmSync(join(dir, '..'), { recursive: true, force: true });
  }
});

test('sidecar quota snapshot: selects latest observedAt across multiple accounts and handles corrupt JSON', () => {
  const dir = join(tmpdir(), `agy-plus-quota-test-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const qPath = join(dir, 'quota-snapshots.json');
  try {
    writeFileSync(qPath, JSON.stringify({
      old: {
        observedAt: 1000,
        groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.9, remainingPercent: 90, resetAt: 5000 }] }]
      },
      latest: {
        observedAt: 2000,
        groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.55, remainingPercent: 55, resetAt: 9000 }] }]
      }
    }), 'utf8');
    const snap = readLatestQuotaSnapshot(qPath);
    assert.equal(snap.observedAt, 2000);
    assert.equal(snap.groups[0].buckets[0].remainingPercent, 55);

    writeFileSync(qPath, 'corrupt{{{', 'utf8');
    assert.equal(readLatestQuotaSnapshot(qPath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sidecar buildRendererBundle: caches hash cleanly, compiles all 9 active modules', () => {
  const a = buildRendererBundle({ apiOrigin: 'http://127.0.0.1:1', apiToken: 't', settings: DEFAULT_SETTINGS });
  const b = buildRendererBundle({ apiOrigin: 'http://127.0.0.1:2', apiToken: 't2', settings: DEFAULT_SETTINGS });
  assert.equal(a.hash, b.hash);
  assert.doesNotThrow(() => new Function(a.expr));
  for (const name of [
    'createTypographyModule',
    'createSettingsPageModule',
    'createPasteModeModule',
    'createContextMenuModule',
    'createSidebarQuotaModule',
    'createQuickPolishModule',
    'createSidebarColoringModule',
    'createTitleRegeneratorModule',
    'createMarketplaceTranslateModule'
  ]) {
    assert.match(a.expr, new RegExp(name));
  }
  assert.doesNotMatch(a.expr, /createNativeI18nOverlayModule/);
});

test('marketplace-shared: deduplicated single-source dict & consistent filtering', () => {
  assert.equal(STATIC_MARKETPLACE_DICT['Installed'], '已安装');
  assert.equal(STATIC_MARKETPLACE_DICT['Search plugins...'], '搜索插件…');
  assert.equal(STATIC_MARKETPLACE_DICT['Search plugins…'], '搜索插件…');
  assert.equal(shouldTranslateMarketplaceText('Search plugins...'), true);
  assert.equal(shouldTranslateMarketplaceText('Cloudflare'), false);
});

test('sidecar HTTP API: auth, settings validation, 413 oversized body, null body safety & translate cache clear race', async () => {
  const dir = join(tmpdir(), `agy-plus-http-test-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const cachePath = join(dir, 'marketplace-i18n-cache.json');
  writeFileSync(cachePath, JSON.stringify({
    'Previously cached marketplace sentence.': '先前缓存的市场句子。'
  }), 'utf8');

  const token = 'test-secret-token-123456';
  const savedEvents = [];
  let releaseTranslate;
  const translateStarted = new Promise(resolve => {
    releaseTranslate = resolve;
  });
  let finishTranslate;

  const server = createSidecarApiServer({
    apiToken: token,
    dataDir: dir,
    ptDataDir: dir,
    marketplaceCachePath: cachePath,
    onSettingsSaved: next => savedEvents.push(next),
    translateBatchFn: (texts, opts) => translateMarketplaceBatch(texts, {
      ...opts,
      translateModel: 'google',
      fetcher: async () => {
        releaseTranslate();
        await new Promise(resolve => { finishTranslate = resolve; });
        return {
          ok: true,
          json: async () => [[['新翻译的插件简介句子。', 'Fresh marketplace plugin description sentence.']]]
        };
      }
    }),
    openExternalFn: rawUrl => {
      try {
        const u = new URL(String(rawUrl || ''));
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        return false;
      }
    }
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  try {
    // 1. OPTIONS preflight & 401 unauthorized
    const optRes = await fetch(`${origin}/api/settings`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);

    const noAuth = await fetch(`${origin}/api/settings`);
    assert.equal(noAuth.status, 401);

    const badAuth = await fetch(`${origin}/api/settings`, { headers: { Authorization: 'Bearer wrong' } });
    assert.equal(badAuth.status, 401);

    // 2. Settings POST validation (valid, invalid JSON, non-object JSON, >64KB 413)
    const okSet = await fetch(`${origin}/api/settings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sansFontSize: 16.5 })
    });
    assert.equal(okSet.status, 200);
    const okData = await okSet.json();
    assert.equal(okData.settings.sansFontSize, 16.5);
    assert.equal(savedEvents.length, 1);

    const badJson = await fetch(`${origin}/api/settings`, {
      method: 'POST',
      headers: authHeaders,
      body: '{invalid'
    });
    assert.equal(badJson.status, 400);

    for (const nonObj of ['null', '[]', '"text"', '123']) {
      const r = await fetch(`${origin}/api/settings`, {
        method: 'POST',
        headers: authHeaders,
        body: nonObj
      });
      assert.equal(r.status, 400, `Expected 400 for non-object body ${nonObj}`);
    }

    const huge = await fetch(`${origin}/api/settings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ pad: 'a'.repeat(80 * 1024) })
    });
    assert.equal(huge.status, 413);
    assert.equal(huge.headers.get('connection'), 'close');

    // 3. POST /api/regenerate-title with JSON null body must NOT crash with 500
    const nullRegen = await fetch(`${origin}/api/regenerate-title`, {
      method: 'POST',
      headers: authHeaders,
      body: 'null'
    });
    assert.equal(nullRegen.status, 200);
    const nullRegenData = await nullRegen.json();
    assert.equal(nullRegenData.ok, false);
    assert.equal(nullRegenData.error, 'missing-conversation-id');

    // 4. Concurrent /api/translate-batch + /api/translate-cache/clear must NOT resurrect cleared cache
    const batchPromise = fetch(`${origin}/api/translate-batch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ texts: ['Fresh marketplace plugin description sentence.'] })
    });
    await translateStarted;

    const clearRes = await fetch(`${origin}/api/translate-cache/clear`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(clearRes.status, 200);

    finishTranslate();
    const batchRes = await batchPromise;
    assert.equal(batchRes.status, 200);
    const batchData = await batchRes.json();
    assert.equal(
      batchData.translations['Fresh marketplace plugin description sentence.'],
      '新翻译的插件简介句子。'
    );
    // Disk cache must remain empty (neither old entry nor stale pre-clear entry resurrected)
    assert.deepEqual(loadTranslationCache(cachePath), {});

    // 5. /api/open-external rejects unsafe schemes & unknown route returns 404
    const badExt = await fetch(`${origin}/api/open-external`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: 'javascript:alert(1)' })
    });
    assert.equal(badExt.status, 400);

    const notFound = await fetch(`${origin}/api/does-not-exist`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sidecar readPowertoolsPasteConfig: reads pasteCollapse toggle & clamped threshold cleanly', () => {
  const dir = join(tmpdir(), `agy-plus-pt-paste-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, 'settings.json');
  try {
    assert.deepEqual(readPowertoolsPasteConfig(p), { pasteCollapse: false, pasteCollapseThreshold: 2000 });

    writeFileSync(p, JSON.stringify({ enabled: true, pasteCollapse: true, pasteCollapseThreshold: 1200 }), 'utf8');
    assert.deepEqual(readPowertoolsPasteConfig(p), { pasteCollapse: true, pasteCollapseThreshold: 1200 });

    writeFileSync(p, JSON.stringify({ enabled: false, pasteCollapse: true, pasteCollapseThreshold: 500 }), 'utf8');
    assert.deepEqual(readPowertoolsPasteConfig(p), { pasteCollapse: false, pasteCollapseThreshold: 500 });

    writeFileSync(p, JSON.stringify({ enabled: true, pasteCollapse: true, pasteCollapseThreshold: 50 }), 'utf8');
    assert.deepEqual(readPowertoolsPasteConfig(p), { pasteCollapse: true, pasteCollapseThreshold: 200 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
