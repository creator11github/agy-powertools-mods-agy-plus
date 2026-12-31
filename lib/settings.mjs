export const PLUGIN_ID = 'agy-powertools-mods-agy-plus';

export const NON_TEXT_MODEL_RE = /(?:banana|imagen|veo|lyria|tts|whisper|embedding|embed)/i;

export const FONT_BOUNDS = Object.freeze({
  sans: { min: 11, max: 22, step: 0.5, default: 15 },
  code: { min: 10, max: 20, step: 0.5, default: 13 }
});

const PROVIDER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function isValidTitleModel(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return true;
  const sep = trimmed.indexOf('::');
  if (sep <= 0) return false;
  const providerId = trimmed.slice(0, sep).trim();
  const model = trimmed.slice(sep + 2).trim();
  if (!PROVIDER_ID_RE.test(providerId)) return false;
  if (!model || model.length > 160 || CONTROL_CHAR_RE.test(model)) return false;
  return true;
}

export function isValidMarketplaceTranslateModel(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed === 'google') return true;
  return isValidTitleModel(trimmed);
}

export const BETTER_UI_PALETTE_IDS = Object.freeze(['blue', 'green', 'yellow', 'red', 'pink', 'purple', 'gray']);

export const BETTER_UI_BOUNDS = Object.freeze({
  projectRadiusPx: { min: 0, max: 20, default: 8 },
  projectBorderPx: { min: 0, max: 3, default: 1 },
  projectHoverAlpha: { min: 0, max: 30, default: 8 },
  convBarPx: { min: 0, max: 6, default: 0 },
  convBgAlpha: { min: 0, max: 30, default: 8 },
  convHoverAlpha: { min: 0, max: 40, default: 12 },
  convSelectedAlpha: { min: 0, max: 50, default: 16 }
});

export const DEFAULT_BETTER_UI = Object.freeze({
  projectColoringEnabled: true,
  conversationColoringEnabled: true,
  autoProjectColoring: true,
  projectColors: Object.freeze({}),
  autoProjectColors: Object.freeze({}),
  projectRadiusPx: BETTER_UI_BOUNDS.projectRadiusPx.default,
  projectBorderPx: BETTER_UI_BOUNDS.projectBorderPx.default,
  projectHoverAlpha: BETTER_UI_BOUNDS.projectHoverAlpha.default,
  convBarPx: BETTER_UI_BOUNDS.convBarPx.default,
  convBgAlpha: BETTER_UI_BOUNDS.convBgAlpha.default,
  convHoverAlpha: BETTER_UI_BOUNDS.convHoverAlpha.default,
  convSelectedAlpha: BETTER_UI_BOUNDS.convSelectedAlpha.default,
  titleRegeneratorEnabled: true,
  titleModel: '',
  uiPolishEnabled: true,
  marketplaceTranslateEnabled: true,
  marketplaceTranslateModel: ''
});

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  typographyEnabled: true,
  sansFontSize: FONT_BOUNDS.sans.default,
  codeFontSize: FONT_BOUNDS.code.default,
  sidebarQuotaEnabled: true,
  // Unified Codex edit experience toggle (compact context menu + suppress blank copy + Ctrl+V plain / Ctrl+Shift+V rich->MD)
  codexEditExperienceEnabled: true,
  betterUi: DEFAULT_BETTER_UI
});

export function clampFontSize(value, kind = 'sans') {
  const bounds = kind === 'code' ? FONT_BOUNDS.code : FONT_BOUNDS.sans;
  const num = Number(value);
  if (!Number.isFinite(num)) return bounds.default;
  const clamped = Math.min(bounds.max, Math.max(bounds.min, num));
  return Math.round(clamped / bounds.step) * bounds.step;
}

function clampInt(value, key) {
  const b = BETTER_UI_BOUNDS[key];
  const num = Number(value);
  if (!Number.isFinite(num)) return b.default;
  return Math.min(b.max, Math.max(b.min, Math.round(num)));
}

function sanitizeColorMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length > 0 && k.length <= 200 && typeof v === 'string') {
      const trimmed = v.trim().toLowerCase();
      if (trimmed === 'none' || BETTER_UI_PALETTE_IDS.includes(trimmed) || /^#[0-9a-f]{6}$/.test(trimmed)) {
        out[k] = trimmed;
      }
    }
  }
  return out;
}

function sanitizeAutoColorMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length > 0 && k.length <= 200 && typeof v === 'string') {
      const trimmed = v.trim().toLowerCase();
      if (BETTER_UI_PALETTE_IDS.includes(trimmed)) {
        out[k] = trimmed;
      }
    }
  }
  return out;
}

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawBetter = src.betterUi && typeof src.betterUi === 'object' && !Array.isArray(src.betterUi) ? src.betterUi : {};

  // Migrate legacy split edit toggles gracefully if codexEditExperienceEnabled is absent
  let editExp = DEFAULT_SETTINGS.codexEditExperienceEnabled;
  if (typeof src.codexEditExperienceEnabled === 'boolean') {
    editExp = src.codexEditExperienceEnabled;
  } else if (typeof src.codexContextMenuEnabled === 'boolean' || typeof src.pasteModeEnabled === 'boolean') {
    editExp = Boolean(src.codexContextMenuEnabled ?? true) || Boolean(src.pasteModeEnabled ?? true);
  }

  const titleModel = isValidTitleModel(rawBetter.titleModel) ? rawBetter.titleModel.trim() : DEFAULT_BETTER_UI.titleModel;
  const marketplaceTranslateModel = isValidMarketplaceTranslateModel(rawBetter.marketplaceTranslateModel)
    ? rawBetter.marketplaceTranslateModel.trim()
    : DEFAULT_BETTER_UI.marketplaceTranslateModel;

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
    typographyEnabled: typeof src.typographyEnabled === 'boolean' ? src.typographyEnabled : DEFAULT_SETTINGS.typographyEnabled,
    sansFontSize: clampFontSize(src.sansFontSize, 'sans'),
    codeFontSize: clampFontSize(src.codeFontSize, 'code'),
    sidebarQuotaEnabled: typeof src.sidebarQuotaEnabled === 'boolean' ? src.sidebarQuotaEnabled : DEFAULT_SETTINGS.sidebarQuotaEnabled,
    codexEditExperienceEnabled: editExp,
    betterUi: {
      projectColoringEnabled: typeof rawBetter.projectColoringEnabled === 'boolean'
        ? rawBetter.projectColoringEnabled
        : DEFAULT_BETTER_UI.projectColoringEnabled,
      conversationColoringEnabled: typeof rawBetter.conversationColoringEnabled === 'boolean'
        ? rawBetter.conversationColoringEnabled
        : DEFAULT_BETTER_UI.conversationColoringEnabled,
      autoProjectColoring: typeof rawBetter.autoProjectColoring === 'boolean'
        ? rawBetter.autoProjectColoring
        : DEFAULT_BETTER_UI.autoProjectColoring,
      projectColors: sanitizeColorMap(rawBetter.projectColors),
      autoProjectColors: sanitizeAutoColorMap(rawBetter.autoProjectColors),
      projectRadiusPx: clampInt(rawBetter.projectRadiusPx, 'projectRadiusPx'),
      projectBorderPx: clampInt(rawBetter.projectBorderPx, 'projectBorderPx'),
      projectHoverAlpha: clampInt(rawBetter.projectHoverAlpha, 'projectHoverAlpha'),
      convBarPx: clampInt(rawBetter.convBarPx, 'convBarPx'),
      convBgAlpha: clampInt(rawBetter.convBgAlpha, 'convBgAlpha'),
      convHoverAlpha: clampInt(rawBetter.convHoverAlpha, 'convHoverAlpha'),
      convSelectedAlpha: clampInt(rawBetter.convSelectedAlpha, 'convSelectedAlpha'),
      titleRegeneratorEnabled: typeof rawBetter.titleRegeneratorEnabled === 'boolean'
        ? rawBetter.titleRegeneratorEnabled
        : DEFAULT_BETTER_UI.titleRegeneratorEnabled,
      titleModel,
      uiPolishEnabled: typeof rawBetter.uiPolishEnabled === 'boolean'
        ? rawBetter.uiPolishEnabled
        : DEFAULT_BETTER_UI.uiPolishEnabled,
      marketplaceTranslateEnabled: typeof rawBetter.marketplaceTranslateEnabled === 'boolean'
        ? rawBetter.marketplaceTranslateEnabled
        : DEFAULT_BETTER_UI.marketplaceTranslateEnabled,
      marketplaceTranslateModel
    }
  };
}
