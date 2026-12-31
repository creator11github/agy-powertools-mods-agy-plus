import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  shouldTranslateMarketplaceText,
  STATIC_MARKETPLACE_DICT
} from './marketplace-shared.mjs';
import {
  completeWithPowertoolsProvider,
  loadPowertoolsProxyFetcher,
  resolvePowertoolsTitleProvider
} from './title-generator.mjs';

export { shouldTranslateMarketplaceText, STATIC_MARKETPLACE_DICT };

const MAX_CACHE_ENTRIES = 4000;
const BATCH_MAX_ITEMS = 12;
const BATCH_MAX_CHARS = 1600;
const CHUNK_CONCURRENCY = 2;
const SINGLE_CONCURRENCY = 4;
const POST_THRESHOLD_CHARS = 1200;
const AI_BATCH_MAX_ITEMS = 16;
const AI_BATCH_MAX_CHARS = 3200;
const AI_CHUNK_CONCURRENCY = 2;
const AI_TRANSLATE_TIMEOUT_MS = 22000;

const AI_TRANSLATE_SYSTEM = [
  '你是 Antigravity 智能体插件市场的专业软件本地化译者。输入 JSON 中的文本来自插件卡片、详情页 README、技能说明，以及被行内代码/加粗标签拆分出的英文片段。请逐条翻译为自然地道的简体中文，返回严格合法的 JSON 对象（保留完全相同的数字键，不要增删键，不要输出 Markdown 代码块或任何解释）。',
  '规则：',
  '1. 纯产品名、模型名、API/协议名、品牌短语（如 Gemini Live 1、Gemini Live Duplex 1、Live Interactions API、Google Antigravity SDK、BidiGenerateContent 等）请原样返回英文，严禁硬译（绝不能把 Gemini 译为「双子座」、Duplex 译为「复式公寓」、Antigravity 译为「反重力」、Notion 译为「概念」）。',
  '2. 保留代码标识符、斜杠命令、文件路径、URL、版本号、反引号内容与专业缩写（MCP、Skill、Subagent、CLI、SDK、API、OAuth、WebRTC、DataChannel、PR、CI/CD、SSR 等）原样。',
  '3. 若某条是被行内代码拆开的残缺短语（如以 with/over/and 结尾或以标点开头），请按自然语序直译该片段以便与前后行内代码无缝拼接，不要画蛇添足补出「使用以下工具：」等冗余前缀。',
  '4. 译文简洁流畅，符合中文开发者习惯，避免直译腔（workspace→工作区，spec→规范，wiki→Wiki，opt-in→按需开启）。'
].join('\n');

let cacheWriteSeq = 0;

const EN_FUNCTION_WORD_RE = /\b(?:the|and|for|with|when|from|that|this|into|your|our|are|is|be|to|of|in|on|or|use|using|can|will|should|must|requires|returning|saving|confirm|choose|where|which|then|than|not|only|all|any)\b/gi;

// Detect broken/half-translated outputs so they are retried and never cached
export function isSuspiciousTranslation(src, translated) {
  const s = String(src ?? '').trim();
  const t = String(translated ?? '').trim();
  if (!t || t === s) return true;
  if (/###\s*AGYSEP99\s*###/i.test(t)) return true;

  // Catch half-translated outputs where a long English clause was left untouched
  const srcLatin = (s.match(/[A-Za-z]/g) || []).length;
  if (srcLatin >= 45) {
    const cleaned = t
      .replace(/`[^`]*`/g, ' ')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/(?:[A-Za-z]:\\|\/)[\w./\\-]+/g, ' ');
    const longRuns = cleaned.match(/[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){6,}/g) || [];
    for (const run of longRuns) {
      const fnWords = run.match(EN_FUNCTION_WORD_RE) || [];
      if (fnWords.length >= 2) return true;
    }
  }
  return false;
}

export function sanitizeTranslationCacheInPlace(cacheObj) {
  if (!cacheObj || typeof cacheObj !== 'object') return 0;
  let removed = 0;
  for (const [k, v] of Object.entries(cacheObj)) {
    if (typeof v !== 'string' || !v.trim() || isSuspiciousTranslation(k, v)) {
      delete cacheObj[k];
      removed += 1;
    }
  }
  return removed;
}

function trimCacheObjectInPlace(cacheObj) {
  const keys = Object.keys(cacheObj);
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const dropCount = keys.length - MAX_CACHE_ENTRIES;
  for (let i = 0; i < dropCount; i++) {
    delete cacheObj[keys[i]];
  }
}

export function loadTranslationCache(cachePath, { persistIfCleaned = false } = {}) {
  if (!cachePath || !existsSync(cachePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const removed = sanitizeTranslationCacheInPlace(parsed);
      trimCacheObjectInPlace(parsed);
      if (persistIfCleaned && removed > 0) {
        atomicWriteJsonFile(cachePath, parsed);
      }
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
  const baseUrl = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t';
  let resp;
  if (text.length > POST_THRESHOLD_CHARS) {
    resp = await fetcher(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: text }).toString(),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } else {
    const url = `${baseUrl}&q=${encodeURIComponent(text)}`;
    resp = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs) });
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (!Array.isArray(data?.[0])) return '';
  return data[0].map(seg => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('').trim();
}

async function translateSingleSafe(src, fetcher, timeoutMs = 7000) {
  const raw = await fetchGoogleTranslate(src, fetcher, timeoutMs);
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || isSuspiciousTranslation(src, trimmed)) return '';
  return trimmed;
}

async function translateGroup(items, fetcher) {
  if (!items.length) return { translations: {}, hadNetworkError: false };
  if (items.length === 1) {
    try {
      const tr = await translateSingleSafe(items[0], fetcher, 8000);
      return { translations: tr ? { [items[0]]: tr } : {}, hadNetworkError: false };
    } catch {
      return { translations: {}, hadNetworkError: true };
    }
  }

  const out = {};
  let retryItems = items;
  let hadNetworkError = false;

  const sep = '\n###AGYSEP99###\n';
  const joined = items.join(sep);
  try {
    const raw = await fetchGoogleTranslate(joined, fetcher, 9000);
    const parts = raw.split(/\s*###\s*AGYSEP99\s*###\s*/i).map(s => s.trim());
    if (parts.length === items.length && parts.every(Boolean)) {
      retryItems = [];
      for (let i = 0; i < items.length; i++) {
        if (parts[i] && !isSuspiciousTranslation(items[i], parts[i])) {
          out[items[i]] = parts[i];
        } else {
          retryItems.push(items[i]);
        }
      }
      if (retryItems.length === 0) return { translations: out, hadNetworkError: false };
    }
  } catch {
    hadNetworkError = true;
  }

  // Fallback: bounded parallel single-item translation for full-batch failures or suspicious entries
  let cursor = 0;
  let singleSuccessCount = 0;
  let singleNetworkErrors = 0;
  const worker = async () => {
    while (cursor < retryItems.length) {
      const idx = cursor++;
      const src = retryItems[idx];
      try {
        const tr = await translateSingleSafe(src, fetcher, 7000);
        singleSuccessCount += 1;
        if (tr) out[src] = tr;
      } catch {
        singleNetworkErrors += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SINGLE_CONCURRENCY, retryItems.length) }, worker));
  return {
    translations: out,
    hadNetworkError: singleNetworkErrors > 0 || (hadNetworkError && singleSuccessCount === 0)
  };
}

export function parseAiTranslationJson(rawText) {
  const s = String(rawText ?? '').trim();
  if (!s) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const candidate = fenced ? fenced[1].trim() : s;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      const parsed = JSON.parse(candidate.slice(first, last + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

function buildChunks(items, maxItems, maxChars) {
  const chunks = [];
  let cur = [];
  let curChars = 0;
  for (const item of items) {
    if (cur.length >= maxItems || (cur.length > 0 && curChars + item.length > maxChars)) {
      chunks.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += item.length + 20;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function translateGroupWithAi(items, { resolved, completeFn = null, timeoutMs = AI_TRANSLATE_TIMEOUT_MS } = {}) {
  if (!items.length) return { translations: {}, keptOriginal: new Set(), hadError: false };
  const payload = {};
  for (let i = 0; i < items.length; i++) payload[String(i)] = items[i];
  try {
    const completed = await completeWithPowertoolsProvider(resolved, {
      system: AI_TRANSLATE_SYSTEM,
      prompt: JSON.stringify(payload),
      maxTokens: 4096,
      retryMaxTokens: 6144,
      temperature: 0.2,
      timeoutMs,
      completeFn,
      isUsableReply: text => Boolean(parseAiTranslationJson(text))
    });
    const parsed = parseAiTranslationJson(completed.text);
    if (!parsed) return { translations: {}, keptOriginal: new Set(), hadError: true };
    const out = {};
    const keptOriginal = new Set();
    for (let i = 0; i < items.length; i++) {
      const src = items[i];
      const val = parsed[String(i)];
      if (typeof val === 'string') {
        const cleaned = val.trim();
        if (cleaned === src) {
          // AI explicitly kept a brand/product/model name as-is -> do NOT fall back to Google Translate
          keptOriginal.add(src);
        } else if (cleaned && !isSuspiciousTranslation(src, cleaned)) {
          out[src] = cleaned;
        }
      }
    }
    return { translations: out, keptOriginal, hadError: false };
  } catch {
    return { translations: {}, keptOriginal: new Set(), hadError: true };
  }
}

export async function translateMarketplaceBatch(rawTexts, {
  cachePath = '',
  memoryCache = null,
  aiCachePath = '',
  aiMemoryCache = null,
  translateModel = '',
  ptDataDir = '',
  ptPluginDir = '',
  resolveProvider = null,
  completeFn = null,
  fetcher = null,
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

  const aiRequested = String(translateModel || '').trim() !== 'google'
    && Boolean(resolveProvider || completeFn || ptDataDir || ptPluginDir);
  const googleCache = aiRequested ? null : (memoryCache || loadTranslationCache(cachePath));
  const aiCache = aiRequested
    ? (aiMemoryCache || (aiCachePath ? loadTranslationCache(aiCachePath) : {}))
    : null;

  const translations = {};
  const missingForAi = [];
  const missingForGoogle = [];
  let usedAi = false;
  let usedGoogle = false;

  for (const t of unique) {
    if (Object.prototype.hasOwnProperty.call(STATIC_MARKETPLACE_DICT, t)) {
      translations[t] = STATIC_MARKETPLACE_DICT[t];
      continue;
    }
    if (aiRequested && aiCache) {
      if (typeof aiCache[t] === 'string' && aiCache[t] && !isSuspiciousTranslation(t, aiCache[t])) {
        translations[t] = aiCache[t];
        usedAi = true;
      } else {
        if (Object.prototype.hasOwnProperty.call(aiCache, t)) delete aiCache[t];
        missingForAi.push(t);
      }
    } else if (typeof googleCache[t] === 'string' && googleCache[t] && !isSuspiciousTranslation(t, googleCache[t])) {
      translations[t] = googleCache[t];
      usedGoogle = true;
    } else {
      if (Object.prototype.hasOwnProperty.call(googleCache, t)) delete googleCache[t];
      missingForGoogle.push(t);
    }
  }

  let translatedMissingCount = 0;
  let totalMissingCount = aiRequested ? missingForAi.length : missingForGoogle.length;
  let hadAnyNetworkError = false;

  // AI mode: strictly use Powertools custom AI provider (no silent Google fallback)
  if (aiRequested && missingForAi.length > 0) {
    let resolved = null;
    try {
      const resolver = typeof resolveProvider === 'function'
        ? resolveProvider
        : ref => resolvePowertoolsTitleProvider(ref, {
            ...(ptPluginDir ? { ptPluginDir } : {}),
            ...(ptDataDir ? { ptDataDir } : {})
          });
      const r = await resolver(String(translateModel || '').trim());
      if (r?.ok) resolved = r;
    } catch {}

    if (resolved) {
      const aiChunks = buildChunks(missingForAi, AI_BATCH_MAX_ITEMS, AI_BATCH_MAX_CHARS);
      let aiCacheDirty = false;
      let aiCursor = 0;
      const aiWorker = async () => {
        while (aiCursor < aiChunks.length) {
          const chunk = aiChunks[aiCursor++];
          const { translations: res, keptOriginal, hadError } = await translateGroupWithAi(chunk, { resolved, completeFn });
          if (hadError) hadAnyNetworkError = true;
          const canWriteCache = typeof shouldPersistCache === 'function' ? Boolean(shouldPersistCache()) : true;
          for (const src of chunk) {
            if (keptOriginal.has(src)) {
              translatedMissingCount += 1;
              usedAi = true;
              continue;
            }
            const v = res[src];
            if (v && v !== src && !isSuspiciousTranslation(src, v)) {
              translations[src] = v;
              translatedMissingCount += 1;
              usedAi = true;
              if (canWriteCache && aiCache) {
                aiCache[src] = v;
                aiCacheDirty = true;
              }
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AI_CHUNK_CONCURRENCY, aiChunks.length) }, aiWorker));

      const canPersist = typeof shouldPersistCache === 'function' ? Boolean(shouldPersistCache()) : true;
      if (aiCacheDirty && canPersist && aiCache) {
        trimCacheObjectInPlace(aiCache);
        if (aiCachePath) saveTranslationCache(aiCachePath, aiCache);
      }
    } else {
      hadAnyNetworkError = true;
    }
  }

  // Google mode: only runs when translateModel === 'google' or AI is not enabled
  if (!aiRequested && missingForGoogle.length > 0) {
    const activeFetcher = typeof fetcher === 'function'
      ? fetcher
      : await loadPowertoolsProxyFetcher({ ...(ptPluginDir ? { ptPluginDir } : {}) });
    const chunks = buildChunks(missingForGoogle, BATCH_MAX_ITEMS, BATCH_MAX_CHARS);
    let cacheDirty = false;
    let chunkCursor = 0;
    const chunkWorker = async () => {
      while (chunkCursor < chunks.length) {
        const chunk = chunks[chunkCursor++];
        const { translations: res, hadNetworkError } = await translateGroup(chunk, activeFetcher);
        if (hadNetworkError) hadAnyNetworkError = true;
        const canWriteCache = typeof shouldPersistCache === 'function' ? Boolean(shouldPersistCache()) : true;
        for (const [k, v] of Object.entries(res)) {
          if (v && v !== k && !isSuspiciousTranslation(k, v)) {
            translations[k] = v;
            translatedMissingCount += 1;
            usedGoogle = true;
            if (canWriteCache && googleCache) {
              googleCache[k] = v;
              cacheDirty = true;
            }
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, chunks.length) }, chunkWorker));

    const canPersist = typeof shouldPersistCache === 'function' ? Boolean(shouldPersistCache()) : true;
    if (cacheDirty && canPersist && googleCache) {
      trimCacheObjectInPlace(googleCache);
      if (cachePath) saveTranslationCache(cachePath, googleCache);
    }
  }

  const failedCount = Math.max(0, totalMissingCount - translatedMissingCount);
  const isTransientFailure = totalMissingCount > 0 && translatedMissingCount === 0 && hadAnyNetworkError;
  const engine = aiRequested ? 'ai' : 'google';
  return {
    ok: !isTransientFailure,
    ...(isTransientFailure ? { transientError: true } : {}),
    engine,
    translations,
    cachedCount: Object.keys(aiCache || googleCache).length,
    failedCount
  };
}
