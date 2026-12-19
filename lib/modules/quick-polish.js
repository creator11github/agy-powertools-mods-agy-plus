// Agy++ Module: UI Polish (Codex-style UX refinements)
// 1. Codex-style user message bubble collapse (expands short/medium messages, collapses > 12 lines with "显示更多 ⌄ / 收起 ⌃")
// 2. Localizes relative timestamps ("just now", "5m ago", etc.) outside user message bubble inside user-input-step
// 3. Widens composer "+" context menu and model selector panel for comfortable Codex-like breathing room
// 4. Highlights "完全访问" (Full Access / Turbo) option, description, icon, and active composer badge in danger red

export function createQuickPolishModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-quick-polish-style';
  const PANEL_ATTR = 'data-agy-ext-root';
  const PANEL_ID = 'agy-powertools-mods-agy-plus';
  const COLLAPSE_EM = 18; // ~12 lines at 1.5 line-height

  let unsubMutations = null;
  let rafId = 0;
  let dragRafId = 0;
  const dragTimers = new Set();
  let disposed = false;
  let fullScanPending = true;
  const pendingRoots = new Set();
  const bubbleMeasureCache = new WeakMap(); // body -> { textLen, width, overflows }

  // Fix Antigravity native bug in Ome.updateDrag:
  // When dragging a project to slot 0, items[0] animates downward via translateY(+slotH),
  // causing updateDrag to read items[0].getBoundingClientRect().top (+slotH) as topBound,
  // which clamps the floating drag overlay back down over slot 1 so it can't reach the top slot.
  let dragAbort = null;
  let dragOverlayObs = null;
  let dragSession = null; // { initialSlot0Top, initialScrollTop, stickyHeaderH, lastY, fixing }

  function isActive() {
    const s = ctx.getSettings();
    return Boolean(s.enabled && s.betterUi?.uiPolishEnabled !== false);
  }

  function ensureStyle() {
    ctx.ensureStyleTag(STYLE_ID, isActive() ? `
/* 1. Override cramped native max-h-[9em] on user message bubbles so <=12-line messages never clip silently */
[data-testid="user-input-step"] [data-testid="user-message-bubble"] [class*="max-h-[9em]"],
[data-testid="user-input-step"] [data-testid="user-message-bubble"] [data-ptmod-bubble-body="1"] {
  max-height: none !important;
  overflow: visible !important;
}
[data-testid="user-input-step"] [data-testid="user-message-bubble"] [data-ptmod-bubble-body="1"][data-ptmod-collapsed="true"] {
  max-height: ${COLLAPSE_EM}em !important;
  overflow: hidden !important;
  -webkit-mask-image: linear-gradient(to bottom, #000 84%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 84%, transparent 100%);
}
.ptmod-agy-plus-bubble-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  padding: 2px 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground, rgba(100,100,100,.85));
  font-size: 12.5px;
  line-height: 1.35;
  font-weight: 500;
  cursor: pointer;
  align-self: flex-start;
  user-select: none;
  transition: color 120ms ease, background-color 120ms ease;
}
.ptmod-agy-plus-bubble-toggle:hover {
  color: var(--foreground, inherit);
  background: color-mix(in srgb, var(--foreground, #888) 7%, transparent);
}

/* 2. Widen composer "+" menu and model selector overlay cleanly without overflow */
.agy-overlay:has([data-testid="model-selector-panel"]) {
  min-width: 356px !important;
  max-width: 388px !important;
}
[data-testid="model-selector-panel"] {
  min-width: 0 !important;
  width: 100% !important;
  padding: 2px !important;
}
[data-ptmod-wide-menu="1"] {
  min-width: 248px !important;
  padding: 6px !important;
}
[data-ptmod-wide-menu="1"] [role="menuitem"],
[data-ptmod-wide-menu="1"] button {
  padding-inline: 10px !important;
  gap: 10px !important;
}

/* 3. Enlarge composer & user-message image attachment thumbnails to Codex-like 88x88 cards */
[data-testid="chat-composer-attachments"] {
  gap: 8px !important;
  padding: 6px !important;
}
[data-testid="chat-composer-attachments"] span:has(> img.object-cover),
[data-testid="chat-composer-attachments"] img.object-cover,
.surface-composer-card img.h-8.w-8.object-cover,
[data-testid="agent-input-box"] img.h-8.w-8.object-cover,
.surface-composer-card div:has(> img.object-cover):not(.rounded-full),
[data-testid="agent-input-box"] div:has(> img.object-cover):not(.rounded-full) {
  width: 88px !important;
  height: 88px !important;
  border-radius: 10px !important;
}
[data-testid="user-input-step"] img.h-16.w-16.object-cover {
  width: 88px !important;
  height: 88px !important;
}

/* 4. Danger-red highlight for "完全访问" (Turbo / unrestricted command execution) */
[data-ptmod-danger-full-access="1"],
[data-ptmod-danger-full-access="1"] *,
[data-ptmod-danger-full-access="1"] svg {
  color: #ba2623 !important;
}
:root.dark [data-ptmod-danger-full-access="1"],
:root.dark [data-ptmod-danger-full-access="1"] *,
:root.dark [data-ptmod-danger-full-access="1"] svg,
body.dark [data-ptmod-danger-full-access="1"],
body.dark [data-ptmod-danger-full-access="1"] *,
body.dark [data-ptmod-danger-full-access="1"] svg {
  color: #f87171 !important;
}
[data-ptmod-danger-full-access="1"]:hover {
  background: color-mix(in srgb, #ba2623 9%, transparent) !important;
}
:root.dark [data-ptmod-danger-full-access="1"]:hover,
body.dark [data-ptmod-danger-full-access="1"]:hover {
  background: color-mix(in srgb, #f87171 12%, transparent) !important;
}

/* 5. Enlarge cramped queued follow-up message action buttons (send-now / edit / delete & expand toggle) */
[data-testid="queued-decorators"] {
  gap: 6px !important;
}
[data-testid="queued-decorators"] button[data-queued-action] {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  min-height: 28px !important;
  border-radius: 7px !important;
}
[data-testid="queued-decorators"] button[data-queued-action] :is(svg, .google-symbols) {
  width: 18px !important;
  height: 18px !important;
  font-size: 18px !important;
}
[data-testid="queued-messages-expand-button"] {
  width: 26px !important;
  height: 26px !important;
  min-width: 26px !important;
  min-height: 26px !important;
  border-radius: 6px !important;
}
[data-testid="queued-messages-expand-button"] :is(svg, .google-symbols) {
  width: 18px !important;
  height: 18px !important;
  font-size: 18px !important;
}
` : '');
  }

  function translateRelativeTime(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    if (/^(?:now|just now|<1m ago)$/i.test(trimmed)) return '刚刚';
    let m;
    if ((m = /^(\d+)\s*s\s+ago$/i.exec(trimmed))) return `${m[1]} 秒前`;
    if ((m = /^(\d+)\s*m\s+ago$/i.exec(trimmed))) return `${m[1]} 分钟前`;
    if ((m = /^(\d+)\s*h\s+ago$/i.exec(trimmed))) return `${m[1]} 小时前`;
    if ((m = /^(\d+)\s*d\s+ago$/i.exec(trimmed))) return `${m[1]} 天前`;
    if ((m = /^(\d+)\s*w\s+ago$/i.exec(trimmed))) return `${m[1]} 周前`;
    return null;
  }

  const STEP_ACTION_MAP = Object.freeze({
    'explored': '探索',
    'explored file': '探索文件',
    'explored files': '探索文件',
    'explored artifact': '探索产物',
    'explored artifacts': '探索产物',
    'ran command': '运行命令',
    'ran commands': '运行命令',
    'edited file': '编辑文件',
    'edited files': '编辑文件',
    'edited artifact': '编辑产物',
    'edited artifacts': '编辑产物',
    'read file': '读取文件',
    'read files': '读取文件',
    'searched': '搜索',
    'searched files': '搜索文件',
    'searched web': '搜索网页',
    'browsed': '浏览网页',
    'analyzed': '分析',
    'used tool': '使用工具',
    'used tools': '使用工具',
    'used mcp tool': '使用 MCP 工具',
    'used mcp tools': '使用 MCP 工具'
  });

  function translateUserStepMeta(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    if (/^Proceeded with$/i.test(trimmed)) return '已批准执行';
    if (/^Auto-proceeded with$/i.test(trimmed)) return '已自动执行';
    return translateRelativeTime(trimmed);
  }

  function translateDynamicStepText(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed.length > 280) return null;
    let m;
    // Dynamic quota banner messages (concatenated with variable timestamp / model / credit count)
    if (trimmed.includes('quota') || trimmed.includes('usage limit') || trimmed.includes('AI Credits')) {
      let out = trimmed;
      let changed = false;
      const rules = [
        [/Your plan's baseline quota will refresh on ([^.]+)\./g, (_, t) => `当前套餐的基础额度将于 ${t.trim()} 刷新。`],
        [/Your 5-hour usage limit has been reached\. It will refresh on ([^.]+)\./g, (_, t) => `当前 5 小时用量上限已达到，将于 ${t.trim()} 刷新。`],
        [/Your 5-hour usage limit has been reached\./g, () => '当前 5 小时用量上限已达到。'],
        [/To continue using this model now, enable AI Credit overages\./g, () => '如需立即继续使用此模型，请启用 AI 积分超额抵扣。'],
        [/Your quota for (.+?) has been reached\. Switch to another available model to continue\./g, (_, model) => `${model.trim()} 的额度已用完，请切换至其他可用模型继续使用。`],
        [/You need at least (\d+) AI Credits to send messages\. To continue using this model now, purchase more AI Credits\./g, (_, n) => `发送消息至少需要 ${n} 点 AI 积分。如需立即继续使用此模型，请购买更多 AI 积分。`],
        [/You need at least (\d+) AI Credits to send messages\. To continue using (.+?) now, purchase more AI Credits\./g, (_, n, model) => `发送消息至少需要 ${n} 点 AI 积分。如需立即继续使用 ${model.trim()}，请购买更多 AI 积分。`],
        [/You need more AI Credits to send messages\. To continue using this model now, purchase more AI Credits\./g, () => '需要更多 AI 积分才能发送消息。如需立即继续使用此模型，请购买更多 AI 积分。'],
        [/You need more AI Credits to send messages\. To continue using (.+?) now, purchase more AI Credits\./g, (_, model) => `需要更多 AI 积分才能发送消息。如需立即继续使用 ${model.trim()}，请购买更多 AI 积分。`]
      ];
      for (const [re, repl] of rules) {
        const next = out.replace(re, (...args) => {
          changed = true;
          return repl(...args);
        });
        out = next;
      }
      if (changed) return out.replace(/。\s+/g, '。').trim();
    }
    if (trimmed.length > 96) return null;
    if ((m = /^Select Environment\s*\(([^)]+)\)$/i.exec(trimmed))) {
      return `选择环境 (${m[1]})`;
    }
    if ((m = /^Select Worktree\s*\(([^)]+)\)$/i.exec(trimmed))) {
      return `选择工作树 (${m[1]})`;
    }
    if ((m = /^Preparing tool calls\s*\((\d+)\)$/i.exec(trimmed))) {
      return `正在准备工具调用 (${m[1]})`;
    }
    if (/^Preparing tool calls$/i.test(trimmed)) {
      return '正在准备工具调用';
    }
    if (/^User cancell?ed agent execution\.?$/i.test(trimmed)) {
      return '用户已取消智能体执行。';
    }
    if (/^Agent execution failed\.?$/i.test(trimmed)) {
      return '智能体执行失败。';
    }
    if ((m = /^Load older messages,\s*showing\s+(\d+)\s+of\s+(\d+)$/i.exec(trimmed))) {
      return `加载更早消息，当前显示 ${m[1]} / ${m[2]} 条`;
    }
    if ((m = /^Loading older messages(?:\.\.\.|…),\s*showing\s+(\d+)\s+of\s+(\d+)$/i.exec(trimmed))) {
      return `正在加载更早消息…，当前显示 ${m[1]} / ${m[2]} 条`;
    }
    if ((m = /^Couldn't load older messages,\s*retry,\s*showing\s+(\d+)\s+of\s+(\d+)$/i.exec(trimmed))) {
      return `无法加载更早消息，点击重试（当前显示 ${m[1]} / ${m[2]} 条）`;
    }
    if (trimmed.includes(',')) {
      const parts = trimmed.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      if (parts.length >= 2 && parts.length <= 5 && parts.every(p => Object.prototype.hasOwnProperty.call(STEP_ACTION_MAP, p))) {
        const mapped = parts.map(p => STEP_ACTION_MAP[p]);
        if (mapped.length === 2) return `${mapped[0]}并${mapped[1]}`;
        return `${mapped.slice(0, -1).join('、')}并${mapped[mapped.length - 1]}`;
      }
    }
    return null;
  }

  function processUserBubbles() {
    const steps = document.querySelectorAll('[data-testid="user-input-step"]');
    const toMeasure = [];
    const stepEntries = [];

    for (const step of steps) {
      // A. Localize relative timestamp & plan-proceed pills strictly OUTSIDE [data-testid="user-message-bubble"]
      const spans = step.querySelectorAll('span, time');
      for (const el of spans) {
        if (el.closest('[data-testid="user-message-bubble"]') || el.closest(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
        if (el.children.length > 0) continue;
        const txt = (el.textContent || '').trim();
        const translated = translateUserStepMeta(txt);
        if (translated && el.textContent !== translated) {
          if (!el.hasAttribute('data-ptmod-orig-time')) {
            el.setAttribute('data-ptmod-orig-time', txt);
          }
          el.textContent = translated;
        }
      }

      // B. Codex-style >12-line collapsible bubble with explicit "显示更多 ⌄ / 收起 ⌃"
      const bubble = step.querySelector('[data-testid="user-message-bubble"]');
      if (!bubble) continue;
      const body = bubble.querySelector('[class*="max-h-[9em]"], [data-ptmod-bubble-body="1"]')
        || bubble.firstElementChild;
      if (!body || body.hasAttribute(PANEL_ATTR)) continue;
      if (body.getAttribute('data-ptmod-bubble-body') !== '1') {
        body.setAttribute('data-ptmod-bubble-body', '1');
      }

      const textLen = (body.textContent || '').length;
      const width = body.clientWidth || 0;
      const cached = bubbleMeasureCache.get(body);
      const needsMeasure = !cached || cached.textLen !== textLen || Math.abs(width - cached.width) > 4;
      const entry = { bubble, body, textLen, width, overflows: cached?.overflows ?? false, wasCollapsed: false };
      stepEntries.push(entry);
      if (needsMeasure) toMeasure.push(entry);
    }

    // Batch write (uncollapse) -> batch read (scrollHeight) -> batch write (final state)
    if (toMeasure.length > 0) {
      for (const entry of toMeasure) {
        entry.wasCollapsed = entry.body.getAttribute('data-ptmod-collapsed') === 'true';
        if (entry.wasCollapsed) entry.body.setAttribute('data-ptmod-collapsed', 'false');
      }
      for (const entry of toMeasure) {
        const cs = getComputedStyle(entry.body);
        const fontSize = parseFloat(cs.fontSize) || 15;
        const maxPx = COLLAPSE_EM * fontSize;
        const naturalH = entry.body.scrollHeight;
        entry.overflows = naturalH > maxPx + 10;
        bubbleMeasureCache.set(entry.body, {
          textLen: entry.textLen,
          width: entry.width,
          overflows: entry.overflows
        });
      }
    }

    for (const entry of stepEntries) {
      const { bubble, body, overflows } = entry;
      const existingBtn = bubble.querySelector(`button.ptmod-agy-plus-bubble-toggle[${PANEL_ATTR}="${PANEL_ID}"]`);
      if (!overflows) {
        if (body.hasAttribute('data-ptmod-collapsed')) body.removeAttribute('data-ptmod-collapsed');
        existingBtn?.remove();
        continue;
      }

      const userExpanded = body.getAttribute('data-ptmod-user-expanded') === 'true';
      const shouldCollapse = !userExpanded;
      const nextCollapsed = shouldCollapse ? 'true' : 'false';
      if (body.getAttribute('data-ptmod-collapsed') !== nextCollapsed) {
        body.setAttribute('data-ptmod-collapsed', nextCollapsed);
      }

      let btn = existingBtn;
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ptmod-agy-plus-bubble-toggle';
        btn.setAttribute(PANEL_ATTR, PANEL_ID);
        btn.setAttribute('translate', 'no');
        btn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          const nowExpanded = body.getAttribute('data-ptmod-user-expanded') === 'true';
          const nextExpanded = !nowExpanded;
          body.setAttribute('data-ptmod-user-expanded', nextExpanded ? 'true' : 'false');
          body.setAttribute('data-ptmod-collapsed', nextExpanded ? 'false' : 'true');
          const lbl = nextExpanded ? '收起 ⌃' : '显示更多 ⌄';
          if (btn.textContent !== lbl) btn.textContent = lbl;
        });
        bubble.appendChild(btn);
      }
      const nextLabel = shouldCollapse ? '显示更多 ⌄' : '收起 ⌃';
      if (btn.textContent !== nextLabel) btn.textContent = nextLabel;
    }
  }

  const MODEL_EFFORT_SUFFIX_RE = /^((?:Gemini|Claude|GPT|Orchestrator)\b.+?)\s+(Extra High|Very High|XHigh|High|Medium|Low)$/;
  const MODEL_EFFORT_ZH = Object.freeze({
    'Low': '低',
    'Medium': '中',
    'High': '高',
    'Extra High': '极高',
    'Very High': '极高',
    'XHigh': '极高'
  });

  function localizeModelEffortLabels(container) {
    if (!container) return;
    const nodes = container.matches?.('span, div')
      ? [container, ...container.querySelectorAll('span, div')]
      : container.querySelectorAll('span, div');
    for (const el of nodes) {
      if (el.children.length > 0 || el.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
      const txt = (el.textContent || '').trim();
      if (!txt) continue;
      const m = MODEL_EFFORT_SUFFIX_RE.exec(txt);
      if (!m) continue;
      const zh = MODEL_EFFORT_ZH[m[2]];
      if (!zh) continue;
      const next = `${m[1]} ${zh}`;
      if (el.textContent !== next) {
        if (!el.hasAttribute('data-ptmod-orig-time')) {
          el.setAttribute('data-ptmod-orig-time', txt);
        }
        el.textContent = next;
      }
    }
  }

  function processMenusAndDangerFullAccess() {
    // 0. Localize trailing English thinking effort inside Orchestrator/model trigger labels
    //    (e.g. "Gemini Neon High" -> "Gemini Neon 高")
    document.querySelectorAll('[data-testid="model-selector-trigger-label"]').forEach(localizeModelEffortLabels);

    // 0b. Restore "新" -> "New" badge & localize Orchestrator effort suffix inside model-selector-panel
    const modelPanel = document.querySelector('[data-testid="model-selector-panel"]');
    if (modelPanel) {
      localizeModelEffortLabels(modelPanel);
      const badgeNodes = modelPanel.querySelectorAll('span, div');
      for (const el of badgeNodes) {
        if (el.children.length > 0) continue;
        if ((el.textContent || '').trim() === '新') {
          el.setAttribute('data-ptmod-orig-badge', '新');
          el.setAttribute('translate', 'no');
          el.textContent = 'New';
        }
      }
    }

    // A. Mark composer "+" Add Context menu for widening
    const popups = document.querySelectorAll('[role="menu"], [role="dialog"], [data-radix-popper-content-wrapper] > div, [data-side]');
    for (const pop of popups) {
      if (pop.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`) || pop.closest?.('[data-agy-management-page]')) continue;
      const txt = (pop.textContent || '').trim();
      if (!txt) continue;

      const isTooltip = pop.getAttribute('role') === 'tooltip' || Boolean(pop.closest?.('[role="tooltip"], .react-tooltip'));
      const interactiveCount = pop.querySelectorAll('[role="menuitem"], [role="option"], button').length;
      if (!isTooltip && interactiveCount >= 2 && (txt.includes('添加上下文') || txt.includes('Add context') || txt.includes('Add Context'))) {
        pop.setAttribute('data-ptmod-wide-menu', '1');
      } else if (pop.hasAttribute('data-ptmod-wide-menu') && (isTooltip || interactiveCount < 2)) {
        pop.removeAttribute('data-ptmod-wide-menu');
      }

      // B. Mark "完全访问" (Turbo) option row in permission popover
      if (txt.includes('无限制运行所有命令') || txt.includes('Run all commands without limits')) {
        const items = pop.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], button, div[class*="cursor-pointer"]');
        for (const item of items) {
          const itTxt = (item.textContent || '').trim();
          if ((itTxt.includes('完全访问') || /\bTurbo\b/.test(itTxt)) && (itTxt.includes('无限制运行所有命令') || itTxt.includes('Run all commands'))) {
            // Avoid marking the outer popup container itself
            if (item !== pop && !itTxt.includes('请求审查') && !itTxt.includes('Request Review')) {
              item.setAttribute('data-ptmod-danger-full-access', '1');
            }
          }
        }
      }
    }

    // C. Mark composer footer permission trigger button when active mode is "完全访问" / "Turbo"
    const composerCards = document.querySelectorAll('.surface-composer-card, [data-testid="agent-input-box"]');
    for (const card of composerCards) {
      const buttons = card.querySelectorAll('button');
      for (const btn of buttons) {
        if (btn.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
        const t = (btn.textContent || '').trim();
        if (t === '完全访问' || t === 'Turbo') {
          btn.setAttribute('data-ptmod-danger-full-access', '1');
        } else if (btn.hasAttribute('data-ptmod-danger-full-access')) {
          btn.removeAttribute('data-ptmod-danger-full-access');
        }
      }
    }
  }

  const SKIP_TREE_SELECTOR = `[${PANEL_ATTR}="${PANEL_ID}"],[data-testid="user-message-bubble"],[data-markdown-root],pre,code,[contenteditable="true"],.prose,.markdown-body`;
  const LEAF_TAGS = new Set(['SPAN', 'BUTTON', 'DIV', 'P']);
  const TARGET_SCAN_ROOTS_SELECTOR = 'main,[role="dialog"],[role="alert"],[role="status"],[role="tooltip"],[data-radix-popper-content-wrapper]';

  function scanDynamicElementLeaf(el) {
    if (!el || el.children.length > 0 || !LEAF_TAGS.has(el.tagName)) return;
    const txt = (el.textContent || '').trim();
    if (!txt || txt.length > 280) return;
    const translated = translateDynamicStepText(txt);
    if (translated && el.textContent !== translated) {
      if (!el.hasAttribute('data-ptmod-orig-time')) {
        el.setAttribute('data-ptmod-orig-time', txt);
      }
      el.textContent = translated;
    }
  }

  function processDynamicStepSummaries(roots = null) {
    // Localize compact "now" badge inside sidebar conversation rows
    const sidebarNowNodes = document.querySelectorAll('[data-testid="conversation-row-sidebar"] span, [data-testid="conversation-row-sidebar"] time');
    for (const el of sidebarNowNodes) {
      if (el.children.length > 0 || el.closest(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
      const txt = (el.textContent || '').trim();
      if ((txt === 'now' || txt === 'Now') && el.textContent !== '刚刚') {
        if (!el.hasAttribute('data-ptmod-orig-time')) {
          el.setAttribute('data-ptmod-orig-time', txt);
        }
        el.textContent = '刚刚';
      }
    }

    const scanList = roots && roots.length > 0
      ? roots
      : Array.from(document.querySelectorAll(TARGET_SCAN_ROOTS_SELECTOR));

    const filter = {
      acceptNode(node) {
        if (node.nodeType !== 1) return NodeFilter.FILTER_SKIP;
        if (node.matches?.(SKIP_TREE_SELECTOR)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    };

    for (const root of scanList) {
      if (!root || !root.isConnected || root.nodeType !== 1) continue;
      if (root.matches?.(SKIP_TREE_SELECTOR) || root.closest?.(SKIP_TREE_SELECTOR)) continue;
      scanDynamicElementLeaf(root);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, filter);
      let node;
      while ((node = walker.nextNode())) {
        scanDynamicElementLeaf(node);
      }
    }
  }

  function findActiveProjectDragOverlay() {
    const candidates = document.querySelectorAll('div[aria-hidden="true"]');
    for (const d of candidates) {
      if (d.style.position === 'fixed' && d.querySelector('[data-testid="project-header"]')) {
        return d;
      }
    }
    return null;
  }

  function readSortableFromOverlay(ov) {
    try {
      const fk = Object.keys(ov).find(k => k.startsWith('__reactFiber'));
      let f = fk ? ov[fk] : null;
      for (let i = 0; i < 16 && f; i++, f = f.return) {
        const pr = f.memoizedProps;
        if (pr?.pinnedWorkspaceSortable?.isDragging) return pr.pinnedWorkspaceSortable;
        if (pr?.sortable?.isDragging) return pr.sortable;
      }
    } catch {}
    return null;
  }

  function findKfeDragHooks(ov) {
    try {
      const fk = Object.keys(ov).find(k => k.startsWith('__reactFiber'));
      let f = fk ? ov[fk] : null;
      for (let d = 0; d < 24 && f; d++, f = f.return) {
        let h = f.memoizedState;
        for (let hi = 0; h && hi < 3000; hi++, h = h.next) {
          const ms = h.memoizedState;
          if (!ms || typeof ms !== 'object' || !ms.draggedProjectId || !Array.isArray(ms.slotOffsets)) continue;
          const dispatch = h.queue?.dispatch;
          if (typeof dispatch !== 'function') continue;
          // Locate sibling refHook (d.current === state), itemRefsHook (Map), and itemsHook (Array)
          let refHook = null;
          let itemRefsHook = null;
          let itemsHook = null;
          let cur = h.next;
          for (let k = 0; cur && k < 10; k++, cur = cur.next) {
            const cms = cur.memoizedState;
            if (!refHook && cms && typeof cms === 'object' && 'current' in cms && cms.current && cms.current.draggedProjectId === ms.draggedProjectId) {
              refHook = cur;
            } else if (!itemRefsHook && cms && typeof cms === 'object' && cms.current instanceof Map && cms.current.has(ms.draggedProjectId)) {
              itemRefsHook = cur;
              const nextCms = cur.next?.memoizedState;
              if (nextCms && Array.isArray(nextCms.current) && nextCms.current.includes(ms.draggedProjectId)) {
                itemsHook = cur.next;
              }
            }
          }
          if (refHook && itemRefsHook && itemsHook) {
            return { stateHook: h, dispatch, refHook, itemRefsHook, itemsHook };
          }
        }
      }
    } catch {}
    return null;
  }

  function parseBaseTranslateY(transformStr) {
    const m = /translateY\(\s*(-?\d+(?:\.\d+)?)px\s*\)/.exec(String(transformStr || ''));
    return m ? parseFloat(m[1]) : null;
  }

  function computeClosestDropIndex(state, itemCount) {
    const offsets = state.slotOffsets;
    const rel = state.currentY - state.listTop - state.clickOffset + (state.currentScrollTop - state.initialScrollTop);
    let best = 0;
    for (let i = 1; i < offsets.length; i++) {
      if (Math.abs(offsets[i] - rel) < Math.abs(offsets[best] - rel)) best = i;
    }
    return Math.min(Math.max(0, itemCount - 1), best);
  }

  function reconcileCollapsedProjectDragOffsets(ov) {
    if (!dragSession || !ov || !ov.isConnected) return;
    const hooks = findKfeDragHooks(ov);
    if (!hooks) return;
    const state = hooks.refHook.memoizedState.current || hooks.stateHook.memoizedState;
    if (!state || !state.draggedProjectId || !Array.isArray(state.slotOffsets)) return;

    const items = hooks.itemsHook.memoizedState.current;
    const itemRefs = hooks.itemRefsHook.memoizedState.current;
    if (!Array.isArray(items) || items.length < 2 || !(itemRefs instanceof Map)) return;

    // Measure pure TanStack Virtual base translateY (1st translateY in style.transform)
    // so drag animations (2nd translateY / translate3d) never pollute slotOffsets!
    const baseYs = [];
    for (const id of items) {
      const el = itemRefs.get(id);
      const y = el ? parseBaseTranslateY(el.style.transform) : null;
      if (y === null) return;
      baseYs.push(y);
    }
    const base0 = baseYs[0];
    const trueOffsets = baseYs.map(y => Math.round((y - base0) * 100) / 100);
    if (trueOffsets.length !== state.slotOffsets.length) return;

    // Check whether Ome's slotOffsets are still stuck at pre-collapse expanded heights
    // OR whether Ome's native rAF inflated clickOffset (causing floating card to drift far above cursor!)
    let maxDiff = 0;
    for (let i = 0; i < trueOffsets.length; i++) {
      const diff = Math.abs(trueOffsets[i] - (state.slotOffsets[i] ?? 0));
      if (diff > maxDiff) maxDiff = diff;
    }
    const targetClickOffset = Number.isFinite(dragSession.initialClickOffset)
      ? dragSession.initialClickOffset
      : state.clickOffset;
    const clickOffsetDrifted = Math.abs((state.clickOffset ?? 0) - targetClickOffset) > 1.5;

    if (maxDiff <= 2.5 && !clickOffsetDrifted) return;

    const nextState = {
      ...state,
      slotOffsets: maxDiff > 2.5 ? trueOffsets : state.slotOffsets,
      clickOffset: targetClickOffset
    };
    nextState.dropIndex = computeClosestDropIndex(nextState, items.length);

    // Sync BOTH the live ref (used by updateDrag / getReorder) and React state (used by getItemStyle)
    hooks.refHook.memoizedState.current = nextState;
    hooks.dispatch(nextState);
    return nextState;
  }

  function applyFixedOverlayTop(ov) {
    if (!dragSession || !ov || !ov.isConnected || dragSession.fixing) return;
    let patchedState = null;
    dragSession.fixing = true;
    try {
      patchedState = reconcileCollapsedProjectDragOffsets(ov);

      const sidebar = document.querySelector('[data-testid="conversation-list-sidebar"]');
      if (!sidebar) return;
      const currentY = Number.isFinite(dragSession.lastY)
        ? dragSession.lastY
        : (Number.isFinite(patchedState?.currentY) ? patchedState.currentY : readSortableFromOverlay(ov)?.currentY);
      const clickOffset = Number.isFinite(dragSession.initialClickOffset)
        ? dragSession.initialClickOffset
        : (Number.isFinite(patchedState?.clickOffset) ? patchedState.clickOffset : readSortableFromOverlay(ov)?.clickOffset);
      if (!Number.isFinite(currentY) || !Number.isFinite(clickOffset)) return;

      const sbRect = sidebar.getBoundingClientRect();
      const scrollDelta = sidebar.scrollTop - dragSession.initialScrollTop;
      const slot0Top = dragSession.initialSlot0Top - scrollDelta;
      const trueTopBound = Math.max(sbRect.top + dragSession.stickyHeaderH, slot0Top);
      const ovH = ov.getBoundingClientRect().height || 36;
      const bottomBound = Math.max(trueTopBound, sbRect.bottom - ovH);
      const desiredTop = Math.max(trueTopBound, Math.min(bottomBound, currentY - clickOffset));

      const currentStyleTop = parseFloat(ov.style.top);
      if (!Number.isFinite(currentStyleTop) || Math.abs(currentStyleTop - desiredTop) > 0.75) {
        ov.style.top = `${desiredTop.toFixed(2)}px`;
      }
    } finally {
      if (dragSession) dragSession.fixing = false;
    }
  }

  function stopDragSession() {
    if (dragRafId) { cancelAnimationFrame(dragRafId); dragRafId = 0; }
    for (const tid of dragTimers) clearTimeout(tid);
    dragTimers.clear();
    if (dragOverlayObs) {
      dragOverlayObs.disconnect();
      dragOverlayObs = null;
    }
    dragSession = null;
  }

  function scheduleDragTimer(fn, ms) {
    const tid = setTimeout(() => {
      dragTimers.delete(tid);
      if (!disposed && dragSession) fn();
    }, ms);
    dragTimers.add(tid);
  }

  function attachDragOverlayWatcher() {
    if (!dragSession) return;
    const ov = findActiveProjectDragOverlay();
    if (!ov) return;
    if (dragOverlayObs && dragSession.overlayEl === ov) {
      applyFixedOverlayTop(ov);
      return;
    }
    if (dragOverlayObs) dragOverlayObs.disconnect();
    dragSession.overlayEl = ov;
    dragOverlayObs = new MutationObserver(() => applyFixedOverlayTop(ov));
    dragOverlayObs.observe(ov, { attributes: true, attributeFilter: ['style'] });
    applyFixedOverlayTop(ov);
    if (dragRafId) cancelAnimationFrame(dragRafId);
    dragRafId = requestAnimationFrame(() => {
      dragRafId = 0;
      applyFixedOverlayTop(ov);
    });
    scheduleDragTimer(() => applyFixedOverlayTop(ov), 45);
    scheduleDragTimer(() => applyFixedOverlayTop(ov), 120);
  }

  function onProjectDragPointerDown(event) {
    if (event.button !== 0 || !isActive()) return;
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const hdr = el?.closest?.('[data-testid="project-header"]');
    if (!hdr) return;
    const sidebar = hdr.closest?.('[data-testid="conversation-list-sidebar"]');
    if (!sidebar) return;

    const containers = Array.from(sidebar.querySelectorAll('[data-testid="project-header-container"]'));
    const hdrContainer = hdr.closest?.('[data-testid="project-header-container"]') || hdr;
    if (!containers.length) return;

    let firstTop = Infinity;
    for (const c of containers) {
      const t = c.getBoundingClientRect().top;
      if (t < firstTop) firstTop = t;
    }
    const hdrTop = hdrContainer.getBoundingClientRect().top;
    const stickyHdr = sidebar.querySelector('[style*="sticky"]');
    const stickyH = stickyHdr ? Math.round(stickyHdr.getBoundingClientRect().height) : 0;

    stopDragSession();
    dragSession = {
      initialSlot0Top: firstTop,
      initialScrollTop: sidebar.scrollTop,
      stickyHeaderH: Math.max(0, Math.min(48, stickyH)),
      initialClickOffset: event.clientY - hdrTop,
      lastY: event.clientY,
      overlayEl: null,
      fixing: false
    };
  }

  function onProjectDragPointerMove(event) {
    if (!dragSession) return;
    dragSession.lastY = event.clientY;
    attachDragOverlayWatcher();
    requestAnimationFrame(() => attachDragOverlayWatcher());
  }

  function runPass(roots = null) {
    if (disposed || !isActive()) return;
    processUserBubbles();
    processDynamicStepSummaries(roots);
    processMenusAndDangerFullAccess();
    if (dragSession) attachDragOverlayWatcher();
  }

  function cleanupDom() {
    document.getElementById(STYLE_ID)?.remove();
    document.querySelectorAll(`button.ptmod-agy-plus-bubble-toggle[${PANEL_ATTR}="${PANEL_ID}"]`).forEach(el => el.remove());
    document.querySelectorAll('[data-ptmod-bubble-body]').forEach(el => {
      el.removeAttribute('data-ptmod-bubble-body');
      el.removeAttribute('data-ptmod-collapsed');
      el.removeAttribute('data-ptmod-user-expanded');
    });
    document.querySelectorAll('[data-ptmod-orig-time]').forEach(el => {
      el.textContent = el.getAttribute('data-ptmod-orig-time') || el.textContent;
      el.removeAttribute('data-ptmod-orig-time');
    });
    document.querySelectorAll('[data-ptmod-orig-badge]').forEach(el => {
      el.textContent = el.getAttribute('data-ptmod-orig-badge') || el.textContent;
      el.removeAttribute('data-ptmod-orig-badge');
      el.removeAttribute('translate');
    });
    document.querySelectorAll('[data-ptmod-wide-menu]').forEach(el => el.removeAttribute('data-ptmod-wide-menu'));
    document.querySelectorAll('[data-ptmod-danger-full-access]').forEach(el => el.removeAttribute('data-ptmod-danger-full-access'));
  }

  const COMPOSER_SYNC_SELECTOR = '.surface-composer-card,[data-testid="agent-input-box"],[data-testid="model-selector-trigger-label"],[data-testid="model-selector-panel"]';

  function scheduleRun(mutations) {
    if (disposed || !isActive()) return;
    let menuOnlySync = false;
    if (Array.isArray(mutations)) {
      let relevant = false;
      for (const m of mutations) {
        if (m.type === 'attributes') {
          const t = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
          if (t?.closest?.(COMPOSER_SYNC_SELECTOR)) {
            menuOnlySync = true;
            relevant = true;
          }
          continue;
        }
        if (m.type !== 'childList' || !m.addedNodes?.length) continue;
        const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
        if (targetEl?.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
        for (const n of m.addedNodes) {
          if (n.nodeType === 3) {
            if (targetEl?.closest?.(COMPOSER_SYNC_SELECTOR)) {
              menuOnlySync = true;
              relevant = true;
            }
            continue;
          }
          if (n.nodeType !== 1) continue;
          if (n.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) continue;
          if (n.closest?.('[data-markdown-root]')) continue;
          pendingRoots.add(n);
          relevant = true;
        }
      }
      if (!relevant && !fullScanPending) return;
    } else {
      fullScanPending = true;
    }
    if (rafId) return;
    const triggerMenuSync = menuOnlySync;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const roots = fullScanPending ? null : Array.from(pendingRoots);
      const wasFull = fullScanPending;
      fullScanPending = false;
      pendingRoots.clear();
      if (!wasFull && roots.length === 0 && triggerMenuSync) {
        processMenusAndDangerFullAccess();
        return;
      }
      runPass(roots);
    });
  }

  return {
    id: 'quick-polish',
    mount() {
      disposed = false;
      fullScanPending = false;
      pendingRoots.clear();
      ensureStyle();
      runPass(null);
      dragAbort = new AbortController();
      const { signal } = dragAbort;
      document.addEventListener('pointerdown', onProjectDragPointerDown, { capture: true, passive: true, signal });
      window.addEventListener('pointermove', onProjectDragPointerMove, { capture: true, passive: true, signal });
      document.addEventListener('pointerup', stopDragSession, { capture: true, passive: true, signal });
      document.addEventListener('pointercancel', stopDragSession, { capture: true, passive: true, signal });
      window.addEventListener('blur', stopDragSession, { signal });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') stopDragSession(); }, { capture: true, passive: true, signal });
      unsubMutations = ctx.subscribeMutations(scheduleRun);
    },
    onSettingsChange() {
      if (!isActive()) {
        stopDragSession();
        pendingRoots.clear();
        cleanupDom();
        return;
      }
      ensureStyle();
      fullScanPending = true;
      runPass(null);
    },
    dispose() {
      disposed = true;
      stopDragSession();
      pendingRoots.clear();
      if (dragAbort) { dragAbort.abort(); dragAbort = null; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (unsubMutations) { unsubMutations(); unsubMutations = null; }
      cleanupDom();
    }
  };
}
