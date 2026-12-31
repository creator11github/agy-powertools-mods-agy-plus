// Agy++ Module: Dual-mode Composer Paste (silent, no toast popup)
// - Ctrl+V (default): Plain text paste (strips rich HTML formatting while preserving raw Markdown newlines/syntax)
// - Ctrl+Shift+V: Rich HTML -> clean Markdown conversion paste (intercepts keydown before Chromium strips text/html)
// Leaves file/image pastes and `ssh ...` commands untouched for Antigravity & Powertools.

export function createPasteModeModule(ctx) {
  const COMPOSER_DIRECT = ctx.AGY_COMPOSER_DIRECT;
  const EXCLUDED = ctx.AGY_COMPOSER_EXCLUDED;

  let abortController = null;
  let bypassingPaste = false;
  let disposed = false;

  function findComposerEditable(target) {
    const el = target?.nodeType === 3 ? target.parentElement : target;
    if (!el || el.closest?.(EXCLUDED)) return null;
    const editable = el.closest?.('[contenteditable="true"]');
    if (!editable) return null;
    return editable.closest?.(COMPOSER_DIRECT) ? editable : null;
  }

  function hasClipboardFiles(transfer) {
    if (!transfer) return false;
    if (transfer.files && transfer.files.length > 0) return true;
    const items = transfer.items ? Array.from(transfer.items) : [];
    return items.some(it => it?.kind === 'file');
  }

  function insertPlainTextIntoLexical(editable, text) {
    const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
    if (!normalized) return false;

    const beforeText = editable.textContent || '';
    let acceptedByListener = false;

    // Path 1: Dispatch clean text/plain-only ClipboardEvent. Lexical handles PASTE_COMMAND asynchronously
    // inside editor.update(), so evt.defaultPrevented === true confirms it was accepted (never double-insert).
    try {
      if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
        const dt = new DataTransfer();
        dt.setData('text/plain', normalized);
        const evt = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        bypassingPaste = true;
        try {
          const notCanceled = editable.dispatchEvent(evt);
          if (!notCanceled || evt.defaultPrevented || (editable.textContent || '') !== beforeText) {
            acceptedByListener = true;
          }
        } finally {
          bypassingPaste = false;
        }
      }
    } catch {
      bypassingPaste = false;
    }

    // Path 2: Fallback ONLY when no listener handled or prevented the synthetic paste event.
    if (!acceptedByListener) {
      try {
        editable.focus();
        document.execCommand('insertText', false, normalized);
        acceptedByListener = true;
      } catch {}
    }

    return acceptedByListener;
  }

  async function readRichClipboard() {
    let html = '';
    let plain = '';

    let clipboardReadOk = false;
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      try {
        const items = await navigator.clipboard.read();
        clipboardReadOk = true;
        for (const item of items) {
          if (!html && item.types.includes('text/html')) {
            const blob = await item.getType('text/html');
            html = await blob.text();
          }
          if (!plain && item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            plain = await blob.text();
          }
        }
      } catch {}
    }

    if ((!clipboardReadOk || (!html && !plain)) && typeof ctx.fetchClipboardHtml === 'function') {
      try {
        const res = await ctx.fetchClipboardHtml();
        if (res?.html) html = res.html;
        if (!plain && res?.plain) plain = res.plain;
      } catch {}
    }

    if (!plain && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        plain = await navigator.clipboard.readText();
      } catch {}
    }

    return { html, plain };
  }

  function resolvePowertoolsPasteCollapse() {
    const fromCtx = typeof ctx.getPtPasteConfig === 'function' ? ctx.getPtPasteConfig() : null;
    if (fromCtx && typeof fromCtx === 'object') {
      const enabled = fromCtx.pasteCollapse === true;
      const raw = Number(fromCtx.pasteCollapseThreshold);
      const threshold = Number.isFinite(raw) ? Math.min(100000, Math.max(200, Math.round(raw))) : 2000;
      return { enabled, threshold };
    }
    const init = globalThis.__agyInitialSettings;
    if (init && typeof init === 'object' && init.enabled !== false && init.pasteCollapse === true) {
      const raw = Number(init.pasteCollapseThreshold);
      const threshold = Number.isFinite(raw) ? Math.min(100000, Math.max(200, Math.round(raw))) : 2000;
      return { enabled: true, threshold };
    }
    return { enabled: false, threshold: 2000 };
  }

  function onPaste(event) {
    if (bypassingPaste || event.defaultPrevented) return;
    const s = ctx.getSettings();
    if (!s.enabled || !s.codexEditExperienceEnabled) return;

    const editable = findComposerEditable(event.target);
    if (!editable) return;

    const transfer = event.clipboardData;
    if (!transfer || hasClipboardFiles(transfer)) return;

    const html = transfer.getData('text/html');
    const plain = transfer.getData('text/plain');
    if (!plain) return;
    const ptCollapse = resolvePowertoolsPasteCollapse();
    if (ptCollapse.enabled && plain.length >= ptCollapse.threshold) return; // Yield to Powertools pasteCollapse (.txt attachment)
    if (/^\s*ssh\s+/i.test(plain)) return;
    if (!html) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    insertPlainTextIntoLexical(editable, plain);
  }

  async function pastePlainText(editable) {
    if (!editable) return false;
    let plain = '';
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        plain = await navigator.clipboard.readText();
      } catch {}
    }
    if (!plain) {
      ({ plain } = await readRichClipboard());
    }
    const s = ctx.getSettings();
    if (disposed || !editable.isConnected || !s.enabled || !s.codexEditExperienceEnabled) return false;
    if (!plain) return false;
    return insertPlainTextIntoLexical(editable, plain);
  }

  async function pasteRichMarkdown(editable) {
    if (!editable) return false;
    const { html, plain } = await readRichClipboard();
    const s = ctx.getSettings();
    if (disposed || !editable.isConnected || !s.enabled || !s.codexEditExperienceEnabled) return false;
    if (html && ctx.hasRichMarkdownStructure(html)) {
      const md = ctx.htmlToMarkdown(html);
      if (md) {
        insertPlainTextIntoLexical(editable, md);
        return true;
      }
    }
    if (plain) {
      return insertPlainTextIntoLexical(editable, plain);
    }
    return false;
  }

  async function onKeyDown(event) {
    const s = ctx.getSettings();
    if (!s.enabled || !s.codexEditExperienceEnabled) return;

    const isRichHotkey = (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey
      && (event.key === 'V' || event.key === 'v' || event.code === 'KeyV');
    if (!isRichHotkey) return;

    const editable = findComposerEditable(event.target) || findComposerEditable(document.activeElement);
    if (!editable) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    await pasteRichMarkdown(editable);
  }

  return {
    id: 'paste-mode',
    mount() {
      disposed = false;
      ctx.pasteHelpers = {
        findComposerEditable,
        insertPlainTextIntoLexical,
        pastePlainText,
        pasteRichMarkdown
      };
      abortController = new AbortController();
      const { signal } = abortController;
      document.addEventListener('paste', onPaste, { capture: true, signal });
      document.addEventListener('keydown', onKeyDown, { capture: true, signal });
    },
    onSettingsChange() {},
    dispose() {
      disposed = true;
      if (ctx.pasteHelpers) delete ctx.pasteHelpers;
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
    }
  };
}
