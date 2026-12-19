// Agy++ Module: Typography CSS Sync
// Strictly syncs fine-grained sans/code font-size CSS without touching theme colors.

export function createTypographyModule(ctx) {
  const STYLE_ID = ctx.TYPOGRAPHY_STYLE_ID || 'ptmod-agy-plus-typography';

  function apply() {
    ctx.ensureStyleTag(STYLE_ID, ctx.buildTypographyCss(ctx.getSettings()));
  }

  return {
    id: 'typography',
    mount() {
      apply();
    },
    onSettingsChange() {
      apply();
    },
    dispose() {
      document.getElementById(STYLE_ID)?.remove();
    }
  };
}
