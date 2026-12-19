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
  let disposed = false;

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
    origGetMessage = i18n.getMessage;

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
      installWrapper();
      void loadOverlay();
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
      uninstallWrapper();
      overlayEntries = null;
      previousCustomRef = null;
      customMap.clear();
    }
  };
}
