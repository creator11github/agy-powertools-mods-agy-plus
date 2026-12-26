import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { shouldTranslateMarketplaceText, STATIC_MARKETPLACE_DICT } from './marketplace-shared.mjs';

export { shouldTranslateMarketplaceText, STATIC_MARKETPLACE_DICT };

const MAX_CACHE_ENTRIES = 4000;
const BATCH_MAX_ITEMS = 18;
const BATCH_MAX_CHARS = 2800;
const SINGLE_CONCURRENCY = 4;

let cacheWriteSeq = 0;

function trimCacheObjectInPlace(cacheObj) {
  const keys = Object.keys(cacheObj);
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const dropCount = keys.length - MAX_CACHE_ENTRIES;
  for (let i = 0; i < dropCount; i++) {
    delete cacheObj[keys[i]];
  }
}

export function loadTranslationCache(cachePath) {
  if (!cachePath || !existsSync(cachePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      trimCacheObjectInPlace(parsed);
      return parsed;
    }
  } catch {}
  return {};
}

function atomicWriteJsonFile(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${++cacheWriteSeq}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  } catch {
    try { unlinkSync(tmp); } catch {}
  }
}

export function saveTranslationCache(cachePath, cacheObj) {
  if (!cachePath) return;
  try {
    const target = cacheObj && typeof cacheObj === 'object' ? cacheObj : {};
    trimCacheObjectInPlace(target);
    atomicWriteJsonFile(cachePath, target);
  } catch {}
}

export function clearTranslationCache(cachePath) {
  if (!cachePath) return;
  atomicWriteJsonFile(cachePath, {});
}

async function fetchGoogleTranslate(text, fetcher = globalThis.fetch, timeoutMs = 8000) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(text)}`;
  const resp = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (!Array.isArray(data?.[0])) return '';
  return data[0].map(seg => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('').trim();
}

async function translateGroup(items, fetcher) {
  if (!items.length) return {};
  if (items.length === 1) {
    try {
      const tr = await fetchGoogleTranslate(items[0], fetcher);
      return tr ? { [items[0]]: tr } : {};
    } catch {
      return {};
    }
  }

  // Try single fast batched HTTP call with unmistakable numeric line markers
  const sep = '\n###AGYSEP99###\n';
  const joined = items.join(sep);
  try {
    const raw = await fetchGoogleTranslate(joined, fetcher, 9000);
    const parts = raw.split(/\s*###\s*AGYSEP99\s*###\s*/i).map(s => s.trim());
    if (parts.length === items.length && parts.every(Boolean)) {
      const out = {};
      for (let i = 0; i < items.length; i++) out[items[i]] = parts[i];
      return out;
    }
  } catch {}

  // Fallback: bounded parallel single-item translation to guarantee zero misalignment
  const out = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      const src = items[idx];
      try {
        const tr = await fetchGoogleTranslate(src, fetcher, 7000);
        if (tr) out[src] = tr;
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: Math.min(SINGLE_CONCURRENCY, items.length) }, worker));
  return out;
}

export async function translateMarketplaceBatch(rawTexts, {
  cachePath = '',
  memoryCache = null,
  fetcher = globalThis.fetch,
  shouldPersistCache = null
} = {}) {
  const list = Array.isArray(rawTexts) ? rawTexts : [];
  const unique = [];
  const seen = new Set();
  for (const item of list) {
    const t = String(item ?? '').trim();
    if (!t || seen.has(t) || !shouldTranslateMarketplaceText(t)) continue;
    seen.add(t);
    unique.push(t);
    if (unique.length >= 80) break;
  }

  const cache = memoryCache || loadTranslationCache(cachePath);
  const translations = {};
  const missing = [];

  for (const t of unique) {
    if (Object.prototype.hasOwnProperty.call(STATIC_MARKETPLACE_DICT, t)) {
      translations[t] = STATIC_MARKETPLACE_DICT[t];
    } else if (typeof cache[t] === 'string' && cache[t]) {
      translations[t] = cache[t];
    } else {
      missing.push(t);
    }
  }

  if (missing.length > 0) {
    const chunks = [];
    let cur = [];
    let curChars = 0;
    for (const item of missing) {
      if (cur.length >= BATCH_MAX_ITEMS || (cur.length > 0 && curChars + item.length > BATCH_MAX_CHARS)) {
        chunks.push(cur);
        cur = [];
        curChars = 0;
      }
      cur.push(item);
      curChars += item.length + 20;
    }
    if (cur.length) chunks.push(cur);

    let cacheDirty = false;
    for (const chunk of chunks) {
      const res = await translateGroup(chunk, fetcher);
      const canWriteCache = typeof shouldPersistCache === 'function' ? Boolean(shouldPersistCache()) : true;
      for (const [k, v] of Object.entries(res)) {
        if (v && v !== k) {
          translations[k] = v;
          if (canWriteCache) {
            cache[k] = v;
            cacheDirty = true;
          }
        }
      }
    }

    const canPersist = typeof shouldPersistCache === 'function' ? Boolean(shouldPersistCache()) : true;
    if (cacheDirty && canPersist) {
      trimCacheObjectInPlace(cache);
      if (cachePath) saveTranslationCache(cachePath, cache);
    }
  }

  return { ok: true, translations, cachedCount: Object.keys(cache).length };
}
