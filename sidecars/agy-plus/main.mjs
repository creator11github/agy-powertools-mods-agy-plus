import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, normalizeSettings, PLUGIN_ID } from '../../lib/settings.mjs';
import { callConversationService, regenerateConversationTitle, resolveConversationServiceEnv } from '../../lib/title-generator.mjs';
import { clearTranslationCache, loadTranslationCache, translateMarketplaceBatch } from '../../lib/marketplace-translator.mjs';

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = resolve(dirname(__filename), '..', '..');
const GEMINI_ROOT = join(homedir(), '.gemini');
const CONFIG_PATH = join(GEMINI_ROOT, 'config', 'config.json');
const DATA_DIR = join(GEMINI_ROOT, 'antigravity', 'plugin_data', PLUGIN_ID);
const PT_QUOTA_PATH = join(GEMINI_ROOT, 'antigravity', 'plugin_data', 'agy-powertools', 'quota-snapshots.json');
const SETTINGS_PATH = join(DATA_DIR, 'settings.json');
const PID_PATH = join(DATA_DIR, 'runtime.pid');
const TITLE_LOG_PATH = join(DATA_DIR, 'title-regen.log');
const MARKETPLACE_CACHE_PATH = join(DATA_DIR, 'marketplace-i18n-cache.json');
const I18N_OVERLAY_PATH = join(DATA_DIR, 'i18n-overlay.json');
const BUNDLED_I18N_OVERLAY_PATH = join(PLUGIN_ROOT, 'data', 'i18n-overlay.json');

function overlayStamp() {
  return `${fileStamp(I18N_OVERLAY_PATH)}|${fileStamp(BUNDLED_I18N_OVERLAY_PATH)}`;
}

function readOverlayFile(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed?.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
      return {
        schemaVersion: Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : 0,
        entries: parsed.entries
      };
    }
  } catch {}
  return null;
}
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

function ensureDataDir() {
  mkdirSync(DATA_DIR, { recursive: true });
}

let atomicWriteSeq = 0;

function atomicWriteJson(filePath, data) {
  ensureDataDir();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

export function loadSettings(dataDir = DATA_DIR) {
  const primary = join(dataDir, 'settings.json');
  const backup = `${primary}.bak`;
  for (const p of [primary, backup]) {
    try {
      if (existsSync(p)) {
        const parsed = JSON.parse(readFileSync(p, 'utf8'));
        return normalizeSettings(parsed);
      }
    } catch {}
  }
  return normalizeSettings(DEFAULT_SETTINGS);
}

export function saveSettings(patch, dataDir = DATA_DIR) {
  const current = loadSettings(dataDir);
  const merged = {
    ...current,
    ...(patch || {}),
    ...(patch?.betterUi ? { betterUi: { ...(current.betterUi || {}), ...patch.betterUi } } : {})
  };
  const next = normalizeSettings(merged);
  const primary = join(dataDir, 'settings.json');
  const backup = `${primary}.bak`;
  atomicWriteJson(primary, next);
  try { atomicWriteJson(backup, next); } catch {}
  return next;
}

export function readLatestQuotaSnapshot(quotaFilePath = PT_QUOTA_PATH) {
  try {
    if (!existsSync(quotaFilePath)) return null;
    const raw = JSON.parse(readFileSync(quotaFilePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    let latest = null;
    for (const entry of Object.values(raw)) {
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.groups)) continue;
      if (!latest || (Number(entry.observedAt) || 0) > (Number(latest.observedAt) || 0)) {
        latest = entry;
      }
    }
    if (!latest) return null;
    return {
      observedAt: Number(latest.observedAt) || 0,
      groups: latest.groups.map(g => ({
        displayName: String(g?.displayName || ''),
        buckets: Array.isArray(g?.buckets)
          ? g.buckets.map(b => ({
              bucketId: String(b?.bucketId || ''),
              window: String(b?.window || ''),
              remainingPercent: Number(b?.remainingPercent),
              resetAt: b?.resetAt ?? b?.resetTimeMs ?? null
            }))
          : []
      }))
    };
  } catch {
    return null;
  }
}

async function fetchConversationMap(env = process.env) {
  if (!resolveConversationServiceEnv(env)) return null;
  const map = {};
  let pageToken = '';
  for (let page = 0; page < 5; page++) {
    const payload = { pageSize: 100, includeArchived: false };
    if (pageToken) payload.pageToken = pageToken;
    const res = await callConversationService('ListConversations', payload, { env, timeoutMs: 4000 });
    const list = Array.isArray(res?.conversations) ? res.conversations : [];
    for (const c of list) {
      if (!c?.id) continue;
      map[c.id] = {
        projectId: String(c.metadata?.projectId || ''),
        title: String(c.annotations?.title || c.state?.summary || ''),
        runState: String(c.state?.runState || '')
      };
    }
    pageToken = String(res?.nextPageToken || '');
    if (!pageToken || list.length === 0) break;
  }
  return map;
}

function fileStamp(p) {
  try {
    const st = statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

function isPluginEnabled() {
  try {
    if (!existsSync(CONFIG_PATH)) return true;
    const cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    if (!cfg?.plugins || !Object.hasOwn(cfg.plugins, PLUGIN_ID)) return true;
    return cfg.plugins[PLUGIN_ID]?.enabled !== false;
  } catch {
    return true;
  }
}

function stripEsmSyntax(source) {
  return source
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:const|let|var|function|async\s+function|class)\b)/gm, '');
}

const DEFAULT_DISCOVERED_MODELS = Object.freeze([
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash-tiered',
  'gemini-4-carbon-low',
  'gemini-4-carbon-medium',
  'gemini-4-carbon-high',
  'gemini-4-neon-low',
  'gemini-4-neon-medium',
  'gemini-4-neon-high',
  'gemini-4-neon-xhigh',
  'gemini-helium-low',
  'gemini-helium-medium',
  'gemini-helium-high',
  'gemini-4-hydrogen-low',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'claude-sonnet-5-5-low',
  'claude-sonnet-5-5-medium',
  'claude-sonnet-5-5-high',
  'claude-opus-5-5-low',
  'claude-opus-5-5-medium',
  'claude-opus-5-5-high'
]);

async function discoverAvailableModels(env = process.env) {
  if (!resolveConversationServiceEnv(env)) return [...DEFAULT_DISCOVERED_MODELS];
  try {
    const created = await callConversationService('CreateConversation', { title: '[probe]', model: '__agy_plus_probe__' }, { env, timeoutMs: 3000 });
    const strayId = String(created?.conversation?.id || created?.id || '').trim();
    if (strayId) {
      await callConversationService('DeleteConversation', { conversationId: strayId }, { env, timeoutMs: 3000 }).catch(() => {});
    }
  } catch (err) {
    const msg = String(err?.message || '');
    const m = /available models:\s*([^(]+)/i.exec(msg);
    if (m) {
      const list = m[1]
        .split(',')
        .map(s => s.trim())
        .filter(s => /^[a-z0-9][a-z0-9._-]{1,79}$/i.test(s) && !s.includes('tiered'));
      if (list.length > 0) return list;
    }
  }
  return [...DEFAULT_DISCOVERED_MODELS];
}

function openExternalInSystemBrowser(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (process.platform === 'win32') {
      spawn('rundll32.exe', ['url.dll,FileProtocolHandler', u.href], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [u.href], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [u.href], { detached: true, stdio: 'ignore' }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

const BUNDLE_FILES = Object.freeze([
  join(PLUGIN_ROOT, 'lib', 'settings.mjs'),
  join(PLUGIN_ROOT, 'lib', 'typography-css.mjs'),
  join(PLUGIN_ROOT, 'lib', 'html-to-markdown.mjs'),
  join(PLUGIN_ROOT, 'lib', 'i18n-overlay.mjs'),
  join(PLUGIN_ROOT, 'lib', 'marketplace-shared.mjs'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'dom-utils.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'typography.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'settings-ui-kit.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'settings-page.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'paste-mode.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'context-menu.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'sidebar-quota.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'quick-polish.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'sidebar-coloring.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'title-regenerator.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'marketplace-translate.js'),
  join(PLUGIN_ROOT, 'lib', 'modules', 'native-i18n-overlay.js'),
  join(PLUGIN_ROOT, 'lib', 'renderer.js')
]);

let cachedBundleStamp = '';
let cachedBundleCombined = '';
let cachedBundleHash = '';

function getCachedBundleSource() {
  const stamp = BUNDLE_FILES.map(fileStamp).join('|');
  if (stamp && stamp === cachedBundleStamp && cachedBundleCombined && cachedBundleHash) {
    return { combined: cachedBundleCombined, hash: cachedBundleHash };
  }
  const combined = BUNDLE_FILES.map(p => stripEsmSyntax(readFileSync(p, 'utf8'))).join('\n\n');
  const hash = createHash('sha256').update(combined).digest('hex').slice(0, 16);
  cachedBundleStamp = stamp;
  cachedBundleCombined = combined;
  cachedBundleHash = hash;
  return { combined, hash };
}

export function buildI18nPreloadScript(entries, enabled = true) {
  if (!enabled || !entries || typeof entries !== 'object' || Array.isArray(entries)) return '';
  if (Object.keys(entries).length === 0) return '';
  return `(() => {
  try {
    if (globalThis.__agyPlusPreloadInstalled) return;
    globalThis.__agyPlusPreloadInstalled = true;
    const OVERLAY = ${JSON.stringify(entries)};
    const SUB_LIST_RE = /^\\d+\\s+(?:subagents?|background tasks?|tasks?|timers?|agents?)(?:,\\s*\\d+\\s+(?:subagents?|background tasks?|tasks?|timers?|agents?))*$/i;
    const formatLocal = (tpl, subs, opts) => {
      if (typeof tpl !== 'string' || !tpl) return '';
      const base = opts?.escapeLt ? tpl.replace(/</g, '&lt;') : tpl;
      if (!base.includes('$')) return base;
      const arr = Array.isArray(subs) ? subs : (subs !== undefined && subs !== null ? [subs] : []);
      return base.replace(/\\$(\\$|(\\d+))/g, (_, tok, num) => {
        if (tok === '$') return '$';
        const idx = Number(num) - 1;
        if (idx < 0 || idx >= arr.length || arr[idx] === undefined || arr[idx] === null) return '';
        const val = String(arr[idx]);
        const tr = val.trim();
        if (!SUB_LIST_RE.test(tr)) return val;
        const loc = tr
          .replace(/(\\d+)\\s+subagents?/gi, '$1 个子智能体')
          .replace(/(\\d+)\\s+background tasks?/gi, '$1 个后台任务')
          .replace(/(\\d+)\\s+tasks?/gi, '$1 个任务')
          .replace(/(\\d+)\\s+timers?/gi, '$1 个计时器')
          .replace(/(\\d+)\\s+agents?/gi, '$1 个智能体')
          .replace(/,\\s*/g, '、');
        return val.replace(tr, loc);
      });
    };
    const isZh = () => {
      const lang = globalThis.__agyInitialSettings?.language;
      return typeof lang === 'string' && lang ? (lang !== 'en' && lang.startsWith('zh')) : true;
    };
    const wrapI18n = obj => {
      if (!obj || typeof obj.getMessage !== 'function') return obj;
      if (obj.getMessage.__agyPlusPreloadOrig) return obj;
      const orig = obj.getMessage;
      const wrapped = function agyPlusPreloadGetMessage(id, subs, opts) {
        try {
          if (!isZh() || typeof id !== 'string') return orig.call(this, id, subs, opts);
          if (!Object.prototype.hasOwnProperty.call(OVERLAY, id)) return orig.call(this, id, subs, opts);
          const tpl = OVERLAY[id];
          if (!tpl) return orig.call(this, id, subs, opts);
          const out = formatLocal(tpl, subs, opts);
          if (!out) return orig.call(this, id, subs, opts);
          const lang = globalThis.__agyInitialSettings?.language;
          return lang === 'zh-TW' && typeof globalThis.__agyToZhTw === 'function'
            ? globalThis.__agyToZhTw(out)
            : out;
        } catch {
          return orig.call(this, id, subs, opts);
        }
      };
      wrapped.__agyPlusPreloadOrig = orig;
      try {
        obj.getMessage = wrapped;
      } catch {
        try {
          Object.defineProperty(obj, 'getMessage', { value: wrapped, writable: true, enumerable: true, configurable: true });
        } catch {}
      }
      return obj;
    };
    const ch = globalThis.chrome ?? (globalThis.chrome = {});
    if (ch.i18n) {
      wrapI18n(ch.i18n);
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(ch, 'i18n');
    if (desc && !desc.configurable) return;
    let currentI18n = ch.i18n;
    Object.defineProperty(ch, 'i18n', {
      configurable: true,
      enumerable: true,
      get() { return currentI18n; },
      set(val) { currentI18n = wrapI18n(val); }
    });
  } catch {}
})();`;
}

export function buildRendererBundle({
  apiOrigin,
  apiToken,
  settings,
  quotaSnapshot = null,
  conversationMap = {},
  availableModels = DEFAULT_DISCOVERED_MODELS,
  initialI18nOverlay = null
}) {
  const { combined, hash } = getCachedBundleSource();
  const expr = `(() => {
  if (globalThis.__agyPlusBundleHash === ${JSON.stringify(hash)} && globalThis.__agyPlus) {
    globalThis.__agyPlus.applyRemoteEndpoint?.(${JSON.stringify(apiOrigin)}, ${JSON.stringify(apiToken)});
    globalThis.__agyPlus.applyRemoteSettings(${JSON.stringify(settings)});
    globalThis.__agyPlus.applyQuotaSnapshot(${JSON.stringify(quotaSnapshot)});
    globalThis.__agyPlus.applyConversationMap(${JSON.stringify(conversationMap)});
    globalThis.__agyPlus.applyAvailableModels?.(${JSON.stringify(availableModels)});
    return { status: 'updated', version: globalThis.__agyPlus.version, modules: globalThis.__agyPlus.listModules() };
  }
${combined}
  const runtime = createRendererRuntime({
    version: ${JSON.stringify(VERSION)},
    initialSettings: ${JSON.stringify(settings)},
    initialQuota: ${JSON.stringify(quotaSnapshot)},
    initialConversationMap: ${JSON.stringify(conversationMap)},
    initialAvailableModels: ${JSON.stringify(availableModels)},
    initialI18nOverlay: ${JSON.stringify(initialI18nOverlay)},
    apiOrigin: ${JSON.stringify(apiOrigin)},
    apiToken: ${JSON.stringify(apiToken)},
    FONT_BOUNDS,
    TYPOGRAPHY_STYLE_ID,
    normalizeSettings,
    buildTypographyCss,
    hasRichMarkdownStructure,
    htmlToMarkdown,
    formatI18nTemplate,
    STATIC_MARKETPLACE_DICT,
    shouldTranslateMarketplaceText,
    AGY_PANEL_ATTR,
    AGY_PANEL_ID,
    AGY_COMPOSER_DIRECT,
    AGY_COMPOSER_EXCLUDED,
    ensureStyleTag,
    positionFixedOverlay,
    walkReactFiber,
    moduleFactories: [
      createTypographyModule,
      createSettingsPageModule,
      createPasteModeModule,
      createContextMenuModule,
      createSidebarQuotaModule,
      createQuickPolishModule,
      createSidebarColoringModule,
      createTitleRegeneratorModule,
      createMarketplaceTranslateModule,
      createNativeI18nOverlayModule
    ]
  });
  globalThis.__agyPlusBundleHash = ${JSON.stringify(hash)};
  return { status: 'mounted', version: runtime.version, modules: runtime.listModules() };
})();`;
  return { hash, expr };
}

function readWindowsClipboardHtml() {
  return new Promise(resolvePromise => {
    if (process.platform !== 'win32') {
      resolvePromise({ html: '', plain: '' });
      return;
    }
    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$html = ''
$plain = ''
try {
  if ([System.Windows.Forms.Clipboard]::ContainsText([System.Windows.Forms.TextDataFormat]::Html)) {
    $html = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::Html)
  }
  if ([System.Windows.Forms.Clipboard]::ContainsText([System.Windows.Forms.TextDataFormat]::UnicodeText)) {
    $plain = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText)
  }
} catch {}
@{ html = $html; plain = $plain } | ConvertTo-Json -Compress
`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], {
      shell: false,
      windowsHide: true
    });
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolvePromise({ html: '', plain: '' });
    }, 2500);
    child.stdout.setEncoding('utf8').on('data', d => { out += d; });
    child.on('error', () => { clearTimeout(timer); resolvePromise({ html: '', plain: '' }); });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out.trim() || '{}');
        resolvePromise({
          html: typeof parsed.html === 'string' ? parsed.html : '',
          plain: typeof parsed.plain === 'string' ? parsed.plain : ''
        });
      } catch {
        resolvePromise({ html: '', plain: '' });
      }
    });
  });
}

function resolveDevToolsPortFile() {
  const envFile = process.env.ANTIGRAVITY_CDP_PORT_FILE || process.env.AGY_BROWSER_ACTIVE_PORT_FILE;
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const candidates = [
    envFile,
    join(appData, 'Antigravity', 'DevToolsActivePort'),
    join(localAppData, 'Antigravity', 'DevToolsActivePort')
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return '';
}

function readCdpPort() {
  const portFile = resolveDevToolsPortFile();
  if (!portFile) return null;
  try {
    const lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
    const port = parseInt(lines[0], 10);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

class SimpleCdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 1;
    this.pending = new Map();
    this.closed = false;
  }

  connect() {
    return new Promise((res, rej) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timeout = setTimeout(() => {
        try { ws.close(); } catch {}
        rej(new Error('CDP connect timeout'));
      }, 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timeout);
        res(this);
      });
      ws.addEventListener('error', err => {
        clearTimeout(timeout);
        rej(err);
      });
      ws.addEventListener('message', evt => {
        try {
          const msg = JSON.parse(String(evt.data || '{}'));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: ok, reject: fail, timer } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(timer);
            if (msg.error) fail(new Error(msg.error.message || 'CDP error'));
            else ok(msg.result);
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const { reject: fail, timer } of this.pending.values()) {
          clearTimeout(timer);
          fail(new Error('CDP closed'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP not open'));
    }
    const id = this.seq++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`CDP timeout: ${method}`));
      }, 8000);
      this.pending.set(id, { resolve: res, reject: rej, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
  }
}

function isTargetEligible(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '');
  if (!url || url.startsWith('devtools://') || url.startsWith('chrome-extension://') || url.startsWith('about:') || url.startsWith('data:')) return false;
  return true;
}

async function startSidecar() {
  ensureDataDir();
  writeFileSync(PID_PATH, String(process.pid), 'utf8');

  let currentSettings = loadSettings();
  if (!existsSync(SETTINGS_PATH)) {
    currentSettings = saveSettings(currentSettings);
  }
  let lastSettingsHash = createHash('sha256').update(JSON.stringify(currentSettings)).digest('hex').slice(0, 12);
  let lastQuotaStamp = fileStamp(PT_QUOTA_PATH);
  let lastOverlayStamp = overlayStamp();
  let lastOverlayPreloadEnabled = Boolean(currentSettings.enabled && currentSettings.betterUi?.nativeI18nOverlayEnabled !== false);
  let currentQuota = readLatestQuotaSnapshot();
  let currentConvMap = {};
  let lastConvMapHash = '';
  let lastConvSyncAt = 0;
  let convSyncInFlight = false;
  let marketplaceCache = loadTranslationCache(MARKETPLACE_CACHE_PATH);
  let availableModels = [...DEFAULT_DISCOVERED_MODELS];
  let modelsDiscoveredLive = false;
  let modelsDiscoveryInFlight = false;
  let cachedOverlayStamp = '';
  let cachedOverlayEntries = {};
  let syncingTargets = false;
  let pollTimer = 0;
  let fastBootUntil = Date.now() + 20000;
  const activeTitleRegens = new Set();

  function loadI18nOverlayCached() {
    const stamp = overlayStamp();
    if (stamp === cachedOverlayStamp) return cachedOverlayEntries;
    const bundled = readOverlayFile(BUNDLED_I18N_OVERLAY_PATH);
    const user = readOverlayFile(I18N_OVERLAY_PATH);
    let chosen = null;
    if (user && bundled) {
      chosen = user.schemaVersion >= bundled.schemaVersion ? user : bundled;
    } else {
      chosen = user || bundled;
    }
    cachedOverlayEntries = chosen ? chosen.entries : {};
    cachedOverlayStamp = stamp;
    return cachedOverlayEntries;
  }

  const apiToken = randomBytes(24).toString('hex');
  const clients = new Map();
  let apiOrigin = '';
  let shuttingDown = false;

  async function broadcastSettings(next) {
    const expr = `globalThis.__agyPlus?.applyRemoteSettings?.(${JSON.stringify(next)});`;
    for (const entry of clients.values()) {
      void entry.client.send('Runtime.evaluate', { expression: expr }).catch(() => {});
    }
  }

  async function broadcastConvMap(next) {
    const expr = `globalThis.__agyPlus?.applyConversationMap?.(${JSON.stringify(next)});`;
    for (const entry of clients.values()) {
      void entry.client.send('Runtime.evaluate', { expression: expr }).catch(() => {});
    }
  }

  function readJsonBody(req, maxBytes = 65536) {
    return new Promise((res, rej) => {
      let settled = false;
      let tooLarge = false;
      let totalBytes = 0;
      const chunks = [];
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        fn(val);
      };
      req.on('data', chunk => {
        if (tooLarge) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          tooLarge = true;
          chunks.length = 0;
          req.pause();
          const err = new Error('Body too large');
          err.statusCode = 413;
          done(rej, err);
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (tooLarge || settled) return;
        const body = Buffer.concat(chunks).toString('utf8');
        try {
          done(res, JSON.parse(body || '{}'));
        } catch {
          const err = new Error('Invalid JSON');
          err.statusCode = 400;
          done(rej, err);
        }
      });
      req.on('error', err => done(rej, err));
      req.on('aborted', () => done(rej, new Error('Request aborted')));
    });
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${apiToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/settings') {
      currentSettings = loadSettings();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, settings: currentSettings }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/settings') {
      try {
        const patch = await readJsonBody(req);
        currentSettings = saveSettings(patch);
        void broadcastSettings(currentSettings);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, settings: currentSettings }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Invalid JSON' }));
      }
      return;
    }

    if (req.method === 'GET' && req.url === '/api/quota') {
      currentQuota = readLatestQuotaSnapshot();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, quota: currentQuota }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/conversation-map') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, conversations: currentConvMap }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/regenerate-title') {
      try {
        const body = await readJsonBody(req);
        currentSettings = loadSettings();
        const model = currentSettings.betterUi?.titleModel || 'flash_lite';
        const task = regenerateConversationTitle(body.conversationId, {
          model,
          logPath: TITLE_LOG_PATH
        });
        activeTitleRegens.add(task);
        let result;
        try {
          result = await task;
        } finally {
          activeTitleRegens.delete(task);
        }
        if (result?.ok) {
          // Refresh conversation map immediately after rename
          try {
            const fresh = await fetchConversationMap();
            if (fresh) {
              currentConvMap = fresh;
              lastConvMapHash = createHash('sha256').update(JSON.stringify(fresh)).digest('hex').slice(0, 12);
              void broadcastConvMap(currentConvMap);
            }
          } catch {}
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, outcome: 'failed', message: err?.message || '服务器内部错误' }));
      }
      return;
    }

    if (req.method === 'GET' && req.url === '/api/clipboard-html') {
      const clip = await readWindowsClipboardHtml();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(clip));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/translate-batch') {
      try {
        const body = await readJsonBody(req, 262144);
        const result = await translateMarketplaceBatch(body?.texts, {
          cachePath: MARKETPLACE_CACHE_PATH,
          memoryCache: marketplaceCache
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        const code = Number(err?.statusCode) || 500;
        if (!res.headersSent && !res.destroyed) {
          const headers = { 'Content-Type': 'application/json' };
          if (code === 413) headers.Connection = 'close';
          res.writeHead(code, headers);
          res.end(JSON.stringify({ ok: false, translations: {}, error: err?.message || '翻译失败' }));
        }
      }
      return;
    }

    if (req.method === 'GET' && req.url === '/api/i18n-overlay') {
      const entries = loadI18nOverlayCached();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, count: Object.keys(entries).length, entries }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/translate-cache/clear') {
      marketplaceCache = {};
      clearTranslationCache(MARKETPLACE_CACHE_PATH);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/models') {
      if (!modelsDiscoveredLive && resolveConversationServiceEnv(process.env)) {
        const refreshed = await discoverAvailableModels();
        if (refreshed.length > 0) {
          availableModels = refreshed;
          modelsDiscoveredLive = true;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, models: availableModels }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/open-external') {
      try {
        const body = await readJsonBody(req);
        const ok = openExternalInSystemBrowser(body?.url);
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  await new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      apiOrigin = `http://127.0.0.1:${addr.port}`;
      res();
    });
  });

  async function syncPreloadScript(entry) {
    if (!entry || entry.client.closed) return;
    if (entry.preloadScriptId) {
      try {
        await entry.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.preloadScriptId });
      } catch {}
      entry.preloadScriptId = '';
    }
    const enabled = Boolean(currentSettings.enabled && currentSettings.betterUi?.nativeI18nOverlayEnabled !== false);
    const src = buildI18nPreloadScript(loadI18nOverlayCached(), enabled);
    if (!src) return;
    try {
      const res = await entry.client.send('Page.addScriptToEvaluateOnNewDocument', { source: src });
      if (res?.identifier) entry.preloadScriptId = res.identifier;
    } catch {}
  }

  function refreshModelsInBackground() {
    if (shuttingDown || modelsDiscoveredLive || modelsDiscoveryInFlight) return;
    if (!resolveConversationServiceEnv(process.env)) return;
    modelsDiscoveryInFlight = true;
    void discoverAvailableModels()
      .then(list => {
        if (shuttingDown || !Array.isArray(list) || list.length === 0) return;
        availableModels = list;
        modelsDiscoveredLive = true;
        const expr = `globalThis.__agyPlus?.applyAvailableModels?.(${JSON.stringify(availableModels)});`;
        for (const entry of clients.values()) {
          void entry.client.send('Runtime.evaluate', { expression: expr }).catch(() => {});
        }
      })
      .catch(() => {})
      .finally(() => {
        modelsDiscoveryInFlight = false;
      });
  }

  function syncConversationMapBackground() {
    if (shuttingDown || convSyncInFlight) return;
    convSyncInFlight = true;
    void fetchConversationMap()
      .then(freshMap => {
        if (shuttingDown || !freshMap) return;
        const nextHash = createHash('sha256').update(JSON.stringify(freshMap)).digest('hex').slice(0, 12);
        if (nextHash !== lastConvMapHash) {
          lastConvMapHash = nextHash;
          currentConvMap = freshMap;
          const expr = `globalThis.__agyPlus?.applyConversationMap?.(${JSON.stringify(currentConvMap)});`;
          for (const entry of clients.values()) {
            void entry.client.send('Runtime.evaluate', { expression: expr }).catch(() => {});
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        convSyncInFlight = false;
      });
  }

  async function syncTargets() {
    if (shuttingDown || syncingTargets) return;
    syncingTargets = true;
    try {
      await syncTargetsInner();
    } finally {
      syncingTargets = false;
    }
  }

  async function syncTargetsInner() {
    if (shuttingDown) return;
    if (!isPluginEnabled()) {
      await shutdown();
      return;
    }
    const port = readCdpPort();
    if (!port) return;

    let targets = [];
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!resp.ok) return;
      targets = await resp.json();
    } catch {
      return;
    }

    currentSettings = loadSettings();
    const nextSettingsHash = createHash('sha256').update(JSON.stringify(currentSettings)).digest('hex').slice(0, 12);
    const settingsChanged = nextSettingsHash !== lastSettingsHash;
    if (settingsChanged) lastSettingsHash = nextSettingsHash;

    const nextPreloadEnabled = Boolean(currentSettings.enabled && currentSettings.betterUi?.nativeI18nOverlayEnabled !== false);
    const preloadEnabledChanged = nextPreloadEnabled !== lastOverlayPreloadEnabled;
    if (preloadEnabledChanged) lastOverlayPreloadEnabled = nextPreloadEnabled;

    const nextQuotaStamp = fileStamp(PT_QUOTA_PATH);
    let quotaChanged = false;
    if (nextQuotaStamp !== lastQuotaStamp) {
      lastQuotaStamp = nextQuotaStamp;
      currentQuota = readLatestQuotaSnapshot();
      quotaChanged = true;
    }

    const nextOverlayStamp = overlayStamp();
    let overlayChanged = false;
    if (nextOverlayStamp !== lastOverlayStamp) {
      lastOverlayStamp = nextOverlayStamp;
      overlayChanged = true;
    }

    const now = Date.now();
    if (now - lastConvSyncAt >= 12000) {
      lastConvSyncAt = now;
      syncConversationMapBackground();
    }

    const { hash } = getCachedBundleSource();
    let cachedExpr = '';
    const getExpr = () => {
      if (!cachedExpr) {
        cachedExpr = buildRendererBundle({
          apiOrigin,
          apiToken,
          settings: currentSettings,
          quotaSnapshot: currentQuota,
          conversationMap: currentConvMap,
          availableModels
        }).expr;
      }
      return cachedExpr;
    };
    const seenIds = new Set();

    for (const target of targets) {
      if (!isTargetEligible(target)) continue;
      seenIds.add(target.id);
      let entry = clients.get(target.id);
      if (entry && entry.client.closed) {
        clients.delete(target.id);
        entry = null;
      }
      let isNewEntry = false;
      if (!entry) {
        try {
          const client = new SimpleCdpClient(target.webSocketDebuggerUrl);
          await client.connect();
          entry = { client, hash: '', preloadScriptId: '' };
          clients.set(target.id, entry);
          isNewEntry = true;
        } catch {
          continue;
        }
      }
      if (entry.hash !== hash) {
        try {
          await entry.client.send('Runtime.evaluate', { expression: getExpr(), returnByValue: true });
          entry.hash = hash;
          if (isNewEntry || overlayChanged || preloadEnabledChanged) {
            void syncPreloadScript(entry);
          }
        } catch {
          entry.client.close();
          clients.delete(target.id);
        }
      } else {
        try {
          const check = await entry.client.send('Runtime.evaluate', {
            expression: 'Boolean(globalThis.__agyPlus)',
            returnByValue: true
          });
          if (!check?.result?.value) {
            await entry.client.send('Runtime.evaluate', { expression: getExpr(), returnByValue: true });
            if (isNewEntry || overlayChanged || preloadEnabledChanged) {
              void syncPreloadScript(entry);
            }
          } else {
            if (overlayChanged || preloadEnabledChanged) {
              void syncPreloadScript(entry);
            }
            if (settingsChanged) {
              await entry.client.send('Runtime.evaluate', {
                expression: `globalThis.__agyPlus?.applyRemoteSettings?.(${JSON.stringify(currentSettings)});`
              });
            }
            if (quotaChanged) {
              await entry.client.send('Runtime.evaluate', {
                expression: `globalThis.__agyPlus?.applyQuotaSnapshot?.(${JSON.stringify(currentQuota)});`
              });
            }
            if (overlayChanged) {
              await entry.client.send('Runtime.evaluate', {
                expression: 'globalThis.__agyPlus?.reloadI18nOverlay?.();'
              });
            }
          }
        } catch {
          entry.client.close();
          clients.delete(target.id);
        }
      }
    }

    for (const [id, entry] of clients.entries()) {
      if (!seenIds.has(id)) {
        entry.client.close();
        clients.delete(id);
      }
    }
    if (clients.size === 0 && fastBootUntil < Date.now() - 4000) {
      fastBootUntil = Date.now() + 20000;
    }
  }

  function scheduleNextPoll() {
    if (shuttingDown) return;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = 0; }
    const delayMs = (clients.size === 0 && Date.now() < fastBootUntil) ? 250 : 4000;
    pollTimer = setTimeout(() => {
      pollTimer = 0;
      void syncTargets().finally(scheduleNextPoll);
    }, delayMs);
  }

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = 0; }
    // Notify all connected renderers concurrently with a short timeout
    await Promise.allSettled(
      [...clients.values()].map(async entry => {
        try {
          if (entry.preloadScriptId) {
            await Promise.race([
              entry.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.preloadScriptId }),
              new Promise(res => setTimeout(res, 800))
            ]);
            entry.preloadScriptId = '';
          }
        } catch {}
        try {
          await Promise.race([
            entry.client.send('Runtime.evaluate', { expression: 'globalThis.__agyPlus?.dispose?.()' }),
            new Promise(res => setTimeout(res, 1500))
          ]);
        } catch {}
        entry.client.close();
      })
    );
    clients.clear();
    // Wait briefly for in-flight title regenerations to delete temporary conversations
    if (activeTitleRegens.size > 0) {
      await Promise.race([
        Promise.allSettled([...activeTitleRegens]),
        new Promise(res => setTimeout(res, 4000))
      ]);
    }
    server.close();
    try { unlinkSync(PID_PATH); } catch {}
    process.exit(0);
  }

  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });

  await syncTargets();
  refreshModelsInBackground();
  scheduleNextPoll();
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  const norm = p => {
    let resolved = p;
    try { resolved = realpathSync(p); } catch {}
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return norm(__filename) === norm(process.argv[1]);
})();

if (isDirectRun) {
  void startSidecar();
}
