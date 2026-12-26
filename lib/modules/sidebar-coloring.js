// Agy++ Module: Better UI Sidebar Project & Conversation Coloring
// Faithfully mirrors Codex Better UI (1.5.7-codexpp.18):
// - Reads real projectId UUID from React Fiber on [data-testid="project-header"] so project headers
//   and ConversationService conversation rows ALWAYS share the exact same key & color
// - Only colors real folder projects (data-project-icon="folder"); skips "This Computer" host headers
// - Renders unified, enclosing Better UI project cards across Antigravity's virtualized list rows
//   (project title & folder icon in accent tint; child conversations wrapped smoothly inside the card)
// - In flat conversation view (outside a project card), conversations inherit their parent project's color

export function createSidebarColoringModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-coloring-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';

  // Exact Better UI "codex" preset 7-color light/dark palette
  const PALETTE = [
    { id: 'blue',   label: '蓝色', light: '#0069cc', dark: '#85bfff' },
    { id: 'green',  label: '绿色', light: '#087c3c', dark: '#83cda0' },
    { id: 'yellow', label: '黄色', light: '#806200', dark: '#d9c681' },
    { id: 'red',    label: '红色', light: '#bf3633', dark: '#e99c99' },
    { id: 'pink',   label: '粉色', light: '#b33170', dark: '#e6a2c3' },
    { id: 'purple', label: '紫色', light: '#7540c5', dark: '#bda4e8' },
    { id: 'gray',   label: '灰色', light: '#666666', dark: '#aaaaaa' }
  ];
  const PALETTE_IDS = PALETTE.map(c => c.id);
  const PALETTE_BY_ID = Object.fromEntries(PALETTE.map(c => [c.id, c]));

  let unsubMutations = null;
  let abortController = null;
  let rafId = 0;
  const pendingTimers = new Set();
  let lastProjectTrigger = null; // { key, at }
  let pendingMenuAnchor = null;  // { x, y, at }
  let triggeringOptionsBtn = false;
  let pendingAutoPersist = 0;
  let cachedSidebarEl = null;
  let disposed = false;

  function trackTimer(fn, ms) {
    const tid = setTimeout(() => {
      pendingTimers.delete(tid);
      if (!disposed) fn();
    }, ms);
    pendingTimers.add(tid);
    return tid;
  }

  function clearPendingTimers() {
    for (const tid of pendingTimers) clearTimeout(tid);
    pendingTimers.clear();
  }

  function getSidebarEl() {
    if (!cachedSidebarEl || !cachedSidebarEl.isConnected) {
      cachedSidebarEl = document.querySelector('[data-testid="conversation-list-sidebar"]');
    }
    return cachedSidebarEl;
  }

  function getBetterUi() {
    const s = ctx.getSettings();
    return s.enabled ? (s.betterUi || {}) : null;
  }

  function isColoringActive() {
    const bui = getBetterUi();
    return Boolean(bui && bui.projectColoringEnabled);
  }

  function colorCssValue(token) {
    if (!token || token === 'none') return '';
    if (PALETTE_BY_ID[token]) return `var(--agy-bui-project-${token}-tint)`;
    if (/^#[0-9a-f]{6}$/i.test(token)) return token;
    return '';
  }

  function bgCssValue(token) {
    if (!token || token === 'none') return '';
    if (PALETTE_BY_ID[token]) return `var(--agy-bui-project-${token}-bg)`;
    if (/^#[0-9a-f]{6}$/i.test(token)) return `color-mix(in srgb, ${token} 5%, var(--sidebar, transparent))`;
    return '';
  }

  function ensureStyle() {
    const bui = getBetterUi();
    if (!bui || !bui.projectColoringEnabled) {
      ctx.ensureStyleTag(STYLE_ID, '');
      return;
    }

    const pRadius = Number(bui.projectRadiusPx ?? 8);
    const pBorder = Number(bui.projectBorderPx ?? 1);
    const pHover = Number(bui.projectHoverAlpha ?? 8);
    const cBar = Number(bui.convBarPx ?? 0);
    const cBg = Number(bui.convBgAlpha ?? 8);
    const cHover = Number(bui.convHoverAlpha ?? 12);
    const cSel = Number(bui.convSelectedAlpha ?? 16);
    const borderCol = 'color-mix(in srgb, var(--ptmod-tint) 22%, var(--sidebar, #e4e4e7))';

    const vars = PALETTE.map(c => {
      const tint = `light-dark(${c.light}, ${c.dark})`;
      const bg = `color-mix(in srgb, ${tint} 5.5%, var(--sidebar, transparent))`;
      return `--agy-bui-project-${c.id}-tint: ${tint}; --agy-bui-project-${c.id}-bg: ${bg};`;
    }).join('\n  ');

    const cCardHover = Math.max(6, Math.round(cHover * 0.75));
    const cardRowBg = 'var(--ptmod-project-bg)';
    const cardHoverBg = `color-mix(in srgb, var(--ptmod-tint) ${cCardHover}%, var(--ptmod-project-bg))`;
    const cardSelBg = `color-mix(in srgb, var(--ptmod-tint) ${cSel}%, var(--ptmod-project-bg))`;
    const flatRowBg = `color-mix(in srgb, var(--ptmod-tint) ${cBg}%, var(--sidebar, transparent))`;
    const flatHoverBg = `color-mix(in srgb, var(--ptmod-tint) ${cHover}%, var(--sidebar, transparent))`;
    const flatSelBg = `color-mix(in srgb, var(--ptmod-tint) ${cSel}%, var(--sidebar, transparent))`;

    // Use a dedicated --ptmod-row-bg variable so Tailwind v4 @layer utilities `!important`
    // hover rules on --row-bg can NEVER override our colored row fade mask (CSS Cascade Level 5).
    const css = `
:root {
  ${vars}
}

/* === 1. Enclosing Better UI Project Card across virtualized sidebar rows === */
/* Remove 1px pb-[1px] white bg-sidebar seam between top header and first child row
   while preserving exact total row height (TanStack Virtual stays 100% stable) */
[data-ptmod-group-pos="top"] {
  padding-bottom: 0 !important;
}
[data-ptmod-group-pos="solo"] > [data-testid="project-header-container"],
[data-ptmod-group-pos="top"] > [data-testid="project-header-container"] {
  background-color: var(--ptmod-project-bg) !important;
  box-sizing: border-box !important;
}
[data-ptmod-group-pos="solo"] > [data-testid="project-header-container"] {
  border-radius: ${pRadius}px !important;
  ${pBorder > 0 ? `border: ${pBorder}px solid ${borderCol} !important;` : ''}
}
[data-ptmod-group-pos="top"] > [data-testid="project-header-container"] {
  border-radius: ${pRadius}px ${pRadius}px 0 0 !important;
  padding-bottom: 2px !important;
  margin-bottom: -1px !important;
  ${pBorder > 0 ? `border-top: ${pBorder}px solid ${borderCol} !important; border-left: ${pBorder}px solid ${borderCol} !important; border-right: ${pBorder}px solid ${borderCol} !important;` : ''}
}
/* Make inner header button transparent and tint project title & folder icon like Better UI */
[data-ptmod-group-pos] [data-testid="project-header"] {
  background: transparent !important;
  color: var(--ptmod-tint) !important;
  border-radius: ${Math.max(4, pRadius - 1)}px !important;
}
[data-ptmod-group-pos] [data-testid="project-header"]:hover {
  background-color: color-mix(in srgb, var(--ptmod-tint) ${pHover}%, transparent) !important;
}
[data-ptmod-group-pos] [data-testid="project-header"] svg,
[data-ptmod-group-pos] [data-testid="project-header"] span {
  color: var(--ptmod-tint) !important;
}

/* Child conversation wrappers inside an enclosing project card (zero separate capsule tint!) */
[data-ptmod-group-pos="mid"],
[data-ptmod-group-pos="bottom"] {
  background-color: var(--ptmod-project-bg) !important;
  box-sizing: border-box !important;
  padding-right: 4px !important;
}
[data-ptmod-group-pos="mid"] {
  border-radius: 0 !important;
  padding-bottom: 2px !important;
  margin-bottom: -1px !important;
  ${pBorder > 0 ? `border-left: ${pBorder}px solid ${borderCol} !important; border-right: ${pBorder}px solid ${borderCol} !important;` : ''}
}
[data-ptmod-group-pos="bottom"] {
  border-radius: 0 0 ${pRadius}px ${pRadius}px !important;
  padding-bottom: 3px !important;
  ${pBorder > 0 ? `border-left: ${pBorder}px solid ${borderCol} !important; border-right: ${pBorder}px solid ${borderCol} !important; border-bottom: ${pBorder}px solid ${borderCol} !important;` : ''}
}
:is(body[data-agy-theme], body) [data-ptmod-group-pos="mid"] .agy-sidebar-row[data-testid="conversation-row-sidebar"],
:is(body[data-agy-theme], body) [data-ptmod-group-pos="bottom"] .agy-sidebar-row[data-testid="conversation-row-sidebar"] {
  background: transparent !important;
  --ptmod-row-bg: ${cardRowBg} !important;
  box-shadow: none !important;
}
:is(body[data-agy-theme], body) [data-ptmod-group-pos="mid"] .agy-sidebar-row[data-testid="conversation-row-sidebar"]:hover,
:is(body[data-agy-theme], body) [data-ptmod-group-pos="bottom"] .agy-sidebar-row[data-testid="conversation-row-sidebar"]:hover {
  background-color: ${cardHoverBg} !important;
  --ptmod-row-bg: ${cardHoverBg} !important;
}
:is(body[data-agy-theme], body) [data-ptmod-group-pos="mid"] .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-selected="true"],
:is(body[data-agy-theme], body) [data-ptmod-group-pos="bottom"] .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-selected="true"],
:is(body[data-agy-theme], body) [data-ptmod-group-pos="mid"] .agy-sidebar-row[data-testid="conversation-row-sidebar"][aria-selected="true"],
:is(body[data-agy-theme], body) [data-ptmod-group-pos="bottom"] .agy-sidebar-row[data-testid="conversation-row-sidebar"][aria-selected="true"] {
  background-color: ${cardSelBg} !important;
  --ptmod-row-bg: ${cardSelBg} !important;
}

/* === 2. Flat conversation view (outside a project card): inherit parent project tint === */
:is(body[data-agy-theme], body) .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"] {
  position: relative !important;
  box-sizing: border-box !important;
  border-radius: max(8px, ${pRadius}px) !important;
  background-color: ${flatRowBg} !important;
  --ptmod-row-bg: ${flatRowBg} !important;
}
:is(body[data-agy-theme], body) .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"]:hover {
  background-color: ${flatHoverBg} !important;
  --ptmod-row-bg: ${flatHoverBg} !important;
}
:is(body[data-agy-theme], body) .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"][data-selected="true"],
:is(body[data-agy-theme], body) .agy-sidebar-row[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"][aria-selected="true"] {
  background-color: ${flatSelBg} !important;
  --ptmod-row-bg: ${flatSelBg} !important;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ptmod-tint) 24%, transparent) !important;
}

/* Override --row-bg directly on action/badge/overflow descendants (immune to Tailwind @layer utilities)
   and paint the ::before fade mask directly from --ptmod-row-bg with rounded right corners. */
:is([data-ptmod-group-pos="mid"], [data-ptmod-group-pos="bottom"]) .agy-sidebar-row[data-testid="conversation-row-sidebar"] :is(.agy-row-actions, .agy-row-shortcut-badge, .agy-status-overflow),
.agy-sidebar-row[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"] :is(.agy-row-actions, .agy-row-shortcut-badge, .agy-status-overflow) {
  --row-bg: var(--ptmod-row-bg) !important;
}
:is([data-ptmod-group-pos="mid"], [data-ptmod-group-pos="bottom"]) .agy-sidebar-row[data-testid="conversation-row-sidebar"] :is(.agy-row-actions, .agy-row-shortcut-badge)::before,
.agy-sidebar-row[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"] :is(.agy-row-actions, .agy-row-shortcut-badge)::before {
  background: linear-gradient(var(--ptmod-row-bg), var(--ptmod-row-bg)) !important;
  border-radius: 0 7px 7px 0 !important;
}
${cBar > 0 ? `
[data-testid="conversation-row-sidebar"][data-ptmod-conv-colored="1"]::before {
  content: "";
  position: absolute;
  left: 2px;
  top: 5px;
  bottom: 5px;
  width: ${cBar}px;
  border-radius: 9999px;
  background: var(--ptmod-tint);
  pointer-events: none;
  opacity: 0.9;
}
` : ''}

/* Project swatch bar inside sidebar project context/kebab menu */
.ptmod-agy-plus-color-bar {
  margin-top: 4px;
  padding: 6px 8px 4px;
  border-top: 1px solid var(--border, rgba(128,128,128,.18));
  display: flex;
  flex-direction: column;
  gap: 6px;
  user-select: none;
}
.ptmod-agy-plus-color-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  line-height: 1.2;
  color: var(--muted-foreground, rgba(128,128,128,.85));
}
.ptmod-agy-plus-color-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.ptmod-agy-plus-color-clear {
  border: 0;
  background: transparent;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  font-size: 11px;
  cursor: pointer;
  padding: 1px 4px;
  border-radius: 4px;
}
.ptmod-agy-plus-color-clear[data-active="true"] {
  color: var(--primary, #3a83f7);
  font-weight: 500;
}
.ptmod-agy-plus-color-clear:hover {
  color: var(--foreground, inherit);
  background: color-mix(in srgb, var(--foreground, #888) 8%, transparent);
}
.ptmod-agy-plus-color-swatches {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ptmod-agy-plus-swatch {
  width: 16px;
  height: 16px;
  border-radius: 9999px;
  border: 1.5px solid rgba(255,255,255,.35);
  padding: 0;
  cursor: pointer;
  box-shadow: 0 0 0 1px rgba(0,0,0,.14);
  transition: transform 110ms ease, box-shadow 110ms ease;
}
.ptmod-agy-plus-swatch:hover {
  transform: scale(1.15);
}
.ptmod-agy-plus-swatch[data-active="true"] {
  box-shadow: 0 0 0 2px var(--background, #fff), 0 0 0 3.5px var(--foreground, #111);
}
.ptmod-agy-plus-swatch-custom {
  width: 18px;
  height: 18px;
  border-radius: 9999px;
  border: 1px dashed var(--muted-foreground, #888);
  background: transparent;
  color: var(--muted-foreground, #888);
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  position: relative;
  overflow: hidden;
  padding: 0;
}
.ptmod-agy-plus-swatch-custom input[type="color"] {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
  width: 100%;
  height: 100%;
  border: 0;
  padding: 0;
}
`;
    ctx.ensureStyleTag(STYLE_ID, css);
  }

  function isRealFolderProjectHeader(headerEl) {
    if (!headerEl) return false;
    // Skip "This Computer" / remote host headers (only folder projects are colored!)
    const icon = (headerEl.getAttribute('data-project-icon') || '').toLowerCase();
    if (icon && icon !== 'folder') return false;
    const label = (headerEl.getAttribute('data-project-label') || headerEl.textContent || '').trim().toLowerCase();
    if (!label || label === 'this computer' || label === '本机' || label === 'outside of project' || label === '未关联项目') {
      return false;
    }
    return true;
  }

  function readProjectIdFromFiber(headerEl) {
    try {
      const fk = Object.keys(headerEl).find(k => k.startsWith('__reactFiber'));
      let f = fk ? headerEl[fk] : null;
      for (let d = 0; d < 25 && f; d++, f = f.return) {
        const pr = f.memoizedProps;
        if (typeof pr?.projectId === 'string' && pr.projectId.trim()) return pr.projectId.trim();
        if (typeof pr?.project?.id === 'string' && pr.project.id.trim()) return pr.project.id.trim();
      }
    } catch {}
    return '';
  }

  function extractProjectKey(headerEl) {
    if (!isRealFolderProjectHeader(headerEl)) return '';
    const domPid = headerEl.getAttribute('data-project-id') || headerEl.closest?.('[data-project-id]')?.getAttribute('data-project-id');
    if (domPid && domPid.trim() && domPid.trim() !== 'outside-of-project') return domPid.trim();
    const fiberPid = readProjectIdFromFiber(headerEl);
    if (fiberPid && fiberPid !== 'outside-of-project') return fiberPid;
    const label = (headerEl.getAttribute('data-project-label') || headerEl.textContent || '').trim();
    return label ? `name:${label}` : '';
  }

  // Better UI least-used balanced assignment (mirrors createAutomaticProjectColors)
  function ensureBalancedAutoProjects(keys, manualMap, existingAutoMap) {
    const keySet = new Set(keys);
    const nextAuto = {};
    // Only prune stale "name:..." legacy entries when they are no longer active keys
    for (const [k, v] of Object.entries(existingAutoMap || {})) {
      if (k.startsWith('name:') && !keySet.has(k)) continue;
      if (PALETTE_BY_ID[v]) nextAuto[k] = v;
    }
    const counts = new Map(PALETTE_IDS.map(id => [id, 0]));
    let changed = Object.keys(nextAuto).length !== Object.keys(existingAutoMap || {}).length;

    const allKnownKeys = new Set([...Object.keys(nextAuto), ...keys]);
    for (const k of allKnownKeys) {
      const m = manualMap?.[k];
      if (m === 'none') continue;
      const effective = (m && PALETTE_BY_ID[m]) ? m : (nextAuto[k] && PALETTE_BY_ID[nextAuto[k]] ? nextAuto[k] : '');
      if (effective && counts.has(effective)) {
        counts.set(effective, counts.get(effective) + 1);
      }
    }

    for (const k of keys) {
      if (!k) continue;
      if (manualMap?.[k]) continue;
      if (nextAuto[k] && PALETTE_BY_ID[nextAuto[k]]) continue;
      const leastUsed = PALETTE_IDS.reduce((best, id) => (counts.get(id) < counts.get(best) ? id : best), PALETTE_IDS[0]);
      nextAuto[k] = leastUsed;
      counts.set(leastUsed, counts.get(leastUsed) + 1);
      changed = true;
    }

    return { map: nextAuto, changed };
  }

  function schedulePersistAutoProjects(autoProjectColors) {
    if (pendingAutoPersist) clearTimeout(pendingAutoPersist);
    pendingAutoPersist = setTimeout(() => {
      pendingAutoPersist = 0;
      ctx.updateSettings({ betterUi: { autoProjectColors } });
    }, 250);
  }

  function clearGroupAttrs(el) {
    if (!el) return;
    el.removeAttribute('data-ptmod-group-pos');
    el.style.removeProperty('--ptmod-tint');
    el.style.removeProperty('--ptmod-project-bg');
  }

  function clearConvAttrs(el) {
    if (!el) return;
    el.removeAttribute('data-ptmod-conv-colored');
    el.style.removeProperty('--ptmod-tint');
  }

  function applyColoring() {
    const bui = getBetterUi();
    if (!bui || !bui.projectColoringEnabled) {
      cleanupDom();
      return;
    }

    const projManual = bui.projectColors || {};
    const convMap = ctx.getConversationMap?.() || {};

    // 1. Collect all real project UUIDs in visual sidebar order (headers first, then convMap)
    const sidebarEl = getSidebarEl();
    const headers = Array.from((sidebarEl || document).querySelectorAll('[data-testid="project-header"]'));
    const liveProjKeys = [];
    const seenProj = new Set();
    const addProjKey = k => {
      if (k && k !== 'outside-of-project' && !seenProj.has(k)) {
        seenProj.add(k);
        liveProjKeys.push(k);
      }
    };
    for (const h of headers) addProjKey(extractProjectKey(h));
    for (const info of Object.values(convMap)) addProjKey(info?.projectId);

    let autoProjMap = bui.autoProjectColors || {};
    if (bui.projectColoringEnabled && bui.autoProjectColoring !== false && liveProjKeys.length > 0) {
      const res = ensureBalancedAutoProjects(liveProjKeys, projManual, autoProjMap);
      autoProjMap = res.map;
      if (res.changed) schedulePersistAutoProjects(autoProjMap);
    }

    const resolveProjToken = key => {
      if (!key || key === 'outside-of-project' || !bui.projectColoringEnabled) return '';
      const manual = projManual[key];
      if (manual === 'none') return '';
      if (manual) return manual;
      return bui.autoProjectColoring !== false ? (autoProjMap[key] || '') : '';
    };

    const desiredGroups = new Map(); // el -> { pos, tint, bg }
    const desiredConvs = new Map();  // el -> tint

    if (bui.projectColoringEnabled) {
      // 2. Scan virtualized list rows in visual Y order to form enclosing Better UI project cards
      //    (Compute desired state FIRST without touching DOM so getBoundingClientRect never flushes unstyled frames!)
      const enclosedConvRows = new Set();
      const listWrap = sidebarEl ? Array.from(sidebarEl.children).find(c => c.tagName === 'DIV') : null;
      if (listWrap) {
        const items = Array.from(listWrap.children)
          // Exclude position:sticky section headers (e.g. "项目") so their pinned visual top never slices a scrolled project card in half!
          .filter(el => el.style.position !== 'sticky')
          .map(el => ({
            el,
            top: el.getBoundingClientRect().top,
            hdr: el.querySelector('[data-testid="project-header"]'),
            conv: el.querySelector('[data-testid="conversation-row-sidebar"][data-cascade-id]')
          })).sort((a, b) => a.top - b.top);

        let curGroup = null;
        const finishGroup = () => {
          if (!curGroup) return;
          const { headerEl, tint, bg, childEls } = curGroup;
          if (!headerEl) {
            // Project header scrolled above viewport (unmounted by TanStack Virtual):
            // keep visible child rows seamlessly stitched as the lower half of the enclosing card!
            childEls.forEach((childEl, idx) => {
              const pos = idx === childEls.length - 1 ? 'bottom' : 'mid';
              desiredGroups.set(childEl, { pos, tint, bg });
            });
          } else if (childEls.length === 0) {
            desiredGroups.set(headerEl, { pos: 'solo', tint, bg });
          } else {
            desiredGroups.set(headerEl, { pos: 'top', tint, bg });
            childEls.forEach((childEl, idx) => {
              const pos = idx === childEls.length - 1 ? 'bottom' : 'mid';
              desiredGroups.set(childEl, { pos, tint, bg });
            });
          }
          curGroup = null;
        };

        for (const item of items) {
          if (item.hdr) {
            finishGroup();
            const key = extractProjectKey(item.hdr);
            const token = resolveProjToken(key);
            const tint = colorCssValue(token);
            if (key && tint) {
              curGroup = { key, headerEl: item.el, tint, bg: bgCssValue(token), childEls: [] };
            }
            continue;
          }
          if (item.conv) {
            const cid = (item.conv.getAttribute('data-cascade-id') || '').trim();
            const pid = cid ? (convMap[cid]?.projectId || '') : '';
            const isIndented = /\bpl-5\b/.test(String(item.el.className || ''));
            if (curGroup && (pid === curGroup.key || (!pid && isIndented))) {
              curGroup.childEls.push(item.el);
              enclosedConvRows.add(item.conv);
              continue;
            }
            // Virtualized top edge: project header was unmounted above viewport, but indented child rows remain visible
            if (!curGroup && isIndented && pid && pid !== 'outside-of-project') {
              const token = resolveProjToken(pid);
              const tint = colorCssValue(token);
              if (tint) {
                curGroup = { key: pid, headerEl: null, tint, bg: bgCssValue(token), childEls: [item.el] };
                enclosedConvRows.add(item.conv);
                continue;
              }
            }
          }
          // Keep indented "Show more / 显示更多" footer rows inside the active enclosing project card
          if (curGroup && !item.hdr && !item.conv && /\bpl-5\b/.test(String(item.el.className || ''))) {
            curGroup.childEls.push(item.el);
            continue;
          }
          finishGroup();
        }
        finishGroup();
      }

      // 3. Flat conversation rows (outside any enclosing project card): inherit parent project tint
      if (bui.conversationColoringEnabled) {
        const rows = (sidebarEl || document).querySelectorAll('[data-testid="conversation-row-sidebar"][data-cascade-id]');
        for (const row of rows) {
          if (enclosedConvRows.has(row)) continue;
          const cid = (row.getAttribute('data-cascade-id') || '').trim();
          const pid = cid ? (convMap[cid]?.projectId || '') : '';
          const token = resolveProjToken(pid);
          const tint = colorCssValue(token);
          if (tint) desiredConvs.set(row, tint);
        }
      }
    }

    // 4. Diff-only DOM reconciliation scoped to sidebar (zero wipe-and-reapply -> zero flicker!)
    const scopeEl = sidebarEl || document;
    scopeEl.querySelectorAll('[data-ptmod-group-pos]').forEach(el => {
      if (!desiredGroups.has(el)) clearGroupAttrs(el);
    });
    for (const [el, next] of desiredGroups) {
      if (el.getAttribute('data-ptmod-group-pos') !== next.pos) {
        el.setAttribute('data-ptmod-group-pos', next.pos);
      }
      if (el.style.getPropertyValue('--ptmod-tint') !== next.tint) {
        el.style.setProperty('--ptmod-tint', next.tint);
      }
      if (el.style.getPropertyValue('--ptmod-project-bg') !== next.bg) {
        el.style.setProperty('--ptmod-project-bg', next.bg);
      }
    }

    scopeEl.querySelectorAll('[data-ptmod-conv-colored]').forEach(el => {
      if (!desiredConvs.has(el)) clearConvAttrs(el);
    });
    for (const [el, tint] of desiredConvs) {
      if (el.getAttribute('data-ptmod-conv-colored') !== '1') {
        el.setAttribute('data-ptmod-conv-colored', '1');
      }
      if (el.style.getPropertyValue('--ptmod-tint') !== tint) {
        el.style.setProperty('--ptmod-tint', tint);
      }
    }
  }

  function setProjectColor(key, val) {
    const bui = ctx.getSettings().betterUi || {};
    const nextMap = { ...(bui.projectColors || {}) };
    if (val) nextMap[key] = val.toLowerCase();
    else delete nextMap[key];
    ctx.updateSettings({ betterUi: { projectColors: nextMap } });
  }

  function injectProjectColorBarIntoMenu(menuEl) {
    if (!lastProjectTrigger || Date.now() - lastProjectTrigger.at > 1200) return;
    const bui = getBetterUi();
    if (!bui || !bui.projectColoringEnabled) return;
    if (menuEl.querySelector(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="color-bar"]`)) return;

    const { key } = lastProjectTrigger;
    const currentMap = bui.projectColors || {};
    let rawOverride = (currentMap[key] || '').toLowerCase();
    const autoOn = bui.autoProjectColoring !== false;

    const bar = document.createElement('div');
    bar.className = 'ptmod-agy-plus-color-bar';
    bar.setAttribute(PANEL_ATTR, PANEL_ID);
    bar.setAttribute('data-ptmod-panel', 'color-bar');
    bar.setAttribute('translate', 'no');
    bar.addEventListener('pointerdown', e => e.stopPropagation());
    bar.addEventListener('click', e => e.stopPropagation());

    const head = document.createElement('div');
    head.className = 'ptmod-agy-plus-color-head';
    const title = document.createElement('span');
    const actions = document.createElement('span');
    actions.className = 'ptmod-agy-plus-color-actions';

    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'ptmod-agy-plus-color-clear';
    autoBtn.textContent = autoOn ? '自动' : '清除';

    const noneBtn = document.createElement('button');
    noneBtn.type = 'button';
    noneBtn.className = 'ptmod-agy-plus-color-clear';
    noneBtn.textContent = '无色';

    const swatches = document.createElement('div');
    swatches.className = 'ptmod-agy-plus-color-swatches';

    const syncBarState = nextVal => {
      rawOverride = (nextVal || '').toLowerCase();
      const suffix = rawOverride === 'none'
        ? '（无色）'
        : rawOverride
          ? '（手动）'
          : (autoOn ? '（自动）' : '');
      title.textContent = `项目着色${suffix}`;
      autoBtn.setAttribute('data-active', !rawOverride && autoOn ? 'true' : 'false');
      noneBtn.setAttribute('data-active', rawOverride === 'none' ? 'true' : 'false');
      swatches.querySelectorAll('.ptmod-agy-plus-swatch').forEach(sw => {
        if (sw.dataset.token === rawOverride) sw.setAttribute('data-active', 'true');
        else sw.removeAttribute('data-active');
      });
    };

    autoBtn.addEventListener('click', () => {
      setProjectColor(key, '');
      syncBarState('');
    });
    noneBtn.addEventListener('click', () => {
      setProjectColor(key, 'none');
      syncBarState('none');
    });

    actions.appendChild(autoBtn);
    if (autoOn) actions.appendChild(noneBtn);
    head.appendChild(title);
    head.appendChild(actions);

    for (const preset of PALETTE) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ptmod-agy-plus-swatch';
      btn.dataset.token = preset.id;
      btn.style.background = `var(--agy-bui-project-${preset.id}-tint, ${preset.light})`;
      btn.title = preset.label;
      btn.addEventListener('click', () => {
        setProjectColor(key, preset.id);
        syncBarState(preset.id);
      });
      swatches.appendChild(btn);
    }

    const customWrap = document.createElement('label');
    customWrap.className = 'ptmod-agy-plus-swatch-custom';
    customWrap.title = '自定义颜色';
    customWrap.textContent = '+';
    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.value = /^#[0-9a-f]{6}$/i.test(rawOverride) ? rawOverride : '#0069cc';
    colorInput.addEventListener('input', () => {
      setProjectColor(key, colorInput.value);
      syncBarState(colorInput.value);
    });
    customWrap.appendChild(colorInput);
    swatches.appendChild(customWrap);

    syncBarState(rawOverride);
    bar.appendChild(head);
    bar.appendChild(swatches);
    menuEl.appendChild(bar);
  }

  function positionMenuAtPoint(menuEl, point) {
    if (!menuEl || !point || !menuEl.isConnected) return;
    const positioner = menuEl.parentElement;
    if (!positioner) return;
    const rect = menuEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const pad = 8;
    const x = Math.min(Math.max(pad, Math.round(point.x)), Math.max(pad, window.innerWidth - Math.ceil(rect.width) - pad));
    const y = Math.min(Math.max(pad, Math.round(point.y)), Math.max(pad, window.innerHeight - Math.ceil(rect.height) - pad));
    positioner.style.transform = `translate(${x}px, ${y}px)`;
  }

  function scanOpenMenus() {
    if (disposed) return;
    const now = Date.now();
    const hasFreshTrigger = lastProjectTrigger && now - lastProjectTrigger.at <= 1200;
    const hasFreshAnchor = pendingMenuAnchor && now - pendingMenuAnchor.at <= 900;
    if (!hasFreshTrigger && !hasFreshAnchor) return;

    const menus = document.querySelectorAll('[data-testid="context-menu-popup"], [role="menu"]');
    for (const m of menus) {
      if (m.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
      const rect = m.getBoundingClientRect();
      if (rect.width > 60 && rect.height > 30) {
        if (hasFreshTrigger) injectProjectColorBarIntoMenu(m);
        if (hasFreshAnchor) {
          const anchor = pendingMenuAnchor;
          positionMenuAtPoint(m, anchor);
          requestAnimationFrame(() => {
            if (!disposed && pendingMenuAnchor === anchor && m.isConnected) positionMenuAtPoint(m, anchor);
          });
          trackTimer(() => {
            if (pendingMenuAnchor === anchor && m.isConnected) {
              positionMenuAtPoint(m, anchor);
              pendingMenuAnchor = null;
            }
          }, 45);
        }
        break;
      }
    }
  }

  function recordProjectMenuTrigger(el) {
    if (!el) {
      lastProjectTrigger = null;
      return '';
    }
    const container = el.closest?.('[data-testid="project-header-container"]') || el.closest?.('[data-testid="project-header"]');
    const projHeader = container?.matches?.('[data-testid="project-header"]')
      ? container
      : container?.querySelector?.('[data-testid="project-header"]');
    if (!projHeader) {
      lastProjectTrigger = null;
      return '';
    }
    const pKey = extractProjectKey(projHeader);
    if (pKey && pKey !== 'outside-of-project') {
      lastProjectTrigger = { key: pKey, at: Date.now() };
      trackTimer(scanOpenMenus, 30);
      trackTimer(scanOpenMenus, 120);
      return pKey;
    }
    lastProjectTrigger = null;
    return '';
  }

  function onContextMenu(event) {
    const bui = getBetterUi();
    if (!bui || !bui.projectColoringEnabled) return;
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const container = el?.closest?.('[data-testid="project-header-container"]');
    if (!container) {
      lastProjectTrigger = null;
      pendingMenuAnchor = null;
      return;
    }

    // Shift+Alt+Right-Click escape hatch preserves native context menu if ever needed
    if (event.shiftKey && event.altKey) {
      recordProjectMenuTrigger(el);
      return;
    }

    // Unify project right-click menu with the rich three-dots (Project options) DOM menu
    // so both show identical icons AND the Better UI "项目着色" swatch bar.
    const optionsBtn = container.querySelector('button[aria-haspopup="menu"]');
    if (!optionsBtn) {
      recordProjectMenuTrigger(el);
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();

    const anchor = { x: event.clientX, y: event.clientY, at: Date.now() };
    pendingMenuAnchor = anchor;
    recordProjectMenuTrigger(container);

    const openMenu = Array.from(document.querySelectorAll('[role="menu"]'))
      .find(m => !m.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`) && m.getBoundingClientRect().width > 60);

    // If this exact project's menu is already open, simply move it to the new cursor position
    if (optionsBtn.getAttribute('aria-expanded') === 'true' && openMenu) {
      positionMenuAtPoint(openMenu, anchor);
      return;
    }

    const clickOptionsBtn = () => {
      triggeringOptionsBtn = true;
      try {
        optionsBtn.click();
      } finally {
        triggeringOptionsBtn = false;
      }
      trackTimer(scanOpenMenus, 30);
      trackTimer(scanOpenMenus, 110);
    };

    // If another menu is open, dismiss it first so the target project's menu opens reliably
    if (openMenu) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      trackTimer(() => {
        if (optionsBtn.isConnected) {
          pendingMenuAnchor = { x: anchor.x, y: anchor.y, at: Date.now() };
          recordProjectMenuTrigger(container);
          clickOptionsBtn();
        }
      }, 30);
      return;
    }

    clickOptionsBtn();
  }

  function onMenuButtonPointerDown(event) {
    const bui = getBetterUi();
    if (!bui || !bui.projectColoringEnabled) return;
    if (event.button !== 0) return;
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const trigger = el?.closest?.('[data-testid*="kebab"], [aria-haspopup="menu"]');
    if (!trigger) return;
    if (!triggeringOptionsBtn) pendingMenuAnchor = null; // Left-click on ⋮ keeps native anchor under button
    recordProjectMenuTrigger(trigger);
  }

  function isRelevantMutation(mutations) {
    const now = Date.now();
    const awaitingMenu = (lastProjectTrigger && now - lastProjectTrigger.at <= 1200)
      || (pendingMenuAnchor && now - pendingMenuAnchor.at <= 900);
    const sidebar = getSidebarEl();

    for (const m of mutations) {
      const t = m.target;
      if (sidebar && (t === sidebar || sidebar.contains(t))) return true;
      if (awaitingMenu && m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (n?.nodeType === 1 && (n.matches?.('[role="menu"], [data-testid="context-menu-popup"]') || n.querySelector?.('[role="menu"], [data-testid="context-menu-popup"]'))) {
            return true;
          }
        }
      }
      if (!sidebar && m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (n?.nodeType === 1 && (n.matches?.('[data-testid="conversation-list-sidebar"]') || n.querySelector?.('[data-testid="conversation-list-sidebar"]'))) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function runPass() {
    if (disposed) return;
    applyColoring();
    scanOpenMenus();
  }

  function scheduleRun(mutations) {
    if (disposed || !isColoringActive()) return;
    const hadSidebar = Boolean(cachedSidebarEl && cachedSidebarEl.isConnected);
    if (Array.isArray(mutations) && !isRelevantMutation(mutations)) return;
    // On cold mount, when the sidebar first attaches, color synchronously before first paint.
    if (!hadSidebar && Array.isArray(mutations)) {
      const sb = getSidebarEl();
      if (sb) {
        applyColoring();
        return;
      }
    }
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      runPass();
    });
  }

  function cleanupDom() {
    document.getElementById(STYLE_ID)?.remove();
    document.querySelectorAll('[data-ptmod-group-pos]').forEach(clearGroupAttrs);
    document.querySelectorAll('[data-ptmod-conv-colored]').forEach(clearConvAttrs);
    document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="color-bar"]`).forEach(el => el.remove());
  }

  return {
    id: 'sidebar-coloring',
    mount() {
      disposed = false;
      ensureStyle();
      runPass();
      abortController = new AbortController();
      document.addEventListener('contextmenu', onContextMenu, { capture: true, signal: abortController.signal });
      document.addEventListener('pointerdown', onMenuButtonPointerDown, { capture: true, signal: abortController.signal });
      document.addEventListener('click', onMenuButtonPointerDown, { capture: true, signal: abortController.signal });
      document.addEventListener('scroll', e => {
        if (e.target?.matches?.('[data-testid="conversation-list-sidebar"]')) scheduleRun();
      }, { capture: true, passive: true, signal: abortController.signal });
      unsubMutations = ctx.subscribeMutations(scheduleRun);
    },
    onSettingsChange() {
      if (!isColoringActive()) {
        clearPendingTimers();
        if (pendingAutoPersist) { clearTimeout(pendingAutoPersist); pendingAutoPersist = 0; }
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        lastProjectTrigger = null;
        pendingMenuAnchor = null;
        cleanupDom();
        return;
      }
      ensureStyle();
      applyColoring();
    },
    onConversationMapChange() {
      applyColoring();
    },
    dispose() {
      disposed = true;
      clearPendingTimers();
      if (pendingAutoPersist) { clearTimeout(pendingAutoPersist); pendingAutoPersist = 0; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (unsubMutations) { unsubMutations(); unsubMutations = null; }
      if (abortController) { abortController.abort(); abortController = null; }
      cachedSidebarEl = null;
      cleanupDom();
    }
  };
}
