// Agy++ Module: Dedicated Native-Matched "Agy++" Settings Category
// - Zero mutations to native settings screens
// - Subscribes to shared MutationHub and short-circuits on non-settings routes
// - Uses incremental betterUi patches & guards sidebar click binding against duplicates

export function createSettingsPageModule(ctx) {
  const UI_STYLE_ID = 'ptmod-agy-plus-ui-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';
  const HIDDEN_PANE_ATTR = 'data-ptmod-native-pane-hidden';

  let unsubMutations = null;
  let rafId = 0;
  let clearCacheTimer = 0;
  const pendingTimers = new Set();
  let activeSidebar = null;
  let boundSidebar = null;
  let activeRightPane = null;
  let navSectionEl = null;
  let navBtnEl = null;
  let navLabelEl = null;
  let navIconEl = null;
  let pageEl = null;
  let isAgyTabOpen = false;
  let colorTuningOpen = false;
  let refs = null;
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

  // Incremental betterUi patch (never overwrites sibling keys from concurrent updates)
  function updateBetterUi(patch) {
    ctx.updateSettings({ betterUi: patch });
  }

  const uiKit = createSettingsUiKit(ctx, { updateBetterUi });

  function ensureUiStyles() {
    ctx.ensureStyleTag(UI_STYLE_ID, `
[${HIDDEN_PANE_ATTR}="1"] {
  display: none !important;
}
.ptmod-agy-plus-page {
  width: 100%;
  height: 100%;
  overflow-y: auto;
  padding: 28px 36px 48px;
  box-sizing: border-box;
  font-family: inherit;
  font-size: 15px;
  font-weight: 350;
  line-height: 1.43;
  color: var(--foreground, inherit);
}
.ptmod-agy-plus-page-inner {
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 24px;
}
.ptmod-agy-plus-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ptmod-agy-plus-slider-box {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-left: auto;
  flex: 0 0 auto;
}
.ptmod-agy-plus-step {
  width: 26px;
  height: 26px;
  border-radius: 9999px;
  border: 0;
  background: var(--secondary, rgba(128,128,128,.12));
  color: var(--secondary-foreground, inherit);
  font-family: inherit;
  font-size: 15px;
  font-weight: 350;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  transition: color 120ms ease, filter 120ms ease;
}
.ptmod-agy-plus-step:hover {
  color: var(--foreground, inherit);
  filter: brightness(0.95);
}
.ptmod-agy-plus-range {
  -webkit-appearance: none;
  appearance: none;
  width: 132px;
  height: 4px;
  border-radius: 9999px;
  background: linear-gradient(
    to right,
    var(--primary, #2F75C3) 0%,
    var(--primary, #2F75C3) var(--ptmod-range-pct, 50%),
    color-mix(in srgb, var(--foreground, #888) 18%, transparent) var(--ptmod-range-pct, 50%),
    color-mix(in srgb, var(--foreground, #888) 18%, transparent) 100%
  );
  cursor: pointer;
  outline: none;
  margin: 0;
}
.ptmod-agy-plus-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 9999px;
  background: var(--foreground, #111);
  box-shadow: 0 1px 4px rgba(0, 0, 0, .28);
  cursor: pointer;
  transition: transform 150ms ease;
}
.ptmod-agy-plus-range::-webkit-slider-thumb:hover {
  transform: scale(1.12);
}
.ptmod-agy-plus-subitem .ptmod-agy-plus-range {
  width: 96px;
}
.ptmod-agy-plus-val {
  width: 44px;
  text-align: right;
  font-family: inherit;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  font-weight: 350;
  color: var(--secondary-foreground, inherit);
  flex-shrink: 0;
}
.ptmod-agy-plus-subdrawer {
  padding: 10px 14px 12px;
  background: var(--muted, rgba(128,128,128,.04));
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px 20px;
}
.ptmod-agy-plus-subitem {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 350;
  color: var(--muted-foreground, inherit);
}
.ptmod-agy-plus-switch-thumb {
  display: inline-block;
  width: 20px;
  height: 20px;
  border-radius: 9999px;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0,0,0,.22);
  transform: translateX(2px);
  transition: transform 180ms ease;
  pointer-events: none;
}
button[role="switch"][aria-checked="true"] .ptmod-agy-plus-switch-thumb {
  transform: translateX(22px);
}
.ptmod-agy-plus-model-pop {
  position: fixed;
  z-index: 2147483646;
  min-width: 280px;
  max-width: 340px;
  max-height: min(380px, 60vh);
  overflow-y: auto;
  padding: 5px;
  border-radius: 12px;
  border: 1px solid var(--border, rgba(128,128,128,.2));
  background: var(--popover, var(--card, #ffffff));
  color: var(--popover-foreground, var(--foreground, inherit));
  box-shadow: 0 10px 30px rgba(0,0,0,.14), 0 2px 6px rgba(0,0,0,.06);
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-family: inherit;
  font-weight: 350;
  box-sizing: border-box;
}
.ptmod-agy-plus-model-group {
  padding: 6px 10px 2px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  user-select: none;
}
.ptmod-agy-plus-model-group + .ptmod-agy-plus-model-opt {
  margin-top: 1px;
}
.ptmod-agy-plus-model-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border, rgba(128,128,128,.16));
}
.ptmod-agy-plus-model-opt {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--foreground, inherit);
  padding: 6px 10px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-family: inherit;
  font-size: 14px;
  font-weight: 350;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
  transition: background-color 110ms ease;
}
.ptmod-agy-plus-model-opt:hover,
.ptmod-agy-plus-model-opt[data-selected="true"] {
  background: var(--secondary, color-mix(in srgb, var(--foreground, #888) 7%, transparent));
}
.ptmod-agy-plus-model-effort {
  font-size: 12.5px;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  margin-left: 6px;
}
.ptmod-agy-plus-model-check {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--primary, #2F75C3);
}
`);
  }

  function buildDedicatedSettingsPage() {
    const s = ctx.getSettings();
    const bui = s.betterUi || {};

    const page = document.createElement('div');
    page.className = 'ptmod-agy-plus-page';
    page.setAttribute(PANEL_ATTR, PANEL_ID);
    page.setAttribute('data-ptmod-panel', 'agy-plus-settings-page');
    page.setAttribute('translate', 'no');

    const inner = document.createElement('div');
    inner.className = 'ptmod-agy-plus-page-inner';

    const header = document.createElement('div');
    header.className = 'flex items-start justify-between gap-4 pr-7';
    const headText = document.createElement('div');
    headText.className = 'flex flex-col gap-1 min-w-0 flex-1';
    const h2 = document.createElement('h2');
    h2.className = 'text-2xl m-0 font-medium truncate text-foreground flex-1';
    h2.textContent = 'Agy++';
    const sub = document.createElement('div');
    sub.className = 'text-muted-foreground bg-transparent';
    sub.textContent = `独立增强插件 v${ctx.version || '1.0.0'} · 零修改原生设置与客户端本体，保留原生浅/深色配色。`;
    headText.appendChild(h2);
    headText.appendChild(sub);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'agy-button agy-button-sm inline-flex items-center font-medium transition-colors select-none outline-none cursor-pointer bg-secondary text-secondary-foreground hover:text-foreground rounded-full px-3 py-1 border-none shrink-0';
    resetBtn.textContent = '恢复默认字号';
    resetBtn.addEventListener('click', () => {
      ctx.updateSettings({
        typographyEnabled: true,
        sansFontSize: ctx.FONT_BOUNDS.sans.default,
        codeFontSize: ctx.FONT_BOUNDS.code.default
      });
    });

    header.appendChild(headText);
    header.appendChild(resetBtn);
    inner.appendChild(header);

    const typoToggle = uiKit.makeNativeToggleRow(
      '精细双字号',
      '覆盖界面与代码字号而不修改任何主题颜色，关闭后恢复原生字号。',
      s.typographyEnabled,
      checked => ctx.updateSettings({ typographyEnabled: checked })
    );
    const sansSlider = uiKit.makeFontSliderRow(
      '界面与正文字号',
      '11–22px 精细调节（默认 15px，对齐 Codex sansFontSize）。',
      ctx.FONT_BOUNDS.sans,
      s.sansFontSize,
      val => ctx.updateSettings({ sansFontSize: val })
    );
    const codeSlider = uiKit.makeFontSliderRow(
      '代码字号',
      '代码块与行内代码独立字号（10–20px，不影响内置终端）。',
      ctx.FONT_BOUNDS.code,
      s.codeFontSize,
      val => ctx.updateSettings({ codeFontSize: val })
    );
    inner.appendChild(uiKit.buildNativeSection('字号与排版', [typoToggle.row, sansSlider.row, codeSlider.row]));

    const quotaToggle = uiKit.makeNativeToggleRow(
      '左下角设置行额度环',
      '在左侧边栏底部「设置」右侧嵌入 Codex 风格实时额度环（自动跟随当前模型、点击切组、悬停看全量与重置时间），零额外占高。',
      s.sidebarQuotaEnabled,
      checked => ctx.updateSettings({ sidebarQuotaEnabled: checked })
    );
    const editToggle = uiKit.makeNativeToggleRow(
      'Codex 右键菜单与粘贴体验',
      '选区右键「使用 Google 搜索 / 复制 / 全选」、输入框紧凑菜单；Ctrl+V 纯文本，Ctrl+Shift+V 富文本转 Markdown。',
      s.codexEditExperienceEnabled,
      checked => ctx.updateSettings({ codexEditExperienceEnabled: checked })
    );
    const polishToggle = uiKit.makeNativeToggleRow(
      '界面细节与菜单布局优化',
      '超过 12 行消息折叠（显示更多/收起）、极速/完全访问红字警示、放大附件缩略图与排队按钮、收紧侧栏冗余留白与优化拖拽。',
      bui.uiPolishEnabled !== false,
      checked => updateBetterUi({ uiPolishEnabled: checked })
    );
    inner.appendChild(uiKit.buildNativeSection('界面与交互', [quotaToggle.row, editToggle.row, polishToggle.row]));

    const tuneBtn = document.createElement('button');
    tuneBtn.type = 'button';
    tuneBtn.className = 'agy-select-trigger appearance-none px-2.5 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-full border-none cursor-pointer flex items-center gap-1';
    tuneBtn.textContent = colorTuningOpen ? '收起参数' : '细调参数';

    const colorToggle = uiKit.makeNativeToggleRow(
      '侧栏项目与会话着色',
      '对齐 Better UI：项目自动分配 7 色（右键或项目三点菜单可改色），会话自动跟随所属项目色，无项目会话无色。',
      Boolean(bui.projectColoringEnabled),
      checked => updateBetterUi({ projectColoringEnabled: checked }),
      tuneBtn
    );

    const colorDrawer = document.createElement('div');
    colorDrawer.className = 'ptmod-agy-plus-subdrawer';
    colorDrawer.style.display = colorTuningOpen ? 'grid' : 'none';

    const makeSubToggle = (label, key, defaultOn = true) => {
      const wrap = document.createElement('div');
      wrap.className = 'ptmod-agy-plus-subitem';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const initial = typeof bui[key] === 'boolean' ? bui[key] : defaultOn;
      const sw = uiKit.makeNativeSwitch(label, initial, checked => updateBetterUi({ [key]: checked }));
      wrap.appendChild(lbl);
      wrap.appendChild(sw.btn);
      return { wrap, sw, key };
    };

    const autoProjToggle = makeSubToggle('项目自动着色', 'autoProjectColoring', true);
    const followConvToggle = makeSubToggle('会话跟随项目色', 'conversationColoringEnabled', true);
    colorDrawer.appendChild(autoProjToggle.wrap);
    colorDrawer.appendChild(followConvToggle.wrap);

    const makeSubSlider = (label, key, unit, min, max) => {
      const wrap = document.createElement('label');
      wrap.className = 'ptmod-agy-plus-subitem';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const right = document.createElement('span');
      right.style.display = 'inline-flex';
      right.style.alignItems = 'center';
      right.style.gap = '6px';
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.className = 'ptmod-agy-plus-range';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = '1';
      inp.value = String(bui[key] ?? min);
      uiKit.syncRangeTrack(inp);
      const val = document.createElement('span');
      val.style.minWidth = '34px';
      val.style.textAlign = 'right';
      val.style.fontVariantNumeric = 'tabular-nums';
      val.textContent = `${inp.value}${unit}`;
      inp.addEventListener('input', () => {
        uiKit.syncRangeTrack(inp);
        val.textContent = `${inp.value}${unit}`;
        updateBetterUi({ [key]: Number(inp.value) });
      });
      right.appendChild(inp);
      right.appendChild(val);
      wrap.appendChild(lbl);
      wrap.appendChild(right);
      return { wrap, inp, val, unit, key };
    };

    const subSliders = [
      makeSubSlider('会话色条', 'convBarPx', 'px', 0, 6),
      makeSubSlider('会话底色', 'convBgAlpha', '%', 0, 30),
      makeSubSlider('选中浓度', 'convSelectedAlpha', '%', 0, 50),
      makeSubSlider('项目圆角', 'projectRadiusPx', 'px', 0, 20)
    ];
    for (const item of subSliders) colorDrawer.appendChild(item.wrap);

    tuneBtn.addEventListener('click', () => {
      colorTuningOpen = !colorTuningOpen;
      colorDrawer.style.display = colorTuningOpen ? 'grid' : 'none';
      tuneBtn.textContent = colorTuningOpen ? '收起参数' : '细调参数';
    });

    const modelTrigger = document.createElement('button');
    modelTrigger.type = 'button';
    modelTrigger.className = 'agy-select-trigger appearance-none px-2.5 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-md border-none cursor-pointer flex items-center gap-1.5 justify-between min-w-[150px]';
    modelTrigger.setAttribute('aria-haspopup', 'listbox');
    modelTrigger.title = '选择用于重新生成会话标题的 Powertools 自定义供应商模型';
    uiKit.renderModelTriggerLabel(modelTrigger, bui.titleModel || '');
    modelTrigger.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      uiKit.openModelPopover(modelTrigger);
    });

    const regenToggle = uiKit.makeNativeToggleRow(
      '会话标题重新生成',
      '在侧栏会话右键与三点菜单添加「重新生成标题」，直接调用 Powertools 自定义 AI 供应商生成，无需隐藏临时会话。',
      bui.titleRegeneratorEnabled !== false,
      checked => updateBetterUi({ titleRegeneratorEnabled: checked }),
      modelTrigger
    );
    inner.appendChild(uiKit.buildNativeSection('侧栏与标题', [colorToggle.row, colorDrawer, regenToggle.row]));

    const marketModelTrigger = document.createElement('button');
    marketModelTrigger.type = 'button';
    marketModelTrigger.className = 'agy-select-trigger appearance-none px-2.5 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-md border-none cursor-pointer flex items-center gap-1.5 justify-between min-w-[136px]';
    marketModelTrigger.setAttribute('aria-haspopup', 'listbox');
    uiKit.renderModelTriggerLabel(marketModelTrigger, bui.marketplaceTranslateModel || '', { mode: 'marketplace' });
    marketModelTrigger.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      uiKit.openModelPopover(marketModelTrigger, {
        mode: 'marketplace',
        settingKey: 'marketplaceTranslateModel'
      });
    });

    const clearCacheBtn = document.createElement('button');
    clearCacheBtn.type = 'button';
    clearCacheBtn.className = 'agy-select-trigger appearance-none px-2.5 py-1 bg-secondary text-secondary-foreground hover:text-foreground rounded-full border-none cursor-pointer flex items-center gap-1';
    clearCacheBtn.textContent = '清空缓存';
    clearCacheBtn.addEventListener('click', () => {
      void ctx.clearMarketplaceCache?.();
      clearCacheBtn.textContent = '已清空';
      if (clearCacheTimer) clearTimeout(clearCacheTimer);
      clearCacheTimer = setTimeout(() => {
        clearCacheTimer = 0;
        if (!disposed && clearCacheBtn.isConnected) clearCacheBtn.textContent = '清空缓存';
      }, 1600);
    });

    const marketControls = document.createElement('div');
    marketControls.className = 'inline-flex items-center gap-2 shrink-0';
    marketControls.appendChild(marketModelTrigger);
    marketControls.appendChild(clearCacheBtn);

    const marketToggle = uiKit.makeNativeToggleRow(
      '插件市场中文翻译',
      '自动翻译插件市场分类、简介与详情正文（默认调用 Powertools 自定义轻量 AI 模型并本地缓存，不消耗 Antigravity 额度；也可手动切换为仅 Google 翻译）。',
      bui.marketplaceTranslateEnabled !== false,
      checked => updateBetterUi({ marketplaceTranslateEnabled: checked }),
      marketControls
    );
    inner.appendChild(uiKit.buildNativeSection('插件市场', [marketToggle.row]));

    page.appendChild(inner);

    refs = {
      typoToggle,
      sansSlider,
      codeSlider,
      quotaToggle,
      editToggle,
      polishToggle,
      colorToggle,
      autoProjToggle,
      followConvToggle,
      subSliders,
      regenToggle,
      modelTrigger,
      marketToggle,
      marketModelTrigger
    };

    return page;
  }

  function syncUiState() {
    if (!refs) return;
    const s = ctx.getSettings();
    const bui = s.betterUi || {};
    refs.typoToggle.sw.setVisual(s.typographyEnabled);
    refs.sansSlider.range.value = String(s.sansFontSize);
    uiKit.syncRangeTrack(refs.sansSlider.range);
    refs.sansSlider.valEl.textContent = `${s.sansFontSize}px`;
    refs.codeSlider.range.value = String(s.codeFontSize);
    uiKit.syncRangeTrack(refs.codeSlider.range);
    refs.codeSlider.valEl.textContent = `${s.codeFontSize}px`;
    refs.quotaToggle.sw.setVisual(s.sidebarQuotaEnabled);
    refs.editToggle.sw.setVisual(s.codexEditExperienceEnabled);
    refs.polishToggle.sw.setVisual(bui.uiPolishEnabled !== false);
    refs.colorToggle.sw.setVisual(Boolean(bui.projectColoringEnabled));
    refs.autoProjToggle.sw.setVisual(bui.autoProjectColoring !== false);
    refs.followConvToggle.sw.setVisual(bui.conversationColoringEnabled !== false);
    refs.regenToggle.sw.setVisual(bui.titleRegeneratorEnabled !== false);
    refs.marketToggle.sw.setVisual(bui.marketplaceTranslateEnabled !== false);
    uiKit.renderModelTriggerLabel(refs.modelTrigger, bui.titleModel || '');
    uiKit.renderModelTriggerLabel(refs.marketModelTrigger, bui.marketplaceTranslateModel || '', { mode: 'marketplace' });
    for (const sl of refs.subSliders) {
      const v = bui[sl.key];
      if (v !== undefined) {
        sl.inp.value = String(v);
        uiKit.syncRangeTrack(sl.inp);
        sl.val.textContent = `${v}${sl.unit}`;
      }
    }
  }

  function findSettingsPanes() {
    const sb = document.querySelector('[data-testid="settings-sidebar"]');
    if (!sb) return null;
    let cur = sb;
    for (let depth = 0; depth < 6 && cur; depth++) {
      const parent = cur.parentElement;
      if (parent && parent.children.length >= 2) {
        const sibling = Array.from(parent.children).find(c => c !== cur && c.getBoundingClientRect().width > 260);
        if (sibling) return { sb, rightPane: sibling };
      }
      cur = parent;
    }
    return null;
  }

  function setAgyTabActive(active) {
    isAgyTabOpen = Boolean(active);
    uiKit.closeModelPopover();
    if (navBtnEl && navLabelEl && navIconEl) {
      navBtnEl.classList.toggle('bg-sidebar-secondary', isAgyTabOpen);
      navBtnEl.classList.toggle('hover:bg-sidebar-muted', !isAgyTabOpen);
      navLabelEl.classList.toggle('text-foreground', isAgyTabOpen);
      navLabelEl.classList.toggle('text-secondary-foreground', !isAgyTabOpen);
      navIconEl.classList.toggle('text-foreground', isAgyTabOpen);
      navIconEl.classList.toggle('text-muted-foreground', !isAgyTabOpen);
    }
    if (!activeRightPane) return;

    if (isAgyTabOpen) {
      if (activeSidebar) {
        activeSidebar.querySelectorAll('[data-testid^="settings-nav-item-"].bg-sidebar-secondary').forEach(btn => {
          if (btn === navBtnEl) return;
          btn.setAttribute('data-ptmod-dimmed-active', '1');
          btn.style.backgroundColor = 'transparent';
        });
      }
      for (const child of Array.from(activeRightPane.children)) {
        if (child === pageEl) continue;
        const isCloseBtn = child.tagName === 'BUTTON' && /close|关闭/i.test(child.getAttribute('aria-label') || '');
        if (!isCloseBtn) child.setAttribute(HIDDEN_PANE_ATTR, '1');
      }
      if (!pageEl || !pageEl.isConnected) {
        pageEl = buildDedicatedSettingsPage();
        activeRightPane.appendChild(pageEl);
      } else {
        pageEl.style.display = '';
        syncUiState();
      }
    } else {
      if (activeSidebar) {
        activeSidebar.querySelectorAll('[data-ptmod-dimmed-active="1"]').forEach(btn => {
          btn.removeAttribute('data-ptmod-dimmed-active');
          btn.style.backgroundColor = '';
        });
      }
      for (const child of Array.from(activeRightPane.children)) {
        if (child.hasAttribute(HIDDEN_PANE_ATTR)) {
          child.removeAttribute(HIDDEN_PANE_ATTR);
        }
      }
      if (pageEl) pageEl.style.display = 'none';
    }
  }

  function onNativeSidebarClick(event) {
    if (!isAgyTabOpen) return;
    const el = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    if (!el || el.closest?.(`[${PANEL_ATTR}="${PANEL_ID}"]`)) return;
    if (el.closest?.('[data-testid^="settings-nav-item-"], input')) {
      setAgyTabActive(false);
    }
  }

  function onGlobalPointerDown(event) {
    if (event.target?.closest?.('[data-testid="settings-button"]')) {
      trackTimer(ensureMounted, 120);
      trackTimer(ensureMounted, 360);
    }
    const pop = uiKit.getModelPopoverEl();
    if (!pop) return;
    if (
      pop.contains(event.target)
      || refs?.modelTrigger?.contains(event.target)
      || refs?.marketModelTrigger?.contains(event.target)
    ) return;
    uiKit.closeModelPopover();
  }

  function onGlobalKeyDown(event) {
    if (event.key === 'Escape' && uiKit.getModelPopoverEl()) {
      event.preventDefault();
      event.stopPropagation();
      uiKit.closeModelPopover();
    }
  }

  function unbindSidebar() {
    if (boundSidebar) {
      boundSidebar.removeEventListener('click', onNativeSidebarClick, true);
      boundSidebar = null;
    }
  }

  function ensureMounted() {
    if (disposed) return;
    const found = findSettingsPanes();
    if (!found) {
      if (activeSidebar && !activeSidebar.isConnected) {
        uiKit.closeModelPopover();
        unbindSidebar();
        activeSidebar = null;
        activeRightPane = null;
        navSectionEl = null;
        navBtnEl = null;
        navLabelEl = null;
        navIconEl = null;
        pageEl = null;
        refs = null;
        isAgyTabOpen = false;
      }
      return;
    }

    const { sb, rightPane } = found;
    if (activeSidebar === sb && navSectionEl?.isConnected) {
      if (isAgyTabOpen && activeRightPane) {
        for (const child of Array.from(activeRightPane.children)) {
          if (child === pageEl || child.hasAttribute(HIDDEN_PANE_ATTR)) continue;
          const isCloseBtn = child.tagName === 'BUTTON' && /close|关闭/i.test(child.getAttribute('aria-label') || '');
          if (!isCloseBtn) child.setAttribute(HIDDEN_PANE_ATTR, '1');
        }
      }
      return;
    }

    const scrollList = sb.firstElementChild;
    if (!scrollList) return;

    sb.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="agy-plus-nav"]`).forEach(el => el.remove());
    rightPane.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="agy-plus-settings-page"]`).forEach(el => el.remove());

    const sec = document.createElement('div');
    sec.className = 'flex flex-col gap-1';
    sec.setAttribute(PANEL_ATTR, PANEL_ID);
    sec.setAttribute('data-ptmod-panel', 'agy-plus-nav');
    sec.setAttribute('translate', 'no');

    const headWrap = document.createElement('div');
    headWrap.className = 'px-4 pb-0.5 pt-4';
    const h2 = document.createElement('h2');
    h2.className = 'm-0 text-xs font-semibold uppercase tracking-wider text-muted-foreground select-none';
    h2.textContent = 'Agy++';
    headWrap.appendChild(h2);

    const itemWrap = document.createElement('div');
    itemWrap.className = 'relative group/nav-item mx-2';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'flex items-center gap-1.5 w-full px-2 py-1 rounded-lg cursor-pointer border-none text-left transition-all outline-none hover:bg-sidebar-muted';
    btn.setAttribute('data-testid', 'settings-nav-item-AgyPlus');

    const icon = uiKit.createSparkleIcon();
    const lbl = document.createElement('span');
    lbl.className = 'transition-colors select-none truncate flex-1 text-secondary-foreground group-hover/nav-item:text-foreground';
    lbl.textContent = 'Agy++ 设置';

    btn.appendChild(icon);
    btn.appendChild(lbl);
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      setAgyTabActive(true);
    });

    itemWrap.appendChild(btn);
    sec.appendChild(headWrap);
    sec.appendChild(itemWrap);

    const feedbackBtn = scrollList.querySelector('[data-testid="settings-nav-item-Provide Feedback"]');
    const feedbackAnchor = feedbackBtn?.closest('.mt-auto, .border-t') || feedbackBtn?.parentElement;
    if (feedbackAnchor && feedbackAnchor.parentElement === scrollList) {
      scrollList.insertBefore(sec, feedbackAnchor);
    } else {
      scrollList.appendChild(sec);
    }

    if (boundSidebar !== sb) {
      unbindSidebar();
      sb.addEventListener('click', onNativeSidebarClick, true);
      boundSidebar = sb;
    }

    activeSidebar = sb;
    activeRightPane = rightPane;
    navSectionEl = sec;
    navBtnEl = btn;
    navLabelEl = lbl;
    navIconEl = icon;
    isAgyTabOpen = false;
  }

  function isSettingsMutation(records) {
    if (activeSidebar?.isConnected) return true;
    if (!Array.isArray(records)) return true;
    for (const m of records) {
      if (m.type !== 'childList' || !m.addedNodes?.length) continue;
      const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
      if (targetEl?.closest?.('[data-markdown-root], [data-testid="agent-response"]')) continue;
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches?.('[data-testid="settings-sidebar"]') || n.querySelector?.('[data-testid="settings-sidebar"]')) {
          return true;
        }
      }
    }
    return false;
  }

  function scheduleCheck(records) {
    if (disposed || rafId) return;
    if (!isSettingsMutation(records)) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      ensureMounted();
    });
  }

  return {
    id: 'settings-page',
    mount() {
      disposed = false;
      ensureUiStyles();
      ensureMounted();
      document.addEventListener('pointerdown', onGlobalPointerDown, true);
      document.addEventListener('keydown', onGlobalKeyDown, true);
      unsubMutations = ctx.subscribeMutations(scheduleCheck);
    },
    onSettingsChange() {
      syncUiState();
    },
    onModelsChange() {
      if (refs?.modelTrigger) {
        uiKit.renderModelTriggerLabel(refs.modelTrigger, ctx.getSettings()?.betterUi?.titleModel || '');
      }
      if (refs?.marketModelTrigger) {
        uiKit.renderModelTriggerLabel(refs.marketModelTrigger, ctx.getSettings()?.betterUi?.marketplaceTranslateModel || '', { mode: 'marketplace' });
      }
    },
    dispose() {
      disposed = true;
      uiKit.closeModelPopover();
      clearPendingTimers();
      if (clearCacheTimer) { clearTimeout(clearCacheTimer); clearCacheTimer = 0; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (unsubMutations) { unsubMutations(); unsubMutations = null; }
      document.removeEventListener('pointerdown', onGlobalPointerDown, true);
      document.removeEventListener('keydown', onGlobalKeyDown, true);
      setAgyTabActive(false);
      unbindSidebar();
      document.getElementById(UI_STYLE_ID)?.remove();
      document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="agy-plus-nav"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="agy-plus-settings-page"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="model-popover"]`).forEach(el => el.remove());
      activeSidebar = null;
      activeRightPane = null;
      navSectionEl = null;
      navBtnEl = null;
      navLabelEl = null;
      navIconEl = null;
      pageEl = null;
      refs = null;
      isAgyTabOpen = false;
    }
  };
}
