// Agy++ Shared Renderer DOM Primitives (zero side effects)
// Single source of truth for selectors, style injection, viewport clamping & Fiber BFS.

export const AGY_PANEL_ATTR = 'data-agy-ext-root';
export const AGY_PANEL_ID = 'agy-powertools-mods-agy-plus';
export const AGY_COMPOSER_DIRECT = '[data-testid="agent-input-box"], [aria-label="Message input"], [data-agy-original-aria-label="Message input"], [data-testid="agy-inline-edit-host"], .surface-composer-card';
export const AGY_COMPOSER_EXCLUDED = '.xterm, .monaco-editor, .monaco-diff-editor, [data-agy-management-page], [data-agy-powertools-root], [data-testid="comment-box"], input, textarea';

export function ensureStyleTag(id, cssText) {
  let el = document.getElementById(id);
  if (!cssText) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('style');
    el.id = id;
    (document.head || document.documentElement).appendChild(el);
  }
  if (el.textContent !== cssText) el.textContent = cssText;
}

export function positionFixedOverlay(el, anchorOrPoint, { pad = 8, alignRight = false, gap = 6 } = {}) {
  if (!el || !anchorOrPoint) return null;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const rect = el.getBoundingClientRect();
  let left = pad;
  let top = pad;

  if (typeof anchorOrPoint.x === 'number' && typeof anchorOrPoint.y === 'number') {
    left = Math.min(Math.max(pad, Math.round(anchorOrPoint.x)), Math.max(pad, vw - Math.ceil(rect.width) - pad));
    top = Math.min(Math.max(pad, Math.round(anchorOrPoint.y)), Math.max(pad, vh - Math.ceil(rect.height) - pad));
  } else if (typeof anchorOrPoint.left === 'number' && typeof anchorOrPoint.bottom === 'number') {
    const desiredLeft = alignRight ? anchorOrPoint.right - rect.width : anchorOrPoint.left;
    left = Math.min(Math.max(pad, Math.round(desiredLeft)), Math.max(pad, vw - Math.ceil(rect.width) - pad));
    const spaceBelow = vh - anchorOrPoint.bottom - pad;
    top = spaceBelow >= Math.min(rect.height, 220)
      ? Math.round(anchorOrPoint.bottom + gap)
      : Math.max(pad, Math.round(anchorOrPoint.top - rect.height - gap));
  }

  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  return { left, top };
}

export function walkReactFiber(rootEl, visitor, maxNodes = 3500) {
  if (!rootEl || typeof visitor !== 'function') return;
  const fk = Object.keys(rootEl).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
  if (!fk) return;
  const start = rootEl[fk]?.current || rootEl[fk];
  if (!start) return;

  const queue = [start];
  const seen = new Set();
  let head = 0;
  while (head < queue.length && head < maxNodes) {
    const cur = queue[head++];
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    if (visitor(cur) === true) return;
    if (cur.child) queue.push(cur.child);
    if (cur.sibling) queue.push(cur.sibling);
  }
}
