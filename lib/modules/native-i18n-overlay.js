// Agy++ Module: Source-level chrome.i18n.getMessage Offline Overlay
// Zero runtime network calls, zero DOM mutation scanning — intercepts Antigravity's
// own chrome.i18n.getMessage(id, substitutions, options) in O(1) memory lookup,
// covering thousands of static strings & dynamic $1/$2 placeholder templates.

export function createNativeI18nOverlayModule(ctx) {
  let overlayEntries = null;
  let origGetMessage = null;
  let origGetMessageDesc = null;
  let wrappedGetMessage = null;
  let previousCustomRef = null;
  let customMap = new Map();
  let catchUpRafId = 0;
  let disposed = false;

  const CATCHUP_AMBIGUOUS_SKIP = new Set(['new', 'raw', 'on', 'name', 'ok', 'low', 'high', 'mode', 'type', 'id', 'run', 'all', 'add', 'set', 'off']);
  const CATCHUP_EXCLUDED_ANCESTOR = [
    '[data-markdown-root]',
    '[data-testid="user-message-bubble"]',
    '[contenteditable="true"]',
    'pre',
    'code',
    'kbd',
    'samp',
    'script',
    'style',
    'textarea',
    '.xterm',
    '.monaco-editor',
    '.code-block',
    '.google-symbols',
    '.codicon',
    '[data-agy-powertools-root]',
    '[data-agy-management-page]',
    `[${ctx.AGY_PANEL_ATTR || 'data-agy-ext-root'}]`,
    `#${ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus'}`
  ].join(',');

  function isActive() {
    const s = ctx.getSettings();
    return Boolean(s.enabled && s.betterUi?.nativeI18nOverlayEnabled !== false);
  }

  function resolveLanguage() {
    const lang = globalThis.__agyInitialSettings?.language;
    return typeof lang === 'string' && lang ? lang : 'zh-CN';
  }

  function isZhUi() {
    const lang = resolveLanguage();
    return lang !== 'en' && lang.startsWith('zh');
  }

  function getCustomOverride(enKey) {
    const entries = globalThis.__agyCustomI18n;
    if (entries !== previousCustomRef) {
      previousCustomRef = entries;
      customMap = new Map(Array.isArray(entries) ? entries : Object.entries(entries || {}));
    }
    return customMap.get(enKey);
  }

  function installWrapper() {
    const i18n = globalThis.chrome?.i18n;
    if (!i18n || typeof i18n.getMessage !== 'function') return false;
    if (wrappedGetMessage && i18n.getMessage === wrappedGetMessage) return true;

    const desc = Object.getOwnPropertyDescriptor(i18n, 'getMessage');
    if (desc && !desc.writable && !desc.configurable) return false;

    origGetMessageDesc = desc || null;
    const rawCurrent = i18n.getMessage;
    origGetMessage = typeof rawCurrent.__agyPlusPreloadOrig === 'function'
      ? rawCurrent.__agyPlusPreloadOrig
      : rawCurrent;
    if (origGetMessageDesc && origGetMessage !== rawCurrent) {
      origGetMessageDesc = { ...origGetMessageDesc, value: origGetMessage };
    }

    wrappedGetMessage = function agyPlusGetMessage(id, substitutions, options) {
      try {
        if (
          disposed
          || !isActive()
          || !isZhUi()
          || typeof id !== 'string'
        ) {
          return origGetMessage.call(this, id, substitutions, options);
        }

        const hasOverlay = Boolean(overlayEntries && Object.prototype.hasOwnProperty.call(overlayEntries, id));
        const tpl = hasOverlay ? overlayEntries[id] : '';

        // Check user-curated custom-i18n.json first for static strings (works even if skipped from overlay)
        if (!tpl || !tpl.includes('$')) {
          const origText = origGetMessage.call(this, id, substitutions, options);
          if (typeof origText === 'string' && origText) {
            const customHit = getCustomOverride(origText);
            if (typeof customHit === 'string' && customHit) {
              const lang = resolveLanguage();
              return lang === 'zh-TW' && typeof globalThis.__agyToZhTw === 'function'
                ? globalThis.__agyToZhTw(customHit)
                : customHit;
            }
          }
          if (!hasOverlay) return origText;
        }

        if (!tpl) {
          return origGetMessage.call(this, id, substitutions, options);
        }

        const formatted = ctx.formatI18nTemplate(tpl, substitutions, options);
        if (!formatted) return origGetMessage.call(this, id, substitutions, options);
        const lang = resolveLanguage();
        return lang === 'zh-TW' && typeof globalThis.__agyToZhTw === 'function'
          ? globalThis.__agyToZhTw(formatted)
          : formatted;
      } catch {
        return origGetMessage.call(this, id, substitutions, options);
      }
    };

    try {
      i18n.getMessage = wrappedGetMessage;
      return true;
    } catch {
      try {
        Object.defineProperty(i18n, 'getMessage', {
          value: wrappedGetMessage,
          writable: true,
          enumerable: true,
          configurable: true
        });
        return true;
      } catch {
        wrappedGetMessage = null;
        return false;
      }
    }
  }

  function uninstallWrapper() {
    const i18n = globalThis.chrome?.i18n;
    if (i18n && wrappedGetMessage && i18n.getMessage === wrappedGetMessage) {
      try {
        if (origGetMessageDesc) {
          Object.defineProperty(i18n, 'getMessage', origGetMessageDesc);
        } else if (origGetMessage) {
          i18n.getMessage = origGetMessage;
        }
      } catch {}
    }
    wrappedGetMessage = null;
    origGetMessage = null;
    origGetMessageDesc = null;
  }

  function catchUpInitialDom() {
    if (disposed || !isActive() || !isZhUi() || !overlayEntries || !origGetMessage) return;
    if (typeof document === 'undefined' || !document.body || typeof document.createTreeWalker !== 'function') return;

    const lang = resolveLanguage();
    const toZh = val => (lang === 'zh-TW' && typeof globalThis.__agyToZhTw === 'function' ? globalThis.__agyToZhTw(val) : val);
    const staticMap = new Map();

    try {
      for (const [id, zh] of Object.entries(overlayEntries)) {
        if (typeof zh !== 'string' || !zh || zh.includes('$') || zh.includes('{')) continue;
        const enText = origGetMessage.call(globalThis.chrome.i18n, id);
        if (typeof enText !== 'string') continue;
        const trimmed = enText.trim();
        if (trimmed.length < 3 || trimmed.length > 160) continue;
        if (CATCHUP_AMBIGUOUS_SKIP.has(trimmed.toLowerCase())) continue;
        if (!staticMap.has(trimmed)) {
          const customHit = getCustomOverride(trimmed);
          staticMap.set(trimmed, typeof customHit === 'string' && customHit ? customHit : zh);
        }
      }
      if (staticMap.size === 0) return;

      const root = document.body;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.nodeType === 1) {
            if (node.matches?.(CATCHUP_EXCLUDED_ANCESTOR)) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_SKIP;
          }
          const val = node.nodeValue;
          if (!val || !val.trim() || val.length > 200) return NodeFilter.FILTER_SKIP;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      const pending = [];
      let cur;
      while ((cur = walker.nextNode())) {
        const raw = cur.nodeValue;
        const trimmed = raw.trim();
        const hit = staticMap.get(trimmed);
        if (hit && hit !== trimmed) {
          pending.push([cur, raw.replace(trimmed, toZh(hit))]);
        }
      }
      for (const [node, nextVal] of pending) {
        if (node.isConnected) node.nodeValue = nextVal;
      }

      const fields = root.querySelectorAll('input[placeholder], textarea[placeholder]');
      for (const el of fields) {
        if (el.closest?.(CATCHUP_EXCLUDED_ANCESTOR)) continue;
        const ph = (el.getAttribute('placeholder') || '').trim();
        if (!ph || ph.length < 3) continue;
        const hit = staticMap.get(ph);
        if (hit && hit !== ph) el.setAttribute('placeholder', toZh(hit));
      }
    } catch {} finally {
      staticMap.clear();
    }
  }

  function scheduleCatchUp() {
    if (catchUpRafId || disposed || typeof requestAnimationFrame !== 'function') return;
    catchUpRafId = requestAnimationFrame(() => {
      catchUpRafId = 0;
      catchUpInitialDom();
    });
  }

  async function loadOverlay() {
    if (typeof ctx.fetchI18nOverlay !== 'function') return;
    try {
      const res = await ctx.fetchI18nOverlay();
      if (disposed) return;
      if (res?.ok && res.entries && typeof res.entries === 'object') {
        overlayEntries = res.entries;
      }
    } catch {}
  }

  return {
    id: 'native-i18n-overlay',
    mount() {
      disposed = false;
      const initial = typeof ctx.getInitialI18nOverlay === 'function' ? ctx.getInitialI18nOverlay() : null;
      if (initial && typeof initial === 'object' && !Array.isArray(initial) && Object.keys(initial).length > 0) {
        overlayEntries = initial;
      }
      installWrapper();
      if (overlayEntries) {
        scheduleCatchUp();
      } else {
        void loadOverlay().then(() => {
          if (!disposed && overlayEntries) scheduleCatchUp();
        });
      }
    },
    onSettingsChange() {
      if (isActive()) {
        installWrapper();
        if (!overlayEntries) void loadOverlay();
      }
    },
    reloadOverlay() {
      return loadOverlay();
    },
    dispose() {
      disposed = true;
      if (catchUpRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(catchUpRafId);
        catchUpRafId = 0;
      }
      uninstallWrapper();
      overlayEntries = null;
      previousCustomRef = null;
      customMap.clear();
    }
  };
}
