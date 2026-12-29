// Agy++ Module: Codex-style Settings-Row Quota Ring (Zero Extra Sidebar Height)
// - Mounts inside the native Settings button row (right side) without moving React-managed nodes
// - Auto-follows the active composer model (Gemini / Claude/GPT); click cycles group; hover opens detail popover
// - Subscribes directly to Antigravity's official Redux modelQuotaApi store and refreshes via
//   cloudCodeService.retrieveUserQuotaSummary so values stay 100% consistent in real time

export function createSidebarQuotaModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-sidebar-quota-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';
  const POLL_INTERVAL_MS = 60000;
  const FOCUS_MIN_INTERVAL_MS = 15000;
  const AUTO_FORCE_COOLDOWN_MS = 30000;
  const EXPIRED_RESET_COOLDOWN_MS = 15000;
  const SOFT_COOLDOWN_MS = 10000;
  const FORCE_COOLDOWN_MS = 2000;
  const SPIN_CYCLE_MS = 600;
  const INIT_RETRY_MS = 2500;
  const HOVER_OPEN_DELAY_MS = 450;
  const HOVER_CLOSE_DELAY_MS = 450;

  let unsubMutations = null;
  let abortController = null;
  let rafId = 0;
  let refreshTimer = 0;
  let pollTimer = 0;
  let initRetryTimer = 0;
  let openTimer = 0;
  let closeTimer = 0;
  let ringEl = null;
  let popoverEl = null;
  let popoverBodyEl = null;
  let popoverModeEl = null;
  let refreshBtnEl = null;
  let popoverOpen = false;
  let disposed = false;

  // Group selection & auto-follow state
  let detectedModelGroup = 'gemini';
  let manualGroupOverride = '';
  let lastObservedModelText = '';
  let lastObservedRoute = '';
  let modelLabelObserver = null;
  let observedModelLabelEl = null;

  // Official live quota bridge state
  let quotaStore = null;
  let quotaCcs = null;
  let unsubscribeStore = null;
  let lastStoreTs = null;
  let lastStoreGroupsRef = null;
  let liveQuotaSnapshot = null;
  let refreshInFlight = false;
  let spinStartedAt = 0;
  let spinStopTimer = 0;
  let lastSoftRefreshAt = 0;
  let lastAutoForceAt = 0;
  let lastManualForceAt = 0;
  let lastFocusRefreshAt = 0;

  function isActive() {
    const s = ctx.getSettings();
    return Boolean(s.enabled && s.sidebarQuotaEnabled);
  }

  function ensureStyle() {
    ctx.ensureStyleTag(STYLE_ID, isActive() ? `
/* Hide duplicate quota section in right Overview while sidebar quota ring is active */
[data-agy-powertools-root="overview-quota"] {
  display: none !important;
}
/* Share the bottom Settings row cleanly without moving React-managed settings-button */
div:has(> [data-testid="settings-button"]):has(> [data-ptmod-panel="sidebar-quota"]) {
  gap: 4px !important;
}
div:has(> [data-ptmod-panel="sidebar-quota"]) > [data-testid="settings-button"] {
  width: auto !important;
  flex: 1 1 0% !important;
  min-width: 0 !important;
}
.ptmod-agy-plus-quota-ring {
  position: relative;
  height: 28px;
  padding: 0 7px;
  border-radius: 9999px;
  border: 1px solid var(--sidebar-border, var(--border, rgba(128,128,128,.22)));
  background: transparent;
  color: var(--sidebar-foreground, var(--foreground, inherit));
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  cursor: pointer;
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  box-sizing: border-box;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.ptmod-agy-plus-quota-ring:hover,
.ptmod-agy-plus-quota-ring[data-open="true"] {
  background: var(--sidebar-muted, color-mix(in srgb, var(--foreground, #888) 8%, transparent));
  border-color: color-mix(in srgb, var(--foreground, #888) 28%, transparent);
}
.ptmod-agy-plus-quota-ring:focus-visible {
  outline: 2px solid var(--primary, #3a83f7);
  outline-offset: 1px;
}
.ptmod-agy-plus-quota-brand-icon {
  display: block;
  flex-shrink: 0;
}
.ptmod-agy-plus-quota-ring-name {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--sidebar-foreground, var(--foreground, inherit));
  white-space: nowrap;
}
.ptmod-agy-plus-quota-ring-svg {
  width: 18px;
  height: 18px;
  display: block;
  flex-shrink: 0;
}
.ptmod-agy-plus-quota-ring-arc {
  transform: rotate(-90deg);
  transform-origin: center;
  transition: stroke-dashoffset 240ms ease, stroke 180ms ease;
}
.ptmod-agy-plus-quota-ring-pct {
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--sidebar-foreground, var(--foreground, inherit));
  text-align: right;
  white-space: nowrap;
}
.ptmod-agy-plus-quota-fallback-row {
  margin: 2px 8px 0;
  padding: 2px 0;
  display: flex;
  justify-content: flex-end;
  flex-shrink: 0;
}
.ptmod-agy-plus-quota-popover {
  position: fixed;
  z-index: 2147483640;
  width: 248px;
  max-height: calc(100vh - 72px);
  overflow-y: auto;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(128,128,128,.22));
  background: var(--popover, var(--card, #ffffff));
  color: var(--popover-foreground, var(--foreground, inherit));
  box-shadow: 0 10px 28px rgba(0, 0, 0, .18), 0 2px 6px rgba(0, 0, 0, .08);
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.35;
  user-select: none;
}
.ptmod-agy-plus-quota-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border, rgba(128,128,128,.16));
}
.ptmod-agy-plus-quota-pop-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.ptmod-agy-plus-quota-pop-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--foreground, inherit);
}
.ptmod-agy-plus-quota-pop-mode {
  font-size: 11px;
  line-height: 1.25;
  padding: 1px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  font-family: inherit;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: default;
}
.ptmod-agy-plus-quota-pop-mode[data-override="true"] {
  color: var(--primary, #3a83f7);
  background: color-mix(in srgb, var(--primary, #3a83f7) 10%, transparent);
  cursor: pointer;
}
.ptmod-agy-plus-quota-pop-mode[data-override="true"]:hover {
  background: color-mix(in srgb, var(--primary, #3a83f7) 18%, transparent);
}
.ptmod-agy-plus-quota-refresh {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 5px;
  padding: 0;
  background: transparent;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: color 120ms ease, background-color 120ms ease;
}
.ptmod-agy-plus-quota-refresh:hover {
  color: var(--foreground, inherit);
  background: var(--secondary, color-mix(in srgb, var(--foreground, #888) 8%, transparent));
}
.ptmod-agy-plus-quota-refresh svg {
  display: block;
  transform-origin: center;
}
@keyframes ptmod-agy-plus-quota-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.ptmod-agy-plus-quota-refresh[data-loading="true"] svg {
  animation: ptmod-agy-plus-quota-spin 0.6s linear infinite;
}
.ptmod-agy-plus-quota-pop-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ptmod-agy-plus-quota-pop-group {
  padding: 8px 9px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(128,128,128,.16));
  display: flex;
  flex-direction: column;
  gap: 7px;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.ptmod-agy-plus-quota-pop-group:hover {
  background: var(--secondary, color-mix(in srgb, var(--foreground, #888) 5%, transparent));
}
.ptmod-agy-plus-quota-pop-group[data-active="true"] {
  background: color-mix(in srgb, var(--primary, #3a83f7) 6%, transparent);
  border-color: color-mix(in srgb, var(--primary, #3a83f7) 28%, transparent);
}
.ptmod-agy-plus-quota-pop-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ptmod-agy-plus-quota-pop-group-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.ptmod-agy-plus-quota-pop-group-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--foreground, inherit);
  white-space: nowrap;
}
.ptmod-agy-plus-quota-pop-group-tag {
  font-size: 10.5px;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--primary, #3a83f7) 14%, transparent);
  color: var(--primary, #3a83f7);
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}
.ptmod-agy-plus-quota-pop-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ptmod-agy-plus-quota-pop-metric-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.ptmod-agy-plus-quota-pop-label {
  font-size: 11.5px;
  line-height: 1.25;
  color: var(--muted-foreground, rgba(128,128,128,.9));
  white-space: nowrap;
  flex-shrink: 0;
}
.ptmod-agy-plus-quota-pop-pct {
  font-size: 12.5px;
  line-height: 1.25;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--foreground, inherit);
  white-space: nowrap;
}
.ptmod-agy-plus-quota-pop-meta {
  font-size: 11px;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ptmod-agy-plus-quota-bar {
  width: 100%;
  height: 4px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--foreground, #888) 14%, transparent);
  overflow: hidden;
}
.ptmod-agy-plus-quota-fill {
  display: block;
  height: 100%;
  border-radius: 9999px;
  transition: width 220ms ease;
}
.ptmod-agy-plus-quota-link {
  padding: 6px 0 0;
  border: 0;
  border-top: 1px solid var(--border, rgba(128,128,128,.14));
  background: transparent;
  color: var(--primary, #3a83f7);
  font-size: 11px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
.ptmod-agy-plus-quota-link:hover {
  text-decoration: underline;
}
.ptmod-agy-plus-quota-empty {
  padding: 4px 2px;
  font-size: 11.5px;
  color: var(--muted-foreground, rgba(128,128,128,.85));
}
` : '');
  }

  function normalizeOfficialGroups(rawGroups, observedAt = Date.now()) {
    if (!Array.isArray(rawGroups)) return null;
    const groups = [];
    for (const g of rawGroups) {
      if (!g || typeof g !== 'object') continue;
      const buckets = [];
      for (const b of Array.isArray(g.buckets) ? g.buckets : []) {
        if (!b || b.disabled === true) continue;
        const rawFrac = b?.remaining?.case === 'remainingFraction'
          ? b.remaining.value
          : (typeof b?.remainingFraction === 'number' ? b.remainingFraction : null);
        if (typeof rawFrac !== 'number' || !Number.isFinite(rawFrac)) continue;
        const frac = Math.max(0, Math.min(1, rawFrac));
        let resetAt = null;
        if (!(frac >= 1 && b?.description === '')) {
          const directMs = Number(b?.resetTimeMs);
          if (Number.isFinite(directMs) && directMs > 0) {
            resetAt = Math.floor(directMs);
          } else if (b?.resetTime?.seconds !== undefined && b?.resetTime?.seconds !== null) {
            const sec = Number(b.resetTime.seconds);
            const nanos = Number(b.resetTime.nanos) || 0;
            if (Number.isFinite(sec) && sec > 0) {
              resetAt = Math.floor(sec * 1000 + nanos / 1e6);
            }
          }
        }
        const bucketId = String(b.bucketId || '');
        const win = b.window === 'weekly' || /weekly/i.test(bucketId) ? 'weekly' : '5h';
        buckets.push({
          bucketId,
          window: win,
          remainingPercent: frac * 100,
          resetAt
        });
      }
      if (buckets.length > 0) {
        groups.push({
          displayName: String(g.displayName || ''),
          buckets
        });
      }
    }
    if (!groups.length) return null;
    return {
      observedAt: Number.isFinite(Number(observedAt)) && Number(observedAt) > 0 ? Math.floor(Number(observedAt)) : Date.now(),
      groups
    };
  }

  function isQuotaStore(candidate) {
    if (!candidate || typeof candidate.getState !== 'function' || typeof candidate.subscribe !== 'function') return false;
    try {
      const st = candidate.getState();
      return Boolean(st && typeof st === 'object' && 'modelQuotaApi' in st);
    } catch {
      return false;
    }
  }

  function discoverOfficialQuotaBridge() {
    if (quotaStore && quotaCcs) return { store: quotaStore, ccs: quotaCcs };
    try {
      const rootEl = document.getElementById('root') || document.body?.firstElementChild;
      ctx.walkReactFiber(rootEl, cur => {
        const val = cur.memoizedProps?.value;
        if (!quotaCcs) {
          const ccsCandidate = typeof val?.core?.cloudCodeService?.retrieveUserQuotaSummary === 'function'
            ? val.core.cloudCodeService
            : (typeof val?.cloudCodeService?.retrieveUserQuotaSummary === 'function' ? val.cloudCodeService : null);
          if (ccsCandidate) quotaCcs = ccsCandidate;
        }
        if (!quotaStore) {
          if (isQuotaStore(val?.store)) {
            quotaStore = val.store;
          } else {
            let st = cur.memoizedState;
            let guard = 0;
            while (st && guard++ < 40) {
              const mv = st.memoizedState;
              const cand = mv?.store || mv?.current?.store || (typeof mv?.getState === 'function' ? mv : null);
              if (isQuotaStore(cand)) {
                quotaStore = cand;
                break;
              }
              st = st.next;
            }
          }
        }
        return Boolean(quotaStore && quotaCcs);
      }, 3500);
    } catch {}
    return { store: quotaStore, ccs: quotaCcs };
  }

  function syncFromOfficialStore() {
    if (disposed || !quotaStore) return false;
    try {
      const entry = quotaStore.getState()?.modelQuotaApi?.queries?.all;
      if (!entry || entry.readFailed || entry.data?.readFailed || !Array.isArray(entry.data?.groups)) {
        return false;
      }
      const ts = Number(entry.fulfilledTimeStamp) || 0;
      const groupsRef = entry.data.groups;
      if (ts === lastStoreTs && groupsRef === lastStoreGroupsRef) return false;
      lastStoreTs = ts;
      lastStoreGroupsRef = groupsRef;
      const next = normalizeOfficialGroups(groupsRef, ts || Date.now());
      if (!next) return false;
      if (next.observedAt >= (liveQuotaSnapshot?.observedAt || 0)) {
        liveQuotaSnapshot = next;
        renderUi();
        return true;
      }
    } catch {}
    return false;
  }

  function ensureOfficialStoreSubscribed() {
    discoverOfficialQuotaBridge();
    if (quotaStore && !unsubscribeStore) {
      syncFromOfficialStore();
      try {
        unsubscribeStore = quotaStore.subscribe(() => {
          if (!disposed && isActive()) syncFromOfficialStore();
        });
      } catch {}
    }
  }

  function setRefreshLoading(loading) {
    if (!refreshBtnEl) return;
    if (loading) refreshBtnEl.setAttribute('data-loading', 'true');
    else refreshBtnEl.removeAttribute('data-loading');
    refreshBtnEl.disabled = Boolean(loading);
  }

  function clearSpinStopTimer() {
    if (spinStopTimer) {
      clearTimeout(spinStopTimer);
      spinStopTimer = 0;
    }
  }

  function startRefreshSpin() {
    clearSpinStopTimer();
    if (!spinStartedAt) spinStartedAt = Date.now();
    setRefreshLoading(true);
  }

  function stopRefreshSpin() {
    clearSpinStopTimer();
    if (!spinStartedAt) {
      setRefreshLoading(false);
      return;
    }
    const elapsed = Math.max(0, Date.now() - spinStartedAt);
    const rem = (SPIN_CYCLE_MS - (elapsed % SPIN_CYCLE_MS)) % SPIN_CYCLE_MS;
    if (elapsed >= SPIN_CYCLE_MS && rem < 25) {
      spinStartedAt = 0;
      setRefreshLoading(false);
      return;
    }
    const waitMs = elapsed < SPIN_CYCLE_MS ? (SPIN_CYCLE_MS - elapsed) : rem;
    spinStopTimer = setTimeout(() => {
      spinStopTimer = 0;
      if (refreshInFlight || disposed) return;
      spinStartedAt = 0;
      setRefreshLoading(false);
    }, waitMs);
  }

  function quotaSignature(snap) {
    if (!snap || !Array.isArray(snap.groups)) return '';
    return snap.groups.map(g => {
      const bs = Array.isArray(g?.buckets)
        ? g.buckets.map(b => `${b.window}:${b.remainingPercent}:${b.resetAt || ''}`).sort().join(',')
        : '';
      return `${g?.displayName || ''}[${bs}]`;
    }).join('|');
  }

  function hasExpiredResetBucket(snap) {
    if (!snap || !Array.isArray(snap.groups)) return false;
    const now = Date.now();
    for (const g of snap.groups) {
      for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
        const ts = Number(b?.resetAt || b?.resetTimeMs);
        const pct = Number(b?.remainingPercent);
        if (Number.isFinite(ts) && ts > 0 && ts <= now && Number.isFinite(pct) && pct < 100) {
          return true;
        }
      }
    }
    return false;
  }

  async function refreshLiveQuota({ force = false, autoForce = false } = {}) {
    if (disposed || refreshInFlight || !isActive()) return false;
    const now = Date.now();
    let effectiveForce = Boolean(force);
    if (force) {
      if (now - lastManualForceAt < FORCE_COOLDOWN_MS) return false;
    } else if (autoForce) {
      const expired = hasExpiredResetBucket(getEffectiveQuotaSnapshot());
      const minGap = expired ? EXPIRED_RESET_COOLDOWN_MS : AUTO_FORCE_COOLDOWN_MS;
      if (liveQuotaSnapshot && now - lastAutoForceAt < minGap) return false;
      effectiveForce = true;
    } else if (liveQuotaSnapshot && now - lastSoftRefreshAt < SOFT_COOLDOWN_MS) {
      return false;
    }

    ensureOfficialStoreSubscribed();
    const callFn = typeof quotaCcs?.retrieveUserQuotaSummary === 'function'
      ? () => quotaCcs.retrieveUserQuotaSummary(effectiveForce)
      : (typeof globalThis.__agyNativeAdapter?.retrieveUserQuotaSummary === 'function'
        ? () => globalThis.__agyNativeAdapter.retrieveUserQuotaSummary({ forceRefresh: effectiveForce })
        : null);
    if (!callFn) return false;

    refreshInFlight = true;
    if (force) {
      lastManualForceAt = now;
      lastAutoForceAt = now;
    } else if (effectiveForce) {
      lastAutoForceAt = now;
    } else {
      lastSoftRefreshAt = now;
    }
    startRefreshSpin();
    try {
      const res = await callFn();
      if (disposed) return false;
      const rawGroups = res?.response?.groups || res?.groups;
      const normalized = normalizeOfficialGroups(rawGroups, Date.now());
      if (normalized) {
        if (effectiveForce || !liveQuotaSnapshot || quotaSignature(normalized) !== quotaSignature(liveQuotaSnapshot)) {
          liveQuotaSnapshot = normalized;
          renderUi();
          return true;
        }
      }
    } catch {
      // Keep previous snapshot silently if transient request fails
    } finally {
      refreshInFlight = false;
      stopRefreshSpin();
    }
    return false;
  }

  function getEffectiveQuotaSnapshot() {
    const fallback = ctx.getQuotaSnapshot?.() || null;
    if (!liveQuotaSnapshot) return fallback;
    if (!fallback || !Array.isArray(fallback.groups) || !fallback.groups.length) return liveQuotaSnapshot;
    const liveTs = Number(liveQuotaSnapshot.observedAt) || 0;
    const fallbackTs = Number(fallback.observedAt) || 0;
    return liveTs >= fallbackTs ? liveQuotaSnapshot : fallback;
  }

  function groupIdOf(raw) {
    const name = String(raw || '').trim();
    if (/claude|gpt|3p|sonnet|opus/i.test(name) && !/gemini/i.test(name)) return 'claude';
    if (/gemini/i.test(name)) return 'gemini';
    return name.toLowerCase() || 'gemini';
  }

  function shortGroupName(raw) {
    const gid = groupIdOf(raw);
    if (gid === 'gemini') return 'Gemini';
    if (gid === 'claude') return 'Claude/GPT';
    return String(raw || '').trim() || '模型';
  }

  function getModelSelectorEl() {
    if (observedModelLabelEl && observedModelLabelEl.isConnected) return observedModelLabelEl;
    return document.querySelector('[data-testid="model-selector-trigger-label"]')
      || document.querySelector('[data-testid="model-selector-trigger"]');
  }

  function detectActiveModelGroup() {
    const el = getModelSelectorEl();
    const txt = (el?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt) return detectedModelGroup;
    lastObservedModelText = txt;
    if (/claude|sonnet|opus|gpt|codex|\bo[134]\b/i.test(txt) && !/gemini/i.test(txt)) {
      return 'claude';
    }
    if (/gemini|neon|carbon|hydrogen|helium|flash/i.test(txt)) {
      return 'gemini';
    }
    return detectedModelGroup;
  }

  function disconnectModelLabelObserver() {
    if (modelLabelObserver) {
      modelLabelObserver.disconnect();
      modelLabelObserver = null;
    }
    observedModelLabelEl = null;
  }

  function ensureModelLabelObserver() {
    if (disposed || !isActive() || typeof MutationObserver !== 'function') return;
    if (observedModelLabelEl && observedModelLabelEl.isConnected && modelLabelObserver) return;
    const el = document.querySelector('[data-testid="model-selector-trigger-label"]')
      || document.querySelector('[data-testid="model-selector-trigger"]');
    if (!el) {
      if (observedModelLabelEl) disconnectModelLabelObserver();
      return;
    }
    disconnectModelLabelObserver();
    observedModelLabelEl = el;
    modelLabelObserver = new MutationObserver(() => {
      if (!disposed && isActive()) {
        syncActiveModelGroup({ forceRender: true });
      }
    });
    modelLabelObserver.observe(el, { childList: true, characterData: true, subtree: true });
  }

  function setManualGroup(gid) {
    if (!gid) {
      manualGroupOverride = '';
    } else if (gid === detectedModelGroup) {
      // Clicking back to the active model's own group restores auto-follow seamlessly
      manualGroupOverride = '';
    } else {
      manualGroupOverride = gid;
    }
    renderUi();
  }

  function syncActiveModelGroup({ forceRender = false } = {}) {
    const el = getModelSelectorEl();
    const txt = (el?.textContent || '').replace(/\s+/g, ' ').trim();
    const curRoute = `${location.pathname || ''}${location.search || ''}`;
    const routeChanged = Boolean(lastObservedRoute && curRoute !== lastObservedRoute);
    lastObservedRoute = curRoute;

    const modelTextChanged = Boolean(txt && txt !== lastObservedModelText);
    if (!modelTextChanged && !routeChanged) return false;

    const prevGroup = detectedModelGroup;
    const prevOverride = manualGroupOverride;
    if (modelTextChanged) {
      detectedModelGroup = detectActiveModelGroup();
    }
    // Any explicit model change or conversation/route switch exits temporary override and resumes auto-follow
    manualGroupOverride = '';
    const changed = prevGroup !== detectedModelGroup || prevOverride !== manualGroupOverride;
    if (changed && forceRender) renderUi();
    return changed;
  }

  function pickDisplayedGroup(groups) {
    if (!groups.length) return null;
    const desiredId = manualGroupOverride || detectedModelGroup || 'gemini';
    return groups.find(g => groupIdOf(g.displayName) === desiredId) || groups[0];
  }

  function getBucketPair(group) {
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    const b5h = buckets.find(b => b.window === '5h') || null;
    const bWeek = buckets.find(b => b.window === 'weekly') || null;
    return { b5h, bWeek };
  }

  function clampPct(raw) {
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  }

  function minGroupPct(group) {
    const { b5h, bWeek } = getBucketPair(group);
    const vals = [clampPct(b5h?.remainingPercent), clampPct(bWeek?.remainingPercent)].filter(v => v !== null);
    return vals.length ? Math.min(...vals) : null;
  }

  function ringColor(pct, isInner = false) {
    if (pct === null) return 'var(--border, rgba(128,128,128,.35))';
    if (pct <= 15) return 'var(--error, var(--destructive, #dc2626))';
    if (pct <= 40) return 'var(--warning, #d97706)';
    return isInner
      ? 'color-mix(in srgb, var(--foreground, #888) 48%, transparent)'
      : 'var(--primary, #3a83f7)';
  }

  function barColor(pct) {
    if (pct <= 15) return 'var(--error, var(--destructive, #dc2626))';
    if (pct <= 40) return 'var(--warning, #d97706)';
    return 'var(--primary, #3a83f7)';
  }

  function formatResetCountdown(resetAt) {
    const ts = Number(resetAt);
    if (!Number.isFinite(ts) || ts <= 0) return '未开始计时';
    const diffMs = ts - Date.now();
    if (diffMs <= 0) return '即将重置';
    const totalMin = Math.round(diffMs / 60000);
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `${days}天${hours}小时后`;
    if (hours > 0) return `${hours}小时${mins}分后`;
    return `${Math.max(1, mins)}分钟后`;
  }

  function formatClockTime(resetAt) {
    const ts = Number(resetAt);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    try {
      const d = new Date(ts);
      const pad = n => String(n).padStart(2, '0');
      const now = new Date();
      const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      return sameDay
        ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
        : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return '';
    }
  }

  function openPowertoolsPanel() {
    closePopoverImmediate();
    const trigger = document.querySelector('[data-testid="agy-management-trigger"]');
    if (trigger && typeof trigger.click === 'function') {
      trigger.click();
    }
  }

  function createRefreshIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const p1 = document.createElementNS(NS, 'path');
    p1.setAttribute('d', 'M21 12a9 9 0 1 1-2.64-6.36');
    const p2 = document.createElementNS(NS, 'path');
    p2.setAttribute('d', 'M21 3v6h-6');
    svg.appendChild(p1);
    svg.appendChild(p2);
    return svg;
  }

  function createModelBrandIcon(groupId, size = 13) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ptmod-agy-plus-quota-brand-icon');
    if (groupId === 'gemini') {
      svg.style.color = 'var(--primary, #4285f4)';
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('fill', 'currentColor');
      p.setAttribute('d', 'M12 2C12.3 7.6 16.4 11.7 22 12C16.4 12.3 12.3 16.4 12 22C11.7 16.4 7.6 12.3 2 12C7.6 11.7 11.7 7.6 12 2Z');
      svg.appendChild(p);
    } else if (groupId === 'claude') {
      svg.style.color = '#d97757';
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '2.3');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('d', 'M12 3.2v17.6M3.2 12h17.6M5.8 5.8l12.4 12.4M18.2 5.8L5.8 18.2');
      svg.appendChild(p);
    } else {
      svg.style.color = 'var(--muted-foreground, #888)';
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', '12');
      c.setAttribute('cy', '12');
      c.setAttribute('r', '6');
      c.setAttribute('fill', 'currentColor');
      svg.appendChild(c);
    }
    return svg;
  }

  function createConcentricRingSvg(pct5h, pctWeek) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ptmod-agy-plus-quota-ring-svg');

    const rOuter = 8.2;
    const rInner = 5.0;
    const cOuter = 2 * Math.PI * rOuter;
    const cInner = 2 * Math.PI * rInner;
    const frac5h = pct5h === null ? 0 : pct5h / 100;
    const fracWeek = pctWeek === null ? 0 : pctWeek / 100;

    const addCircle = (r, sw, stroke, extra = {}) => {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', '10');
      c.setAttribute('cy', '10');
      c.setAttribute('r', String(r));
      c.setAttribute('fill', 'none');
      c.setAttribute('stroke', stroke);
      c.setAttribute('stroke-width', String(sw));
      for (const [k, v] of Object.entries(extra)) c.setAttribute(k, String(v));
      svg.appendChild(c);
    };

    const track = 'color-mix(in srgb, var(--foreground, #888) 15%, transparent)';
    addCircle(rOuter, 2.2, track);
    if (pct5h !== null) {
      addCircle(rOuter, 2.2, ringColor(pct5h, false), {
        class: 'ptmod-agy-plus-quota-ring-arc',
        'stroke-linecap': 'round',
        'stroke-dasharray': cOuter.toFixed(2),
        'stroke-dashoffset': (cOuter * (1 - frac5h)).toFixed(2)
      });
    }
    addCircle(rInner, 1.8, track);
    if (pctWeek !== null) {
      addCircle(rInner, 1.8, ringColor(pctWeek, true), {
        class: 'ptmod-agy-plus-quota-ring-arc',
        'stroke-linecap': 'round',
        'stroke-dasharray': cInner.toFixed(2),
        'stroke-dashoffset': (cInner * (1 - fracWeek)).toFixed(2)
      });
    }
    return svg;
  }

  function renderRingContent() {
    if (!ringEl) return;
    const snap = getEffectiveQuotaSnapshot();
    const groups = Array.isArray(snap?.groups) ? snap.groups : [];
    const activeGroup = pickDisplayedGroup(groups);
    const activeId = activeGroup ? groupIdOf(activeGroup.displayName) : (manualGroupOverride || detectedModelGroup || 'gemini');

    const { b5h, bWeek } = getBucketPair(activeGroup);
    const pct5h = clampPct(b5h?.remainingPercent);
    const pctWeek = clampPct(bWeek?.remainingPercent);
    const minPct = minGroupPct(activeGroup);
    const labelText = shortGroupName(activeGroup?.displayName || activeId);
    const pctText = minPct === null ? '--' : `${Math.round(minPct)}%`;

    ringEl.textContent = '';
    ringEl.dataset.group = activeId;
    ringEl.setAttribute('aria-expanded', popoverOpen ? 'true' : 'false');
    ringEl.setAttribute('data-open', popoverOpen ? 'true' : 'false');
    ringEl.title = `${labelText} · 单击切换模型组，悬停查看详情`;
    ringEl.setAttribute(
      'aria-label',
      `${labelText} 额度剩余 ${pctText}（单击切换模型组，悬停查看详情）`
    );

    const nameEl = document.createElement('span');
    nameEl.className = 'ptmod-agy-plus-quota-ring-name';
    nameEl.textContent = labelText;

    const pct = document.createElement('span');
    pct.className = 'ptmod-agy-plus-quota-ring-pct';
    pct.textContent = pctText;

    ringEl.appendChild(createModelBrandIcon(activeId, 13));
    ringEl.appendChild(nameEl);
    ringEl.appendChild(createConcentricRingSvg(pct5h, pctWeek));
    ringEl.appendChild(pct);
  }

  function renderPopoverContent() {
    if (!popoverBodyEl || !popoverModeEl) return;
    const snap = getEffectiveQuotaSnapshot();
    const groups = Array.isArray(snap?.groups) ? snap.groups : [];
    const activeGroup = pickDisplayedGroup(groups);
    const activeId = activeGroup ? groupIdOf(activeGroup.displayName) : (manualGroupOverride || detectedModelGroup || 'gemini');

    if (manualGroupOverride) {
      popoverModeEl.textContent = '临时查看 · 恢复自动';
      popoverModeEl.setAttribute('data-override', 'true');
      popoverModeEl.disabled = false;
      popoverModeEl.title = '点击恢复跟随当前对话模型';
    } else {
      popoverModeEl.textContent = '自动跟随';
      popoverModeEl.setAttribute('data-override', 'false');
      popoverModeEl.disabled = true;
      popoverModeEl.title = '随当前对话模型自动切换，单击胶囊可临时切看另一组';
    }

    popoverBodyEl.textContent = '';
    if (!groups.length) {
      const empty = document.createElement('div');
      empty.className = 'ptmod-agy-plus-quota-empty';
      empty.textContent = '等待额度数据刷新…';
      popoverBodyEl.appendChild(empty);
      return;
    }

    for (const g of groups) {
      const gid = groupIdOf(g.displayName);
      const isSelected = activeGroup && gid === activeId;
      const box = document.createElement('div');
      box.className = 'ptmod-agy-plus-quota-pop-group';
      box.setAttribute('data-active', isSelected ? 'true' : 'false');
      box.addEventListener('click', e => {
        e.stopPropagation();
        setManualGroup(gid);
      });

      const head = document.createElement('div');
      head.className = 'ptmod-agy-plus-quota-pop-group-head';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'ptmod-agy-plus-quota-pop-group-title';
      titleWrap.appendChild(createModelBrandIcon(gid, 14));
      const name = document.createElement('span');
      name.className = 'ptmod-agy-plus-quota-pop-group-name';
      name.textContent = shortGroupName(g.displayName);
      titleWrap.appendChild(name);
      head.appendChild(titleWrap);
      if (isSelected) {
        const tag = document.createElement('span');
        tag.className = 'ptmod-agy-plus-quota-pop-group-tag';
        tag.textContent = '当前';
        head.appendChild(tag);
      }
      box.appendChild(head);

      const { b5h, bWeek } = getBucketPair(g);
      const ordered = [
        { fullLabel: '5h限额', bucket: b5h },
        { fullLabel: '周限额', bucket: bWeek }
      ].filter(x => x.bucket);

      for (const { fullLabel, bucket } of ordered) {
        const pctNum = clampPct(bucket.remainingPercent);
        const pctInt = pctNum === null ? 0 : Math.round(pctNum);
        const pctText = pctNum === null ? '--' : `${pctInt}%`;
        const resetAt = bucket.resetAt || bucket.resetTimeMs;
        const resetCd = formatResetCountdown(resetAt);
        const clock = formatClockTime(resetAt);
        const resetLabel = resetCd.endsWith('重置') ? resetCd : `${resetCd}重置`;
        const metaText = clock
          ? `${resetLabel} · ${clock}`
          : (pctInt >= 100 ? '满额 · 未开始计时' : resetCd);

        const metric = document.createElement('div');
        metric.className = 'ptmod-agy-plus-quota-pop-metric';

        const top = document.createElement('div');
        top.className = 'ptmod-agy-plus-quota-pop-metric-top';
        const left = document.createElement('span');
        left.className = 'ptmod-agy-plus-quota-pop-label';
        left.textContent = fullLabel;
        const right = document.createElement('span');
        right.className = 'ptmod-agy-plus-quota-pop-pct';
        right.textContent = pctText;
        if (pctNum !== null && pctInt <= 40) {
          right.style.color = barColor(pctInt);
        }
        top.appendChild(left);
        top.appendChild(right);

        const bar = document.createElement('div');
        bar.className = 'ptmod-agy-plus-quota-bar';
        const fill = document.createElement('span');
        fill.className = 'ptmod-agy-plus-quota-fill';
        fill.style.width = `${pctInt}%`;
        fill.style.background = barColor(pctInt);
        bar.appendChild(fill);

        const meta = document.createElement('div');
        meta.className = 'ptmod-agy-plus-quota-pop-meta';
        meta.textContent = metaText;

        metric.appendChild(top);
        metric.appendChild(bar);
        metric.appendChild(meta);
        box.appendChild(metric);
      }

      popoverBodyEl.appendChild(box);
    }

    if (document.querySelector('[data-testid="agy-management-trigger"]')) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'ptmod-agy-plus-quota-link';
      link.textContent = '在 Powertools 查看完整用量与曲线 ›';
      link.addEventListener('click', openPowertoolsPanel);
      popoverBodyEl.appendChild(link);
    }
  }

  function renderUi() {
    renderRingContent();
    if (popoverOpen) {
      renderPopoverContent();
      positionPopover();
    }
  }

  function cancelOpenTimer() {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = 0;
    }
  }

  function scheduleOpenPopover() {
    cancelCloseTimer();
    if (popoverOpen) return;
    cancelOpenTimer();
    openTimer = setTimeout(() => {
      openTimer = 0;
      openPopover();
    }, HOVER_OPEN_DELAY_MS);
  }

  function cancelCloseTimer() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = 0;
    }
  }

  function isPointerInsideQuotaUi() {
    try {
      return Boolean(popoverEl?.matches?.(':hover') || ringEl?.matches?.(':hover'));
    } catch {
      return false;
    }
  }

  function scheduleClosePopover() {
    cancelOpenTimer();
    if (!popoverOpen) return;
    cancelCloseTimer();
    closeTimer = setTimeout(() => {
      closeTimer = 0;
      if (isPointerInsideQuotaUi()) return;
      closePopoverImmediate();
    }, HOVER_CLOSE_DELAY_MS);
  }

  function positionPopover() {
    if (!popoverEl || !ringEl || !ringEl.isConnected) return;
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const ringRect = ringEl.getBoundingClientRect();
    const footerRow = ringEl.parentElement;
    const footerRect = footerRow ? footerRow.getBoundingClientRect() : ringRect;
    const anchorTop = Math.min(ringRect.top, footerRect.top);
    const bottomPx = Math.max(8, Math.round(vh - anchorTop + 10));
    const maxHeightPx = Math.max(160, Math.round(anchorTop - 18));

    const sb = ringEl.closest('.bg-sidebar');
    let leftPx;
    let widthPx;
    if (sb) {
      const sbRect = sb.getBoundingClientRect();
      widthPx = Math.max(220, Math.min(264, Math.round(sbRect.width - 16)));
      leftPx = Math.max(8, Math.min(Math.round(sbRect.left + 8), Math.max(8, vw - widthPx - 8)));
    } else {
      widthPx = 248;
      leftPx = Math.max(8, Math.min(Math.round(ringRect.right - widthPx), Math.max(8, vw - widthPx - 8)));
    }

    popoverEl.style.top = 'auto';
    popoverEl.style.bottom = `${bottomPx}px`;
    popoverEl.style.left = `${leftPx}px`;
    popoverEl.style.width = `${widthPx}px`;
    popoverEl.style.maxHeight = `${maxHeightPx}px`;
  }

  function ensurePopover() {
    if (popoverEl && popoverEl.isConnected) return popoverEl;
    const pop = document.createElement('div');
    pop.className = 'ptmod-agy-plus-quota-popover';
    pop.setAttribute(PANEL_ATTR, PANEL_ID);
    pop.setAttribute('data-ptmod-panel', 'sidebar-quota-popover');
    pop.setAttribute('translate', 'no');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '模型额度详情');
    pop.setAttribute('tabindex', '-1');

    const head = document.createElement('div');
    head.className = 'ptmod-agy-plus-quota-pop-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ptmod-agy-plus-quota-pop-title-wrap';
    const title = document.createElement('span');
    title.className = 'ptmod-agy-plus-quota-pop-title';
    title.textContent = '模型额度';
    const mode = document.createElement('button');
    mode.type = 'button';
    mode.className = 'ptmod-agy-plus-quota-pop-mode';
    mode.setAttribute('data-override', 'false');
    mode.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (!manualGroupOverride) return;
      manualGroupOverride = '';
      renderUi();
    });
    titleWrap.appendChild(title);
    titleWrap.appendChild(mode);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'ptmod-agy-plus-quota-refresh';
    refreshBtn.title = '刷新实时额度';
    refreshBtn.setAttribute('aria-label', '刷新实时额度');
    refreshBtn.appendChild(createRefreshIcon());
    refreshBtn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      void refreshLiveQuota({ force: true });
    });

    head.appendChild(titleWrap);
    head.appendChild(refreshBtn);

    const body = document.createElement('div');
    body.className = 'ptmod-agy-plus-quota-pop-groups';

    pop.appendChild(head);
    pop.appendChild(body);
    pop.addEventListener('mouseenter', cancelCloseTimer);
    pop.addEventListener('mouseleave', scheduleClosePopover);
    pop.addEventListener('pointerdown', cancelCloseTimer);
    pop.addEventListener('click', cancelCloseTimer);
    document.body.appendChild(pop);

    popoverEl = pop;
    popoverBodyEl = body;
    popoverModeEl = mode;
    refreshBtnEl = refreshBtn;
    setRefreshLoading(refreshInFlight);
    return pop;
  }

  function openPopover() {
    if (disposed || !isActive() || !ringEl?.isConnected) return;
    cancelOpenTimer();
    cancelCloseTimer();
    popoverOpen = true;
    ensurePopover();
    renderPopoverContent();
    positionPopover();
    ringEl.setAttribute('aria-expanded', 'true');
    ringEl.setAttribute('data-open', 'true');
    void refreshLiveQuota({ autoForce: true });
  }

  function closePopoverImmediate() {
    cancelOpenTimer();
    cancelCloseTimer();
    clearSpinStopTimer();
    spinStartedAt = 0;
    popoverOpen = false;
    if (popoverEl) {
      setRefreshLoading(false);
      popoverEl.remove();
      popoverEl = null;
      popoverBodyEl = null;
      popoverModeEl = null;
      refreshBtnEl = null;
    }
    document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="sidebar-quota-popover"]`).forEach(el => el.remove());
    if (ringEl) {
      ringEl.setAttribute('aria-expanded', 'false');
      ringEl.setAttribute('data-open', 'false');
    }
  }

  function cycleDisplayedGroup() {
    cancelOpenTimer();
    const snap = getEffectiveQuotaSnapshot();
    const groups = Array.isArray(snap?.groups) ? snap.groups : [];
    let nextId;
    if (groups.length < 2) {
      nextId = (manualGroupOverride || detectedModelGroup) === 'gemini' ? 'claude' : 'gemini';
    } else {
      const current = pickDisplayedGroup(groups);
      const curIdx = current ? groups.indexOf(current) : 0;
      const next = groups[(curIdx + 1) % groups.length];
      nextId = groupIdOf(next.displayName);
    }
    setManualGroup(nextId);
    void refreshLiveQuota({ autoForce: true });
  }

  function buildRingButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ptmod-agy-plus-quota-ring';
    btn.setAttribute(PANEL_ATTR, PANEL_ID);
    btn.setAttribute('data-ptmod-panel', 'sidebar-quota');
    btn.setAttribute('translate', 'no');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');

    btn.addEventListener('mouseenter', scheduleOpenPopover);
    btn.addEventListener('mouseleave', scheduleClosePopover);
    btn.addEventListener('focus', () => {
      if (btn.matches?.(':focus-visible')) openPopover();
    });
    btn.addEventListener('blur', event => {
      const next = event?.relatedTarget;
      if (next && (popoverEl?.contains(next) || ringEl?.contains(next))) {
        cancelCloseTimer();
        return;
      }
      if (isPointerInsideQuotaUi()) {
        cancelCloseTimer();
        return;
      }
      scheduleClosePopover();
    });
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      cycleDisplayedGroup();
    });

    ringEl = btn;
    renderRingContent();
    return btn;
  }

  function findSettingsRowAnchor() {
    const settingsBtn = document.querySelector('[data-testid="settings-button"]')
      || [...document.querySelectorAll('aside button, nav button, [role="navigation"] button, .bg-sidebar button')]
        .find(el => ['设置', 'Settings'].includes((el.textContent || '').trim()));
    if (!settingsBtn) return null;
    const row = settingsBtn.parentElement;
    if (row && typeof row.className === 'string' && row.className.includes('flex') && !row.className.includes('flex-col')) {
      return { mode: 'inline', row, settingsBtn };
    }
    return { mode: 'fallback', anchor: row || settingsBtn };
  }

  function unmountUi() {
    closePopoverImmediate();
    document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="sidebar-quota"], [${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="sidebar-quota-fallback"]`).forEach(el => el.remove());
    ringEl = null;
  }

  function ensureMounted() {
    if (disposed) return;
    if (!isActive()) {
      unmountUi();
      return;
    }
    if (ringEl && ringEl.isConnected) return;

    const target = findSettingsRowAnchor();
    if (!target) return;
    unmountUi();
    const btn = buildRingButton();
    if (target.mode === 'inline') {
      target.settingsBtn.insertAdjacentElement('afterend', btn);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'ptmod-agy-plus-quota-fallback-row';
      wrap.setAttribute(PANEL_ATTR, PANEL_ID);
      wrap.setAttribute('data-ptmod-panel', 'sidebar-quota-fallback');
      wrap.appendChild(btn);
      target.anchor.insertAdjacentElement('beforebegin', wrap);
    }
  }

  function scheduleCheck() {
    if (disposed || rafId || !isActive()) return;
    const needMount = !(ringEl && ringEl.isConnected);
    const needLabelObs = !(observedModelLabelEl && observedModelLabelEl.isConnected && modelLabelObserver);
    const curRoute = `${location.pathname || ''}${location.search || ''}`;
    const routeChanged = Boolean(lastObservedRoute && curRoute !== lastObservedRoute);
    if (!needMount && !needLabelObs && !routeChanged) return;
    if (needLabelObs) ensureModelLabelObserver();
    const modelChanged = syncActiveModelGroup({ forceRender: false });
    if (!needMount && !modelChanged) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (disposed || !isActive()) return;
      if (needMount) ensureMounted();
      if (modelChanged) renderUi();
    });
  }

  function onFocusOrVisible() {
    if (disposed || !isActive()) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastFocusRefreshAt < FOCUS_MIN_INTERVAL_MS) return;
    lastFocusRefreshAt = now;
    void refreshLiveQuota({ autoForce: true });
  }

  function onDocumentPointerDown(event) {
    if (!popoverOpen) return;
    const t = event.target;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : null;
    if (
      (popoverEl && (path?.includes(popoverEl) || popoverEl.contains(t))) ||
      (ringEl && (path?.includes(ringEl) || ringEl.contains(t)))
    ) {
      cancelCloseTimer();
      return;
    }
    closePopoverImmediate();
  }

  function onDocumentKeyDown(event) {
    if (event.key === 'Escape' && popoverOpen) {
      closePopoverImmediate();
    }
  }

  return {
    id: 'sidebar-quota',
    mount() {
      disposed = false;
      detectedModelGroup = detectActiveModelGroup();
      lastObservedRoute = `${location.pathname || ''}${location.search || ''}`;
      if (isActive()) {
        ensureStyle();
        ensureMounted();
        ensureModelLabelObserver();
        ensureOfficialStoreSubscribed();
        if (quotaCcs || typeof globalThis.__agyNativeAdapter?.retrieveUserQuotaSummary === 'function') {
          void refreshLiveQuota({ autoForce: true });
        } else {
          initRetryTimer = setTimeout(() => {
            initRetryTimer = 0;
            if (!disposed && isActive()) {
              ensureOfficialStoreSubscribed();
              void refreshLiveQuota({ autoForce: true });
            }
          }, INIT_RETRY_MS);
        }
      }

      abortController = new AbortController();
      const { signal } = abortController;
      document.addEventListener('visibilitychange', onFocusOrVisible, { signal });
      window.addEventListener('focus', onFocusOrVisible, { signal });
      document.addEventListener('pointerdown', onDocumentPointerDown, { capture: true, signal });
      document.addEventListener('keydown', onDocumentKeyDown, { capture: true, signal });
      window.addEventListener('resize', () => { if (popoverOpen) positionPopover(); }, { signal });

      unsubMutations = ctx.subscribeMutations(scheduleCheck);

      pollTimer = setInterval(() => {
        if (!disposed && isActive() && document.visibilityState === 'visible') {
          void refreshLiveQuota({ autoForce: true });
        }
      }, POLL_INTERVAL_MS);

      refreshTimer = setInterval(() => {
        if (!disposed && ringEl?.isConnected) {
          if (hasExpiredResetBucket(getEffectiveQuotaSnapshot())) {
            void refreshLiveQuota({ autoForce: true });
          }
          renderUi();
        }
      }, 60000);
    },
    onSettingsChange() {
      if (!isActive()) {
        if (initRetryTimer) { clearTimeout(initRetryTimer); initRetryTimer = 0; }
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        manualGroupOverride = '';
        lastObservedModelText = '';
        lastObservedRoute = '';
        disconnectModelLabelObserver();
        document.getElementById(STYLE_ID)?.remove();
        unmountUi();
        return;
      }
      ensureStyle();
      const prevModelText = lastObservedModelText;
      const prevRoute = lastObservedRoute;
      const curRoute = `${location.pathname || ''}${location.search || ''}`;
      detectedModelGroup = detectActiveModelGroup();
      if ((prevModelText && lastObservedModelText && prevModelText !== lastObservedModelText)
        || (prevRoute && curRoute !== prevRoute)
        || (manualGroupOverride && manualGroupOverride === detectedModelGroup)) {
        manualGroupOverride = '';
      }
      lastObservedRoute = curRoute;
      ensureMounted();
      ensureModelLabelObserver();
      ensureOfficialStoreSubscribed();
      if (!liveQuotaSnapshot) void refreshLiveQuota({ force: false });
      renderUi();
    },
    onQuotaChange() {
      if (disposed || !isActive()) return;
      ensureMounted();
      renderUi();
    },
    dispose() {
      disposed = true;
      cancelOpenTimer();
      cancelCloseTimer();
      clearSpinStopTimer();
      spinStartedAt = 0;
      if (initRetryTimer) { clearTimeout(initRetryTimer); initRetryTimer = 0; }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
      if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = 0; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (unsubMutations) { unsubMutations(); unsubMutations = null; }
      if (abortController) { abortController.abort(); abortController = null; }
      if (unsubscribeStore) {
        try { unsubscribeStore(); } catch {}
        unsubscribeStore = null;
      }
      quotaStore = null;
      quotaCcs = null;
      lastStoreTs = null;
      lastStoreGroupsRef = null;
      liveQuotaSnapshot = null;
      refreshInFlight = false;
      lastSoftRefreshAt = 0;
      lastAutoForceAt = 0;
      lastManualForceAt = 0;
      lastFocusRefreshAt = 0;
      manualGroupOverride = '';
      lastObservedModelText = '';
      lastObservedRoute = '';
      disconnectModelLabelObserver();
      document.getElementById(STYLE_ID)?.remove();
      unmountUi();
    }
  };
}
