// Agy++ Module: Agent Marketplace Chinese Translator
// - Activates exclusively on Antigravity Plugins / Marketplace routes (/customizations*)
// - Reuses single-source STATIC_MARKETPLACE_DICT & shouldTranslateMarketplaceText from ctx
// - Bounded memory cache & failedTexts set; restores placeholders cleanly on disable/dispose

export function createMarketplaceTranslateModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-marketplace-i18n-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';
  const MAX_MEM_CACHE = 2000;
  const MAX_FAILED_TEXTS = 500;
  const EXCLUDED_ANCESTOR = [
    `[${PANEL_ATTR}="${PANEL_ID}"]`,
    '[data-agy-powertools-root]',
    '[data-testid="settings-sidebar"]',
    '[data-testid="conversation-row-sidebar"]',
    '[data-testid="project-header"]',
    '[data-testid="sidebar-navigation-items"]',
    'nav',
    'aside',
    'code',
    'pre',
    'kbd',
    'svg',
    'script',
    'style',
    'input',
    'textarea',
    'select',
    '[contenteditable="true"]'
  ].join(',');

  const STATIC_DICT = ctx.STATIC_MARKETPLACE_DICT || Object.freeze({});
  const shouldTranslateText = typeof ctx.shouldTranslateMarketplaceText === 'function'
    ? ctx.shouldTranslateMarketplaceText
    : () => false;

  const memCache = new Map();
  const nodeMeta = new WeakMap(); // Text -> { orig, leading, trailing, translated }
  const trackedNodes = new Set();
  let inFlightTexts = new Set();
  const pendingTexts = new Set();
  const failedTexts = new Set();
  let cacheGeneration = 0;

  let observer = null;
  let routeTimer = 0;
  let scanTimer = 0;
  let batchTimer = 0;
  let showOriginal = false;
  let isTranslating = false;
  let pillBtn = null;
  let lastPathname = '';
  let disposed = false;

  function setMemCache(k, v) {
    if (memCache.size >= MAX_MEM_CACHE && !memCache.has(k)) {
      const oldest = memCache.keys().next().value;
      if (oldest !== undefined) memCache.delete(oldest);
    }
    memCache.set(k, v);
  }

  function addFailedText(t) {
    if (failedTexts.size >= MAX_FAILED_TEXTS && !failedTexts.has(t)) {
      const oldest = failedTexts.values().next().value;
      if (oldest !== undefined) failedTexts.delete(oldest);
    }
    failedTexts.add(t);
  }

  function isEnabled() {
    const s = ctx.getSettings();
    return Boolean(s.enabled && s.betterUi?.marketplaceTranslateEnabled !== false);
  }

  function isOnMarketplaceRoute() {
    const p = String(location.pathname || '');
    return p === '/customizations' || p.startsWith('/customizations/');
  }

  function ensureStyle() {
    ctx.ensureStyleTag(STYLE_ID, `
.ptmod-agy-plus-mp-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 9999px;
  border: 1px solid var(--border, rgba(128,128,128,.26));
  background: var(--card, transparent);
  color: var(--foreground, inherit);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.3;
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  user-select: none;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.ptmod-agy-plus-mp-pill[data-floating="true"] {
  position: fixed;
  top: 56px;
  right: 24px;
  z-index: 2147483640;
  background: color-mix(in srgb, var(--card, #ffffff) 94%, transparent);
  backdrop-filter: blur(8px);
  box-shadow: 0 2px 10px rgba(0,0,0,.08);
}
.ptmod-agy-plus-mp-pill:hover {
  background: var(--secondary, color-mix(in srgb, var(--foreground, #888) 10%, transparent));
}
.ptmod-agy-plus-mp-pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  background: var(--primary, #3a83f7);
  flex-shrink: 0;
}
.ptmod-agy-plus-mp-pill[data-mode="original"] .ptmod-agy-plus-mp-pill-dot {
  background: var(--muted-foreground, #888);
}
`);
  }

  function findMarketplaceHeaderAnchor() {
    const scope = document.querySelector('main') || document.body;
    const tabs = scope.querySelectorAll('button, a, [role="tab"]');
    for (const el of tabs) {
      if (el.closest?.(`aside, [${PANEL_ATTR}="${PANEL_ID}"], [data-agy-powertools-root]`)) continue;
      const t = (el.textContent || '').trim();
      if (t === '已安装' || t === 'Installed') {
        const parent = el.parentElement;
        const pTxt = (parent?.textContent || '').trim();
        if (parent && parent.parentElement && (pTxt.includes('市场') || pTxt.includes('Marketplace') || pTxt.includes('Discover') || pTxt.includes('探索'))) {
          return parent;
        }
      }
    }
    return null;
  }

  function updatePillUi() {
    try {
      if (!isEnabled() || !isOnMarketplaceRoute()) {
        if (pillBtn) {
          pillBtn.remove();
          pillBtn = null;
        }
        return;
      }
      ensureStyle();
      if (!pillBtn) {
        pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.className = 'ptmod-agy-plus-mp-pill';
        pillBtn.setAttribute(PANEL_ATTR, PANEL_ID);
        pillBtn.setAttribute('data-ptmod-panel', 'marketplace-translate-pill');
        pillBtn.setAttribute('translate', 'no');
        pillBtn.title = '点击在插件市场中文翻译与英文原文间切换';

        const dot = document.createElement('span');
        dot.className = 'ptmod-agy-plus-mp-pill-dot';
        const label = document.createElement('span');
        label.className = 'ptmod-agy-plus-mp-pill-label';
        pillBtn.appendChild(dot);
        pillBtn.appendChild(label);

        pillBtn.addEventListener('click', () => {
          showOriginal = !showOriginal;
          applyModeToTrackedNodes();
          if (!showOriginal) scheduleScan();
          updatePillUi();
        });
      }

      const anchor = findMarketplaceHeaderAnchor();
      if (anchor && anchor.parentElement) {
        pillBtn.removeAttribute('data-floating');
        pillBtn.style.marginRight = '8px';
        if (pillBtn.parentElement !== anchor.parentElement || pillBtn.nextSibling !== anchor) {
          anchor.insertAdjacentElement('beforebegin', pillBtn);
        }
      } else {
        pillBtn.style.marginRight = '';
        pillBtn.setAttribute('data-floating', 'true');
        if (!pillBtn.isConnected) document.body.appendChild(pillBtn);
      }

      pillBtn.dataset.mode = showOriginal ? 'original' : 'zh';
      const lbl = pillBtn.querySelector('.ptmod-agy-plus-mp-pill-label');
      if (lbl) {
        if (showOriginal) lbl.textContent = '市场翻译：原文';
        else if (isTranslating) lbl.textContent = '市场翻译：翻译中…';
        else lbl.textContent = '市场翻译：中文';
      }
    } catch {}
  }

  function restorePlaceholders(removeAttr = false) {
    document.querySelectorAll('input[data-ptmod-orig-ph]').forEach(inp => {
      const orig = inp.getAttribute('data-ptmod-orig-ph');
      if (orig !== null && inp.getAttribute('placeholder') !== orig) {
        inp.setAttribute('placeholder', orig);
      }
      if (removeAttr) inp.removeAttribute('data-ptmod-orig-ph');
    });
  }

  function applyModeToTrackedNodes() {
    for (const node of [...trackedNodes]) {
      if (!node.isConnected) {
        nodeMeta.delete(node);
        trackedNodes.delete(node);
        continue;
      }
      const meta = nodeMeta.get(node);
      if (!meta) {
        trackedNodes.delete(node);
        continue;
      }
      const desired = showOriginal
        ? `${meta.leading}${meta.orig}${meta.trailing}`
        : `${meta.leading}${meta.translated}${meta.trailing}`;
      if (node.nodeValue !== desired) {
        node.nodeValue = desired;
      }
    }
    if (showOriginal) restorePlaceholders(false);
  }

  function restoreAllNodes() {
    for (const node of [...trackedNodes]) {
      if (node.isConnected) {
        const meta = nodeMeta.get(node);
        if (meta) {
          const origFull = `${meta.leading}${meta.orig}${meta.trailing}`;
          if (node.nodeValue !== origFull) node.nodeValue = origFull;
        }
      }
      nodeMeta.delete(node);
      trackedNodes.delete(node);
    }
    restorePlaceholders(true);
  }

  function collectScanRoots() {
    const roots = [];
    const main = document.querySelector('main');
    if (main) roots.push(main);
    document.querySelectorAll('[role="dialog"], [aria-modal="true"]').forEach(d => {
      if (!d.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`) && !d.closest?.('[data-agy-powertools-root]')) {
        roots.push(d);
      }
    });
    return roots.length ? roots : [document.body];
  }

  function lookupTranslation(core) {
    if (Object.prototype.hasOwnProperty.call(STATIC_DICT, core)) return STATIC_DICT[core];
    return memCache.get(core);
  }

  function applyCachedOrQueueNode(textNode) {
    const parent = textNode.parentElement;
    if (!parent || parent.closest?.(EXCLUDED_ANCESTOR)) return;

    const existing = nodeMeta.get(textNode);
    const rawVal = textNode.nodeValue || '';
    if (existing) {
      const expectedOrig = `${existing.leading}${existing.orig}${existing.trailing}`;
      const expectedTr = `${existing.leading}${existing.translated}${existing.trailing}`;
      if (rawVal === expectedOrig && !showOriginal) {
        textNode.nodeValue = expectedTr;
        trackedNodes.add(textNode);
        return;
      }
      if (rawVal === expectedTr) {
        trackedNodes.add(textNode);
        return;
      }
      nodeMeta.delete(textNode);
      trackedNodes.delete(textNode);
    }

    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(rawVal);
    if (!m) return;
    const [, leading, core, trailing] = m;
    if (!core || !shouldTranslateText(core)) return;

    const cached = lookupTranslation(core);
    if (cached && cached !== core) {
      nodeMeta.set(textNode, { orig: core, leading, trailing, translated: cached });
      trackedNodes.add(textNode);
      if (!showOriginal) {
        textNode.nodeValue = `${leading}${cached}${trailing}`;
      }
      return;
    }

    if (!showOriginal && !inFlightTexts.has(core) && !failedTexts.has(core)) {
      pendingTexts.add(core);
    }
  }

  const BATCH_MAX_ITEMS = 40;
  const BATCH_MAX_CHARS = 24000;

  async function flushPendingBatch() {
    batchTimer = 0;
    if (disposed || showOriginal || !isEnabled() || !isOnMarketplaceRoute()) return;
    if (pendingTexts.size === 0) return;
    if (typeof ctx.translateMarketplaceBatch !== 'function') return;

    const batch = [];
    let totalChars = 0;
    for (const t of pendingTexts) {
      if (batch.length >= BATCH_MAX_ITEMS) break;
      const itemLen = t.length + 16;
      if (batch.length > 0 && totalChars + itemLen > BATCH_MAX_CHARS) break;
      batch.push(t);
      totalChars += itemLen;
    }
    const gen = cacheGeneration;
    const batchInFlight = inFlightTexts;
    for (const t of batch) {
      pendingTexts.delete(t);
      batchInFlight.add(t);
    }

    isTranslating = inFlightTexts.size > 0;
    updatePillUi();
    try {
      const res = await ctx.translateMarketplaceBatch(batch);
      if (disposed || gen !== cacheGeneration || !isEnabled()) return;
      const map = res?.translations || {};
      let appliedAny = false;
      for (const t of batch) {
        const tr = map[t];
        if (typeof tr === 'string' && tr && tr !== t) {
          setMemCache(t, tr);
          appliedAny = true;
        } else {
          addFailedText(t);
        }
      }
      if (appliedAny && !disposed && gen === cacheGeneration && isEnabled() && isOnMarketplaceRoute()) {
        runScan();
      }
    } catch {
      if (!disposed && gen === cacheGeneration && isEnabled()) {
        for (const t of batch) addFailedText(t);
      }
    } finally {
      for (const t of batch) batchInFlight.delete(t);
      if (!disposed && gen === cacheGeneration) {
        isTranslating = inFlightTexts.size > 0;
        updatePillUi();
        if (!showOriginal && isEnabled() && isOnMarketplaceRoute() && pendingTexts.size > 0 && !batchTimer) {
          batchTimer = setTimeout(() => { void flushPendingBatch(); }, 220);
        }
      }
    }
  }

  function runScan() {
    scanTimer = 0;
    if (disposed) return;
    // Prune disconnected Text nodes from trackedNodes
    for (const node of [...trackedNodes]) {
      if (!node.isConnected) {
        nodeMeta.delete(node);
        trackedNodes.delete(node);
      }
    }
    updatePillUi();
    if (!isEnabled() || !isOnMarketplaceRoute()) return;

    const roots = collectScanRoots();
    for (const root of roots) {
      root.querySelectorAll('input[placeholder]').forEach(inp => {
        const ph = (inp.getAttribute('placeholder') || '').trim();
        if (!inp.hasAttribute('data-ptmod-orig-ph') && Object.prototype.hasOwnProperty.call(STATIC_DICT, ph)) {
          inp.setAttribute('data-ptmod-orig-ph', ph);
        }
        const origPh = inp.getAttribute('data-ptmod-orig-ph');
        if (origPh && Object.prototype.hasOwnProperty.call(STATIC_DICT, origPh)) {
          const desired = showOriginal ? origPh : STATIC_DICT[origPh];
          if (inp.getAttribute('placeholder') !== desired) inp.setAttribute('placeholder', desired);
        }
      });

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        applyCachedOrQueueNode(node);
      }
    }

    if (pendingTexts.size > 0 && !batchTimer && !showOriginal) {
      batchTimer = setTimeout(() => { void flushPendingBatch(); }, 180);
    }
  }

  function scheduleScan() {
    if (disposed || scanTimer) return;
    scanTimer = setTimeout(runScan, 90);
  }

  function syncObserverForRoute() {
    if (disposed) return;
    const active = isEnabled() && isOnMarketplaceRoute();
    if (active && !observer) {
      observer = new MutationObserver(() => {
        checkRoute();
        if (isEnabled() && isOnMarketplaceRoute()) scheduleScan();
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } else if (!active && observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function checkRoute() {
    if (disposed) return;
    const cur = String(location.pathname || '');
    if (cur !== lastPathname) {
      lastPathname = cur;
      syncObserverForRoute();
      if (isOnMarketplaceRoute()) {
        failedTexts.clear();
        scheduleScan();
      } else {
        updatePillUi();
      }
    }
  }

  return {
    id: 'marketplace-translate',
    mount() {
      disposed = false;
      lastPathname = String(location.pathname || '');
      syncObserverForRoute();
      if (isEnabled() && isOnMarketplaceRoute()) scheduleScan();
      routeTimer = setInterval(checkRoute, 600);
    },
    onSettingsChange() {
      syncObserverForRoute();
      if (!isEnabled()) {
        cacheGeneration += 1;
        if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
        if (batchTimer) { clearTimeout(batchTimer); batchTimer = 0; }
        pendingTexts.clear();
        inFlightTexts = new Set();
        isTranslating = false;
        restoreAllNodes();
        updatePillUi();
        document.getElementById(STYLE_ID)?.remove();
      } else if (isOnMarketplaceRoute()) {
        scheduleScan();
      }
    },
    clearMemoryCache() {
      cacheGeneration += 1;
      memCache.clear();
      failedTexts.clear();
      pendingTexts.clear();
      inFlightTexts = new Set();
      if (batchTimer) { clearTimeout(batchTimer); batchTimer = 0; }
      isTranslating = false;
      restoreAllNodes();
      if (!disposed) {
        updatePillUi();
        if (isEnabled() && isOnMarketplaceRoute()) scheduleScan();
      }
    },
    dispose() {
      disposed = true;
      cacheGeneration += 1;
      if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
      if (batchTimer) { clearTimeout(batchTimer); batchTimer = 0; }
      if (routeTimer) { clearInterval(routeTimer); routeTimer = 0; }
      if (observer) { observer.disconnect(); observer = null; }
      pendingTexts.clear();
      inFlightTexts = new Set();
      isTranslating = false;
      restoreAllNodes();
      pillBtn?.remove();
      pillBtn = null;
      document.getElementById(STYLE_ID)?.remove();
    }
  };
}
