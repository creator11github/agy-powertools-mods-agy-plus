// Agy++ Unified Renderer Bootstrap, Shared MutationHub & Modular Registry
// Idempotent CDP injection, hot-reload, sequence-guarded settings sync, quota sync & shared DOM utils.

export function createRendererRuntime({
  version,
  initialSettings,
  initialQuota,
  initialConversationMap,
  initialAvailableModels,
  initialI18nOverlay = null,
  apiOrigin,
  apiToken,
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
  moduleFactories
}) {
  if (globalThis.__agyPlus && typeof globalThis.__agyPlus.dispose === 'function') {
    try { globalThis.__agyPlus.dispose(); } catch {}
  }

  let currentApiOrigin = apiOrigin || '';
  let currentApiToken = apiToken || '';
  let settings = normalizeSettings(initialSettings);
  let quotaSnapshot = initialQuota || null;
  let conversationMap = initialConversationMap || {};
  let availableModels = Array.isArray(initialAvailableModels) ? initialAvailableModels : [];
  let saveTimer = 0;
  let pendingPatch = null;
  let persistSeq = 0;
  const activeModules = new Map();

  // Shared single-instance MutationObserver hub across modules
  const mutationListeners = new Set();
  let sharedObserver = null;

  function ensureSharedObserver() {
    if (sharedObserver || typeof MutationObserver !== 'function') return;
    const root = typeof document !== 'undefined' ? (document.documentElement || document.body) : null;
    if (!root) return;
    sharedObserver = new MutationObserver(records => {
      for (const listener of mutationListeners) {
        try { listener(records); } catch {}
      }
    });
    sharedObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-expanded']
    });
  }

  function disconnectSharedObserver() {
    if (sharedObserver) {
      sharedObserver.disconnect();
      sharedObserver = null;
    }
  }

  function subscribeMutations(listener) {
    if (typeof listener !== 'function') return () => {};
    mutationListeners.add(listener);
    ensureSharedObserver();
    return () => {
      mutationListeners.delete(listener);
      if (mutationListeners.size === 0) disconnectSharedObserver();
    };
  }

  async function persistPatch(patch, { keepalive = false } = {}) {
    if (!currentApiOrigin || !currentApiToken) return;
    const seq = ++persistSeq;
    try {
      const res = await fetch(`${currentApiOrigin}/api/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${currentApiToken}`
        },
        body: JSON.stringify(patch),
        ...(keepalive ? { keepalive: true } : {})
      });
      if (res.ok) {
        const data = await res.json();
        // Only apply server response if no newer local persist/edit happened in flight
        if (seq === persistSeq && !pendingPatch && data?.settings) {
          settings = normalizeSettings(data.settings);
        }
      }
    } catch {}
  }

  function schedulePersist(patch) {
    if (!pendingPatch) {
      pendingPatch = {
        ...patch,
        ...(patch.betterUi ? { betterUi: { ...patch.betterUi } } : {})
      };
    } else {
      pendingPatch = {
        ...pendingPatch,
        ...patch,
        ...(pendingPatch.betterUi || patch.betterUi
          ? { betterUi: { ...(pendingPatch.betterUi || {}), ...(patch.betterUi || {}) } }
          : {})
      };
    }
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const toSend = pendingPatch;
      pendingPatch = null;
      saveTimer = 0;
      if (toSend) void persistPatch(toSend);
    }, 150);
  }

  async function fetchClipboardHtml() {
    if (!currentApiOrigin || !currentApiToken) return { html: '', plain: '' };
    const res = await fetch(`${currentApiOrigin}/api/clipboard-html`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${currentApiToken}` }
    });
    if (!res.ok) return { html: '', plain: '' };
    return await res.json();
  }

  async function regenerateTitle(conversationId) {
    if (!currentApiOrigin || !currentApiToken) {
      return { ok: false, outcome: 'failed', message: 'Sidecar 接口未就绪' };
    }
    const res = await fetch(`${currentApiOrigin}/api/regenerate-title`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${currentApiToken}`
      },
      body: JSON.stringify({ conversationId })
    });
    return await res.json();
  }

  async function translateMarketplaceBatch(texts) {
    if (!currentApiOrigin || !currentApiToken) {
      return { ok: false, translations: {} };
    }
    const res = await fetch(`${currentApiOrigin}/api/translate-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${currentApiToken}`
      },
      body: JSON.stringify({ texts })
    });
    if (!res.ok) return { ok: false, translations: {} };
    return await res.json();
  }

  async function fetchI18nOverlay() {
    if (!currentApiOrigin || !currentApiToken) {
      return { ok: false, entries: {} };
    }
    const res = await fetch(`${currentApiOrigin}/api/i18n-overlay`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${currentApiToken}` }
    });
    if (!res.ok) return { ok: false, entries: {} };
    return await res.json();
  }

  async function clearMarketplaceCache() {
    if (currentApiOrigin && currentApiToken) {
      try {
        await fetch(`${currentApiOrigin}/api/translate-cache/clear`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${currentApiToken}` }
        });
      } catch {}
    }
    try {
      activeModules.get('marketplace-translate')?.clearMemoryCache?.();
    } catch {}
  }

  async function openExternalUrl(url) {
    if (!currentApiOrigin || !currentApiToken) {
      try { window.open(url, '_blank', 'noopener,noreferrer'); } catch {}
      return;
    }
    try {
      const res = await fetch(`${currentApiOrigin}/api/open-external`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${currentApiToken}`
        },
        body: JSON.stringify({ url })
      });
      if (!res.ok) window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      try { window.open(url, '_blank', 'noopener,noreferrer'); } catch {}
    }
  }

  const ctx = {
    version,
    FONT_BOUNDS,
    TYPOGRAPHY_STYLE_ID,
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
    subscribeMutations,
    fetchClipboardHtml,
    regenerateTitle,
    translateMarketplaceBatch,
    fetchI18nOverlay,
    clearMarketplaceCache,
    openExternalUrl,
    getSettings() {
      return settings;
    },
    getQuotaSnapshot() {
      return quotaSnapshot;
    },
    getConversationMap() {
      return conversationMap;
    },
    getAvailableModels() {
      return availableModels;
    },
    getInitialI18nOverlay() {
      return initialI18nOverlay;
    },
    updateSettings(patch) {
      if (!patch || typeof patch !== 'object') return settings;
      const merged = {
        ...settings,
        ...patch,
        ...(patch.betterUi ? { betterUi: { ...(settings.betterUi || {}), ...patch.betterUi } } : {})
      };
      settings = normalizeSettings(merged);
      for (const mod of activeModules.values()) {
        try { mod.onSettingsChange?.(settings); } catch {}
      }
      schedulePersist(patch);
      return settings;
    }
  };

  function registerModule(factory) {
    const mod = factory(ctx);
    if (!mod || !mod.id) return;
    activeModules.set(mod.id, mod);
    try { mod.mount?.(); } catch {}
  }

  for (const factory of moduleFactories) {
    registerModule(factory);
  }

  const api = {
    version,
    getSettings: () => ctx.getSettings(),
    getQuotaSnapshot: () => ctx.getQuotaSnapshot(),
    getConversationMap: () => ctx.getConversationMap(),
    getAvailableModels: () => ctx.getAvailableModels(),
    updateSettings: patch => ctx.updateSettings(patch),
    registerModule,
    listModules: () => [...activeModules.keys()],
    applyRemoteEndpoint(nextOrigin, nextToken) {
      if (nextOrigin) currentApiOrigin = nextOrigin;
      if (nextToken) currentApiToken = nextToken;
      void activeModules.get('native-i18n-overlay')?.reloadOverlay?.();
    },
    reloadI18nOverlay() {
      return activeModules.get('native-i18n-overlay')?.reloadOverlay?.();
    },
    applyRemoteSettings(next) {
      settings = normalizeSettings(next);
      for (const mod of activeModules.values()) {
        try { mod.onSettingsChange?.(settings); } catch {}
      }
    },
    applyQuotaSnapshot(next) {
      quotaSnapshot = next || null;
      for (const mod of activeModules.values()) {
        try { mod.onQuotaChange?.(quotaSnapshot); } catch {}
      }
    },
    applyConversationMap(next) {
      conversationMap = next && typeof next === 'object' ? next : {};
      for (const mod of activeModules.values()) {
        try { mod.onConversationMapChange?.(conversationMap); } catch {}
      }
    },
    applyAvailableModels(next) {
      availableModels = Array.isArray(next) ? next : [];
      for (const mod of activeModules.values()) {
        try { mod.onModelsChange?.(availableModels); } catch {}
      }
    },
    dispose() {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
      if (pendingPatch) {
        const toFlush = pendingPatch;
        pendingPatch = null;
        void persistPatch(toFlush, { keepalive: true });
      }
      for (const mod of activeModules.values()) {
        try { mod.dispose?.(); } catch {}
      }
      activeModules.clear();
      mutationListeners.clear();
      disconnectSharedObserver();
      if (globalThis.__agyPlus === api) {
        delete globalThis.__agyPlus;
        delete globalThis.__agyPlusBundleHash;
      }
    }
  };

  globalThis.__agyPlus = api;
  return api;
}
