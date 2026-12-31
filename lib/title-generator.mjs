import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NON_TEXT_MODEL_RE } from './settings.mjs';

const MAX_CONTEXT_CHARS = 2800;
const MAX_TITLE_CHARS = 48;
const MAX_LOG_BYTES = 256 * 1024;
const DEFAULT_PT_PLUGIN_DIR = join(homedir(), '.gemini', 'config', 'plugins', 'agy-powertools');
const DEFAULT_PT_DATA_DIR = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
const PROMPT_ECHO_PREFIXES = [
  '请根据以下对话摘要',
  '请根据以下对话记录',
  '要求：'
];
const QUOTE_PAIRS = [
  ['**', '**'],
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['《', '》'],
  ['`', '`']
];
const SAFE_CID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const LIGHTWEIGHT_MODEL_PATTERNS = [
  /flash[-_.]?lite/i,
  /flash/i,
  /hydrogen/i,
  /\bmini\b/i,
  /haiku/i,
  /\bnano\b/i
];
const DEFAULT_TITLE_SYSTEM = '你是对话标题助手。只输出一个简洁准确的简体中文标题，长度 8–18 个字，不加引号、书名号、句号、前缀或任何解释。';

const ptRuntimeCache = new Map();
const ptProxyFetcherCache = new Map();

export function resolveConversationServiceEnv(env = process.env) {
  const address = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!address || !csrfToken) return null;
  if (/[\s\x00-\x1f\x7f\\]/.test(address) || /[\r\n\x00-\x1f\x7f]/.test(csrfToken)) return null;
  return { address, csrfToken };
}

export async function callConversationService(method, body = {}, { env = process.env, fetcher = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const cfg = resolveConversationServiceEnv(env);
  if (!cfg) {
    const err = new Error('Antigravity 本地会话服务环境变量不可用');
    err.code = 'no-service';
    throw err;
  }
  const resp = await fetcher(`http://${cfg.address}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': cfg.csrfToken
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await resp.text();
  let parsed = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch {}
  if (!resp.ok) {
    const err = new Error(parsed?.message || `ConversationService/${method} HTTP ${resp.status}`);
    err.status = resp.status;
    err.raw = parsed;
    throw err;
  }
  return parsed;
}

function stripUserRequestTags(raw) {
  const str = String(raw || '');
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(str);
  const inner = m ? m[1] : str;
  return inner.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '').replace(/\s+/g, ' ').trim();
}

export function extractCompactTranscriptContext(jsonlText, maxChars = MAX_CONTEXT_CHARS) {
  if (typeof jsonlText !== 'string' || !jsonlText.trim()) return '';
  const turns = [];
  for (const line of jsonlText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (obj?.type === 'USER_INPUT' && typeof obj.content === 'string') {
      const text = stripUserRequestTags(obj.content);
      if (text) turns.push({ role: '用户', text: text.slice(0, 420) });
    } else if (obj?.type === 'PLANNER_RESPONSE' && typeof obj.content === 'string') {
      const text = obj.content.replace(/\s+/g, ' ').trim();
      if (text) turns.push({ role: '助手', text: text.slice(0, 320) });
    }
  }
  if (!turns.length) return '';

  // Keep opening intent + most recent turns so long conversations stay compact and focused
  const selected = turns.length <= 8 ? turns : [...turns.slice(0, 2), ...turns.slice(-6)];
  let out = selected.map(t => `${t.role}：${t.text}`).join('\n');
  if (out.length > maxChars) {
    const head = Math.floor(maxChars * 0.35);
    const tail = maxChars - head - 12;
    out = tail > 0
      ? `${out.slice(0, head)}\n...(略)...\n${out.slice(-tail)}`
      : out.slice(0, Math.max(0, maxChars));
  }
  return out;
}

function isWrappedByPair(value, open, close) {
  if (value.length < open.length + close.length) return false;
  if (!value.startsWith(open) || !value.endsWith(close)) return false;
  const inner = value.slice(open.length, value.length - close.length);
  if (!inner) return true;
  if (open === close) {
    return !inner.includes(open);
  }
  let depth = 1;
  for (let i = 0; i < inner.length; ) {
    if (inner.startsWith(open, i)) {
      depth++;
      i += open.length;
    } else if (inner.startsWith(close, i)) {
      depth--;
      if (depth === 0) return false;
      i += close.length;
    } else {
      i += 1;
    }
  }
  return depth === 1;
}

export function sanitizeGeneratedTitle(raw) {
  let value = String(raw ?? '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .find(Boolean) || '';
  value = value.replace(/\s{2,}/g, ' ').trim();

  for (let pass = 0; pass < 4; pass++) {
    const before = value;
    value = value
      .replace(/^(?:(?:#{1,6}|[-*•]|\d+[.)])\s+)+/, '')
      .replace(/^(?:标题|会话标题|新标题|Title)\s*[:：]\s*/i, '')
      .replace(/[。！!？?；;，,]+$/g, '')
      .trim();
    for (const [open, close] of QUOTE_PAIRS) {
      if (isWrappedByPair(value, open, close)) {
        value = value.slice(open.length, value.length - close.length).trim();
      }
    }
    if (value === before) break;
  }
  value = value.replace(/[。！!？?；;，,]+$/g, '').trim();
  if (value.length > MAX_TITLE_CHARS) {
    value = value.slice(0, MAX_TITLE_CHARS).trim();
  }
  if (value.length < 2) return '';
  for (const prefix of PROMPT_ECHO_PREFIXES) {
    if (value.startsWith(prefix)) return '';
  }
  return value;
}

function appendDiagLog(logPath, record) {
  if (!logPath) return;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    if (existsSync(logPath) && statSync(logPath).size > MAX_LOG_BYTES) {
      writeFileSync(logPath, '', 'utf8');
    }
    appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n', 'utf8');
  } catch {}
}

function redactSecret(text, secret) {
  const s = String(text || '');
  const k = typeof secret === 'string' ? secret.trim() : '';
  if (!k || k.length < 6) return s;
  return s.split(k).join('[REDACTED]');
}

function parseRef(ref) {
  const trimmed = typeof ref === 'string' ? ref.trim() : '';
  if (!trimmed) return { providerId: '', model: '' };
  const sep = trimmed.indexOf('::');
  if (sep === -1) return { providerId: '', model: trimmed };
  return {
    providerId: trimmed.slice(0, sep).trim(),
    model: trimmed.slice(sep + 2).trim()
  };
}

function pickLightweightModel(models) {
  if (!Array.isArray(models) || models.length === 0) return '';
  const clean = models
    .map(m => (typeof m === 'string' ? m.trim() : ''))
    .filter(Boolean);
  if (clean.length === 0) return '';
  const textModels = clean.filter(m => !NON_TEXT_MODEL_RE.test(m));
  const pool = textModels.length > 0 ? textModels : clean;
  for (const re of LIGHTWEIGHT_MODEL_PATTERNS) {
    const hit = pool.find(m => re.test(m));
    if (hit) return hit;
  }
  return pool[0];
}

function readProvidersFallback(ptDataDir) {
  const filePath = join(ptDataDir, 'ai-providers.json');
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.providers) ? parsed.providers : []);
    return list.filter(p => p && typeof p === 'object' && p.id && p.name && p.protocol && Array.isArray(p.models));
  } catch {
    return [];
  }
}

function readPowertoolsSettingsJson(ptDataDir) {
  const filePath = join(ptDataDir, 'settings.json');
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function loadPowertoolsAiRuntime({ ptPluginDir = DEFAULT_PT_PLUGIN_DIR } = {}) {
  if (ptRuntimeCache.has(ptPluginDir)) {
    return ptRuntimeCache.get(ptPluginDir);
  }
  const providerPath = join(ptPluginDir, 'lib', 'ai-provider.mjs');
  const storePath = join(ptPluginDir, 'lib', 'ai-providers-store.mjs');
  if (!existsSync(providerPath) || !existsSync(storePath)) {
    return null;
  }
  try {
    const [aiProvider, aiStore] = await Promise.all([
      import(pathToFileURL(providerPath).href),
      import(pathToFileURL(storePath).href)
    ]);
    if (typeof aiProvider?.completeText !== 'function' || typeof aiStore?.createAiProvidersStore !== 'function') {
      return null;
    }
    const runtime = { aiProvider, aiStore };
    ptRuntimeCache.set(ptPluginDir, runtime);
    return runtime;
  } catch {
    return null;
  }
}

export async function loadPowertoolsProxyFetcher({ ptPluginDir = DEFAULT_PT_PLUGIN_DIR } = {}) {
  if (ptProxyFetcherCache.has(ptPluginDir)) {
    return ptProxyFetcherCache.get(ptPluginDir);
  }
  const proxyPath = join(ptPluginDir, 'lib', 'proxy.mjs');
  if (!existsSync(proxyPath)) {
    return globalThis.fetch;
  }
  try {
    const mod = await import(pathToFileURL(proxyPath).href);
    if (typeof mod?.createProxyFetcher === 'function') {
      const fetcher = mod.createProxyFetcher({ fallback: globalThis.fetch });
      ptProxyFetcherCache.set(ptPluginDir, fetcher);
      return fetcher;
    }
  } catch {}
  return globalThis.fetch;
}

async function readProvidersList({ ptPluginDir = DEFAULT_PT_PLUGIN_DIR, ptDataDir = DEFAULT_PT_DATA_DIR } = {}) {
  const runtime = await loadPowertoolsAiRuntime({ ptPluginDir });
  if (runtime) {
    try {
      const store = runtime.aiStore.createAiProvidersStore(ptDataDir);
      return { runtime, providers: store.list() };
    } catch {}
  }
  return { runtime, providers: readProvidersFallback(ptDataDir) };
}

// Strictly returns redacted metadata only (ZERO apiKey / baseUrl / modelMeta exposure)
export async function listPowertoolsProviderModels({
  ptPluginDir = DEFAULT_PT_PLUGIN_DIR,
  ptDataDir = DEFAULT_PT_DATA_DIR
} = {}) {
  const { providers } = await readProvidersList({ ptPluginDir, ptDataDir });
  const out = [];
  const seen = new Set();
  for (const p of providers) {
    const providerId = String(p?.id || '').trim();
    const providerName = String(p?.name || '').trim();
    const protocol = String(p?.protocol || '').trim();
    const models = Array.isArray(p?.models) ? p.models : [];
    if (!providerId || !providerName || !protocol) continue;
    for (const m of models) {
      const model = String(m || '').trim();
      if (!model) continue;
      const id = `${providerId}::${model}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, providerId, providerName, protocol, model });
    }
  }
  return out;
}

export async function resolvePowertoolsTitleProvider(modelRef = '', {
  ptPluginDir = DEFAULT_PT_PLUGIN_DIR,
  ptDataDir = DEFAULT_PT_DATA_DIR
} = {}) {
  const { runtime, providers } = await readProvidersList({ ptPluginDir, ptDataDir });
  if (!runtime) {
    return {
      ok: false,
      outcome: 'unconfigured',
      message: '未检测到 agy-powertools 自定义供应商运行时，请先安装并启用 agy-powertools'
    };
  }
  const usable = providers.filter(p =>
    p && Array.isArray(p.models) && p.models.some(m => typeof m === 'string' && m.trim())
  );
  if (usable.length === 0) {
    return {
      ok: false,
      outcome: 'unconfigured',
      message: '请先在 Powertools 中配置自定义 AI 供应商与模型'
    };
  }

  const findByRef = ref => {
    const parsed = runtime.aiStore.parseModelRef
      ? runtime.aiStore.parseModelRef(ref)
      : parseRef(ref);
    if (!parsed.providerId || !parsed.model) return null;
    const prov = usable.find(p => p.id === parsed.providerId);
    if (!prov) return null;
    if (!prov.models.includes(parsed.model)) return null;
    return { prov, model: parsed.model };
  };

  const isEndpointValid = prov => {
    if (typeof runtime.aiProvider.validateAiEndpoint !== 'function') return true;
    return Boolean(runtime.aiProvider.validateAiEndpoint({
      protocol: prov.protocol,
      baseUrl: prov.baseUrl,
      apiKey: prov.apiKey
    })?.ok);
  };

  let chosen = null;
  let fallbackFromRef = '';
  const requested = String(modelRef || '').trim();
  if (requested) {
    chosen = findByRef(requested);
    if (!chosen) fallbackFromRef = requested;
  }
  if (!chosen) {
    const ptSettings = readPowertoolsSettingsJson(ptDataDir);
    for (const key of ['betaAiTranslateModel', 'betaAiModel']) {
      const candidate = findByRef(ptSettings[key]);
      if (candidate && isEndpointValid(candidate.prov)) {
        chosen = candidate;
        break;
      }
    }
  }
  if (!chosen) {
    const validProv = usable.find(isEndpointValid) || usable[0];
    const model = pickLightweightModel(validProv.models);
    if (model) chosen = { prov: validProv, model };
  }
  if (!chosen) {
    return {
      ok: false,
      outcome: 'unconfigured',
      message: '请先在 Powertools 中为自定义 AI 供应商添加可用模型'
    };
  }

  const { prov, model } = chosen;
  if (typeof runtime.aiProvider.validateAiEndpoint === 'function') {
    const ep = runtime.aiProvider.validateAiEndpoint({
      protocol: prov.protocol,
      baseUrl: prov.baseUrl,
      apiKey: prov.apiKey
    });
    if (!ep?.ok) {
      return {
        ok: false,
        outcome: 'unconfigured',
        message: `Powertools 供应商「${prov.name}」配置无效（请检查端点或 API 密钥）`
      };
    }
  }

  const modelMeta = typeof runtime.aiStore.resolveProviderModelMeta === 'function'
    ? runtime.aiStore.resolveProviderModelMeta(prov, model)
    : null;

  return {
    ok: true,
    runtime,
    providerId: prov.id,
    providerName: prov.name,
    protocol: prov.protocol,
    baseUrl: prov.baseUrl,
    apiKey: prov.apiKey,
    model,
    modelMeta,
    fallbackFromRef
  };
}

export async function completeWithPowertoolsProvider(resolved, {
  system = '',
  prompt = '',
  maxTokens = 2048,
  retryMaxTokens = 4096,
  temperature = 0.3,
  timeoutMs = 25000,
  completeFn = null,
  isUsableReply = text => Boolean(String(text || '').trim())
} = {}) {
  if (typeof completeFn === 'function') {
    const completion = await completeFn({
      provider: resolved,
      system,
      prompt,
      maxTokens,
      temperature,
      timeoutMs
    });
    const text = typeof completion === 'string' ? completion : String(completion?.text || '');
    const finishReason = typeof completion === 'object' && completion ? String(completion.finishReason || '') : '';
    return { text, finishReason, attemptCount: 1 };
  }

  const aiProvider = resolved?.runtime?.aiProvider;
  if (typeof aiProvider?.completeText !== 'function') {
    throw new Error('Powertools AI 供应商调用接口不可用');
  }
  const detectedEffort = typeof aiProvider.lightweightReasoningEffort === 'function'
    ? aiProvider.lightweightReasoningEffort({ protocol: resolved.protocol, baseUrl: resolved.baseUrl }, resolved.model)
    : undefined;
  const supportedEfforts = Array.isArray(resolved.modelMeta?.reasoningEfforts)
    ? resolved.modelMeta.reasoningEfforts.map(v => String(v || '').trim().toLowerCase())
    : [];
  const geminiFallbackEffort = supportedEfforts.length
    ? (['none', 'minimal', 'low'].find(e => supportedEfforts.includes(e)) || undefined)
    : 'low';
  const preferredEffort = detectedEffort || (resolved.protocol === 'gemini' ? geminiFallbackEffort : undefined);
  const baseAssist = typeof aiProvider.aiAssistRequestOptions === 'function'
    ? aiProvider.aiAssistRequestOptions(
        {
          protocol: resolved.protocol,
          baseUrl: resolved.baseUrl,
          model: resolved.model,
          modelMeta: resolved.modelMeta,
          ...(preferredEffort ? { reasoningEffort: preferredEffort } : {})
        },
        { maxTokens, temperature }
      )
    : { maxTokens, temperature };
  const firstOpts = {
    ...baseAssist,
    ...(preferredEffort && !baseAssist.reasoningEffort ? { reasoningEffort: preferredEffort } : {}),
    maxTokens: Math.max(Number(baseAssist?.maxTokens) || 0, maxTokens)
  };
  const attemptConfigs = [
    firstOpts,
    { maxTokens: Math.max(retryMaxTokens, maxTokens), temperature }
  ];

  let rawReply = '';
  let lastFinishReason = '';
  let attemptCount = 0;
  for (let i = 0; i < attemptConfigs.length; i++) {
    const opts = attemptConfigs[i];
    const isLast = i === attemptConfigs.length - 1;
    attemptCount += 1;
    let completion;
    try {
      completion = await aiProvider.completeText({
        protocol: resolved.protocol,
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        model: resolved.model,
        modelMeta: resolved.modelMeta,
        system,
        prompt,
        ...opts,
        includeResponseMetadata: true,
        timeoutMs
      });
    } catch (err) {
      const msg = String(err?.message || '');
      const isUnsupportedEffort = /\b(?:thinking|reasoning)/i.test(msg)
        && (err?.status === 400 || err?.status === 422 || /HTTP (?:400|422)|not supported/i.test(msg));
      if (!isLast && isUnsupportedEffort) continue;
      throw err;
    }
    rawReply = typeof completion === 'string' ? completion : String(completion?.text || '');
    lastFinishReason = typeof completion === 'object' && completion ? String(completion.finishReason || '') : '';
    if (isUsableReply(rawReply)) break;
  }
  return { text: rawReply, finishReason: lastFinishReason, attemptCount };
}

export async function regenerateConversationTitle(conversationId, {
  model = '',
  brainDir = join(homedir(), '.gemini', 'antigravity', 'brain'),
  ptPluginDir = DEFAULT_PT_PLUGIN_DIR,
  ptDataDir = DEFAULT_PT_DATA_DIR,
  logPath = '',
  env = process.env,
  callService = (method, body) => callConversationService(method, body, { env }),
  readTranscript = cid => {
    const p = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  },
  resolveProvider = ref => resolvePowertoolsTitleProvider(ref, { ptPluginDir, ptDataDir }),
  completeFn = null,
  timeoutMs = 25000
} = {}) {
  const cid = String(conversationId || '').trim();
  if (!cid) {
    return { ok: false, outcome: 'failed', message: '缺少会话 ID', error: 'missing-conversation-id' };
  }
  if (!SAFE_CID_RE.test(cid) || cid === '.' || cid === '..' || cid.includes('..')) {
    return { ok: false, outcome: 'failed', message: '会话 ID 无效', error: 'invalid-conversation-id' };
  }

  let phase = 'inspect-source';
  let resolvedSecret = '';
  let resolvedMeta = null;
  try {
    const sourceConv = await callService('GetConversation', { conversationId: cid });
    const convObj = sourceConv?.conversation || sourceConv || {};
    const runState = convObj?.state?.runState || '';
    const originalTitle = String(convObj?.annotations?.title || convObj?.state?.summary || '').trim();

    if (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING') {
      const res = { ok: false, outcome: 'busy', status: runState, message: '请等待会话完成后再重新生成标题' };
      appendDiagLog(logPath, { phase, sourceId: cid, modelRef: model, ...res });
      return res;
    }

    phase = 'read-transcript';
    const rawTranscript = readTranscript(cid);
    const context = extractCompactTranscriptContext(rawTranscript);
    if (!context) {
      const res = { ok: false, outcome: 'unusable', message: '未找到可用于总结标题的对话内容' };
      appendDiagLog(logPath, { phase, sourceId: cid, modelRef: model, ...res });
      return res;
    }

    phase = 'resolve-provider';
    const resolved = await resolveProvider(model);
    if (!resolved?.ok) {
      const res = {
        ok: false,
        outcome: resolved?.outcome || 'unconfigured',
        message: resolved?.message || '请先在 Powertools 中配置自定义 AI 供应商与模型'
      };
      appendDiagLog(logPath, { phase, sourceId: cid, modelRef: model, ...res });
      return res;
    }
    resolvedSecret = resolved.apiKey || '';
    resolvedMeta = {
      providerId: resolved.providerId,
      providerName: resolved.providerName,
      protocol: resolved.protocol,
      model: resolved.model
    };

    phase = 'complete-title';
    const prompt = [
      '请根据以下对话记录，生成一个简洁、准确的简体中文会话标题。',
      '要求：',
      '1. 长度为 8–18 个字，概括整段对话的核心主题与目标；',
      '2. 中英文专有名词间保持自然空格（如「Agy++ 插件开发与优化」）；',
      '3. 只输出标题本身，不要加引号、书名号、句号、前缀或任何解释。',
      '',
      context
    ].join('\n');

    const completed = await completeWithPowertoolsProvider(resolved, {
      system: DEFAULT_TITLE_SYSTEM,
      prompt,
      maxTokens: 2048,
      retryMaxTokens: 4096,
      temperature: 0.3,
      timeoutMs,
      completeFn,
      isUsableReply: text => Boolean(sanitizeGeneratedTitle(text))
    });
    const rawReply = completed.text;
    const lastFinishReason = completed.finishReason;
    const attemptCount = completed.attemptCount;

    phase = 'extract-title';
    const nextTitle = sanitizeGeneratedTitle(rawReply);
    if (!nextTitle) {
      const res = {
        ok: false,
        outcome: 'unusable',
        ...resolvedMeta,
        attemptCount,
        ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
        message: '所选模型未返回可用标题',
        rawReply: redactSecret(rawReply, resolvedSecret).slice(0, 120)
      };
      appendDiagLog(logPath, { phase, sourceId: cid, ...res });
      return res;
    }

    if (nextTitle === originalTitle) {
      const res = { ok: true, outcome: 'unchanged', title: nextTitle, ...resolvedMeta, message: `无变化 · ${nextTitle}` };
      appendDiagLog(logPath, { phase, sourceId: cid, ...res });
      return res;
    }

    // Re-check source title before overwriting so a manual rename during generation is never clobbered
    phase = 'verify-unchanged';
    const recheck = await callService('GetConversation', { conversationId: cid });
    const recheckConv = recheck?.conversation || recheck || {};
    const currentTitle = String(recheckConv?.annotations?.title || recheckConv?.state?.summary || '').trim();
    if (currentTitle && currentTitle !== originalTitle) {
      const res = {
        ok: false,
        outcome: 'changed',
        title: currentTitle,
        candidate: nextTitle,
        ...resolvedMeta,
        message: `未覆盖 · 原标题已被修改为「${currentTitle}」`
      };
      appendDiagLog(logPath, { phase, sourceId: cid, ...res });
      return res;
    }

    phase = 'update-source';
    await callService('UpdateConversation', {
      conversationId: cid,
      annotations: { title: nextTitle }
    });
    const res = {
      ok: true,
      outcome: 'updated',
      title: nextTitle,
      previousTitle: originalTitle,
      ...resolvedMeta,
      message: `已更新 · ${nextTitle}`
    };
    appendDiagLog(logPath, { phase, sourceId: cid, ...res });
    return res;
  } catch (err) {
    const safeError = redactSecret(err?.message || String(err), resolvedSecret);
    const res = {
      ok: false,
      outcome: 'failed',
      phase,
      ...(resolvedMeta || {}),
      error: safeError,
      message: `标题生成失败：${safeError || '未知错误'}`
    };
    appendDiagLog(logPath, { sourceId: cid, modelRef: model, ...res });
    return res;
  }
}
