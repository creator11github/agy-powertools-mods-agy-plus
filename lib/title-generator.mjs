import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const MAX_CONTEXT_CHARS = 2800;
const MAX_TITLE_CHARS = 48;
const MAX_LOG_BYTES = 256 * 1024;
const PROMPT_ECHO_PREFIXES = [
  '请根据以下对话摘要',
  '请根据以下对话记录',
  '要求：',
  '[agy++ temp title]'
];
const QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['《', '》'],
  ['`', '`']
];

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
    out = `${out.slice(0, head)}\n...(略)...\n${out.slice(-tail)}`;
  }
  return out;
}

export function readLatestAssistantReply(jsonlText) {
  if (typeof jsonlText !== 'string' || !jsonlText.trim()) return '';
  const lines = jsonlText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (obj?.type === 'PLANNER_RESPONSE' && typeof obj.content === 'string' && obj.content.trim()) {
      return obj.content.trim();
    }
  }
  return '';
}

export function sanitizeGeneratedTitle(raw) {
  let value = String(raw ?? '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .find(Boolean) || '';
  value = value
    .replace(/^(?:标题|会话标题|新标题|Title)\s*[:：]\s*/i, '')
    .replace(/^[-*#\d.)\s]+/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  for (let pass = 0; pass < 4; pass++) {
    const before = value;
    value = value.replace(/[。！!？?；;，,]+$/g, '').trim();
    for (const [open, close] of QUOTE_PAIRS) {
      if (value.length >= open.length + close.length && value.startsWith(open) && value.endsWith(close)) {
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

export async function regenerateConversationTitle(conversationId, {
  model = 'flash_lite',
  brainDir = join(homedir(), '.gemini', 'antigravity', 'brain'),
  logPath = '',
  env = process.env,
  callService = (method, body) => callConversationService(method, body, { env }),
  readTranscript = cid => {
    const p = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  },
  sleep = ms => new Promise(res => setTimeout(res, ms)),
  timeoutMs = 25000,
  pollIntervalMs = 700
} = {}) {
  const cid = String(conversationId || '').trim();
  if (!cid) {
    return { ok: false, outcome: 'failed', message: '缺少会话 ID', error: 'missing-conversation-id' };
  }

  let tempId = '';
  let phase = 'inspect-source';
  try {
    const sourceConv = await callService('GetConversation', { conversationId: cid });
    const convObj = sourceConv?.conversation || sourceConv || {};
    const runState = convObj?.state?.runState || '';
    const originalTitle = String(convObj?.annotations?.title || convObj?.state?.summary || '').trim();

    if (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING') {
      const res = { ok: false, outcome: 'busy', status: runState, message: '请等待会话完成后再重新生成标题' };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    phase = 'read-transcript';
    const rawTranscript = readTranscript(cid);
    const context = extractCompactTranscriptContext(rawTranscript);
    if (!context) {
      const res = { ok: false, outcome: 'unusable', message: '未找到可用于总结标题的对话内容' };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    phase = 'create-temp';
    const prompt = [
      '请根据以下对话记录，生成一个简洁、准确的简体中文会话标题。',
      '要求：',
      '1. 长度为 8–18 个字，概括整段对话的核心主题与目标；',
      '2. 中英文专有名词间保持自然空格（如「Agy++ 插件开发与优化」）；',
      '3. 只输出标题本身，不要加引号、书名号、句号、前缀或任何解释。',
      '',
      context
    ].join('\n');

    const created = await callService('CreateConversation', {
      title: '[agy++ temp title]',
      model,
      tags: ['agy-plus-temp-title'],
      prompt: [{ text: prompt }]
    });
    tempId = String(created?.conversation?.id || created?.id || '').trim();
    if (!tempId) {
      const res = { ok: false, outcome: 'failed', message: '未能启动临时标题生成会话', error: 'empty-temp-id' };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    phase = 'poll-temp';
    const deadline = Date.now() + timeoutMs;
    const idleNoReplyGraceMs = Math.min(10000, timeoutMs);
    const startAt = Date.now();
    let finalState = '';
    let rawReply = '';
    let sawRunning = false;
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);
      const poll = await callService('GetConversation', { conversationId: tempId });
      const tc = poll?.conversation || poll || {};
      finalState = tc?.state?.runState || '';
      if (finalState === 'RUN_STATE_RUNNING') sawRunning = true;
      if (finalState === 'RUN_STATE_CANCELLING') {
        const res = { ok: false, outcome: 'interrupted', status: finalState, tempId, message: '标题生成已中断' };
        appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
        return res;
      }
      // ONLY trust actual PLANNER_RESPONSE from transcript (never tc.state.summary, which mirrors user prompt)
      const assistantReply = readLatestAssistantReply(readTranscript(tempId));
      if (assistantReply && finalState === 'RUN_STATE_IDLE') {
        rawReply = assistantReply;
        break;
      }
      if (finalState === 'RUN_STATE_IDLE' && (sawRunning || Date.now() - startAt >= idleNoReplyGraceMs)) {
        rawReply = assistantReply;
        break;
      }
    }

    if (finalState !== 'RUN_STATE_IDLE') {
      const res = { ok: false, outcome: 'timeout', status: finalState || 'unknown', tempId, message: '等待标题生成超时' };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    phase = 'extract-title';
    if (!rawReply) {
      rawReply = readLatestAssistantReply(readTranscript(tempId));
    }
    const nextTitle = sanitizeGeneratedTitle(rawReply);
    if (!nextTitle) {
      const res = { ok: false, outcome: 'unusable', status: finalState, tempId, message: '所选模型未返回可用标题', rawReply: rawReply.slice(0, 120) };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    if (nextTitle === originalTitle) {
      const res = { ok: true, outcome: 'unchanged', title: nextTitle, tempId, message: `无变化 · ${nextTitle}` };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    // Re-check source title before overwriting so a manual rename during generation is never clobbered
    phase = 'verify-unchanged';
    const recheck = await callService('GetConversation', { conversationId: cid });
    const recheckConv = recheck?.conversation || recheck || {};
    const currentTitle = String(recheckConv?.annotations?.title || recheckConv?.state?.summary || '').trim();
    if (currentTitle && currentTitle !== originalTitle) {
      const res = { ok: false, outcome: 'changed', title: currentTitle, candidate: nextTitle, tempId, message: `未覆盖 · 原标题已被修改为「${currentTitle}」` };
      appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
      return res;
    }

    phase = 'update-source';
    await callService('UpdateConversation', {
      conversationId: cid,
      annotations: { title: nextTitle }
    });
    const res = { ok: true, outcome: 'updated', title: nextTitle, previousTitle: originalTitle, tempId, message: `已更新 · ${nextTitle}` };
    appendDiagLog(logPath, { phase, sourceId: cid, model, ...res });
    return res;
  } catch (err) {
    const res = {
      ok: false,
      outcome: 'failed',
      phase,
      tempId,
      error: err?.message || String(err),
      message: `标题生成失败：${err?.message || '未知错误'}`
    };
    appendDiagLog(logPath, { sourceId: cid, model, ...res });
    return res;
  } finally {
    if (tempId) {
      try {
        await callService('DeleteConversation', { conversationId: tempId });
      } catch (cleanupErr) {
        appendDiagLog(logPath, { phase: 'cleanup-temp', sourceId: cid, tempId, error: cleanupErr?.message || String(cleanupErr) });
      }
    }
  }
}
