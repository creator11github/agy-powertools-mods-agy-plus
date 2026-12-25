import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { shouldTranslateMarketplaceText, STATIC_MARKETPLACE_DICT } from '../lib/marketplace-shared.mjs';
import { DEFAULT_SETTINGS } from '../lib/settings.mjs';
import {
  buildRendererBundle,
  loadSettings,
  readLatestQuotaSnapshot,
  saveSettings
} from '../sidecars/agy-plus/main.mjs';

test('sidecar settings: atomic save + fallback to .bak when primary is corrupted', () => {
  const dir = join(tmpdir(), `agy-plus-settings-test-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    const saved = saveSettings({ sansFontSize: 17, betterUi: { titleModel: 'flash' } }, dir);
    assert.equal(saved.sansFontSize, 17);
    assert.equal(saved.betterUi.titleModel, 'flash');
    assert.equal(loadSettings(dir).sansFontSize, 17);

    // Corrupt primary file; loadSettings must fall back cleanly to .bak
    writeFileSync(join(dir, 'settings.json'), '{not valid json', 'utf8');
    const recovered = loadSettings(dir);
    assert.equal(recovered.sansFontSize, 17);
    assert.equal(recovered.betterUi.titleModel, 'flash');
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
