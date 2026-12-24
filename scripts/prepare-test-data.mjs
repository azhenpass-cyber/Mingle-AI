#!/usr/bin/env node
/**
 * D04：一条命令准备独立测试数据（不碰正式数据、不输出 API Key）。
 *
 * 默认：保留接口/角色卡/预设/世界书，清空会话、图片、生图任务、外观档案；
 * 设置 worldbook 生图规则、固定张数、imageDryRun（配合 MINGLE_DEV_TOOLS 使用）等。
 * 例：node scripts/prepare-test-data.mjs --out E:\\codex\\不重要\\_agent-test-cdp ^
 *       --worldbook E:\\codex\\不重要\\worldbook-v2-newformat.json --worldbooks only --model gemini-3.8-flash
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { prepareTestDataState } from './dev-testdata-lib.mjs';
import { parseCliArgs, boolOption, samePath, isProtectedDataDir } from './dev-tools-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const dataPaths = requireFromRepo('./dataPaths.cjs');
const log = (...args) => console.log(...args);
const fail = (message) => { console.error(`错误：${message}`); process.exit(1); };

function defaultSourceDir() {
  const env = String(process.env.MINGLE_USER_DATA_DIR || '').trim();
  if (env) return path.resolve(env);
  const portable = path.join(repoRoot, 'release-package', 'win-unpacked', 'data');
  if (fs.existsSync(path.join(portable, 'state.json'))) return portable;
  const appdata = path.join(process.env.APPDATA || '', 'Mingle AI');
  if (fs.existsSync(path.join(appdata, 'state.json'))) return appdata;
  return '';
}

async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

async function copyIfMissing(source, target) {
  try {
    await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (error && error.code === 'EEXIST') return false;
    throw error;
  }
}

async function main() {
  const { options } = parseCliArgs(process.argv.slice(2));
  const out = String(options.out || '').trim();
  if (!out) fail('缺少 --out <测试数据目录>。');
  const rawSource = String(options.source || defaultSourceDir()).trim();
  if (!rawSource) fail('找不到正式数据目录：请用 --source <目录> 指定（默认读 MINGLE_USER_DATA_DIR、release-package/win-unpacked/data、%APPDATA%\\Mingle AI）。');
  const source = path.resolve(rawSource);
  const target = path.resolve(out);
  if (isProtectedDataDir(target, { repoRoot })) {
    fail(`--out 指向正式数据或发布包目录：${target}\n请换一个独立测试目录（例如 %TEMP% 或 E:\\codex\\不重要\\_agent-test-*）；不要直接改正式数据/发布版。`);
  }
  if (samePath(source, target)) fail('--source 和 --out 不能是同一个目录（防止改动正式数据）。');
  const sourceStateFile = path.join(source, 'state.json');
  if (!fs.existsSync(sourceStateFile)) fail(`源目录没有 state.json：${source}`);

  const keepSessions = boolOption(options['keep-sessions'], false);
  const keepImages = boolOption(options['keep-images'], false);
  const printOnly = boolOption(options['print-only'], false);
  const targetStateFile = path.join(target, 'state.json');
  const force = boolOption(options.force, false);
  const targetExists = fs.existsSync(targetStateFile);
  if (targetExists && !force && !printOnly) fail(`目标目录已有 state.json：${target}（确认覆盖请加 --force）。`);

  const sourceState = await readJson(sourceStateFile);
  const worldbookPath = String(options.worldbook || '').trim();
  const worldbook = worldbookPath ? await readJson(path.resolve(worldbookPath)) : null;
  const { state, summary } = prepareTestDataState(sourceState, {
    sessions: keepSessions ? 'keep' : 'clear',
    images: keepImages ? 'keep' : 'clear',
    archives: boolOption(options['keep-archives'], false) ? 'keep' : 'clear',
    worldbooks: String(options.worldbooks || '').toLowerCase() === 'only' ? 'only' : 'keep',
    worldbook,
    provider: String(options.provider || ''),
    model: String(options.model || ''),
    maxTokens: options['max-tokens'] !== undefined ? options['max-tokens'] : undefined,
    chatImageCount: options.count !== undefined ? String(options.count) : '6',
    imageRuleSource: String(options['image-rule-source'] || 'worldbook'),
    imageDryRun: !boolOption(options['no-dry-run'], false),
    imagePromptConfirm: boolOption(options['prompt-confirm'], false),
    disclaimerAccepted: true,
  });

  if (keepSessions && !keepImages) summary.warnings.push('保留了会话但没有保留图片：会话里的图片块会缺图；需要完整保留请同时加 --keep-images。');
  if (keepImages && !fs.existsSync(path.join(source, 'images'))) summary.warnings.push('源数据没有 images 目录：--keep-images 只保留了 state 里的图片记录，图片文件不会存在。');
  if (targetExists && !force) summary.warnings.push('目标目录已有 state.json；真正写入时需要加 --force（本次只预览，不会写文件）。');

  log(`源数据：${source}`);
  log(`目标：  ${target}`);
  log(`接口：${summary.providers?.map((item) => `${item.name}（${item.id}）`).join('、') || '无'}`);
  log(`清理：${summary.cleared.join('、') || '无'}`);
  log(`保留：${summary.kept.join('、')}`);
  log(`设置：世界书规则=${summary.imageRuleSource} 张数=${summary.chatImageCount} dryRun=${summary.imageDryRun} 提示词确认=${summary.imagePromptConfirm} 模型=${summary.model || '（沿用）'}`);
  for (const warning of summary.warnings) log(`提示：${warning}`);

  if (printOnly) { log('（--print-only：只打印计划，没有写文件）'); return; }

  await fsp.mkdir(target, { recursive: true });
  dataPaths.ensureDataLayoutSync(target);
  // 头像文件保留：角色卡引用了它们；图片默认不复制（测试从干净状态开始），只有 --keep-images 才连同文件一起保留。
  const sourceAvatars = path.join(source, 'avatars');
  if (fs.existsSync(sourceAvatars)) {
    await fsp.cp(sourceAvatars, path.join(target, 'avatars'), { recursive: true, force: false, errorOnExist: false });
  }
  if (keepImages) {
    const sourceImages = path.join(source, 'images');
    if (fs.existsSync(sourceImages)) {
      await fsp.cp(sourceImages, path.join(target, 'images'), { recursive: true, force: false, errorOnExist: false });
    }
  }
  // Windows 上 safeStorage 用 DPAPI 即可；仍复制 Local State，兼容将来/其它平台解密。
  const localState = path.join(source, 'Local State');
  if (fs.existsSync(localState)) await copyIfMissing(localState, path.join(target, 'Local State'));

  const temp = `${targetStateFile}.${process.pid}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(state, null, 2), 'utf8');
  await fsp.rename(temp, targetStateFile);
  log(`已写入：${targetStateFile}`);
  log(`下一步：node scripts/dev-cdp.mjs launch --data "${target}" --minimized`);
}

main().catch((error) => fail(error?.message || String(error)));
