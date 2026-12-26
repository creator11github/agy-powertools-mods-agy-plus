// Agy++ Module: Conversation Title Regeneration
// - Appends "重新生成标题" (no shortcut) to sidebar conversation context menus
// - Calls Powertools custom AI providers via Sidecar (zero hidden temp conversations, zero notification hooks)
// - Clear status toast distinguishing updated / unchanged / busy / unconfigured / changed / failed

export function createTitleRegeneratorModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-title-regen-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';

  let unsubMutations = null;
  let abortController = null;
  let lastConvRightClick = null; // { cid, at }
  let toastTimer = 0;
  const pendingTimers = new Set();
  const busyCids = new Set();
  let disposed = false;

  function trackTimer(fn, ms) {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      if (!disposed) fn();
    }, ms);
    pendingTimers.add(id);
    return id;
  }

  function clearPendingTimers() {
    for (const id of pendingTimers) clearTimeout(id);
    pendingTimers.clear();
  }

  function isActive() {
    const s = ctx.getSettings();
    return Boolean(s.enabled && s.betterUi?.titleRegeneratorEnabled !== false);
  }

  function ensureStyle() {
    ctx.ensureStyleTag(STYLE_ID, `
.ptmod-agy-plus-regen-item[data-disabled="true"] {
  opacity: 0.5;
  pointer-events: none;
}
@keyframes ptmod-agy-plus-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.ptmod-agy-plus-regen-item[data-busy="true"] .ptmod-agy-plus-regen-icon {
  animation: ptmod-agy-plus-spin 1s linear infinite;
}
.ptmod-agy-plus-title-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483645;
  max-width: 340px;
  padding: 8px 13px;
  border-radius: 9px;
  border: 1px solid var(--border, rgba(128,128,128,.26));
  background: var(--popover, var(--card, #1e2026));
  color: var(--popover-foreground, var(--foreground, #fff));
  font-size: 12.5px;
  line-height: 1.4;
  box-shadow: 0 8px 24px rgba(0,0,0,.18);
  pointer-events: none;
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 150ms ease, transform 150ms ease;
}
.ptmod-agy-plus-title-toast[data-open="true"] {
  opacity: 1;
  transform: translateY(0);
}
.ptmod-agy-plus-title-toast[data-tone="error"] {
  border-color: color-mix(in srgb, #ba2623 45%, var(--border, transparent));
}
`);
  }

  function showToast(text, { tone = 'info', durationMs = 3200 } = {}) {
    ensureStyle();
    let el = document.querySelector(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-title-toast="1"]`);
    if (!el) {
      el = document.createElement('div');
      el.className = 'ptmod-agy-plus-title-toast';
      el.setAttribute(PANEL_ATTR, PANEL_ID);
      el.setAttribute('data-ptmod-title-toast', '1');
      el.setAttribute('translate', 'no');
      document.body.appendChild(el);
    }
    el.dataset.tone = tone;
    el.textContent = text;
    requestAnimationFrame(() => { if (!disposed && el.isConnected) el.dataset.open = 'true'; });
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = 0;
    }
    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        toastTimer = 0;
        el.dataset.open = 'false';
      }, durationMs);
    }
  }

  async function triggerRegenerate(cid) {
    if (!cid || busyCids.has(cid)) return;
    if (typeof ctx.regenerateTitle !== 'function') {
      showToast('未更新 · Sidecar 标题服务不可用', { tone: 'error', durationMs: 4000 });
      return;
    }
    busyCids.add(cid);
    showToast('正在生成标题…', { tone: 'info', durationMs: 0 });
    try {
      const res = await ctx.regenerateTitle(cid);
      if (disposed || !isActive()) return;
      if (res?.ok) {
        showToast(res.message || `已更新 · ${res.title || ''}`, { tone: 'info', durationMs: 3200 });
      } else {
        showToast(`未更新 · ${res?.message || res?.error || '生成失败'}`, { tone: 'error', durationMs: 4800 });
      }
    } catch (err) {
      if (disposed || !isActive()) return;
      showToast(`未更新 · ${err?.message || '请求失败'}`, { tone: 'error', durationMs: 4800 });
    } finally {
      busyCids.delete(cid);
    }
  }

  // Exact Google Material Symbols (wght 300, 0 -960 960 960) refresh icon matching native Antigravity menu icons
  function createRegenIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 -960 960 960');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'text-secondary-foreground shrink-0 ptmod-agy-plus-regen-icon');

    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', 'M480-180q-125 0-212.5-87.5T180-480q0-125 87.5-212.5T480-780q77 0 143 35.5T730-644v-136h60v254H536v-60h158q-38-64-99-99t-115-35q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h64q-28 97-107 158.5T480-180Z');
    svg.appendChild(p);
    return svg;
  }

  function findRenameMenuItem(menuEl) {
    const byId = menuEl.querySelector?.('[data-testid="conversation-rename-menu-item"]');
    if (byId) return byId;
    for (const child of Array.from(menuEl.children || [])) {
      if (child.getAttribute?.('role') !== 'menuitem') continue;
      const t = (child.textContent || '').trim();
      if (t === '重命名' || t === 'Rename') return child;
    }
    return null;
  }

  function injectIntoMenu(menuEl, { requireRename = true } = {}) {
    if (!isActive() || !lastConvRightClick || Date.now() - lastConvRightClick.at > 1200) return false;
    if (menuEl.querySelector?.(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="title-regen-item"]`)) return true;
    const renameItem = findRenameMenuItem(menuEl);
    if (requireRename && !renameItem) return false;
    ensureStyle();

    const cid = lastConvRightClick.cid;
    const isBusy = busyCids.has(cid);
    const item = document.createElement('div');
    item.setAttribute('role', 'menuitem');
    item.setAttribute('tabindex', '-1');
    item.className = 'ptmod-agy-plus-regen-item agy-overlay-item group w-full pr-2 pl-2 [&:has(>svg:first-child)]:pl-1.5 text-left text-compact cursor-pointer data-[disabled]:cursor-not-allowed outline-none no-focus-ring transition-colors select-none flex items-center rounded-md pointer-coarse:min-h-11 data-[disabled]:opacity-50 py-1 gap-1.5 hover:bg-secondary hover:text-foreground focus:bg-secondary focus:text-foreground text-secondary-foreground';
    item.setAttribute(PANEL_ATTR, PANEL_ID);
    item.setAttribute('data-ptmod-panel', 'title-regen-item');
    item.setAttribute('data-busy', isBusy ? 'true' : 'false');
    if (isBusy) item.setAttribute('data-disabled', 'true');
    item.setAttribute('translate', 'no');

    item.appendChild(createRegenIcon());
    const label = document.createElement('span');
    label.textContent = isBusy ? '正在生成标题…' : '重新生成标题';
    item.appendChild(label);

    item.addEventListener('click', e => {
      if (isBusy) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      } catch {}
      void triggerRegenerate(cid);
    });

    // Insert immediately after "重命名" (index 1), fallback to top or before color-bar
    if (renameItem) {
      renameItem.insertAdjacentElement('afterend', item);
    } else {
      const colorBar = menuEl.querySelector?.(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="color-bar"]`);
      if (colorBar) colorBar.insertAdjacentElement('beforebegin', item);
      else menuEl.appendChild(item);
    }
    return true;
  }

  function scanMenus() {
    if (disposed || !isActive()) return false;
    if (!lastConvRightClick || Date.now() - lastConvRightClick.at > 1200) return false;
    const menus = document.querySelectorAll('[data-testid="context-menu-popup"], [role="menu"]');
    let injected = false;
    for (const m of menus) {
      if (m.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
      if (injectIntoMenu(m, { requireRename: true })) {
        injected = true;
        break;
      }
    }
    return injected;
  }

  function recordConvTrigger(el) {
    if (disposed || !isActive() || !el) return;
    const convRow = el.closest?.('[data-testid="conversation-row-sidebar"][data-cascade-id]');
    if (!convRow) return;
    const cid = (convRow.getAttribute('data-cascade-id') || '').trim();
    if (!cid) return;
    lastConvRightClick = { cid, at: Date.now() };
    if (!scanMenus()) {
      trackTimer(scanMenus, 60);
    }
  }

  const MENU_SELECTOR = '[role="menu"], [data-testid="context-menu-popup"]';

  function collectCandidateMenus(mutations) {
    const selfSelector = `[${PANEL_ATTR}="${PANEL_ID}"]`;
    const candidates = new Set();
    for (const m of mutations) {
      if (m.target?.nodeType === 1 && m.target.closest?.(selfSelector)) continue;
      if (m.type === 'childList' && m.addedNodes?.length) {
        const targetMenu = m.target?.nodeType === 1 ? m.target.closest?.(MENU_SELECTOR) : null;
        if (targetMenu && !targetMenu.closest?.(selfSelector)) candidates.add(targetMenu);
        for (const n of m.addedNodes) {
          if (n?.nodeType !== 1) continue;
          if (n.matches?.(selfSelector) || n.closest?.(selfSelector)) continue;
          if (n.matches?.(MENU_SELECTOR)) candidates.add(n);
          const nested = n.querySelectorAll?.(MENU_SELECTOR);
          if (nested?.length) {
            for (const item of nested) {
              if (!item.closest?.(selfSelector)) candidates.add(item);
            }
          }
        }
      } else if (m.type === 'attributes' && m.target?.nodeType === 1) {
        const targetMenu = m.target.closest?.(MENU_SELECTOR);
        if (targetMenu && !targetMenu.closest?.(selfSelector)) candidates.add(targetMenu);
      }
    }
    return candidates;
  }

  function onMutations(mutations) {
    if (disposed || !isActive()) return;
    if (!lastConvRightClick || Date.now() - lastConvRightClick.at > 1200) return;
    if (!Array.isArray(mutations)) {
      scanMenus();
      return;
    }
    const candidates = collectCandidateMenus(mutations);
    if (candidates.size === 0) return;
    // Pre-paint synchronous microtask injection before browser paints the menu frame
    for (const menuEl of candidates) {
      if (injectIntoMenu(menuEl, { requireRename: true })) break;
    }
  }

  function onContextMenu(event) {
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    recordConvTrigger(el);
  }

  function onPointerDown(event) {
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    if (!el) return;
    // Right-click pointerdown fires BEFORE contextmenu and Powertools' capture button.click()
    if (event.button === 2) {
      recordConvTrigger(el);
      return;
    }
    if (event.button !== 0) return;
    const trigger = el.closest?.('[data-testid="conversation-kebab"], [data-testid*="kebab"], [aria-haspopup="menu"]');
    if (!trigger) return;
    recordConvTrigger(trigger);
  }

  return {
    id: 'title-regenerator',
    mount() {
      disposed = false;
      if (isActive()) ensureStyle();
      abortController = new AbortController();
      document.addEventListener('contextmenu', onContextMenu, { capture: true, signal: abortController.signal });
      document.addEventListener('pointerdown', onPointerDown, { capture: true, signal: abortController.signal });
      document.addEventListener('click', onPointerDown, { capture: true, signal: abortController.signal });
      unsubMutations = ctx.subscribeMutations(onMutations);
    },
    onSettingsChange() {
      if (!isActive()) {
        clearPendingTimers();
        lastConvRightClick = null;
        if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
        document.getElementById(STYLE_ID)?.remove();
        document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="title-regen-item"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-title-toast="1"]`).forEach(el => el.remove());
      } else {
        ensureStyle();
      }
    },
    dispose() {
      disposed = true;
      lastConvRightClick = null;
      clearPendingTimers();
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
      if (unsubMutations) { unsubMutations(); unsubMutations = null; }
      if (abortController) { abortController.abort(); abortController = null; }
      document.getElementById(STYLE_ID)?.remove();
      document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="title-regen-item"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-title-toast="1"]`).forEach(el => el.remove());
    }
  };
}
