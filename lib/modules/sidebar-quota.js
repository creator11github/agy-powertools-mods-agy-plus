// Agy++ Module: Permanent Sidebar Bottom Quota Widget (above Settings button)
// Subscribes directly to Antigravity's official Redux modelQuotaApi store and
// gently refreshes via cloudCodeService.retrieveUserQuotaSummary so values stay
// 100% consistent with the official quota UI in real time, falling back to
// Powertools' read-only quota-snapshots.json only during cold start.

export function createSidebarQuotaModule(ctx) {
  const STYLE_ID = 'ptmod-agy-plus-sidebar-quota-style';
  const PANEL_ATTR = ctx.AGY_PANEL_ATTR || 'data-agy-ext-root';
  const PANEL_ID = ctx.AGY_PANEL_ID || 'agy-powertools-mods-agy-plus';
  const POLL_INTERVAL_MS = 35000;
  const FOCUS_MIN_INTERVAL_MS = 15000;
  const SOFT_COOLDOWN_MS = 10000;
  const FORCE_COOLDOWN_MS = 5000;
  const INIT_RETRY_MS = 2500;

  let unsubMutations = null;
  let abortController = null;
  let rafId = 0;
  let refreshTimer = 0;
  let pollTimer = 0;
  let initRetryTimer = 0;
  let cardEl = null;
  let bodyEl = null;
  let refreshBtnEl = null;
  let expandedGroupKey = '';
  let disposed = false;

  // Official live quota bridge state
  let quotaStore = null;
  let quotaCcs = null;
  let unsubscribeStore = null;
  let lastStoreTs = null;
  let lastStoreGroupsRef = null;
  let liveQuotaSnapshot = null;
  let refreshInFlight = false;
  let lastSoftRefreshAt = 0;
  let lastForceRefreshAt = 0;
  let lastFocusRefreshAt = 0;

  function isActive() {
    const s = ctx.getSettings();
    return Boolean(s.enabled && s.sidebarQuotaEnabled);
  }

  function ensureStyle() {
    ctx.ensureStyleTag(STYLE_ID, isActive() ? `
/* Hide duplicate quota section in right Overview while sidebar bottom widget is active */
[data-agy-powertools-root="overview-quota"] {
  display: none !important;
}
.ptmod-agy-plus-quota-card {
  margin: 2px 8px 0;
  padding: 8px 4px 2px;
  border-top: 1px solid var(--sidebar-border, var(--border, rgba(128,128,128,.16)));
  background: transparent;
  color: var(--sidebar-foreground, var(--foreground, inherit));
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-sizing: border-box;
  flex-shrink: 0;
  user-select: none;
}
.ptmod-agy-plus-quota-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px 2px;
  font-size: 11px;
  line-height: 1.25;
  color: var(--muted-foreground, rgba(128,128,128,.85));
}
.ptmod-agy-plus-quota-refresh {
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 5px;
  padding: 0;
  background: transparent;
  color: var(--muted-foreground, rgba(128,128,128,.85));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease;
}
.ptmod-agy-plus-quota-refresh:hover {
  color: var(--sidebar-foreground, var(--foreground, inherit));
  background: var(--sidebar-muted, color-mix(in srgb, var(--foreground, #888) 8%, transparent));
}
@keyframes ptmod-agy-plus-quota-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.ptmod-agy-plus-quota-refresh[data-loading="true"] svg {
  animation: ptmod-agy-plus-quota-spin 0.85s linear infinite;
}
.ptmod-agy-plus-quota-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ptmod-agy-plus-quota-item {
  display: flex;
  flex-direction: column;
  border-radius: 7px;
  transition: background-color 120ms ease;
}
.ptmod-agy-plus-quota-row {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 4px;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  cursor: pointer;
  color: inherit;
  font: inherit;
  text-align: left;
  transition: background-color 120ms ease;
}
.ptmod-agy-plus-quota-row:hover {
  background: var(--sidebar-muted, color-mix(in srgb, var(--foreground, #888) 7%, transparent));
}
.ptmod-agy-plus-quota-name {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  color: var(--sidebar-foreground, var(--foreground, inherit));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1 1 auto;
}
.ptmod-agy-plus-quota-metrics {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}
.ptmod-agy-plus-quota-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 52px;
}
.ptmod-agy-plus-quota-metric-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px;
  font-size: 10.5px;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}
.ptmod-agy-plus-quota-win {
  color: var(--muted-foreground, rgba(128,128,128,.85));
}
.ptmod-agy-plus-quota-pct {
  font-weight: 600;
  color: var(--sidebar-foreground, var(--foreground, inherit));
}
.ptmod-agy-plus-quota-bar {
  width: 100%;
  height: 3px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--foreground, #888) 14%, transparent);
  overflow: hidden;
}
.ptmod-agy-plus-quota-fill {
  height: 100%;
  border-radius: 9999px;
  transition: width 220ms ease;
}
.ptmod-agy-plus-quota-detail {
  margin: 2px 4px 4px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--sidebar-border, var(--border, rgba(128,128,128,.16)));
  background: var(--card, var(--background, transparent));
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  line-height: 1.35;
  color: var(--muted-foreground, rgba(128,128,128,.9));
}
.ptmod-agy-plus-quota-detail-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}
.ptmod-agy-plus-quota-detail-strong {
  color: var(--foreground, inherit);
  font-weight: 500;
}
.ptmod-agy-plus-quota-link {
  margin-top: 2px;
  padding: 2px 0 0;
  border: 0;
  border-top: 1px solid var(--border, rgba(128,128,128,.12));
  background: transparent;
  color: var(--primary, #3a83f7);
  font-size: 11px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}
.ptmod-agy-plus-quota-link:hover {
  text-decoration: underline;
}
.ptmod-agy-plus-quota-empty {
  padding: 2px 4px;
  font-size: 11px;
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
          remainingPercent: Number((frac * 100).toFixed(1)),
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
        renderQuotaRows();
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

  async function refreshLiveQuota({ force = false } = {}) {
    if (disposed || refreshInFlight || !isActive()) return false;
    const now = Date.now();
    if (force) {
      if (now - lastForceRefreshAt < FORCE_COOLDOWN_MS) return false;
    } else if (liveQuotaSnapshot && now - lastSoftRefreshAt < SOFT_COOLDOWN_MS) {
      return false;
    }

    ensureOfficialStoreSubscribed();
    const callFn = typeof quotaCcs?.retrieveUserQuotaSummary === 'function'
      ? () => quotaCcs.retrieveUserQuotaSummary(Boolean(force))
      : (typeof globalThis.__agyNativeAdapter?.retrieveUserQuotaSummary === 'function'
        ? () => globalThis.__agyNativeAdapter.retrieveUserQuotaSummary({ forceRefresh: Boolean(force) })
        : null);
    if (!callFn) return false;

    refreshInFlight = true;
    if (force) lastForceRefreshAt = now;
    else lastSoftRefreshAt = now;
    setRefreshLoading(true);
    try {
      const res = await callFn();
      if (disposed) return false;
      const rawGroups = res?.response?.groups || res?.groups;
      const normalized = normalizeOfficialGroups(rawGroups, Date.now());
      if (normalized) {
        liveQuotaSnapshot = normalized;
        renderQuotaRows();
        return true;
      }
    } catch {
      // Keep previous snapshot silently if transient request fails
    } finally {
      refreshInFlight = false;
      setRefreshLoading(false);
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

  function shortGroupName(raw) {
    const name = String(raw || '').trim();
    if (/gemini/i.test(name)) return 'Gemini';
    if (/claude|gpt|3p/i.test(name)) return 'Claude/GPT';
    return name || '模型';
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

  function barColor(pct) {
    if (pct <= 15) return 'var(--error, var(--destructive, #dc2626))';
    if (pct <= 40) return 'var(--warning, #d97706)';
    return 'var(--primary, #3a83f7)';
  }

  function openPowertoolsPanel() {
    const trigger = document.querySelector('[data-testid="agy-management-trigger"]');
    if (trigger && typeof trigger.click === 'function') {
      trigger.click();
    }
  }

  function createRefreshIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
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

  function renderQuotaRows() {
    if (!bodyEl) return;
    const snap = getEffectiveQuotaSnapshot();
    const groups = Array.isArray(snap?.groups) ? snap.groups : [];

    bodyEl.textContent = '';
    if (!groups.length) {
      const empty = document.createElement('div');
      empty.className = 'ptmod-agy-plus-quota-empty';
      empty.textContent = '等待额度数据刷新…';
      bodyEl.appendChild(empty);
      return;
    }

    for (const g of groups) {
      const groupKey = String(g.displayName || shortGroupName(g.displayName));
      const item = document.createElement('div');
      item.className = 'ptmod-agy-plus-quota-item';

      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ptmod-agy-plus-quota-row';
      row.setAttribute('aria-expanded', expandedGroupKey === groupKey ? 'true' : 'false');
      row.addEventListener('click', () => {
        const opening = expandedGroupKey !== groupKey;
        expandedGroupKey = opening ? groupKey : '';
        renderQuotaRows();
        if (opening) void refreshLiveQuota({ force: false });
      });

      const nameEl = document.createElement('span');
      nameEl.className = 'ptmod-agy-plus-quota-name';
      nameEl.textContent = shortGroupName(g.displayName);
      nameEl.title = `${String(g.displayName || '')}（点击展开重置详情）`;

      const metricsEl = document.createElement('span');
      metricsEl.className = 'ptmod-agy-plus-quota-metrics';

      const buckets = Array.isArray(g.buckets) ? g.buckets : [];
      const b5h = buckets.find(b => b.window === '5h');
      const bWeek = buckets.find(b => b.window === 'weekly');
      const ordered = [
        { label: '5h', fullLabel: '5 小时限额', bucket: b5h },
        { label: '周', fullLabel: '周限额', bucket: bWeek }
      ].filter(x => x.bucket);

      for (const { label, fullLabel, bucket } of ordered) {
        const pctRaw = Number(bucket.remainingPercent);
        const pct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, Math.round(pctRaw))) : 0;
        const metric = document.createElement('span');
        metric.className = 'ptmod-agy-plus-quota-metric';
        const resetText = formatResetCountdown(bucket.resetAt || bucket.resetTimeMs);
        metric.title = `${shortGroupName(g.displayName)} ${fullLabel}剩余 ${pct}%（${resetText}）`;

        const top = document.createElement('span');
        top.className = 'ptmod-agy-plus-quota-metric-top';
        const winSpan = document.createElement('span');
        winSpan.className = 'ptmod-agy-plus-quota-win';
        winSpan.textContent = label;
        const pctSpan = document.createElement('span');
        pctSpan.className = 'ptmod-agy-plus-quota-pct';
        pctSpan.textContent = `${pct}%`;
        top.appendChild(winSpan);
        top.appendChild(pctSpan);

        const bar = document.createElement('span');
        bar.className = 'ptmod-agy-plus-quota-bar';
        const fill = document.createElement('span');
        fill.className = 'ptmod-agy-plus-quota-fill';
        fill.style.display = 'block';
        fill.style.width = `${pct}%`;
        fill.style.background = barColor(pct);
        bar.appendChild(fill);

        metric.appendChild(top);
        metric.appendChild(bar);
        metricsEl.appendChild(metric);
      }

      row.appendChild(nameEl);
      row.appendChild(metricsEl);
      item.appendChild(row);

      if (expandedGroupKey === groupKey) {
        const detail = document.createElement('div');
        detail.className = 'ptmod-agy-plus-quota-detail';
        for (const { fullLabel, bucket } of ordered) {
          const pctRaw = Number(bucket.remainingPercent);
          const pctText = Number.isFinite(pctRaw) ? `${pctRaw.toFixed(1)}%` : '--';
          const resetAt = bucket.resetAt || bucket.resetTimeMs;
          const resetCd = formatResetCountdown(resetAt);
          const clock = formatClockTime(resetAt);

          const line = document.createElement('div');
          line.className = 'ptmod-agy-plus-quota-detail-line';
          const left = document.createElement('span');
          left.textContent = fullLabel;
          const right = document.createElement('span');
          right.className = 'ptmod-agy-plus-quota-detail-strong';
          right.textContent = clock ? `${pctText} · ${resetCd} (${clock})` : `${pctText} · ${resetCd}`;
          line.appendChild(left);
          line.appendChild(right);
          detail.appendChild(line);
        }

        if (document.querySelector('[data-testid="agy-management-trigger"]')) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'ptmod-agy-plus-quota-link';
          link.textContent = '在 Powertools 查看完整用量与曲线 ›';
          link.addEventListener('click', openPowertoolsPanel);
          detail.appendChild(link);
        }

        item.appendChild(detail);
      }

      bodyEl.appendChild(item);
    }
  }

  function buildCard() {
    const card = document.createElement('div');
    card.className = 'ptmod-agy-plus-quota-card';
    card.setAttribute(PANEL_ATTR, PANEL_ID);
    card.setAttribute('data-ptmod-panel', 'sidebar-quota');
    card.setAttribute('translate', 'no');

    const head = document.createElement('div');
    head.className = 'ptmod-agy-plus-quota-head';
    const title = document.createElement('span');
    title.textContent = '当前额度';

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

    head.appendChild(title);
    head.appendChild(refreshBtn);

    const rows = document.createElement('div');
    rows.className = 'ptmod-agy-plus-quota-rows';

    card.appendChild(head);
    card.appendChild(rows);
    cardEl = card;
    bodyEl = rows;
    refreshBtnEl = refreshBtn;
    setRefreshLoading(refreshInFlight);
    renderQuotaRows();
    return card;
  }

  function findSidebarFooterAnchor() {
    const settingsBtn = document.querySelector('[data-testid="settings-button"]')
      || [...document.querySelectorAll('aside button, nav button, [role="navigation"] button, .bg-sidebar button')]
        .find(el => ['设置', 'Settings'].includes((el.textContent || '').trim()));
    if (!settingsBtn) return null;

    let cur = settingsBtn;
    for (let i = 0; i < 4 && cur; i++) {
      const parent = cur.parentElement;
      if (parent && typeof parent.className === 'string' && parent.className.includes('bg-sidebar') && parent.className.includes('flex-col')) {
        return cur;
      }
      cur = parent;
    }
    return settingsBtn.parentElement || settingsBtn;
  }

  function unmountCard() {
    document.querySelectorAll(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="sidebar-quota"]`).forEach(el => el.remove());
    cardEl = null;
    bodyEl = null;
    refreshBtnEl = null;
  }

  function ensureMounted() {
    if (disposed) return;
    if (!isActive()) {
      unmountCard();
      return;
    }
    // O(1) short-circuit when already mounted and connected
    if (cardEl && cardEl.isConnected) return;
    const existing = document.querySelector(`[${PANEL_ATTR}="${PANEL_ID}"][data-ptmod-panel="sidebar-quota"]`);
    if (existing && existing.isConnected && existing === cardEl) {
      return;
    }
    const anchor = findSidebarFooterAnchor();
    if (!anchor) return;
    if (existing) existing.remove();
    const card = buildCard();
    anchor.insertAdjacentElement('beforebegin', card);
  }

  function scheduleCheck() {
    if (disposed || rafId || !isActive() || (cardEl && cardEl.isConnected)) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      ensureMounted();
    });
  }

  function onFocusOrVisible() {
    if (disposed || !isActive()) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastFocusRefreshAt < FOCUS_MIN_INTERVAL_MS) return;
    lastFocusRefreshAt = now;
    void refreshLiveQuota({ force: false });
  }

  return {
    id: 'sidebar-quota',
    mount() {
      disposed = false;
      ensureStyle();
      ensureMounted();
      ensureOfficialStoreSubscribed();
      if (isActive()) {
        if (quotaCcs || typeof globalThis.__agyNativeAdapter?.retrieveUserQuotaSummary === 'function') {
          void refreshLiveQuota({ force: false });
        } else {
          initRetryTimer = setTimeout(() => {
            initRetryTimer = 0;
            if (!disposed && isActive()) {
              ensureOfficialStoreSubscribed();
              void refreshLiveQuota({ force: false });
            }
          }, INIT_RETRY_MS);
        }
      }

      abortController = new AbortController();
      const { signal } = abortController;
      document.addEventListener('visibilitychange', onFocusOrVisible, { signal });
      window.addEventListener('focus', onFocusOrVisible, { signal });

      unsubMutations = ctx.subscribeMutations(scheduleCheck);

      pollTimer = setInterval(() => {
        if (!disposed && isActive() && document.visibilityState === 'visible') {
          void refreshLiveQuota({ force: false });
        }
      }, POLL_INTERVAL_MS);

      refreshTimer = setInterval(() => {
        if (!disposed && cardEl?.isConnected) renderQuotaRows();
      }, 60000);
    },
    onSettingsChange() {
      ensureStyle();
      ensureMounted();
      if (isActive()) {
        ensureOfficialStoreSubscribed();
        if (!liveQuotaSnapshot) void refreshLiveQuota({ force: false });
      }
      renderQuotaRows();
    },
    onQuotaChange() {
      ensureMounted();
      renderQuotaRows();
    },
    dispose() {
      disposed = true;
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
      document.getElementById(STYLE_ID)?.remove();
      unmountCard();
    }
  };
}
