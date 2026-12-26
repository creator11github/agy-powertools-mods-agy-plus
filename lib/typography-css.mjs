import { clampFontSize } from './settings.mjs';

export const TYPOGRAPHY_STYLE_ID = 'ptmod-agy-plus-typography';

/**
 * Build typography-only CSS for Antigravity 2.0.
 * Strictly adjusts font sizes & line heights (never overrides color/theme tokens),
 * and excludes embedded terminals (.xterm) and icon fonts.
 */
export function buildTypographyCss(settings = {}) {
  if (settings.enabled === false || settings.typographyEnabled === false) return '';

  const sans = clampFontSize(settings.sansFontSize, 'sans');
  const code = clampFontSize(settings.codeFontSize, 'code');
  const uiSm = Math.round(Math.max(11, sans - 1.5) * 2) / 2;
  const uiXs = Math.round(Math.max(10.5, sans - 3) * 2) / 2;

  return `/* Agy++ Codex-style Typography (Font sizes only; preserves native Antigravity colors) */
:root {
  --ptmod-sans-size: ${sans}px;
  --ptmod-code-size: ${code}px;
  --ptmod-ui-sm-size: ${uiSm}px;
  --ptmod-ui-xs-size: ${uiXs}px;
  --ptmod-line-height: 1.5;
  --ptmod-code-line-height: 1.45;
}

:root,
body,
body[data-agy-theme] {
  --text-base: var(--ptmod-sans-size) !important;
  --text-sm: var(--ptmod-ui-sm-size) !important;
  --text-xs: var(--ptmod-ui-xs-size) !important;
}

/* Conversation prose, user messages, and composer input */
[data-testid="agent-response"] [data-markdown-root],
[data-testid="agent-response"] [data-markdown-root] :is(p, li, blockquote, td, th, .text-base),
[data-testid="user-input-step"] [data-testid="user-message-bubble"],
[data-testid="user-input-step"] .text-base,
.surface-composer-card [contenteditable="true"] {
  font-size: var(--ptmod-sans-size) !important;
  line-height: var(--ptmod-line-height) !important;
}

/* Proportional Markdown headings inside conversation responses */
[data-testid="agent-response"] [data-markdown-root] h1 {
  font-size: calc(var(--ptmod-sans-size) * 1.35) !important;
  line-height: 1.35 !important;
}
[data-testid="agent-response"] [data-markdown-root] h2 {
  font-size: calc(var(--ptmod-sans-size) * 1.2) !important;
  line-height: 1.38 !important;
}
[data-testid="agent-response"] [data-markdown-root] h3 {
  font-size: calc(var(--ptmod-sans-size) * 1.08) !important;
  line-height: 1.42 !important;
}

/* Code blocks and inline code (explicitly excludes .xterm and icon fonts) */
[data-testid="agent-response"] [data-markdown-root] :is(pre, code, kbd, samp):not(.xterm, .xterm *, .google-symbols, .codicon, [class*="material-symbols"]),
[data-testid="user-input-step"] :is(pre, code, kbd, samp):not(.xterm, .xterm *, .google-symbols, .codicon, [class*="material-symbols"]),
.code-block:not(.xterm, .xterm *),
.code-block code:not(.xterm, .xterm *) {
  font-size: var(--ptmod-code-size) !important;
  line-height: var(--ptmod-code-line-height) !important;
}

/* Decouple left sidebar typography from right-pane prose font size */
.bg-sidebar:has([data-testid="conversation-list-sidebar"]) {
  --text-base: 13.5px !important;
  --text-sm: 12.5px !important;
  --text-xs: 11.5px !important;
  font-size: 13.5px !important;
  line-height: 1.38 !important;
}

/* Scope reset so Powertools compact UI & popovers keep native proportions */
[data-agy-powertools-root],
[data-agy-management-page],
.agy-metrics-menu,
.agy-composer-label {
  --text-base: 14px !important;
  --text-sm: 13px !important;
  --text-xs: 12px !important;
}
`;
}
