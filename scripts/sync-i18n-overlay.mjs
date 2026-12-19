import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isCorruptedIcuMessage,
  isIcuMessage,
  normalizeEnEntryToPositional,
  parseIcuMessage,
  protectIcuBranch,
  protectPlaceholders,
  rebuildIcuMessage,
  restoreAndVerifyPlaceholders,
  restoreIcuBranch,
  shouldSkipI18nOverlayEntry
} from '../lib/i18n-overlay.mjs';

const PLUGIN_ID = 'agy-powertools-mods-agy-plus';
const DATA_DIR = join(homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID);
const OVERLAY_PATH = join(DATA_DIR, 'i18n-overlay.json');
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLED_OVERLAY_PATH = join(REPO_ROOT, 'data', 'i18n-overlay.json');
const AI_REVIEWED_PATH = join(REPO_ROOT, 'lib', 'i18n-overlay-reviewed.json');
const WRITE_BUNDLED = process.argv.includes('--write-bundled');
const PT_NATIVE_I18N_PATH = join(homedir(), '.gemini', 'config', 'plugins', 'agy-powertools', 'lib', 'native-i18n.js');
const PT_CUSTOM_I18N_PATH = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools', 'custom-i18n.json');

const SCHEMA_VERSION = 3;
const BATCH_MAX_ITEMS = 18;
const BATCH_MAX_CHARS = 2400;
const BATCH_CONCURRENCY = 5;
const SEP = '\n###AGYSEP99###\n';
const SEP_SPLIT_RE = /\s*###\s*AGYSEP99\s*###\s*/i;

const SCOPED_LABEL_DENYLIST = new Set(['New', 'Raw']);
const SCOPED_LABEL_DENYLIST_LOWER = new Set(['new', 'raw']);

const CURATED_OVERRIDES = {
  '3668103636355890277': '当前套餐的基础额度将于 $1 刷新。',
  '1122027264684991081': '打开第 $2 / $3 张图片，另有 $1 张',
  '8020515995033745951': '等待 $1',
  '8986042140180836394': '等待你处理',
  '8690035005758354286': '已启动',
  '324079327782844954': '已启动 $1',
  '4755722644375952154': '已启动 $1',
  '2168673923162223349': '前进 $1 秒 (→)',
  '4695208654187134630': '前进 $1 秒',
  '6451978846744034470': '后退 $1 秒',
  '6986635051024061776': '后退 $1 秒 (←)',
  // Option A: align Thought / Thinking wording with mainstream Chinese AI harnesses
  '184321626656491481': '已思考 $1 秒',
  '5986706563355331562': '已思考 $1 秒',
  '942054063964248925': '已思考 $1 秒',
  '5961430860466365337': '思考中 ($1 秒)',
  '3459655173223782819': '思考中 ($1 秒)…',
  '5123229996955610747': '思考中 ($1 秒)…',
  '3837374997212925921': '$1 的思考深度'
};

const REGEX_SAMPLE_ARRAYS = [
  ['5', '3', '2'],
  ['8s', '2', '1'],
  ['1m 5s', '3', '2'],
  ['@worker', '2', '1'],
  ['foo', 'bar', 'baz']
];

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function hashText(str) {
  return createHash('sha256').update(String(str)).digest('hex').slice(0, 12);
}

async function resolveAntigravityOrigin() {
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const candidates = [
    process.env.ANTIGRAVITY_CDP_PORT_FILE,
    join(appData, 'Antigravity', 'DevToolsActivePort'),
    join(localAppData, 'Antigravity', 'DevToolsActivePort')
  ].filter(Boolean);

  for (const portFile of candidates) {
    if (!existsSync(portFile)) continue;
    const port = parseInt(readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0], 10);
    if (!Number.isInteger(port) || port <= 0) continue;
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) })).json();
      const page = list.find(t => t.type === 'page' && t.url && /^https?:\/\//.test(t.url));
      if (page?.url) return new URL(page.url).origin;
    } catch {}
  }
  throw new Error('未能连接运行中的 Antigravity DevTools 端口，请确保客户端正在运行。');
}

function unescapeJsString(raw) {
  return String(raw ?? '')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\');
}

function extractStringLiterals(block) {
  const out = [];
  const re = /(['"])((?:\\.|(?!\1)[^\\])*?)\1/g;
  let m;
  while ((m = re.exec(block)) !== null) {
    const val = unescapeJsString(m[2]).trim();
    if (val) out.push(val);
  }
  return out;
}

function normalizePtKey(s) {
  return String(s ?? '').toLowerCase().replace(/…/g, '...').replace(/\s+/g, ' ').trim();
}

function loadAiReviewedMap() {
  const map = new Map();
  if (!existsSync(AI_REVIEWED_PATH)) return map;
  try {
    const raw = JSON.parse(readFileSync(AI_REVIEWED_PATH, 'utf8'));
    const entries = raw?.entries && typeof raw.entries === 'object' ? raw.entries : raw;
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
      for (const [k, v] of Object.entries(entries)) {
        const clean = k.trim();
        if (clean && typeof v === 'string' && v.trim()) {
          map.set(clean, v.trim());
        }
      }
    }
  } catch {}
  return map;
}

function countTokens(str, re) {
  const counts = {};
  let m;
  while ((m = re.exec(str)) !== null) {
    const tok = m[0];
    counts[tok] = (counts[tok] || 0) + 1;
  }
  return counts;
}

function hasSameCounts(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if ((a[k] || 0) !== (b[k] || 0)) return false;
  }
  return true;
}

function isBalancedBraces(str) {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '{') depth += 1;
    else if (str[i] === '}') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function validateReviewedEntry(enPos, zh) {
  if (typeof zh !== 'string' || !zh.trim()) return false;
  if (/X(?:PH\d*(?:SEC)?|DOLLAR|VAR\d*|HASH)X/i.test(zh)) return false;
  const srcPh = countTokens(enPos, /\$\$|\$[1-9]/g);
  const dstPh = countTokens(zh, /\$\$|\$[1-9]/g);
  if (!hasSameCounts(srcPh, dstPh)) return false;
  if (isIcuMessage(enPos)) {
    if (!isIcuMessage(zh) || isCorruptedIcuMessage(zh) || !isBalancedBraces(zh)) return false;
    const srcHash = (enPos.match(/#/g) || []).length;
    const dstHash = (zh.match(/#/g) || []).length;
    if (srcHash !== dstHash) return false;
  }
  return true;
}

function loadPowertoolsInfo() {
  const ptStaticMap = new Map();
  const ptNormMap = new Map();
  const ptScopedLabels = new Set();
  const ptRegexes = [];
  const ptCustomKeys = new Set();

  if (existsSync(PT_NATIVE_I18N_PATH)) {
    const src = readFileSync(PT_NATIVE_I18N_PATH, 'utf8');

    // 1. Extract ['English Key', '中文'] pairs inside native-i18n.js
    const pairRe = /\[\s*(['"])((?:\\.|(?!\1)[^\\])*?)\1\s*,\s*(['"])((?:\\.|(?!\3)[^\\])*?)\3\s*\]/g;
    let m;
    while ((m = pairRe.exec(src)) !== null) {
      const key = unescapeJsString(m[2]).trim();
      const val = unescapeJsString(m[4]).trim();
      if (key && val && !ptStaticMap.has(key)) {
        ptStaticMap.set(key, val);
        const nk = normalizePtKey(key);
        if (nk && !ptNormMap.has(nk)) ptNormMap.set(nk, { key, val });
      }
    }

    // 2. Extract scoped-label sets (New Set([...]) or [...])
    const setNames = ['controlOnlyLabels', 'menuOnlyLabels', 'zhControlOnlyLabels', 'recentMenuOnlyLabels'];
    for (const name of setNames) {
      const setRe = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(?:new\\s+Set\\()?\\[([\\s\\S]*?)\\]\\)?`);
      const sm = src.match(setRe);
      if (!sm) continue;
      for (const label of extractStringLiterals(sm[1])) {
        ptScopedLabels.add(label);
      }
    }

    // 3. Extract hand-crafted ^... match regexes AND homeGreetingRules { re: /^.../ }
    const regexSeen = new Set();
    const regexPatterns = [
      /\.match\(\s*(\/\^[^/\n]+\/[gimsuy]*)\s*\)/g,
      /\bre:\s*(\/\^[^/\n]+\/[gimsuy]*)/g
    ];
    for (const scanRe of regexPatterns) {
      let rm;
      while ((rm = scanRe.exec(src)) !== null) {
        const lit = rm[1];
        if (regexSeen.has(lit)) continue;
        regexSeen.add(lit);
        const lastSlash = lit.lastIndexOf('/');
        const pattern = lit.slice(1, lastSlash);
        const flags = lit.slice(lastSlash + 1).replace(/[gy]/g, '');
        try {
          ptRegexes.push(new RegExp(pattern, flags));
        } catch {}
      }
    }
  }

  if (existsSync(PT_CUSTOM_I18N_PATH)) {
    try {
      const raw = JSON.parse(readFileSync(PT_CUSTOM_I18N_PATH, 'utf8'));
      const zh = raw?.['zh-CN'] || raw || {};
      if (zh && typeof zh === 'object') {
        for (const [k, v] of Object.entries(zh)) {
          const clean = k.trim();
          if (clean && typeof v === 'string' && v.trim()) {
            ptCustomKeys.add(clean);
            ptStaticMap.set(clean, v.trim());
          }
        }
      }
    } catch {}
  }

  return { ptStaticMap, ptNormMap, ptScopedLabels, ptRegexes, ptCustomKeys };
}

function isCoveredByPowertoolsRegex(enPositional, ptRegexes) {
  if (!ptRegexes.length) return false;
  const trimmed = String(enPositional ?? '').trim();
  if (!trimmed) return false;
  for (const samples of REGEX_SAMPLE_ARRAYS) {
    const filled = trimmed.replace(/\$(\d+)/g, (_, d) => {
      const idx = Number(d) - 1;
      return samples[idx] ?? '1';
    });
    for (const re of ptRegexes) {
      if (re.test(filled)) return true;
    }
  }
  return false;
}

async function fetchGoogleTranslate(text, timeoutMs = 10000) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(text)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (!Array.isArray(data?.[0])) return '';
  return data[0].map(seg => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('').trim();
}

async function translateBatchWithProtection(items, { icuMode = false } = {}) {
  const out = new Map();
  const protectedItems = items.map(src => ({
    src,
    ...(icuMode ? protectIcuBranch(src) : protectPlaceholders(src))
  }));
  const restore = (raw, p) => (
    icuMode
      ? restoreIcuBranch(raw, p.tokens, p.counts, p.varList)
      : restoreAndVerifyPlaceholders(raw, p.tokens, p.counts)
  );

  if (protectedItems.length > 1) {
    try {
      const joined = protectedItems.map(p => p.text).join(SEP);
      const raw = await fetchGoogleTranslate(joined, 12000);
      const parts = raw.split(SEP_SPLIT_RE).map(s => s.trim());
      if (parts.length === protectedItems.length && parts.every(Boolean)) {
        const failed = [];
        for (let i = 0; i < protectedItems.length; i++) {
          const p = protectedItems[i];
          const verified = restore(parts[i], p);
          if (verified) out.set(p.src, verified);
          else failed.push(p);
        }
        if (failed.length === 0) return out;
        // Fall through to single-item retry for any item whose placeholder verification failed
        for (const p of failed) {
          try {
            const singleRaw = await fetchGoogleTranslate(p.text, 9000);
            const verified = restore(singleRaw, p);
            if (verified) out.set(p.src, verified);
          } catch {}
        }
        return out;
      }
    } catch {}
  }

  // Fallback: single-item translation (bounded)
  for (const p of protectedItems) {
    try {
      const singleRaw = await fetchGoogleTranslate(p.text, 9000);
      const verified = restore(singleRaw, p);
      if (verified) out.set(p.src, verified);
    } catch {}
  }
  return out;
}

function buildChunks(texts) {
  const chunks = [];
  let cur = [];
  let curChars = 0;
  for (const text of texts) {
    if (cur.length >= BATCH_MAX_ITEMS || (cur.length > 0 && curChars + text.length > BATCH_MAX_CHARS)) {
      chunks.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(text);
    curChars += text.length + 24;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

async function runBatchTranslation(uniqueTexts, { icuMode = false, label = '词条' } = {}) {
  const translated = new Map();
  let failedUnique = 0;
  const chunks = buildChunks(uniqueTexts);
  if (chunks.length === 0) return { translated, failedUnique };

  let chunkCursor = 0;
  let doneChunks = 0;
  const worker = async () => {
    while (chunkCursor < chunks.length) {
      const idx = chunkCursor++;
      const chunk = chunks[idx];
      const map = await translateBatchWithProtection(chunk, { icuMode });
      for (const src of chunk) {
        const zh = map.get(src);
        if (zh) translated.set(src, zh);
        else failedUnique += 1;
      }
      doneChunks += 1;
      if (doneChunks % 20 === 0 || doneChunks === chunks.length) {
        console.log(`[${label}] 进度: ${doneChunks}/${chunks.length} 批（已成功 ${translated.size} / 失败 ${failedUnique}）`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, chunks.length) }, worker));
  return { translated, failedUnique };
}

async function main() {
  const startAt = Date.now();
  const origin = await resolveAntigravityOrigin();
  console.log(`正在拉取 ${origin}/i18n/en.json ...`);
  const en = await (await fetch(`${origin}/i18n/en.json`, { signal: AbortSignal.timeout(10000) })).json();
  const sourceEntries = Object.entries(en);
  const { ptStaticMap, ptNormMap, ptScopedLabels, ptRegexes, ptCustomKeys } = loadPowertoolsInfo();
  const aiReviewedMap = loadAiReviewedMap();
  console.log(
    `原生词表总条数: ${sourceEntries.length}，Powertools 静态键: ${ptStaticMap.size}，` +
    `归一化键: ${ptNormMap.size}，受限标签: ${ptScopedLabels.size}，动态正则: ${ptRegexes.length}，AI审校词表: ${aiReviewedMap.size}`
  );

  let prevSchema = 0;
  let prevEntries = {};
  let prevHashes = {};
  if (existsSync(OVERLAY_PATH)) {
    try {
      const prev = JSON.parse(readFileSync(OVERLAY_PATH, 'utf8'));
      if (Number.isInteger(prev?.schemaVersion)) prevSchema = prev.schemaVersion;
      if (prev?.entries && typeof prev.entries === 'object') prevEntries = prev.entries;
      if (prev?.sourceHashes && typeof prev.sourceHashes === 'object') prevHashes = prev.sourceHashes;
    } catch {}
  }

  const nextEntries = {};
  const nextHashes = {};
  let skippedCoveredByPowertools = 0;
  let skippedCoveredByRegex = 0;
  let skippedFiltered = 0;
  let reusedCount = 0;
  let curatedCount = 0;
  let scopedCopiedCount = 0;
  let ptNormalizedCopiedCount = 0;
  let aiReviewedCount = 0;
  let icuSkippedCount = 0;
  let icuTranslatedCount = 0;

  // Map deduplicated positional English text -> list of message IDs
  const pendingByText = new Map();
  // ICU entries pending branch translation: list of { id, hash, parsed }
  const pendingIcuEntries = [];
  const pendingIcuBodies = new Set();

  for (const [id, rawEntry] of sourceEntries) {
    const enPos = normalizeEnEntryToPositional(rawEntry);
    if (!enPos) {
      skippedFiltered += 1;
      continue;
    }
    const trimmed = enPos.trim();
    const h = hashText(enPos);

    // 1. Highest priority: curated overrides by message ID
    if (Object.prototype.hasOwnProperty.call(CURATED_OVERRIDES, id)) {
      nextEntries[id] = CURATED_OVERRIDES[id];
      nextHashes[id] = h;
      curatedCount += 1;
      continue;
    }

    const isIcu = isIcuMessage(enPos);
    const isDynamic = /\$\d/.test(enPos);

    if (!isIcu && shouldSkipI18nOverlayEntry(enPos)) {
      skippedFiltered += 1;
      continue;
    }

    // 2. Yield to Powertools hand-crafted dynamic regexes (including homeGreetingRules & Worked for $1)
    if (!isIcu && isDynamic && isCoveredByPowertoolsRegex(trimmed, ptRegexes)) {
      skippedCoveredByRegex += 1;
      continue;
    }

    // 3. Static non-ICU entries: exact or normalized Powertools match (never let MT clobber Powertools!)
    if (!isIcu && !isDynamic) {
      if (ptScopedLabels.has(trimmed) && !SCOPED_LABEL_DENYLIST.has(trimmed) && ptStaticMap.has(trimmed)) {
        nextEntries[id] = ptStaticMap.get(trimmed);
        nextHashes[id] = h;
        scopedCopiedCount += 1;
        continue;
      }
      if (ptStaticMap.has(trimmed) || ptCustomKeys.has(trimmed)) {
        skippedCoveredByPowertools += 1;
        continue;
      }
      const nk = normalizePtKey(trimmed);
      if (nk && !SCOPED_LABEL_DENYLIST_LOWER.has(nk) && ptNormMap.has(nk)) {
        nextEntries[id] = ptNormMap.get(nk).val;
        nextHashes[id] = h;
        ptNormalizedCopiedCount += 1;
        continue;
      }
    }

    // 4. Persistent AI-reviewed translation dictionary (validated for placeholder & ICU safety)
    if (aiReviewedMap.has(trimmed)) {
      const reviewed = aiReviewedMap.get(trimmed);
      if (validateReviewedEntry(enPos, reviewed)) {
        nextEntries[id] = reviewed;
        nextHashes[id] = h;
        aiReviewedCount += 1;
        continue;
      }
    }

    // 5. Incremental reuse check (force regenerate ICU and $1s entries when upgrading from schemaVersion < 2)
    const prevVal = prevEntries[id];
    const hasUnitGluedSec = /\$\d+s\b/.test(enPos);
    const forceRegen = (
      (prevSchema < 2 && (isIcu || hasUnitGluedSec)) ||
      (isIcu && isCorruptedIcuMessage(prevVal)) ||
      (isIcu && typeof prevVal === 'string' && !isIcuMessage(prevVal))
    );

    if (!forceRegen && prevHashes[id] === h && typeof prevVal === 'string' && prevVal) {
      nextEntries[id] = prevVal;
      nextHashes[id] = h;
      reusedCount += 1;
      continue;
    }

    // 6. ICU plural/select entries: parse and translate only branch bodies
    if (isIcu) {
      const parsed = parseIcuMessage(enPos);
      if (!parsed) {
        icuSkippedCount += 1;
        continue;
      }
      pendingIcuEntries.push({ id, hash: h, parsed });
      for (const b of parsed.branches) {
        if (/[A-Za-z]/.test(b.body)) pendingIcuBodies.add(b.body);
      }
      if (/[A-Za-z]{2,}/.test(parsed.prefix)) pendingIcuBodies.add(parsed.prefix.trim());
      if (/[A-Za-z]{2,}/.test(parsed.suffix)) pendingIcuBodies.add(parsed.suffix.trim());
      continue;
    }

    if (!pendingByText.has(trimmed)) pendingByText.set(trimmed, []);
    pendingByText.get(trimmed).push({ id, hash: h });
  }

  const uniquePending = [...pendingByText.keys()];
  console.log(
    `精选覆写: ${curatedCount}，受限标签直拷: ${scopedCopiedCount}，归一化直拷: ${ptNormalizedCopiedCount}，` +
    `AI审校命中: ${aiReviewedCount}，增量复用: ${reusedCount}，` +
    `跳过(Powertools静态): ${skippedCoveredByPowertools}，跳过(Powertools正则): ${skippedCoveredByRegex}，` +
    `跳过(过滤): ${skippedFiltered}，待翻普通文本: ${uniquePending.length}，待翻ICU条目: ${pendingIcuEntries.length}（去重分支: ${pendingIcuBodies.size}，解析跳过: ${icuSkippedCount}）`
  );

  // Translate regular entries
  const regRes = await runBatchTranslation(uniquePending, { icuMode: false, label: '常规' });
  let translatedUnique = regRes.translated.size;
  let failedUnique = regRes.failedUnique;
  for (const src of uniquePending) {
    const zh = regRes.translated.get(src);
    if (!zh) continue;
    for (const { id, hash } of pendingByText.get(src)) {
      nextEntries[id] = zh;
      nextHashes[id] = hash;
    }
  }

  // Translate ICU branch bodies and rebuild strictly verified ICU strings
  if (pendingIcuEntries.length > 0) {
    const uniqueBodies = [...pendingIcuBodies];
    const icuRes = await runBatchTranslation(uniqueBodies, { icuMode: true, label: 'ICU分支' });
    failedUnique += icuRes.failedUnique;
    for (const { id, hash, parsed } of pendingIcuEntries) {
      let ok = true;
      const translatedBodies = parsed.branches.map(b => {
        if (!/[A-Za-z]/.test(b.body)) return b.body;
        const zh = icuRes.translated.get(b.body);
        if (!zh) ok = false;
        return zh;
      });
      if (!ok) {
        icuSkippedCount += 1;
        continue;
      }
      const nextParsed = { ...parsed };
      if (/[A-Za-z]{2,}/.test(parsed.prefix)) {
        const zp = icuRes.translated.get(parsed.prefix.trim());
        if (!zp) {
          icuSkippedCount += 1;
          continue;
        }
        const lead = parsed.prefix.match(/^\s*/)?.[0] || '';
        const trail = parsed.prefix.match(/\s*$/)?.[0] || '';
        nextParsed.prefix = `${lead}${zp}${trail}`;
      }
      if (/[A-Za-z]{2,}/.test(parsed.suffix)) {
        const zs = icuRes.translated.get(parsed.suffix.trim());
        if (!zs) {
          icuSkippedCount += 1;
          continue;
        }
        const lead = parsed.suffix.match(/^\s*/)?.[0] || '';
        const trail = parsed.suffix.match(/\s*$/)?.[0] || '';
        nextParsed.suffix = `${lead}${zs}${trail}`;
      }
      const rebuilt = rebuildIcuMessage(nextParsed, translatedBodies);
      if (!rebuilt) {
        icuSkippedCount += 1;
        continue;
      }
      nextEntries[id] = rebuilt;
      nextHashes[id] = hash;
      icuTranslatedCount += 1;
    }
  }

  // Sort entries deterministically by ID for cleaner diffs
  const sortedEntries = Object.fromEntries(Object.entries(nextEntries).sort(([a], [b]) => a.localeCompare(b)));
  const sortedHashes = Object.fromEntries(Object.entries(nextHashes).sort(([a], [b]) => a.localeCompare(b)));

  const output = {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    sourceTotal: sourceEntries.length,
    coveredCount: Object.keys(sortedEntries).length,
    curatedCount,
    scopedCopiedCount,
    ptNormalizedCopiedCount,
    aiReviewedCount,
    icuTranslatedCount,
    icuSkippedCount,
    skippedCoveredByPowertools,
    skippedCoveredByRegex,
    skippedFiltered,
    failedCount: failedUnique,
    entries: sortedEntries,
    sourceHashes: sortedHashes
  };

  atomicWriteJson(OVERLAY_PATH, output);
  if (WRITE_BUNDLED) {
    atomicWriteJson(BUNDLED_OVERLAY_PATH, output);
    console.log(`已同步写入内置词典: ${BUNDLED_OVERLAY_PATH}`);
  }
  const elapsedSec = ((Date.now() - startAt) / 1000).toFixed(1);
  console.log(`\n✅ 完成！耗时 ${elapsedSec}s，已写入 ${OVERLAY_PATH}`);
  console.log(JSON.stringify({
    schemaVersion: output.schemaVersion,
    sourceTotal: output.sourceTotal,
    coveredCount: output.coveredCount,
    curatedCount,
    scopedCopiedCount,
    ptNormalizedCopiedCount,
    aiReviewedCount,
    reusedCount,
    newlyTranslatedUnique: translatedUnique,
    icuTranslatedCount,
    icuSkippedCount,
    skippedCoveredByPowertools,
    skippedCoveredByRegex,
    skippedFiltered,
    failedUnique
  }, null, 2));
}

main().catch(err => {
  console.error('❌ 同步失败:', err?.message || err);
  process.exit(1);
});
