// Pure ESM shared helpers for Antigravity chrome.i18n.getMessage offline overlay.
// Zero Node.js built-in dependencies so both renderer bundle and offline sync scripts share the exact same logic.

const SKIP_EXACT_TOKENS = new Set([
  'new', 'ok', 'git', 'ssh', 'mcp', 'api', 'url', 'uri', 'json', 'html', 'css', 'xml', 'yaml',
  'cli', 'ide', 'sdk', 'pdf', 'csv', 'png', 'jpg', 'gif', 'svg', 'pro', 'ultra', 'free', 'beta',
  'alpha', 'gemini', 'claude', 'gpt', 'antigravity', 'google', 'chrome', 'linux', 'macos',
  'windows', 'powertools', 'figma', 'linear', 'notion', 'stripe', 'vercel', 'supabase',
  'cloudflare', 'obsidian', 'android', 'python', 'node', 'npm', 'bash', 'zsh', 'powershell',
  'docker', 'kubernetes', 'github', 'gitlab', 'slack', 'discord', 'jira', 'confluence', 'canva',
  'openai', 'anthropic', 'cursor', 'codex', 'zed', 'xcode', 'vscode', 'jetbrains', 'eclipse'
]);

const TERM_NORMALIZATION_RULES = [
  [/AI\s*信用(?:额度|点数)?/g, 'AI 积分'],
  [/AI\s*积分点数/g, 'AI 积分'],
  [/AI\s*点数/g, 'AI 积分'],
  [/工作目录树/g, '工作树'],
  [/子代理/g, '子智能体'],
  [/双子座/g, 'Gemini'],
  [/反重力/g, 'Antigravity'],
  [/克劳德/g, 'Claude'],
  [/思考努力/g, '思考深度'],
  [/附带问题/g, '侧边对话'],
  [/导出神器/g, '导出产物']
];

const INLINE_SUB_LIST_RE = /^\d+\s+(?:subagents?|background tasks?|tasks?|timers?|agents?)(?:,\s*\d+\s+(?:subagents?|background tasks?|tasks?|timers?|agents?))*$/i;

export function localizeInlineSubstitution(val) {
  if (typeof val !== 'string' || !val) return val;
  const trimmed = val.trim();
  if (!INLINE_SUB_LIST_RE.test(trimmed)) return val;
  const localized = trimmed
    .replace(/(\d+)\s+subagents?/gi, '$1 个子智能体')
    .replace(/(\d+)\s+background tasks?/gi, '$1 个后台任务')
    .replace(/(\d+)\s+tasks?/gi, '$1 个任务')
    .replace(/(\d+)\s+timers?/gi, '$1 个计时器')
    .replace(/(\d+)\s+agents?/gi, '$1 个智能体')
    .replace(/,\s*/g, '、');
  return val.replace(trimmed, localized);
}

export function formatI18nTemplate(template, substitutions, options) {
  if (typeof template !== 'string' || !template) return '';
  const base = options?.escapeLt ? template.replace(/</g, '&lt;') : template;
  if (!base.includes('$')) return base;
  const subs = Array.isArray(substitutions)
    ? substitutions
    : (substitutions !== undefined && substitutions !== null ? [substitutions] : []);
  return base.replace(/\$(\$|(\d+))/g, (_, token, numStr) => {
    if (token === '$') return '$';
    const idx = Number(numStr) - 1;
    if (idx >= 0 && idx < subs.length) {
      const val = subs[idx];
      if (val === undefined || val === null) return '';
      return localizeInlineSubstitution(String(val));
    }
    return '';
  });
}

export function normalizeEnEntryToPositional(entry) {
  const msg = typeof entry === 'string' ? entry : entry?.message;
  if (typeof msg !== 'string' || !msg) return '';
  const ph = entry && typeof entry === 'object' ? entry.placeholders : null;
  if (!ph || typeof ph !== 'object') return msg;

  const map = {};
  for (const [k, v] of Object.entries(ph)) {
    const content = v && typeof v.content === 'string' ? v.content : '';
    map[k.toLowerCase()] = content;
  }
  const keys = Object.keys(map).filter(Boolean).sort((a, b) => b.length - a.length);
  if (keys.length === 0) return msg;

  const escaped = keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`\\$(?:\\$|(${escaped.join('|')})\\$)`, 'gi');
  return msg.replace(re, (full, key) => {
    if (full === '$$') return '$$';
    if (key) {
      const lower = key.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(map, lower)) {
        return map[lower];
      }
    }
    return full;
  });
}

export function shouldSkipI18nOverlayEntry(enPositional) {
  const text = String(enPositional ?? '').trim();
  if (!text || text.length > 1200) return true;

  const lower = text.toLowerCase();
  if (SKIP_EXACT_TOKENS.has(lower)) return true;

  // Skip URLs, emails, paths, versions, package IDs
  if (/^(?:https?:\/\/|file:\/\/|mailto:|customization:\/\/)/i.test(text)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return true;
  if (/^v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/i.test(text)) return true;
  if (/^[a-z0-9]+(?:[-_/][a-z0-9]+)+$/i.test(text) && !text.includes(' ')) return true;
  if (/^[@/.~\\][\w./:@-]+$/.test(text)) return true;

  // Skip keyboard shortcuts (e.g. Ctrl+Shift+V, Cmd+K, Shift+Enter)
  if (/^(?:(?:Ctrl|Cmd|Alt|Opt|Option|Shift|Meta|Enter|Esc|Escape|Tab|Space|Backspace|Delete|Up|Down|Left|Right|⌘|⇧|⌥|⌃|↵|[A-Z0-9]|F\d{1,2})\s*[+\s]\s*)+(?:Ctrl|Cmd|Alt|Opt|Option|Shift|Meta|Enter|Esc|Escape|Tab|Space|Backspace|Delete|Up|Down|Left|Right|⌘|⇧|⌥|⌃|↵|[A-Z0-9.;,/\\[\]`'=-]|F\d{1,2})$/i.test(text) && !/\b[a-z]{3,}\s+[a-z]{3,}\b/i.test(text)) {
    return true;
  }

  // Strip positional placeholders ($1..$9, $$) and verify at least one real word (>=2 letters) remains
  const stripped = text.replace(/\$\$/g, '').replace(/\$\d+/g, '').trim();
  const latinMatches = stripped.match(/[A-Za-z]/g) || [];
  if (latinMatches.length < 2 || !/[A-Za-z]{2,}/.test(stripped)) return true;

  return false;
}

export function protectPlaceholders(positionalStr) {
  const input = String(positionalStr ?? '');
  const tokens = [];
  const counts = {};
  const text = input.replace(/\$(\$|(\d)(s\b)?)/g, (_, token, digit, secUnit) => {
    const marker = token === '$' ? 'XDOLLARX' : (secUnit ? `XPH${digit}SECX` : `XPH${digit}X`);
    if (!counts[marker]) {
      counts[marker] = 0;
      tokens.push(marker);
    }
    counts[marker] += 1;
    return marker;
  });
  return { text, tokens, counts };
}

export function restoreAndVerifyPlaceholders(translatedStr, tokens = [], expectedCounts = null) {
  if (typeof translatedStr !== 'string') return null;
  let out = translatedStr.trim();
  if (!out) return null;

  // Normalize minor casing/spacing mutations introduced by machine translation
  out = out.replace(/X\s*DOLLAR\s*X/gi, 'XDOLLARX');
  out = out.replace(/X\s*PH\s*(\d)\s*SEC\s*X/gi, (_, d) => `XPH${d}SECX`);
  out = out.replace(/X\s*PH\s*(\d)\s*X/gi, (_, d) => `XPH${d}X`);

  // Verify every token matches exact expected occurrence count (if missing/corrupted, reject)
  const counts = expectedCounts || {};
  for (const tok of tokens) {
    const re = new RegExp(tok, 'g');
    const found = (out.match(re) || []).length;
    const expected = counts[tok] || 1;
    if (found !== expected) return null;
  }

  // Restore tokens to positional format (seconds markers before bare positional markers)
  out = out.replace(/XPH(\d)SECX/g, (_, d) => `$${d} 秒`);
  out = out.replace(/XPH(\d)X/g, (_, d) => `$${d}`);
  out = out.replace(/XDOLLARX/g, '$$');

  // Subtle terminology normalization to stay aligned with Powertools / AGY++ zh-CN glossary
  for (const [re, repl] of TERM_NORMALIZATION_RULES) {
    out = out.replace(re, repl);
  }
  return out;
}

const ICU_HEADER_RE = /\{([A-Za-z0-9_]+),\s*(plural|select|selectordinal)\s*,/;
const CORRUPTED_ICU_RE = /\{[A-Za-z0-9_]+[，,]\s*(?:复数|选择)|\{[A-Za-z0-9_]+，\s*(?:plural|select|selectordinal)/i;

export function isIcuMessage(str) {
  return typeof str === 'string' && ICU_HEADER_RE.test(str);
}

export function isCorruptedIcuMessage(str) {
  return typeof str === 'string' && CORRUPTED_ICU_RE.test(str);
}

function hasBalancedBraces(str) {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function parseIcuMessage(str) {
  if (typeof str !== 'string' || !isIcuMessage(str) || !hasBalancedBraces(str)) return null;
  const headerMatch = ICU_HEADER_RE.exec(str);
  if (!headerMatch) return null;

  const start = headerMatch.index;
  const prefix = str.slice(0, start);
  const variable = headerMatch[1];
  const kind = headerMatch[2];
  let pos = start + headerMatch[0].length;
  const branches = [];

  while (pos < str.length) {
    while (pos < str.length && /\s/.test(str[pos])) pos += 1;
    if (pos >= str.length) return null;
    if (str[pos] === '}') {
      const suffix = str.slice(pos + 1);
      // Reject multiple/nested ICU blocks in suffix or prefix
      if (isIcuMessage(prefix) || isIcuMessage(suffix) || branches.length === 0) return null;
      return { prefix, variable, kind, branches, suffix };
    }

    const selStart = pos;
    while (pos < str.length && !/[\s{}]/.test(str[pos])) pos += 1;
    const selector = str.slice(selStart, pos);
    if (!selector) return null;
    while (pos < str.length && /\s/.test(str[pos])) pos += 1;
    if (str[pos] !== '{') return null;

    let depth = 0;
    const bodyStart = pos + 1;
    let bodyEnd = -1;
    while (pos < str.length) {
      if (str[pos] === '{') depth += 1;
      else if (str[pos] === '}') {
        depth -= 1;
        if (depth === 0) {
          bodyEnd = pos;
          pos += 1;
          break;
        }
      }
      pos += 1;
    }
    if (bodyEnd === -1) return null;
    const body = str.slice(bodyStart, bodyEnd);
    // Reject nested ICU plural/select inside a branch
    if (isIcuMessage(body)) return null;
    branches.push({ selector, body });
  }

  return null;
}

export function protectIcuBranch(body) {
  const input = String(body ?? '');
  const tokens = [];
  const counts = {};
  const varList = [];
  const addToken = marker => {
    if (!counts[marker]) {
      counts[marker] = 0;
      tokens.push(marker);
    }
    counts[marker] += 1;
    return marker;
  };

  // Protect inner {varName} placeholders, positional $1/$1s/$$ placeholders, and ICU #
  let text = input.replace(/\{([A-Za-z0-9_]+)\}/g, full => {
    let idx = varList.indexOf(full);
    if (idx === -1) {
      idx = varList.length;
      varList.push(full);
    }
    return addToken(`XVAR${idx}X`);
  });

  text = text.replace(/\$(\$|(\d)(s\b)?)/g, (_, token, digit, secUnit) => {
    if (token === '$') return addToken('XDOLLARX');
    return addToken(secUnit ? `XPH${digit}SECX` : `XPH${digit}X`);
  });

  text = text.replace(/#/g, () => addToken('XHASHX'));
  return { text, tokens, counts, varList };
}

export function restoreIcuBranch(translatedStr, tokens = [], expectedCounts = null, varList = []) {
  if (typeof translatedStr !== 'string') return null;
  let out = translatedStr.trim();
  if (!out) return null;

  out = out.replace(/X\s*VAR\s*(\d+)\s*X/gi, (_, idx) => `XVAR${idx}X`);
  out = out.replace(/X\s*HASH\s*X/gi, 'XHASHX');
  out = out.replace(/X\s*DOLLAR\s*X/gi, 'XDOLLARX');
  out = out.replace(/X\s*PH\s*(\d)\s*SEC\s*X/gi, (_, d) => `XPH${d}SECX`);
  out = out.replace(/X\s*PH\s*(\d)\s*X/gi, (_, d) => `XPH${d}X`);

  const counts = expectedCounts || {};
  for (const tok of tokens) {
    const re = new RegExp(tok, 'g');
    const found = (out.match(re) || []).length;
    const expected = counts[tok] || 1;
    if (found !== expected) return null;
  }

  out = out.replace(/XHASHX/g, '#');
  out = out.replace(/XVAR(\d+)X/g, (_, idx) => varList[Number(idx)] ?? '');
  out = out.replace(/XPH(\d)SECX/g, (_, d) => `$${d} 秒`);
  out = out.replace(/XPH(\d)X/g, (_, d) => `$${d}`);
  out = out.replace(/XDOLLARX/g, '$$');

  for (const [re, repl] of TERM_NORMALIZATION_RULES) {
    out = out.replace(re, repl);
  }
  return out;
}

export function rebuildIcuMessage(parsed, translatedBodies) {
  if (!parsed || !Array.isArray(parsed.branches) || !Array.isArray(translatedBodies)) return null;
  if (parsed.branches.length !== translatedBodies.length) return null;
  const parts = [];
  for (let i = 0; i < parsed.branches.length; i++) {
    const body = translatedBodies[i];
    if (typeof body !== 'string' || !body.trim() || !hasBalancedBraces(body)) return null;
    parts.push(`${parsed.branches[i].selector} {${body}}`);
  }
  const rebuilt = `${parsed.prefix}{${parsed.variable}, ${parsed.kind}, ${parts.join(' ')}}${parsed.suffix}`;
  if (!hasBalancedBraces(rebuilt)) return null;
  if (!ICU_HEADER_RE.test(rebuilt)) return null;
  if (isCorruptedIcuMessage(rebuilt)) return null;
  return rebuilt;
}
