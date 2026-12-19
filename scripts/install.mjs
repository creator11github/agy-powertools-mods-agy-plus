import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ID = 'agy-powertools-mods-agy-plus';
const PT_PLUGIN_ID = 'agy-powertools';
const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(__filename), '..');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const SKIP_CUSTOM_I18N = args.has('--no-custom-i18n');

const GEMINI_ROOT = join(homedir(), '.gemini');
const PLUGINS_DIR = join(GEMINI_ROOT, 'config', 'plugins');
const TARGET_PLUGIN_DIR = join(PLUGINS_DIR, PLUGIN_ID);
const CONFIG_PATH = join(GEMINI_ROOT, 'config', 'config.json');
const PT_PLUGIN_DIR = join(PLUGINS_DIR, PT_PLUGIN_ID);
const PT_DATA_DIR = join(GEMINI_ROOT, 'antigravity', 'plugin_data', PT_PLUGIN_ID);
const PT_CUSTOM_I18N_PATH = join(PT_DATA_DIR, 'custom-i18n.json');
const PRESET_CUSTOM_I18N_PATH = join(REPO_ROOT, 'data', 'custom-i18n.preset.json');

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function sameDir(a, b) {
  if (!existsSync(a) || !existsSync(b)) return false;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a).toLowerCase() === resolve(b).toLowerCase();
  }
}

function shouldCopyEntry(srcPath) {
  const name = basename(srcPath);
  if (name === '.git' || name === '.github' || name === 'node_modules' || name === 'coverage' || name === '.vscode') {
    return false;
  }
  if (name.endsWith('.tmp') || name.endsWith('.bak') || name.endsWith('.log')) {
    return false;
  }
  if (name === '.DS_Store' || name === 'Thumbs.db') {
    return false;
  }
  return true;
}

function mergePresetCustomI18n() {
  if (SKIP_CUSTOM_I18N) {
    console.log('ℹ️ 已跳过合并 Powertools 预设词表（--no-custom-i18n）。');
    return;
  }
  if (!existsSync(PRESET_CUSTOM_I18N_PATH)) {
    console.log('ℹ️ 未找到 data/custom-i18n.preset.json，跳过词表合并。');
    return;
  }
  const hasPowertools = existsSync(PT_PLUGIN_DIR) || existsSync(PT_CUSTOM_I18N_PATH);
  if (!hasPowertools) {
    console.log('ℹ️ 未检测到 agy-powertools，跳过 custom-i18n.json 合并。');
    return;
  }

  let preset;
  try {
    preset = JSON.parse(readFileSync(PRESET_CUSTOM_I18N_PATH, 'utf8'));
  } catch (err) {
    console.warn(`⚠️ 读取预设词表失败，已跳过合并: ${err?.message || err}`);
    return;
  }
  const presetZh = preset?.['zh-CN'];
  if (!presetZh || typeof presetZh !== 'object' || Array.isArray(presetZh)) {
    console.log('ℹ️ 预设词表不包含 zh-CN 对象，跳过合并。');
    return;
  }

  let current = {};
  if (existsSync(PT_CUSTOM_I18N_PATH)) {
    try {
      current = JSON.parse(readFileSync(PT_CUSTOM_I18N_PATH, 'utf8'));
    } catch {
      console.warn('⚠️ 现有 custom-i18n.json 解析失败，为避免破坏用户配置，跳过自动合并。');
      return;
    }
  }

  const currentZh = current?.['zh-CN'] && typeof current['zh-CN'] === 'object' && !Array.isArray(current['zh-CN'])
    ? { ...current['zh-CN'] }
    : {};
  let added = 0;
  for (const [k, v] of Object.entries(presetZh)) {
    if (!Object.prototype.hasOwnProperty.call(currentZh, k)) {
      currentZh[k] = v;
      added += 1;
    }
  }

  if (added === 0) {
    console.log('✅ custom-i18n.json 已包含全部预设词条，无需追加。');
    return;
  }

  if (DRY_RUN) {
    console.log(`[dry-run] 将向 ${PT_CUSTOM_I18N_PATH} 无损追加 ${added} 条缺失预设词条（不覆盖现有词条）。`);
    return;
  }

  mkdirSync(PT_DATA_DIR, { recursive: true });
  if (existsSync(PT_CUSTOM_I18N_PATH)) {
    copyFileSync(PT_CUSTOM_I18N_PATH, `${PT_CUSTOM_I18N_PATH}.bak`);
  }
  atomicWriteJson(PT_CUSTOM_I18N_PATH, { ...current, 'zh-CN': currentZh });
  console.log(`✅ 已向 ${PT_CUSTOM_I18N_PATH} 追加 ${added} 条缺失词条（已备份 .bak，未覆盖任何已有词条）。`);
}

function registerPlugin() {
  let cfg = {};
  if (existsSync(CONFIG_PATH)) {
    try {
      cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      throw new Error(`现有配置文件解析失败 (${CONFIG_PATH}): ${err?.message || err}`);
    }
  }

  const nextPlugins = cfg.plugins && typeof cfg.plugins === 'object' && !Array.isArray(cfg.plugins)
    ? { ...cfg.plugins }
    : {};
  const existingEntry = nextPlugins[PLUGIN_ID] && typeof nextPlugins[PLUGIN_ID] === 'object'
    ? nextPlugins[PLUGIN_ID]
    : {};
  const alreadyEnabled = existingEntry.enabled === true;
  nextPlugins[PLUGIN_ID] = { ...existingEntry, enabled: true };

  if (DRY_RUN) {
    console.log(`[dry-run] 将在 ${CONFIG_PATH} 注册并启用 ${PLUGIN_ID}（当前状态: ${alreadyEnabled ? '已启用' : '未启用/未注册'}）。`);
    return;
  }

  if (existsSync(CONFIG_PATH)) {
    copyFileSync(CONFIG_PATH, `${CONFIG_PATH}.bak`);
  }
  atomicWriteJson(CONFIG_PATH, { ...cfg, plugins: nextPlugins });
  console.log(`✅ 已在 ${CONFIG_PATH} 注册并启用 ${PLUGIN_ID}。`);
}

function copyPluginFiles() {
  if (sameDir(REPO_ROOT, TARGET_PLUGIN_DIR)) {
    console.log(`ℹ️ 当前已在插件目录运行（${TARGET_PLUGIN_DIR}），跳过文件复制。`);
    return;
  }
  if (DRY_RUN) {
    console.log(`[dry-run] 将复制插件文件: ${REPO_ROOT} -> ${TARGET_PLUGIN_DIR}`);
    return;
  }
  mkdirSync(TARGET_PLUGIN_DIR, { recursive: true });
  cpSync(REPO_ROOT, TARGET_PLUGIN_DIR, {
    recursive: true,
    force: true,
    filter: shouldCopyEntry
  });
  console.log(`✅ 已复制插件文件至 ${TARGET_PLUGIN_DIR}`);
}

function main() {
  const modeLabel = DRY_RUN ? '（预览模式 --dry-run，不会写入任何文件）' : '';
  console.log(`正在安装 ${PLUGIN_ID}${modeLabel}...`);
  copyPluginFiles();
  registerPlugin();
  mergePresetCustomI18n();
  console.log(
    DRY_RUN
      ? '\n✅ 预览完成，未对磁盘做任何修改。'
      : '\n🎉 安装完成！请重启 Antigravity（或等待数秒让 Sidecar 自动加载）。如需卸载，请运行 uninstall.ps1。'
  );
}

try {
  main();
} catch (err) {
  console.error('❌ 安装失败:', err?.message || err);
  process.exit(1);
}
