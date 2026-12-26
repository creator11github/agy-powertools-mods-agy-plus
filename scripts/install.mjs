import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ID = 'agy-powertools-mods-agy-plus';
const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(__filename), '..');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');

const GEMINI_ROOT = join(homedir(), '.gemini');
const PLUGINS_DIR = join(GEMINI_ROOT, 'config', 'plugins');
const TARGET_PLUGIN_DIR = join(PLUGINS_DIR, PLUGIN_ID);
const CONFIG_PATH = join(GEMINI_ROOT, 'config', 'config.json');

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

function sameDir(a, b) {
  if (!existsSync(a) || !existsSync(b)) return false;
  const norm = p => {
    let resolved = resolve(p);
    try { resolved = realpathSync(p); } catch {}
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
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

function registerPlugin() {
  let cfg = {};
  if (existsSync(CONFIG_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('根节点不是有效的 JSON 对象');
      }
      cfg = parsed;
    } catch (err) {
      throw new Error(`现有配置文件解析失败 (${CONFIG_PATH}): ${err?.message || err}`);
    }
  }

  const nextPlugins = cfg.plugins && typeof cfg.plugins === 'object' && !Array.isArray(cfg.plugins)
    ? { ...cfg.plugins }
    : {};
  const existingEntry = nextPlugins[PLUGIN_ID] && typeof nextPlugins[PLUGIN_ID] === 'object' && !Array.isArray(nextPlugins[PLUGIN_ID])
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
