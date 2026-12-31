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
  const TRANSIENT_RETRY_DELAYS = [3000, 8000, 20000];
  const MAX_CONCURRENT_BATCHES = 2;
  const EXCLUDED_ANCESTOR = [
    `[${PANEL_ATTR}="${PANEL_ID}"]`,
    '[data-agy-powertools-root]',
    '.bg-sidebar',
    '[data-testid="conversation-list-sidebar"]',
    '[data-testid="agy-sidebar-hover-card"]',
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
  let batchState = { inFlight: new Set(), active: 0 };
  const pendingTexts = new Set();
  const failedTextRetryAt = new Map(); // text -> epoch ms when retry is allowed (Infinity = skip until route/cache reset)
  let transientRetryCount = 0;
  let cacheGeneration = 0;

  let observer = null;
  let routeTimer = 0;
  let scanTimer = 0;
  let batchTimer = 0;
  let retryTimer = 0;
  let wasEnabled = false;
  let lastTranslateModel = '';
  let showOriginal = false;
  let isTranslating = false;
  let pillBtn = null;
  let lastPathname = '';
  let writingSelf = false;
  let disposed = false;

  function setMemCache(k, v) {
    if (memCache.size >= MAX_MEM_CACHE && !memCache.has(k)) {
      const oldest = memCache.keys().next().value;
      if (oldest !== undefined) memCache.delete(oldest);
    }
    memCache.set(k, v);
  }

  function markFailedText(t, retryDelayMs = Infinity) {
    if (failedTextRetryAt.size >= MAX_FAILED_TEXTS && !failedTextRetryAt.has(t)) {
      const oldest = failedTextRetryAt.keys().next().value;
      if (oldest !== undefined) failedTextRetryAt.delete(oldest);
    }
    failedTextRetryAt.set(t, Number.isFinite(retryDelayMs) ? Date.now() + retryDelayMs : Infinity);
  }

  function isTextCoolingDown(t) {
    const until = failedTextRetryAt.get(t);
    if (!until) return false;
    if (until === Infinity) return true;
    if (Date.now() >= until) {
      failedTextRetryAt.delete(t);
      return false;
    }
    return true;
  }

  function setTranslatingIndicator(busy) {
    isTranslating = Boolean(busy);
    updatePillUi();
  }

  function scheduleTransientRetry(delayMs) {
    if (disposed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = 0;
      if (!disposed && !showOriginal && isEnabled() && isOnMarketplaceRoute()) {
        scheduleScan();
      }
    }, delayMs);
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
    const directTabs = document.querySelector('[data-testid="plugins-tabs"]');
    if (directTabs && directTabs.parentElement && !directTabs.closest?.(`.bg-sidebar, aside, [${PANEL_ATTR}="${PANEL_ID}"], [data-agy-powertools-root]`)) {
      return directTabs;
    }
    const scope = document.querySelector('main') || document.body;
    const tabs = scope.querySelectorAll('button, a, [role="tab"]');
    for (const el of tabs) {
      if (el.closest?.(`.bg-sidebar, aside, [${PANEL_ATTR}="${PANEL_ID}"], [data-agy-powertools-root]`)) continue;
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
        if (pillBtn.hasAttribute('data-floating')) pillBtn.removeAttribute('data-floating');
        if (pillBtn.style.marginRight !== '8px') pillBtn.style.marginRight = '8px';
        if (pillBtn.parentElement !== anchor.parentElement || pillBtn.nextSibling !== anchor) {
          anchor.insertAdjacentElement('beforebegin', pillBtn);
        }
      } else {
        if (pillBtn.style.marginRight) pillBtn.style.marginRight = '';
        if (pillBtn.getAttribute('data-floating') !== 'true') pillBtn.setAttribute('data-floating', 'true');
        if (!pillBtn.isConnected) document.body.appendChild(pillBtn);
      }

      const desiredMode = showOriginal ? 'original' : 'zh';
      if (pillBtn.dataset.mode !== desiredMode) pillBtn.dataset.mode = desiredMode;
      const lbl = pillBtn.querySelector('.ptmod-agy-plus-mp-pill-label');
      if (lbl) {
        const desiredLabel = showOriginal
          ? '市场翻译：原文'
          : (isTranslating ? '市场翻译：翻译中…' : '市场翻译：中文');
        if (lbl.textContent !== desiredLabel) lbl.textContent = desiredLabel;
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

  function writeNodeMetaValue(node, meta, useOriginal) {
    writingSelf = true;
    try {
      if (meta.splitGroup) {
        const { leadNode, midNode, tailNode } = meta.splitGroup;
        if (useOriginal) {
          if (leadNode && leadNode.nodeValue !== meta.origLead) leadNode.nodeValue = meta.origLead;
          if (midNode.nodeValue !== meta.origMid) midNode.nodeValue = meta.origMid;
          if (tailNode && tailNode.nodeValue !== meta.origTail) tailNode.nodeValue = meta.origTail;
          return;
        }
        const full = `${meta.leading}${meta.translated}${meta.trailing}`;
        const chars = Array.from(full);
        let nextLead = '';
        let nextMid = full;
        let nextTail = '';
        if (leadNode && tailNode) {
          if (chars.length >= 3) {
            nextLead = chars[0];
            nextMid = chars.slice(1, -1).join('');
            nextTail = chars[chars.length - 1];
          } else if (chars.length === 2) {
            nextLead = chars[0];
            nextMid = '';
            nextTail = chars[1];
          } else {
            nextLead = full;
            nextMid = '';
            nextTail = '';
          }
        } else if (tailNode) {
          if (chars.length >= 2) {
            nextMid = chars.slice(0, -1).join('');
            nextTail = chars[chars.length - 1];
          } else {
            nextMid = '';
            nextTail = full;
          }
        } else if (leadNode) {
          nextLead = chars[0] || '';
          nextMid = chars.slice(1).join('');
        }
        if (leadNode && leadNode.nodeValue !== nextLead) leadNode.nodeValue = nextLead;
        if (midNode.nodeValue !== nextMid) midNode.nodeValue = nextMid;
        if (tailNode && tailNode.nodeValue !== nextTail) tailNode.nodeValue = nextTail;
        return;
      }
      const desired = useOriginal
        ? `${meta.leading}${meta.orig}${meta.trailing}`
        : `${meta.leading}${meta.translated}${meta.trailing}`;
      if (node.nodeValue !== desired) {
        node.nodeValue = desired;
      }
    } finally {
      writingSelf = false;
    }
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
      writeNodeMetaValue(node, meta, showOriginal);
    }
    if (showOriginal) restorePlaceholders(false);
  }

  function restoreAllNodes() {
    for (const node of [...trackedNodes]) {
      if (node.isConnected) {
        const meta = nodeMeta.get(node);
        if (meta) writeNodeMetaValue(node, meta, true);
      }
      nodeMeta.delete(node);
      trackedNodes.delete(node);
    }
    restorePlaceholders(true);
  }

  function collectScanRoots() {
    const roots = [];
    const addRoot = el => {
      if (!el) return;
      if (roots.some(r => r === el || r.contains?.(el))) return;
      for (let i = roots.length - 1; i >= 0; i--) {
        if (el.contains?.(roots[i])) roots.splice(i, 1);
      }
      roots.push(el);
    };

    const primarySelectors = [
      'main',
      '[data-testid="customizations-marketplace"]',
      '[data-testid="plugin-detail"]'
    ];
    for (const sel of primarySelectors) {
      const el = document.querySelector(sel);
      if (el) addRoot(el);
    }
    if (!roots.length) {
      const fallback = document.querySelector('[data-testid="aux-pane-split"]') || document.body;
      if (fallback) addRoot(fallback);
    }
    document.querySelectorAll('[role="dialog"], [aria-modal="true"]').forEach(d => {
      if (!d.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`) && !d.closest?.('[data-agy-powertools-root]')) {
        addRoot(d);
      }
    });
    return roots.length ? roots : [document.body];
  }

  function getSplitExternalLinkGroup(textNode, parent) {
    if (!parent || parent.tagName !== 'A') return null;
    let leadNode = null;
    let tailNode = null;

    // Leading icon wrapper: <span class="whitespace-nowrap"><svg/>Text("S")</span>
    const prev = textNode.previousSibling;
    if (prev && prev.nodeType === 1 && prev.tagName === 'SPAN') {
      const lastChild = prev.lastChild;
      if (lastChild && lastChild.nodeType === 3 && /^[^\s]{1,2}$/.test(lastChild.nodeValue || '')) {
        leadNode = lastChild;
      }
    }

    // Trailing external-icon wrapper: <span class="whitespace-nowrap">Text("e")<span><svg/></span></span>
    const next = textNode.nextSibling;
    if (next && next.nodeType === 1 && next.tagName === 'SPAN') {
      const firstChild = next.firstChild;
      if (firstChild && firstChild.nodeType === 3 && /^[^\s]{1,2}$/.test(firstChild.nodeValue || '')) {
        tailNode = firstChild;
      }
    }

    if (!leadNode && !tailNode) return null;
    return { leadNode, midNode: textNode, tailNode };
  }

  function lookupTranslation(core) {
    if (Object.prototype.hasOwnProperty.call(STATIC_DICT, core)) return STATIC_DICT[core];
    return memCache.get(core);
  }

  function applyCachedOrQueueNode(textNode) {
    const parent = textNode.parentElement;
    if (!parent || parent.closest?.(EXCLUDED_ANCESTOR)) return;

    const splitGroup = getSplitExternalLinkGroup(textNode, parent);
    const readCurrentRaw = () => (splitGroup
      ? `${splitGroup.leadNode ? (splitGroup.leadNode.nodeValue || '') : ''}${textNode.nodeValue || ''}${splitGroup.tailNode ? (splitGroup.tailNode.nodeValue || '') : ''}`
      : (textNode.nodeValue || ''));

    const existing = nodeMeta.get(textNode);
    const rawVal = readCurrentRaw();
    if (existing) {
      const expectedOrig = `${existing.leading}${existing.orig}${existing.trailing}`;
      const expectedTr = `${existing.leading}${existing.translated}${existing.trailing}`;
      if (rawVal === expectedOrig && !showOriginal) {
        writeNodeMetaValue(textNode, existing, false);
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
    if (typeof cached === 'string' && cached) {
      if (cached === core) return;
      const meta = {
        orig: core,
        leading,
        trailing,
        translated: cached,
        ...(splitGroup ? {
          splitGroup,
          origLead: splitGroup.leadNode ? (splitGroup.leadNode.nodeValue || '') : '',
          origMid: textNode.nodeValue || '',
          origTail: splitGroup.tailNode ? (splitGroup.tailNode.nodeValue || '') : ''
        } : {})
      };
      nodeMeta.set(textNode, meta);
      trackedNodes.add(textNode);
      if (!showOriginal) {
        writeNodeMetaValue(textNode, meta, false);
      }
      return;
    }

    if (!showOriginal && !batchState.inFlight.has(core) && !isTextCoolingDown(core)) {
      pendingTexts.add(core);
    }
  }

  const BATCH_MAX_ITEMS = 24;
  const BATCH_MAX_CHARS = 12000;

  async function flushPendingBatch() {
    batchTimer = 0;
    if (disposed || showOriginal || !isEnabled() || !isOnMarketplaceRoute()) return;
    if (pendingTexts.size === 0) return;
    if (typeof ctx.translateMarketplaceBatch !== 'function') return;

    const gen = cacheGeneration;
    const state = batchState;
    if (state.active >= MAX_CONCURRENT_BATCHES) return;

    const batch = [];
    let totalChars = 0;
    for (const t of pendingTexts) {
      if (batch.length >= BATCH_MAX_ITEMS) break;
      const itemLen = t.length + 16;
      if (batch.length > 0 && totalChars + itemLen > BATCH_MAX_CHARS) break;
      batch.push(t);
      totalChars += itemLen;
    }
    if (!batch.length) return;

    for (const t of batch) {
      pendingTexts.delete(t);
      state.inFlight.add(t);
    }
    state.active += 1;

    setTranslatingIndicator(state.inFlight.size > 0);

    // If more items remain queued and we still have concurrency budget, dispatch the next slice right away
    if (pendingTexts.size > 0 && state.active < MAX_CONCURRENT_BATCHES) {
      void flushPendingBatch();
    }

    let retryDelayMs = 0;
    try {
      const res = await ctx.translateMarketplaceBatch(batch);
      if (disposed || gen !== cacheGeneration || !isEnabled()) return;
      if (res?.ok === false || res?.transientError) {
        if (transientRetryCount < TRANSIENT_RETRY_DELAYS.length) {
          retryDelayMs = TRANSIENT_RETRY_DELAYS[transientRetryCount++];
          for (const t of batch) markFailedText(t, retryDelayMs);
        } else {
          for (const t of batch) markFailedText(t, Infinity);
        }
      } else {
        transientRetryCount = 0;
        const map = res?.translations || {};
        let appliedAny = false;
        for (const t of batch) {
          const tr = map[t];
          if (typeof tr === 'string' && tr && tr !== t) {
            failedTextRetryAt.delete(t);
            setMemCache(t, tr);
            appliedAny = true;
          } else {
            // Backend succeeded (HTTP 200) without a replacement -> skip in this route session to prevent polling loops
            markFailedText(t, Infinity);
          }
        }
        if (appliedAny && !disposed && gen === cacheGeneration && isEnabled() && isOnMarketplaceRoute()) {
          runScan();
        }
      }
    } catch {
      if (!disposed && gen === cacheGeneration && isEnabled()) {
        if (transientRetryCount < TRANSIENT_RETRY_DELAYS.length) {
          retryDelayMs = TRANSIENT_RETRY_DELAYS[transientRetryCount++];
          for (const t of batch) markFailedText(t, retryDelayMs);
        } else {
          for (const t of batch) markFailedText(t, Infinity);
        }
      }
    } finally {
      for (const t of batch) state.inFlight.delete(t);
      state.active = Math.max(0, state.active - 1);
      if (!disposed && gen === cacheGeneration) {
        setTranslatingIndicator(state.inFlight.size > 0);
        if (retryDelayMs > 0 && !showOriginal && isEnabled() && isOnMarketplaceRoute()) {
          scheduleTransientRetry(retryDelayMs);
        }
        if (!showOriginal && isEnabled() && isOnMarketplaceRoute() && pendingTexts.size > 0 && !batchTimer) {
          batchTimer = setTimeout(() => { void flushPendingBatch(); }, 160);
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

  const IGNORED_MUTATION_ANCESTOR = [
    `[${PANEL_ATTR}="${PANEL_ID}"]`,
    '[data-agy-powertools-root]',
    '.bg-sidebar',
    '[data-testid="conversation-list-sidebar"]',
    '[data-testid="agy-sidebar-hover-card"]',
    '[data-testid="settings-sidebar"]'
  ].join(',');

  function isIgnoredMutationTarget(target) {
    if (!target) return true;
    if (pillBtn && (target === pillBtn || pillBtn.contains?.(target))) return true;
    const el = target.nodeType === 1 ? target : target.parentElement;
    return Boolean(el?.closest?.(IGNORED_MUTATION_ANCESTOR));
  }

  function syncObserverForRoute() {
    if (disposed) return;
    const active = isEnabled() && isOnMarketplaceRoute();
    if (active && !observer) {
      observer = new MutationObserver((records) => {
        checkRoute();
        if (writingSelf || !isEnabled() || !isOnMarketplaceRoute()) return;
        if (Array.isArray(records) && records.length > 0) {
          const allIgnored = records.every(r => {
            if (isIgnoredMutationTarget(r.target)) return true;
            if (r.type === 'characterData' && nodeMeta.has(r.target)) return true;
            return false;
          });
          if (allIgnored) return;
        }
        scheduleScan();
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
        failedTextRetryAt.clear();
        transientRetryCount = 0;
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
      wasEnabled = isEnabled();
      lastTranslateModel = String(ctx.getSettings()?.betterUi?.marketplaceTranslateModel || '');
      lastPathname = String(location.pathname || '');
      syncObserverForRoute();
      if (wasEnabled && isOnMarketplaceRoute()) scheduleScan();
      routeTimer = setInterval(checkRoute, 600);
    },
    onEndpointReady() {
      if (disposed) return;
      failedTextRetryAt.clear();
      transientRetryCount = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
      if (!showOriginal && isEnabled() && isOnMarketplaceRoute()) {
        scheduleScan();
      }
    },
    onSettingsChange() {
      const enabledNow = isEnabled();
      const reEnabled = !wasEnabled && enabledNow;
      wasEnabled = enabledNow;
      const nextModel = String(ctx.getSettings()?.betterUi?.marketplaceTranslateModel || '');
      const modelChanged = nextModel !== lastTranslateModel;
      lastTranslateModel = nextModel;
      syncObserverForRoute();
      if (!enabledNow) {
        cacheGeneration += 1;
        if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
        if (batchTimer) { clearTimeout(batchTimer); batchTimer = 0; }
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
        pendingTexts.clear();
        transientRetryCount = 0;
        batchState = { inFlight: new Set(), active: 0 };
        isTranslating = false;
        restoreAllNodes();
        updatePillUi();
        document.getElementById(STYLE_ID)?.remove();
      } else if (modelChanged) {
        cacheGeneration += 1;
        memCache.clear();
        failedTextRetryAt.clear();
        pendingTexts.clear();
        transientRetryCount = 0;
        batchState = { inFlight: new Set(), active: 0 };
        if (batchTimer) { clearTimeout(batchTimer); batchTimer = 0; }
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
        isTranslating = false;
        restoreAllNodes();
        if (!disposed) {
          updatePillUi();
          if (isOnMarketplaceRoute()) scheduleScan();
        }
      } else if (isOnMarketplaceRoute()) {
        if (reEnabled) {
          failedTextRetryAt.clear();
          transientRetryCount = 0;
        }
        scheduleScan();
      }
    },
    clearMemoryCache() {
      cacheGeneration += 1;
      memCache.clear();
      failedTextRetryAt.clear();
      pendingTexts.clear();
      transientRetryCount = 0;
      batchState = { inFlight: new Set(), active: 0 };
      if (batchTimer) { clearTimeout(batchTimer); batchTimer = 0; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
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
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
      if (routeTimer) { clearInterval(routeTimer); routeTimer = 0; }
      if (observer) { observer.disconnect(); observer = null; }
      pendingTexts.clear();
      failedTextRetryAt.clear();
      transientRetryCount = 0;
      batchState = { inFlight: new Set(), active: 0 };
      isTranslating = false;
      restoreAllNodes();
      pillBtn?.remove();
      pillBtn = null;
      document.getElementById(STYLE_ID)?.remove();
    }
  };
}
