// Agy++ Native-Matched Settings UI Kit & Orchestrator Model Picker Popover
// Pure createElement DOM (zero innerHTML). Reuses shared walkReactFiber & positionFixedOverlay.

export function createSettingsUiKit(ctx, { updateBetterUi }) {
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';
  let modelPopoverEl = null;

  function createSvgIcon(paths, size = 16, cls = '') {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    for (const d of paths) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function createSparkleIcon() {
    return createSvgIcon(
      [
        'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z',
        'M19 3v4',
        'M21 5h-4'
      ],
      16,
      'shrink-0 transition-colors text-muted-foreground group-hover/nav-item:text-foreground'
    );
  }

  function createChevronIcon() {
    return createSvgIcon(['m6 9 6 6 6-6'], 14, 'shrink-0 opacity-60');
  }

  function createCheckIcon() {
    return createSvgIcon(['M20 6 9 17l-5-5'], 15, 'ptmod-agy-plus-model-check');
  }

  function readNativeClientModelLabels() {
    let found = [];
    const root = document.getElementById('root') || document.body?.firstElementChild;
    ctx.walkReactFiber(root, node => {
      let st = node.memoizedState;
      let guard = 0;
      while (st && guard++ < 40) {
        const v = st.memoizedState;
        const store = v?.store || v?.current?.store || (typeof v?.getState === 'function' ? v : null);
        if (store && typeof store.getState === 'function') {
          try {
            const cfgs = store.getState()?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
            if (Array.isArray(cfgs) && cfgs.length > 0) {
              found = cfgs
                .filter(c => c && !c.disabled && typeof c.label === 'string' && !/^Orchestrator/i.test(c.label))
                .map(c => c.label.trim());
              return true;
            }
          } catch {}
        }
        st = st.next;
      }
      return false;
    }, 2500);
    return found;
  }

  function mapNativeLabelToServerId(label, availableSet) {
    const normalized = String(label || '')
      .replace(/[()]/g, '')
      .replace(/\./g, '-')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-');
    if (availableSet.has(normalized)) return normalized;
    const keepDot = String(label || '')
      .replace(/[()]/g, '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-');
    if (availableSet.has(keepDot)) return keepDot;
    return '';
  }

  function formatModelEntry(modelId) {
    const raw = String(modelId || '').trim();
    const effortMap = { low: '低', medium: '中', high: '高', xhigh: '极高' };
    if (raw === 'flash_lite') return { id: raw, name: '自动 · Flash Lite', effort: '最快', group: '推荐默认' };
    if (raw === 'flash') return { id: raw, name: '自动 · Flash', effort: '均衡', group: '推荐默认' };
    if (raw === 'pro') return { id: raw, name: '自动 · Pro', effort: '高质', group: '推荐默认' };

    const m = /^(.+?)-(low|medium|high|xhigh)$/i.exec(raw);
    const base = m ? m[1] : raw;
    const effort = m ? effortMap[m[2].toLowerCase()] : '';

    const prettyBase = base
      .replace(/^claude-opus-5-5$/i, 'Claude Opus 5.5')
      .replace(/^claude-sonnet-5-5$/i, 'Claude Sonnet 5.5')
      .replace(/^gemini-3\.5-flash-lite$/i, 'Gemini 3.5 Flash Lite')
      .replace(/^gemini-3\.8-flash$/i, 'Gemini 3.8 Flash')
      .replace(/^gemini-4-carbon$/i, 'Gemini 4 Carbon')
      .replace(/^gemini-4-neon$/i, 'Gemini 4 Neon')
      .replace(/^gemini-4-hydrogen$/i, 'Gemini 4 Hydrogen')
      .replace(/^gemini-helium$/i, 'Gemini Helium')
      .replace(/-/g, ' ')
      .replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());

    const group = /^claude/i.test(base) ? 'Claude 模型' : /^gemini/i.test(base) ? 'Gemini 模型' : '其他模型';
    return { id: raw, name: prettyBase, effort, group };
  }

  function buildOrchestratorModelOptions() {
    const available = ctx.getAvailableModels?.() || [];
    const availableSet = new Set(available);
    const orderedIds = [];
    const seen = new Set();
    const pushId = id => {
      if (id && !seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    };

    pushId('flash_lite');
    pushId('flash');
    pushId('pro');

    for (const lbl of readNativeClientModelLabels()) {
      const mapped = mapNativeLabelToServerId(lbl, availableSet);
      if (mapped) pushId(mapped);
    }
    for (const id of available) pushId(id);

    return orderedIds.map(formatModelEntry);
  }

  function closeModelPopover() {
    if (modelPopoverEl) {
      modelPopoverEl.remove();
      modelPopoverEl = null;
    }
  }

  function getModelPopoverEl() {
    return modelPopoverEl;
  }

  function renderModelTriggerLabel(btn, modelId) {
    while (btn.firstChild) btn.removeChild(btn.firstChild);
    const info = formatModelEntry(modelId || 'flash_lite');
    const textWrap = document.createElement('span');
    textWrap.style.display = 'inline-flex';
    textWrap.style.alignItems = 'center';
    textWrap.style.gap = '6px';
    textWrap.style.minWidth = '0';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = info.name;
    nameSpan.style.overflow = 'hidden';
    nameSpan.style.textOverflow = 'ellipsis';
    nameSpan.style.whiteSpace = 'nowrap';
    textWrap.appendChild(nameSpan);

    if (info.effort) {
      const effSpan = document.createElement('span');
      effSpan.textContent = info.effort;
      effSpan.className = 'text-muted-foreground';
      effSpan.style.fontSize = '13px';
      effSpan.style.flexShrink = '0';
      textWrap.appendChild(effSpan);
    }

    btn.appendChild(textWrap);
    btn.appendChild(createChevronIcon());
  }

  function openModelPopover(triggerBtn) {
    if (modelPopoverEl) {
      closeModelPopover();
      return;
    }
    const currentId = ctx.getSettings()?.betterUi?.titleModel || 'flash_lite';
    const options = buildOrchestratorModelOptions();

    const pop = document.createElement('div');
    pop.className = 'ptmod-agy-plus-model-pop';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute(PANEL_ATTR, PANEL_ID);
    pop.setAttribute('data-ptmod-panel', 'model-popover');
    pop.setAttribute('translate', 'no');

    let lastGroup = '';
    for (const item of options) {
      if (item.group !== lastGroup) {
        if (lastGroup) {
          const sep = document.createElement('div');
          sep.className = 'ptmod-agy-plus-model-sep';
          pop.appendChild(sep);
        }
        const grpEl = document.createElement('div');
        grpEl.className = 'ptmod-agy-plus-model-group';
        grpEl.textContent = item.group;
        pop.appendChild(grpEl);
        lastGroup = item.group;
      }

      const optBtn = document.createElement('button');
      optBtn.type = 'button';
      optBtn.className = 'ptmod-agy-plus-model-opt';
      optBtn.setAttribute('role', 'option');
      const isSelected = item.id === currentId;
      optBtn.setAttribute('data-selected', isSelected ? 'true' : 'false');

      const left = document.createElement('span');
      left.textContent = item.name;
      if (item.effort) {
        const eff = document.createElement('span');
        eff.className = 'ptmod-agy-plus-model-effort';
        eff.textContent = item.effort;
        left.appendChild(eff);
      }
      optBtn.appendChild(left);
      if (isSelected) optBtn.appendChild(createCheckIcon());

      optBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        updateBetterUi({ titleModel: item.id });
        renderModelTriggerLabel(triggerBtn, item.id);
        closeModelPopover();
      });

      pop.appendChild(optBtn);
    }

    pop.style.left = '0px';
    pop.style.top = '0px';
    pop.style.visibility = 'hidden';
    document.body.appendChild(pop);
    ctx.positionFixedOverlay(pop, triggerBtn.getBoundingClientRect(), { pad: 10, alignRight: true, gap: 6 });
    pop.style.visibility = 'visible';

    modelPopoverEl = pop;
  }

  function makeNativeSwitch(label, checked, onChange) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'switch');
    btn.setAttribute('aria-checked', checked ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.className = `relative inline-flex items-center rounded-full transition-colors duration-200 ease-in-out shrink-0 h-6 w-11 cursor-pointer border-none ${checked ? 'bg-primary' : 'bg-secondary'}`;

    const thumb = document.createElement('span');
    thumb.className = 'ptmod-agy-plus-switch-thumb';
    btn.appendChild(thumb);

    const setVisual = on => {
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.classList.toggle('bg-primary', on);
      btn.classList.toggle('bg-secondary', !on);
    };

    btn.addEventListener('click', () => {
      const next = btn.getAttribute('aria-checked') !== 'true';
      setVisual(next);
      onChange(next);
    });
    return { btn, setVisual };
  }

  function makeNativeToggleRow(title, desc, checked, onChange, extraControl = null) {
    const row = document.createElement('div');
    row.className = 'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center';

    const labelBox = document.createElement('div');
    labelBox.className = 'flex flex-col gap-0.5 min-w-0 flex-1';
    const nameEl = document.createElement('span');
    nameEl.className = 'min-w-0';
    nameEl.textContent = title;
    const descEl = document.createElement('span');
    descEl.className = 'text-sm text-muted-foreground whitespace-pre-wrap';
    descEl.textContent = desc;
    labelBox.appendChild(nameEl);
    labelBox.appendChild(descEl);

    const right = document.createElement('div');
    right.className = 'inline-flex items-center gap-2.5 shrink-0';
    if (extraControl) right.appendChild(extraControl);
    const sw = makeNativeSwitch(title, checked, onChange);
    right.appendChild(sw.btn);

    row.appendChild(labelBox);
    row.appendChild(right);
    return { row, sw };
  }

  function syncRangeTrack(rangeEl) {
    const min = Number(rangeEl.min) || 0;
    const max = Number(rangeEl.max) || 100;
    const val = Number(rangeEl.value);
    const pct = max > min ? Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100)) : 0;
    rangeEl.style.setProperty('--ptmod-range-pct', `${pct.toFixed(1)}%`);
  }

  function makeFontSliderRow(title, desc, bounds, value, onChange) {
    const row = document.createElement('div');
    row.className = 'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center';

    const labelBox = document.createElement('div');
    labelBox.className = 'flex flex-col gap-0.5 min-w-0 flex-1';
    const nameEl = document.createElement('span');
    nameEl.className = 'min-w-0';
    nameEl.textContent = title;
    const descEl = document.createElement('span');
    descEl.className = 'text-sm text-muted-foreground whitespace-pre-wrap';
    descEl.textContent = desc;
    labelBox.appendChild(nameEl);
    labelBox.appendChild(descEl);

    const box = document.createElement('div');
    box.className = 'ptmod-agy-plus-slider-box';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'ptmod-agy-plus-step';
    minusBtn.textContent = '−';
    minusBtn.setAttribute('aria-label', `${title} 减小`);

    const range = document.createElement('input');
    range.type = 'range';
    range.className = 'ptmod-agy-plus-range';
    range.min = String(bounds.min);
    range.max = String(bounds.max);
    range.step = String(bounds.step);
    range.value = String(value);
    syncRangeTrack(range);

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'ptmod-agy-plus-step';
    plusBtn.textContent = '+';
    plusBtn.setAttribute('aria-label', `${title} 增大`);

    const valEl = document.createElement('span');
    valEl.className = 'ptmod-agy-plus-val';
    valEl.textContent = `${value}px`;

    const applyVal = next => {
      const clamped = Math.min(bounds.max, Math.max(bounds.min, Math.round(next / bounds.step) * bounds.step));
      range.value = String(clamped);
      syncRangeTrack(range);
      valEl.textContent = `${clamped}px`;
      onChange(clamped);
    };

    minusBtn.addEventListener('click', () => applyVal(Number(range.value) - bounds.step));
    plusBtn.addEventListener('click', () => applyVal(Number(range.value) + bounds.step));
    range.addEventListener('input', () => applyVal(Number(range.value)));

    box.appendChild(minusBtn);
    box.appendChild(range);
    box.appendChild(plusBtn);
    box.appendChild(valEl);

    row.appendChild(labelBox);
    row.appendChild(box);
    return { row, range, valEl };
  }

  function buildNativeSection(titleText, children) {
    const sec = document.createElement('section');
    sec.className = 'ptmod-agy-plus-section';
    const h = document.createElement('h3');
    h.className = 'm-0 font-medium';
    h.textContent = titleText;
    const card = document.createElement('div');
    card.className = 'agy-card bg-transparent rounded-xl border border-border overflow-hidden divide-y divide-border';
    for (const child of children) card.appendChild(child);
    sec.appendChild(h);
    sec.appendChild(card);
    return sec;
  }

  return {
    createSparkleIcon,
    makeNativeSwitch,
    makeNativeToggleRow,
    makeFontSliderRow,
    syncRangeTrack,
    buildNativeSection,
    renderModelTriggerLabel,
    openModelPopover,
    closeModelPopover,
    getModelPopoverEl
  };
}
