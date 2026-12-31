// Agy++ Module: Codex-style Compact Composer Context Menu
// Replaces the oversized composer right-click menu with a compact Codex-style menu
// featuring left-aligned labels, right-aligned shortcut hints, disabled states,
// subtle divider before Select All, and direct "粘贴为 Markdown (Ctrl+Shift+V)" action.

export function createContextMenuModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-ctx-menu-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';
  const COMPOSER_DIRECT = ctx.AGY_COMPOSER_DIRECT;
  const EXCLUDED = ctx.AGY_COMPOSER_EXCLUDED;

  let abortController = null;
  let menuEl = null;
  let submenuEl = null;
  let subCloseTimer = 0;
  let settingsNavTimer = 0;
  let savedRange = null;
  let savedEditable = null;
  let disposed = false;

  function findEditable(target) {
    if (ctx.pasteHelpers?.findComposerEditable) {
      return ctx.pasteHelpers.findComposerEditable(target);
    }
    const el = target?.nodeType === 3 ? target.parentElement : target;
    if (!el || el.closest?.(EXCLUDED)) return null;
    const editable = el.closest?.('[contenteditable="true"]');
    return editable?.closest?.(COMPOSER_DIRECT) ? editable : null;
  }

  function ensureStyle() {
    ctx.ensureStyleTag(STYLE_ID, `
.ptmod-agy-plus-ctx-menu {
  position: fixed;
  z-index: 2147483645;
  min-width: 212px;
  padding: 5px;
  border-radius: 12px;
  border: 1px solid var(--border, rgba(128,128,128,.22));
  background: var(--popover, var(--card, #ffffff));
  color: var(--popover-foreground, var(--foreground, #1a1c1f));
  box-shadow: 0 8px 28px rgba(0, 0, 0, .14), 0 1px 4px rgba(0, 0, 0, .06);
  display: flex;
  flex-direction: column;
  gap: 1px;
  box-sizing: border-box;
  user-select: none;
  font-family: inherit;
}
.ptmod-agy-plus-ctx-item {
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  padding: 6px 10px;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.35;
  font-weight: 350;
  cursor: pointer;
  text-align: left;
  box-sizing: border-box;
  transition: background-color 100ms ease;
}
.ptmod-agy-plus-ctx-item:hover:not(:disabled) {
  background: var(--secondary, color-mix(in srgb, var(--foreground, #888) 8%, transparent));
}
.ptmod-agy-plus-ctx-item:disabled {
  opacity: 0.42;
  cursor: default;
}
.ptmod-agy-plus-ctx-kbd {
  font-size: 12px;
  line-height: 1.3;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}
.ptmod-agy-plus-ctx-sep {
  height: 1px;
  margin: 4px 8px;
  background: var(--border, rgba(128,128,128,.18));
}
.ptmod-agy-plus-link-menu,
.ptmod-agy-plus-link-sub {
  position: fixed;
  z-index: 2147483645;
  min-width: 184px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(128,128,128,.22));
  background: var(--popover, var(--card, #ffffff));
  color: var(--popover-foreground, var(--foreground, #1a1c1f));
  box-shadow: 0 10px 28px rgba(0, 0, 0, .22);
  display: flex;
  flex-direction: column;
  gap: 1px;
  box-sizing: border-box;
  user-select: none;
  font-family: inherit;
}
.ptmod-agy-plus-link-sub {
  z-index: 2147483646;
}
.ptmod-agy-plus-link-item {
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  padding: 6px 10px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 9px;
  font-family: inherit;
  font-size: 13px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
  box-sizing: border-box;
  transition: background-color 100ms ease;
}
.ptmod-agy-plus-link-item:hover,
.ptmod-agy-plus-link-item[data-open="true"] {
  background: var(--secondary, color-mix(in srgb, var(--foreground, #888) 8%, transparent));
}
.ptmod-agy-plus-link-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--muted-foreground, rgba(128,128,128,.85));
}
.ptmod-agy-plus-link-label {
  flex: 1 1 auto;
  min-width: 0;
}
.ptmod-agy-plus-link-tag {
  font-size: 12px;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  margin-left: 4px;
}
.ptmod-agy-plus-link-arrow {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  margin-left: auto;
}
.ptmod-agy-plus-link-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border, rgba(128,128,128,.18));
}
`);
  }

  function getPlatformMod() {
    const isMac = /mac/i.test(navigator.platform || '');
    return { mod: isMac ? '⌘' : 'Ctrl+', shiftMod: isMac ? '⇧⌘' : 'Ctrl+Shift+' };
  }

  function buildMenuShell(panelName) {
    const menu = document.createElement('div');
    menu.className = 'ptmod-agy-plus-ctx-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute(PANEL_ATTR, PANEL_ID);
    menu.setAttribute('data-ptmod-panel', panelName);
    menu.setAttribute('translate', 'no');
    menu.addEventListener('mousedown', e => e.preventDefault());
    const addSeparator = () => {
      const sep = document.createElement('div');
      sep.className = 'ptmod-agy-plus-ctx-sep';
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
    };
    return { menu, addSeparator };
  }

  function mountMenuAtPoint(menu, event) {
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.style.visibility = 'hidden';
    document.body.appendChild(menu);
    ctx.positionFixedOverlay(menu, { x: event.clientX, y: event.clientY }, { pad: 8 });
    menu.style.visibility = 'visible';
    menuEl = menu;
  }

  function clearSubCloseTimer() {
    if (subCloseTimer) {
      clearTimeout(subCloseTimer);
      subCloseTimer = 0;
    }
  }

  function closeSubmenu() {
    clearSubCloseTimer();
    if (submenuEl) {
      submenuEl.remove();
      submenuEl = null;
    }
    menuEl?.querySelectorAll('[data-open="true"]').forEach(el => el.removeAttribute('data-open'));
  }

  function closeMenu() {
    closeSubmenu();
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
    savedRange = null;
    savedEditable = null;
  }

  function captureSelection(editable) {
    savedEditable = editable;
    savedRange = null;
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (editable.contains(range.commonAncestorContainer)) {
          savedRange = range.cloneRange();
        }
      }
    } catch {}
  }

  function restoreSelection() {
    if (!savedEditable) return null;
    const editable = savedEditable;
    try {
      editable.focus();
      if (savedRange) {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(savedRange);
        }
      }
    } catch {}
    return editable;
  }

  function hasNonEmptySelection(editable) {
    try {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
      const range = sel.getRangeAt(0);
      return editable.contains(range.commonAncestorContainer) && Boolean(sel.toString());
    } catch {
      return false;
    }
  }

  function openMenu(event, editable) {
    closeMenu();
    ensureStyle();
    captureSelection(editable);

    const { mod, shiftMod } = getPlatformMod();
    const hasSel = hasNonEmptySelection(editable);
    const hasContent = Boolean((editable.textContent || '').trim());
    const { menu, addSeparator } = buildMenuShell('context-menu');

    const addItem = (label, shortcut, { disabled = false, onClick }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ptmod-agy-plus-ctx-item';
      btn.setAttribute('role', 'menuitem');
      btn.disabled = Boolean(disabled);

      const lblSpan = document.createElement('span');
      lblSpan.textContent = label;
      const kbdSpan = document.createElement('span');
      kbdSpan.className = 'ptmod-agy-plus-ctx-kbd';
      kbdSpan.textContent = shortcut;

      btn.appendChild(lblSpan);
      btn.appendChild(kbdSpan);
      if (!disabled) {
        btn.addEventListener('click', async e => {
          e.preventDefault();
          e.stopPropagation();
          const target = restoreSelection();
          closeMenu();
          if (target) await onClick(target);
        });
      }
      menu.appendChild(btn);
    };

    addItem('剪切', `${mod}X`, {
      disabled: !hasSel,
      onClick: () => { try { document.execCommand('cut'); } catch {} }
    });
    addItem('复制', `${mod}C`, {
      disabled: !hasSel,
      onClick: () => { try { document.execCommand('copy'); } catch {} }
    });
    addItem('粘贴', `${mod}V`, {
      onClick: async target => {
        if (ctx.pasteHelpers?.pastePlainText) {
          await ctx.pasteHelpers.pastePlainText(target);
        } else {
          try { document.execCommand('paste'); } catch {}
        }
      }
    });
    addItem('粘贴为 Markdown', `${shiftMod}V`, {
      onClick: async target => {
        if (ctx.pasteHelpers?.pasteRichMarkdown) {
          await ctx.pasteHelpers.pasteRichMarkdown(target);
        }
      }
    });
    addSeparator();
    addItem('全选', `${mod}A`, {
      disabled: !hasContent,
      onClick: target => {
        try {
          target.focus();
          document.execCommand('selectAll');
        } catch {}
      }
    });

    mountMenuAtPoint(menu, event);
  }

  const PRESERVE_NATIVE_MENU_SELECTOR = [
    'input',
    'textarea',
    '[contenteditable="true"]',
    '.xterm',
    '.monaco-editor',
    '.monaco-diff-editor',
    'a[href^="file://"]',
    '[data-uri^="file://"]',
    '[role="treeitem"]',
    '[data-testid="user-input-step"] img',
    '[data-testid="agent-response"] img',
    '[data-testid="user-message-media-scroll"] button',
    'video',
    'audio',
    '[data-testid="conversation-row-sidebar"]',
    '[data-testid="conversation-row-history"]',
    '.pt-run-item[data-conversation-id]',
    '.agy-sidebar-row',
    '[data-testid="project-header"]'
  ].join(', ');

  function getSelectedText() {
    try {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return '';
      return String(sel.toString() || '').trim();
    } catch {
      return '';
    }
  }

  function openSelectionMenu(event, selectedText, targetEl) {
    closeMenu();
    ensureStyle();

    const { mod } = getPlatformMod();
    const { menu, addSeparator } = buildMenuShell('selection-context-menu');

    const addItem = (label, shortcut, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ptmod-agy-plus-ctx-item';
      btn.setAttribute('role', 'menuitem');
      const lblSpan = document.createElement('span');
      lblSpan.textContent = label;
      btn.appendChild(lblSpan);
      if (shortcut) {
        const kbdSpan = document.createElement('span');
        kbdSpan.className = 'ptmod-agy-plus-ctx-kbd';
        kbdSpan.textContent = shortcut;
        btn.appendChild(kbdSpan);
      }
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    // Exact Codex selection menu layout: "使用 Google 搜索" | sep | "复制 Ctrl+C" | "全选 Ctrl+A"
    addItem('使用 Google 搜索', '', () => {
      const url = `https://www.google.com/search?q=${encodeURIComponent(selectedText.slice(0, 400))}`;
      if (typeof ctx.openExternalUrl === 'function') {
        void ctx.openExternalUrl(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });
    addSeparator();
    addItem('复制', `${mod}C`, () => {
      try {
        if (!document.execCommand('copy') && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(selectedText);
        }
      } catch {
        try { void navigator.clipboard?.writeText?.(selectedText); } catch {}
      }
    });
    addItem('全选', `${mod}A`, () => {
      try {
        const scope = targetEl?.closest?.('[data-testid="agent-response"], [data-testid="user-message-bubble"], [data-markdown-root], article, main') || document.body;
        const range = document.createRange();
        range.selectNodeContents(scope);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {
        try { document.execCommand('selectAll'); } catch {}
      }
    });

    mountMenuAtPoint(menu, event);
  }

  const LINK_MENU_EXCLUDED_SELECTOR = [
    'aside',
    'nav',
    '.bg-sidebar',
    '[data-testid="conversation-list-sidebar"]',
    '[data-testid="sidebar-navigation-items"]',
    '[data-testid="conversation-row-sidebar"]',
    '[data-testid="conversation-row-history"]',
    '.agy-sidebar-row',
    '[data-testid="project-header-container"]',
    '[data-agy-management-page]',
    '[data-agy-powertools-root]',
    '[data-agy-ext-root]',
    '.xterm',
    '.monaco-editor',
    '.monaco-diff-editor',
    '[data-uri^="file://"]',
    'a[href^="file://"]'
  ].join(', ');

  const LINK_ICON_PATHS = Object.freeze({
    open_in_new: 'M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h280v80H200v560h560v-280h80v280q0 33-23.5 56.5T760-120H200Zm188-212-56-56 372-372H560v-80h280v280h-80v-144L388-332Z',
    language: 'M480-80q-82 0-155-31.5t-127.5-86Q143-252 111.5-325T80-480q0-83 31.5-155.5t86-127Q252-817 325-848.5T480-880q83 0 155.5 31.5t127 86q54.5 54.5 86 127T880-480q0 82-31.5 155t-86 127.5q-54.5 54.5-127 86T480-80Zm0-82q26-36 45-75t31-83H404q12 44 31 83t45 75Zm-104-16q-18-33-31.5-68.5T322-320H204q29 50 72.5 87t99.5 55Zm208 0q56-18 99.5-55t72.5-87H638q-9 38-22.5 73.5T584-178ZM170-400h136q-3-20-4.5-39.5T300-480q0-21 1.5-40.5T306-560H170q-5 20-7.5 39.5T160-480q0 21 2.5 40.5T170-400Zm216 0h188q3-20 4.5-39.5T580-480q0-21-1.5-40.5T574-560H386q-3 20-4.5 39.5T380-480q0 21 1.5 40.5T386-400Zm268 0h136q5-20 7.5-39.5T800-480q0-21-2.5-40.5T790-560H654q3 20 4.5 39.5T660-480q0 21-1.5 40.5T654-400Zm-16-240h118q-29-50-72.5-87T584-782q18 33 31.5 68.5T638-640Zm-234 0h152q-12-44-31-83t-45-75q-26 36-45 75t-31 83Zm-200 0h118q9-38 22.5-73.5T376-782q-56 18-99.5 55T204-640Z',
    link: 'M440-280H280q-83 0-141.5-58.5T80-480q0-83 58.5-141.5T280-680h160v80H280q-50 0-85 35t-35 85q0 50 35 85t85 35h160v80ZM320-440v-80h320v80H320Zm200 160v-80h160q50 0 85-35t35-85q0-50-35-85t-85-35H520v-80h160q83 0 141.5 58.5T880-480q0 83-58.5 141.5T680-280H520Z',
    content_copy: 'M360-240q-33 0-56.5-23.5T280-320v-480q0-33 23.5-56.5T360-880h360q33 0 56.5 23.5T800-800v480q0 33-23.5 56.5T720-240H360Zm0-80h360v-480H360v480ZM200-80q-33 0-56.5-23.5T120-160v-560h80v560h440v80H200Zm160-240v-480 480Z',
    settings: 'm370-80-16-128q-13-5-24.5-12T307-235l-119 50L78-375l103-78q-1-7-1-13.5v-27q0-6.5 1-13.5L78-585l110-190 119 50q11-8 23-15t24-12l16-128h220l16 128q13 5 24.5 12t22.5 15l119-50 110 190-103 78q1 7 1 13.5v27q0 6.5-2 13.5l103 78-110 190-118-50q-11 8-23 15t-24 12L590-80H370Zm112-260q58 0 99-41t41-99q0-58-41-99t-99-41q-59 0-99.5 41T342-480q0 58 40.5 99t99.5 41Z',
    chevron_right: 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z'
  });

  function createLinkIcon(name, cls = 'ptmod-agy-plus-link-icon', size = 16) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 -960 960 960');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', cls);
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', LINK_ICON_PATHS[name] || '');
    svg.appendChild(p);
    return svg;
  }

  function findWebLinkAnchor(target) {
    const el = target?.nodeType === 3 ? target.parentElement : target;
    if (!el || el.closest?.(LINK_MENU_EXCLUDED_SELECTOR)) return null;
    const anchor = el.closest?.('a[href]');
    if (!anchor || anchor.closest?.(LINK_MENU_EXCLUDED_SELECTOR)) return null;
    const rawHref = (anchor.getAttribute('href') || '').trim();
    if (!/^https?:\/\//i.test(rawHref)) return null;
    try {
      const parsed = new URL(rawHref);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const pageOrigin = typeof location !== 'undefined' ? location.origin : '';
      if (pageOrigin && pageOrigin !== 'null' && parsed.origin === pageOrigin) return null;
      if (parsed.hostname.endsWith('.invalid')) return null;
      return { anchor, url: parsed.href };
    } catch {
      return null;
    }
  }

  function copyPlainText(text) {
    if (!text) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {
        try { document.execCommand('copy'); } catch {}
      });
      return;
    }
    try { document.execCommand('copy'); } catch {}
  }

  function clearSettingsNavTimer() {
    if (settingsNavTimer) {
      clearTimeout(settingsNavTimer);
      settingsNavTimer = 0;
    }
  }

  function detectDefaultLinkTarget() {
    try {
      const ls = globalThis.localStorage?.getItem?.('defaultLinkOpenTarget');
      if (ls === 'preview' || ls === 'external') return ls;
    } catch {}
    try {
      if (typeof ctx.walkReactFiber === 'function') {
        const rootEl = document.getElementById('root') || document.body?.firstElementChild;
        let found = '';
        ctx.walkReactFiber(rootEl, cur => {
          const t = cur?.memoizedProps?.value?.defaultLinkOpenTarget;
          if (t === 'preview' || t === 'external') {
            found = t;
            return true;
          }
          return false;
        }, 2000);
        if (found) return found;
      }
    } catch {}
    return 'external';
  }

  function openBrowserSettingsPage() {
    clearSettingsNavTimer();
    const settingsBtn = document.querySelector('[data-testid="settings-button"]');
    if (!settingsBtn || typeof settingsBtn.click !== 'function') return;
    settingsBtn.click();
    let tries = 0;
    const tick = () => {
      settingsNavTimer = 0;
      if (disposed) return;
      const navItem = document.querySelector('[data-testid="settings-nav-item-Browser"]');
      if (navItem && typeof navItem.click === 'function') {
        navItem.click();
        return;
      }
      if (++tries < 8) settingsNavTimer = setTimeout(tick, 60);
    };
    settingsNavTimer = setTimeout(tick, 40);
  }

  function openWebLinkMenu(event, url) {
    closeMenu();
    ensureStyle();

    const menu = document.createElement('div');
    menu.className = 'ptmod-agy-plus-link-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute(PANEL_ATTR, PANEL_ID);
    menu.setAttribute('data-ptmod-panel', 'link-context-menu');
    menu.setAttribute('translate', 'no');
    menu.addEventListener('mousedown', e => e.preventDefault());

    const makeItem = (iconName, labelText, { trailing = null, tag = '', onClick = null } = {}) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ptmod-agy-plus-link-item';
      btn.setAttribute('role', 'menuitem');
      if (iconName) btn.appendChild(createLinkIcon(iconName));
      const lbl = document.createElement('span');
      lbl.className = 'ptmod-agy-plus-link-label';
      lbl.textContent = labelText;
      if (tag) {
        const tagEl = document.createElement('span');
        tagEl.className = 'ptmod-agy-plus-link-tag';
        tagEl.textContent = tag;
        lbl.appendChild(tagEl);
      }
      btn.appendChild(lbl);
      if (trailing) btn.appendChild(trailing);
      if (typeof onClick === 'function') {
        btn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          onClick(e);
        });
      }
      return btn;
    };

    const addLinkSep = parent => {
      const sep = document.createElement('div');
      sep.className = 'ptmod-agy-plus-link-sep';
      sep.setAttribute('role', 'separator');
      parent.appendChild(sep);
    };

    const openExternal = () => {
      closeMenu();
      if (typeof ctx.openExternalUrl === 'function') {
        void ctx.openExternalUrl(url);
      } else {
        try { window.open(url, '_blank', 'noopener,noreferrer'); } catch {}
      }
    };

    const adapter = globalThis.__agyNativeAdapter;
    const canBuiltInBrowser = Boolean(
      adapter?.isBrowserPaneAvailable?.() && typeof adapter?.openUrlInBrowserPane === 'function'
    );

    const openWithBtn = makeItem('open_in_new', '打开方式', {
      trailing: createLinkIcon('chevron_right', 'ptmod-agy-plus-link-arrow', 15)
    });

    const openSubmenu = () => {
      clearSubCloseTimer();
      if (submenuEl && submenuEl.isConnected) return;
      const sub = document.createElement('div');
      sub.className = 'ptmod-agy-plus-link-sub';
      sub.setAttribute('role', 'menu');
      sub.setAttribute(PANEL_ATTR, PANEL_ID);
      sub.setAttribute('data-ptmod-panel', 'link-context-submenu');
      sub.setAttribute('translate', 'no');
      sub.addEventListener('mousedown', e => e.preventDefault());
      sub.addEventListener('mouseenter', clearSubCloseTimer);
      sub.addEventListener('mouseleave', scheduleCloseSubmenu);

      const defaultIsPreview = canBuiltInBrowser && detectDefaultLinkTarget() === 'preview';
      const externalItem = makeItem('open_in_new', '外部浏览器', {
        tag: !defaultIsPreview ? '（默认）' : '',
        onClick: openExternal
      });
      const builtInItem = canBuiltInBrowser
        ? makeItem('language', '内置浏览器', {
            tag: defaultIsPreview ? '（默认）' : '',
            onClick: () => {
              closeMenu();
              try {
                if (adapter.openUrlInBrowserPane(url) === false) openExternal();
              } catch {
                openExternal();
              }
            }
          })
        : null;

      if (defaultIsPreview && builtInItem) {
        sub.appendChild(builtInItem);
        sub.appendChild(externalItem);
      } else {
        sub.appendChild(externalItem);
        if (builtInItem) sub.appendChild(builtInItem);
      }
      addLinkSep(sub);
      sub.appendChild(makeItem('settings', '设置', {
        onClick: () => {
          closeMenu();
          openBrowserSettingsPage();
        }
      }));

      sub.style.left = '0px';
      sub.style.top = '0px';
      sub.style.visibility = 'hidden';
      document.body.appendChild(sub);

      const rowRect = openWithBtn.getBoundingClientRect();
      const subRect = sub.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const left = rowRect.right + 4 + subRect.width <= vw - 8
        ? Math.round(rowRect.right + 4)
        : Math.max(8, Math.round(rowRect.left - subRect.width - 4));
      const top = Math.max(8, Math.min(Math.round(rowRect.top - 4), Math.max(8, Math.round(vh - subRect.height - 8))));
      sub.style.left = `${left}px`;
      sub.style.top = `${top}px`;
      sub.style.visibility = 'visible';

      openWithBtn.setAttribute('data-open', 'true');
      submenuEl = sub;
    };

    const scheduleCloseSubmenu = () => {
      clearSubCloseTimer();
      subCloseTimer = setTimeout(() => {
        subCloseTimer = 0;
        closeSubmenu();
      }, 160);
    };

    openWithBtn.addEventListener('mouseenter', openSubmenu);
    openWithBtn.addEventListener('mouseleave', scheduleCloseSubmenu);
    openWithBtn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (submenuEl?.isConnected) closeSubmenu();
      else openSubmenu();
    });

    const selectedText = getSelectedText();
    if (selectedText) {
      menu.appendChild(makeItem('content_copy', '复制选中文本', {
        onClick: () => {
          closeMenu();
          copyPlainText(selectedText);
        }
      }));
    }

    menu.appendChild(openWithBtn);

    const copyLinkBtn = makeItem('link', '复制链接', {
      onClick: () => {
        closeMenu();
        copyPlainText(url);
      }
    });
    copyLinkBtn.addEventListener('mouseenter', scheduleCloseSubmenu);
    menu.appendChild(copyLinkBtn);

    mountMenuAtPoint(menu, event);
  }

  function onContextMenu(event) {
    if (event.defaultPrevented) return;
    const s = ctx.getSettings();
    if (!s.enabled || !s.codexEditExperienceEnabled) return;
    if (event.shiftKey && event.altKey) return; // Escape hatch for native menu if ever needed

    const editable = findEditable(event.target);
    if (editable) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openMenu(event, editable);
      return;
    }

    const webLink = findWebLinkAnchor(event.target);
    if (webLink) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openWebLinkMenu(event, webLink.url);
      return;
    }

    const targetEl = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    if (
      targetEl?.closest?.(PRESERVE_NATIVE_MENU_SELECTOR)
      || (s.betterUi?.projectColoringEnabled && targetEl?.closest?.('[data-testid="project-header-container"]'))
    ) {
      closeMenu();
      return;
    }

    const selectedText = getSelectedText();
    if (selectedText) {
      // Replace Antigravity's bare single "复制" popup with Codex-style selection menu
      event.preventDefault();
      event.stopImmediatePropagation();
      openSelectionMenu(event, selectedText, targetEl);
      return;
    }

    // Suppress Antigravity's annoying standalone "复制" popup on blank/unselected areas
    closeMenu();
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onDismissPointer(event) {
    if (!menuEl && !submenuEl) return;
    if (menuEl?.contains(event.target) || submenuEl?.contains(event.target)) return;
    closeMenu();
  }

  function onDismissKey(event) {
    if (!menuEl) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
    }
  }

  return {
    id: 'context-menu',
    mount() {
      disposed = false;
      abortController = new AbortController();
      const { signal } = abortController;
      document.addEventListener('contextmenu', onContextMenu, { capture: true, signal });
      document.addEventListener('pointerdown', onDismissPointer, { capture: true, signal });
      document.addEventListener('keydown', onDismissKey, { capture: true, signal });
      document.addEventListener('scroll', closeMenu, { capture: true, signal });
      window.addEventListener('blur', closeMenu, { signal });
      window.addEventListener('resize', closeMenu, { signal });
    },
    onSettingsChange() {
      const s = ctx.getSettings();
      if (!s.enabled || !s.codexEditExperienceEnabled) {
        clearSettingsNavTimer();
        closeMenu();
      }
    },
    dispose() {
      disposed = true;
      clearSettingsNavTimer();
      closeMenu();
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      document.getElementById(STYLE_ID)?.remove();
    }
  };
}
