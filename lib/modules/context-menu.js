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
  let savedRange = null;
  let savedEditable = null;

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

  function closeMenu() {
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
    'a[href]',
    '[role="link"]',
    'button.inline-pill',
    '[data-uri]',
    '[data-quotable-inline]',
    'img',
    'video',
    'audio',
    'input',
    'textarea',
    '[contenteditable="true"]',
    '.xterm',
    '.monaco-editor',
    '.monaco-diff-editor',
    '[role="tree"]',
    '[role="treeitem"]',
    '[data-testid="conversation-row-sidebar"]',
    '[data-testid="conversation-row-history"]',
    '.pt-run-item',
    '[data-conversation-id]',
    '.agy-sidebar-row',
    '[data-testid="project-header"]',
    '[data-testid="project-header-container"]',
    '[data-testid="sidebar-navigation-items"]',
    '[data-agy-management-page]',
    '[data-agy-powertools-root]',
    '[data-agy-ext-root]',
    '[data-testid*="file"]',
    '[data-testid*="artifact"]',
    'nav a',
    'aside button'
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

  function onContextMenu(event) {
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

    const targetEl = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    if (targetEl?.closest?.(PRESERVE_NATIVE_MENU_SELECTOR)) return;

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
    if (!menuEl) return;
    if (menuEl.contains(event.target)) return;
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
      if (!s.enabled || !s.codexEditExperienceEnabled) closeMenu();
    },
    dispose() {
      closeMenu();
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      document.getElementById(STYLE_ID)?.remove();
    }
  };
}
