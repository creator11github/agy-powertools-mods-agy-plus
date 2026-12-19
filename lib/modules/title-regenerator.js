// Agy++ Module: Conversation Title Regeneration (Better UI style)
// - Appends "重新生成标题" (no shortcut) to sidebar conversation context menus
// - Uses Antigravity built-in model via Sidecar temporary silent conversation + automatic cleanup
// - Clear status toast distinguishing updated / unchanged / busy / interrupted / timeout / failed

export function createTitleRegeneratorModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-title-regen-style';
  const PANEL_ATTR = 'data-agy-ext-root';
  const PANEL_ID = 'agy-powertools-mods-agy-plus';

  let unsubMutations = null;
  let abortController = null;
  let lastConvRightClick = null; // { cid, at }
  let toastTimer = 0;
  let scanRafId = 0;
  const pendingTimers = new Set();
  const MAX_KNOWN_TEMP_CIDS = 200;
  let busyCids = new Set();
  let knownTempCids = new Set();

  function rememberTempCid(cid) {
    if (!cid) return;
    if (knownTempCids.size >= MAX_KNOWN_TEMP_CIDS && !knownTempCids.has(cid)) {
      const oldest = knownTempCids.values().next().value;
      if (oldest !== undefined) knownTempCids.delete(oldest);
    }
    knownTempCids.add(cid);
  }
  let suppressTempUntil = 0;
  let lastBlockedNotifAt = 0;
  let patchedNotifSvc = null;
  let origSendNotifDesc = null;
  let origPlaySoundDesc = null;
  let origSendNotification = null;
  let origPlaySound = null;
  let origWebNotification = null;
  let wrappedWebNotification = null;
  let notifSearchAttempts = 0;
  let lastNotifSearchAt = 0;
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
[data-ptmod-hidden-temp="1"] {
  display: none !important;
}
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
    requestAnimationFrame(() => { el.dataset.open = 'true'; });
    if (toastTimer) clearTimeout(toastTimer);
    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        el.dataset.open = 'false';
      }, durationMs);
    }
  }

  function localizeNotificationText(raw) {
    if (typeof raw !== 'string' || !raw) return raw;
    if (globalThis.__agyInitialSettings?.language === 'en') return raw;
    let s = raw;
    s = s.replace(/^Agent finished:\s*/i, '智能体已完成：');
    s = s.replace(/^Agent finished\.?$/i, '智能体已完成');
    s = s.replace(/^Waiting for your input:\s*/i, '等待你的输入：');
    s = s.replace(/^Waiting for your input\.?$/i, '等待你的输入');
    s = s.replace(/^Waiting for your approval:\s*/i, '等待你的批准：');
    s = s.replace(/^Waiting for your approval\.?$/i, '等待你的批准');
    s = s.replace(/^The agent is waiting for your input\.?$/i, '智能体正在等待你的输入。');
    s = s.replace(/^Subagent needs approval\.?$/i, '子智能体需要批准');
    s = s.replace(/^Agent execution failed\.?$/i, '智能体执行失败。');
    return s;
  }

  function localizeNotificationPayload(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    let changed = false;
    const next = { ...payload };
    for (const key of ['title', 'body', 'message']) {
      if (typeof next[key] === 'string') {
        const mapped = localizeNotificationText(next[key]);
        if (mapped !== next[key]) {
          next[key] = mapped;
          changed = true;
        }
      }
    }
    return changed ? next : payload;
  }

  function isTempNotificationPayload(payload) {
    if (!payload) return false;
    const title = String(payload.title || '');
    const body = String(payload.body || payload.message || '');
    if (title.includes('[agy++ temp title]') || body.includes('[agy++ temp title]')) return true;
    const cid = String(payload.cascadeId || payload.payload?.cascadeId || '').trim();
    if (cid && knownTempCids.has(cid)) return true;
    // Also catch prompt-summary notifications while a title regeneration temp conversation is finishing
    if ((busyCids.size > 0 || Date.now() < suppressTempUntil) && (title.includes('请根据以下对话记录') || body.includes('请根据以下对话记录'))) {
      return true;
    }
    return false;
  }

  function findNotificationService() {
    let found = null;
    const root = document.getElementById('root') || document.body?.firstElementChild;
    ctx.walkReactFiber(root, cur => {
      const svc = cur.memoizedProps?.value?.core?.notificationService;
      if (svc && typeof svc.sendNotification === 'function') {
        found = svc;
        return true;
      }
      return false;
    }, 1500);
    return found;
  }

  function installNotificationFilter(force = false) {
    if (!patchedNotifSvc) {
      const now = Date.now();
      if (force || (notifSearchAttempts < 6 && now - lastNotifSearchAt >= 3000)) {
        notifSearchAttempts += 1;
        lastNotifSearchAt = now;
        const svc = findNotificationService();
        if (svc && Object.isExtensible(svc)) {
          try {
            patchedNotifSvc = svc;
            origSendNotifDesc = Object.getOwnPropertyDescriptor(svc, 'sendNotification') || null;
            origPlaySoundDesc = Object.getOwnPropertyDescriptor(svc, 'playSound') || null;
            origSendNotification = svc.sendNotification;
            origPlaySound = svc.playSound;

            svc.sendNotification = function agyPlusFilteredSendNotification(payload, ...rest) {
              if (isTempNotificationPayload(payload)) {
                lastBlockedNotifAt = Date.now();
                return Promise.resolve();
              }
              return origSendNotification.call(this, localizeNotificationPayload(payload), ...rest);
            };

            if (typeof origPlaySound === 'function') {
              svc.playSound = function agyPlusFilteredPlaySound(payload, ...rest) {
                // Silence completion chime triggered right alongside a blocked temp title notification or active temp run
                if (Date.now() - lastBlockedNotifAt < 2500 || (busyCids.size > 0 && Date.now() < suppressTempUntil)) {
                  return Promise.resolve();
                }
                return origPlaySound.call(this, payload, ...rest);
              };
            }
          } catch {
            patchedNotifSvc = null;
            origSendNotifDesc = null;
            origPlaySoundDesc = null;
            origSendNotification = null;
            origPlaySound = null;
          }
        }
      }
    }

    if (!origWebNotification && typeof window.Notification === 'function') {
      try {
        const desc = Object.getOwnPropertyDescriptor(window, 'Notification');
        if (!desc || desc.writable || desc.configurable) {
          origWebNotification = window.Notification;
          const WrappedNotification = function AgyPlusNotification(title, options) {
            if (isTempNotificationPayload({ title, body: options?.body })) {
              lastBlockedNotifAt = Date.now();
              return { close() {}, addEventListener() {}, removeEventListener() {} };
            }
            const locTitle = localizeNotificationText(title);
            const locOptions = options && typeof options === 'object' && typeof options.body === 'string'
              ? { ...options, body: localizeNotificationText(options.body) }
              : options;
            return new origWebNotification(locTitle, locOptions);
          };
          WrappedNotification.prototype = origWebNotification.prototype;
          Object.defineProperty(WrappedNotification, 'permission', {
            get: () => origWebNotification.permission,
            configurable: true
          });
          WrappedNotification.requestPermission = (...args) => origWebNotification.requestPermission(...args);
          wrappedWebNotification = WrappedNotification;
          window.Notification = WrappedNotification;
        }
      } catch {}
    }
  }

  function uninstallNotificationFilter() {
    if (patchedNotifSvc) {
      try {
        if (origSendNotifDesc) Object.defineProperty(patchedNotifSvc, 'sendNotification', origSendNotifDesc);
        else delete patchedNotifSvc.sendNotification;
      } catch {}
      try {
        if (origPlaySoundDesc) Object.defineProperty(patchedNotifSvc, 'playSound', origPlaySoundDesc);
        else if (typeof origPlaySound === 'function') delete patchedNotifSvc.playSound;
      } catch {}
      patchedNotifSvc = null;
      origSendNotifDesc = null;
      origPlaySoundDesc = null;
      origSendNotification = null;
      origPlaySound = null;
    }
    if (origWebNotification) {
      try {
        if (!wrappedWebNotification || window.Notification === wrappedWebNotification) {
          window.Notification = origWebNotification;
        }
      } catch {}
      origWebNotification = null;
      wrappedWebNotification = null;
    }
  }

  async function triggerRegenerate(cid) {
    if (!cid || busyCids.has(cid)) return;
    if (typeof ctx.regenerateTitle !== 'function') {
      showToast('未更新 · Sidecar 标题服务不可用', { tone: 'error', durationMs: 4000 });
      return;
    }
    installNotificationFilter(true);
    busyCids.add(cid);
    suppressTempUntil = Date.now() + 30000;
    showToast('正在生成标题…', { tone: 'info', durationMs: 0 });
    try {
      const res = await ctx.regenerateTitle(cid);
      if (disposed) return;
      if (res?.tempId) rememberTempCid(res.tempId);
      if (res?.ok) {
        showToast(res.message || `已更新 · ${res.title || ''}`, { tone: 'info', durationMs: 3200 });
      } else {
        showToast(`未更新 · ${res?.message || res?.error || '生成失败'}`, { tone: 'error', durationMs: 4800 });
      }
    } catch (err) {
      if (disposed) return;
      showToast(`未更新 · ${err?.message || '请求失败'}`, { tone: 'error', durationMs: 4800 });
    } finally {
      busyCids.delete(cid);
      if (busyCids.size === 0) suppressTempUntil = Date.now() + 4000;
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
    const byId = menuEl.querySelector('[data-testid="conversation-rename-menu-item"]');
    if (byId) return byId;
    for (const child of Array.from(menuEl.children)) {
      if (child.getAttribute('role') !== 'menuitem') continue;
      const t = (child.textContent || '').trim();
      if (t === '重命名' || t === 'Rename') return child;
    }
    return null;
  }

  function injectIntoMenu(menuEl) {
    if (!isActive() || !lastConvRightClick || Date.now() - lastConvRightClick.at > 1200) return;
    if (menuEl.querySelector(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="title-regen-item"]`)) return;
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
    const renameItem = findRenameMenuItem(menuEl);
    if (renameItem) {
      renameItem.insertAdjacentElement('afterend', item);
    } else {
      const colorBar = menuEl.querySelector(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="color-bar"]`);
      if (colorBar) colorBar.insertAdjacentElement('beforebegin', item);
      else menuEl.appendChild(item);
    }
  }

  function hideTempTitleRows() {
    const rows = document.querySelectorAll('[data-testid="conversation-row-sidebar"]');
    for (const row of rows) {
      const txt = (row.textContent || '');
      if (txt.includes('[agy++ temp title]')) {
        row.setAttribute('data-ptmod-hidden-temp', '1');
        const cid = (row.getAttribute('data-cascade-id') || '').trim();
        if (cid) rememberTempCid(cid);
      }
    }
  }

  function scanMenus() {
    if (disposed || !isActive()) return;
    hideTempTitleRows();
    if (!lastConvRightClick || Date.now() - lastConvRightClick.at > 1200) return;
    const menus = document.querySelectorAll('[data-testid="context-menu-popup"], [role="menu"]');
    for (const m of menus) {
      if (m.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
      const rect = m.getBoundingClientRect();
      if (rect.width > 60 && rect.height > 30) {
        injectIntoMenu(m);
        break;
      }
    }
  }

  function recordConvTrigger(el) {
    if (disposed || !isActive() || !el) return;
    const convRow = el.closest?.('[data-testid="conversation-row-sidebar"][data-cascade-id]');
    if (!convRow) return;
    const cid = (convRow.getAttribute('data-cascade-id') || '').trim();
    if (!cid) return;
    lastConvRightClick = { cid, at: Date.now() };
    trackTimer(scanMenus, 40);
    trackTimer(scanMenus, 140);
  }

  function isRelevantMutation(mutations) {
    if (lastConvRightClick && Date.now() - lastConvRightClick.at <= 1200) return true;
    const sidebar = document.querySelector('[data-testid="conversation-list-sidebar"]');
    for (const m of mutations) {
      const t = m.target;
      if (sidebar && (t === sidebar || sidebar.contains(t))) return true;
      if (m.type === 'childList' && m.addedNodes?.length) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.matches?.('[role="menu"], [data-testid="context-menu-popup"]') || n.querySelector?.('[role="menu"], [data-testid="context-menu-popup"]')) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function scheduleScan(mutations) {
    if (disposed || !isActive()) return;
    if (!patchedNotifSvc) installNotificationFilter(false);
    if (Array.isArray(mutations) && !isRelevantMutation(mutations)) return;
    if (scanRafId) return;
    scanRafId = requestAnimationFrame(() => {
      scanRafId = 0;
      scanMenus();
    });
  }

  function onContextMenu(event) {
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    recordConvTrigger(el);
  }

  function onKebabPointerDown(event) {
    if (event.button !== 0) return;
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const trigger = el?.closest?.('[data-testid="conversation-kebab"], [data-testid*="kebab"], [aria-haspopup="menu"]');
    if (!trigger) return;
    recordConvTrigger(trigger);
  }

  return {
    id: 'title-regenerator',
    mount() {
      disposed = false;
      notifSearchAttempts = 0;
      lastNotifSearchAt = 0;
      ensureStyle();
      installNotificationFilter(true);
      hideTempTitleRows();
      abortController = new AbortController();
      document.addEventListener('contextmenu', onContextMenu, { capture: true, signal: abortController.signal });
      document.addEventListener('pointerdown', onKebabPointerDown, { capture: true, signal: abortController.signal });
      document.addEventListener('click', onKebabPointerDown, { capture: true, signal: abortController.signal });
      unsubMutations = ctx.subscribeMutations(scheduleScan);
    },
    onSettingsChange() {
      if (!isActive()) {
        clearPendingTimers();
        if (scanRafId) { cancelAnimationFrame(scanRafId); scanRafId = 0; }
        uninstallNotificationFilter();
        document.getElementById(STYLE_ID)?.remove();
        document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="title-regen-item"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-title-toast="1"]`).forEach(el => el.remove());
      } else {
        ensureStyle();
        installNotificationFilter(false);
      }
    },
    dispose() {
      disposed = true;
      clearPendingTimers();
      if (scanRafId) { cancelAnimationFrame(scanRafId); scanRafId = 0; }
      uninstallNotificationFilter();
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
      if (unsubMutations) { unsubMutations(); unsubMutations = null; }
      if (abortController) { abortController.abort(); abortController = null; }
      document.querySelectorAll('[data-ptmod-hidden-temp]').forEach(el => el.removeAttribute('data-ptmod-hidden-temp'));
      document.getElementById(STYLE_ID)?.remove();
      document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="title-regen-item"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-title-toast="1"]`).forEach(el => el.remove());
    }
  };
}
