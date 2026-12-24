// D01/D05：调试工具纯逻辑（不启动 Electron、不联网、不读密钥）。脚本与测试共用。
import fs from 'node:fs';
import path from 'node:path';

/** 解析为可比较的真实路径；Windows 大小写不敏感，目标不存在时退回 resolve。 */
export function canonicalPath(value) {
  let resolved = path.resolve(String(value || ''));
  try { resolved = fs.realpathSync.native(resolved); } catch { /* 目标可能还不存在 */ }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** 两个路径是否指向同一目录（大小写、尾斜杠、软链/联接点都按同一目录处理）。 */
export function samePath(a, b) {
  if (!a || !b) return false;
  return canonicalPath(a) === canonicalPath(b);
}

/**
 * 是否位于正式数据目录（%APPDATA%\\Mingle AI）或仓库发布包目录（release-package/）。
 * 调试脚本的写入目标（--data / --out）一律拒绝这些位置，避免误改正式数据或发布版。
 */
export function isProtectedDataDir(dir, { repoRoot = '', env = process.env } = {}) {
  if (!dir) return false;
  const target = canonicalPath(dir);
  const bases = [];
  if (env && env.APPDATA) bases.push(path.join(env.APPDATA, 'Mingle AI'));
  if (repoRoot) bases.push(path.join(repoRoot, 'release-package'));
  return bases.some((base) => {
    const root = canonicalPath(base);
    return target === root || target.startsWith(root + path.sep);
  });
}

/** 只用于展示/校验的字段白名单，绝不输出 apiKey、baseUrl 之外的密钥类内容。 */
export function summarizeState(state, { dataDir = '' } = {}) {
  const source = state && typeof state === 'object' ? state : {};
  const sessions = Array.isArray(source.sessions) ? source.sessions : [];
  const imageTasks = Array.isArray(source.imageTasks) ? source.imageTasks : [];
  const newest = [...sessions]
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, 3);
  const lastSession = sessions.find((item) => item && item.id === source.lastSessionId) || newest[0] || null;
  const lastMessage = lastSession?.messages?.[lastSession.messages.length - 1] || null;
  const blockCount = lastMessage ? ((lastMessage.versions?.[lastMessage.versionIndex ?? 0]?.images) || []).length : 0;
  const byStatus = {};
  for (const task of imageTasks) {
    const key = String((task && task.status) || 'unknown');
    byStatus[key] = (byStatus[key] || 0) + 1;
  }
  const activeTasks = imageTasks
    .filter((task) => task && (task.status === 'queued' || task.status === 'running'))
    .map((task) => ({ id: task.id, status: task.status, progress: String(task.progress || '').slice(0, 60), title: String(task.title || '').slice(0, 40) }));
  const settings = source.settings && typeof source.settings === 'object' ? source.settings : {};
  const providers = (Array.isArray(source.providers) ? source.providers : [])
    .filter((provider) => provider && typeof provider === 'object')
    .map((provider) => ({ id: provider.id, type: provider.type, name: provider.name, model: provider.model }));
  const archives = source.appearanceArchives && typeof source.appearanceArchives === 'object' && !Array.isArray(source.appearanceArchives)
    ? Object.keys(source.appearanceArchives)
    : [];
  return {
    dataDir: dataDir || '',
    counts: {
      providers: providers.length,
      personas: (Array.isArray(source.personas) ? source.personas : []).length,
      sessions: sessions.length,
      images: (Array.isArray(source.images) ? source.images : []).length,
      imageTasks: imageTasks.length,
      worldBooks: (Array.isArray(source.worldBooks) ? source.worldBooks : []).length,
      workflows: (Array.isArray(source.workflows) ? source.workflows : []).length,
    },
    settings: {
      activeProviderId: settings.activeProviderId || '',
      activeImageProviderId: settings.activeImageProviderId || '',
      activeWorkflowId: settings.activeWorkflowId || '',
      chatImageCount: settings.chatImageCount,
      imageRuleSource: settings.imageRuleSource || '',
      imageDryRun: settings.imageDryRun === true,
      imagePromptConfirm: settings.imagePromptConfirm === true,
      disclaimerAccepted: settings.disclaimerAccepted === true,
      maxTokens: settings.maxTokens,
      worldbookScanDepth: settings.worldbookScanDepth,
    },
    providers,
    sessions: newest.map((session) => ({
      id: session.id,
      title: String(session.title || '').slice(0, 40),
      updatedAt: session.updatedAt || '',
      messages: (session.messages || []).length,
    })),
    lastSession: lastSession ? {
      id: lastSession.id,
      title: String(lastSession.title || '').slice(0, 40),
      model: lastSession.model || '',
      messages: (lastSession.messages || []).length,
      lastMessage: lastMessage ? {
        role: lastMessage.role,
        createdAt: lastMessage.createdAt || '',
        streaming: lastMessage.streaming === true,
        error: String(lastMessage.error || '').slice(0, 120),
        blocks: blockCount,
      } : null,
    } : null,
    imageTasks: { byStatus, active: activeTasks },
    appearanceArchives: archives,
  };
}

/** 按标题/ID 找会话；标题支持子串匹配（仅用于调试，不写回）。 */
export function findSession(state, { sessionId = '', sessionTitle = '' } = {}) {
  const sessions = Array.isArray(state?.sessions) ? state.sessions : [];
  if (sessionId) return sessions.find((item) => item && item.id === sessionId) || null;
  const title = String(sessionTitle || '').trim();
  if (title) return sessions.find((item) => String(item?.title || '').includes(title)) || null;
  return sessions.find((item) => item && item.id === state?.lastSessionId) || null;
}

/** 标签模式提示词的标签拆分：按英文逗号；非标签模式（旧 moss/自然语言）不按空格硬拆。 */
export function splitTags(prompt) {
  return String(prompt || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

/** 简单标签归一小写，用于冲突检测。 */
export function normalizeTag(tag) {
  return String(tag || '')
    .toLowerCase()
    .replace(/[()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const FACE_HAIR_TAGS = ['face', 'facial', 'facial features', 'hair', 'hairstyle', 'ponytail', 'braid', 'bangs', 'eyebrows', 'lashes', 'eyes'];
const NUDE_TAGS = ['nude', 'naked', 'topless', 'bottomless', 'no clothes', 'without clothes', 'undressed'];
const CLOTHES_TAGS = ['clothes', 'clothing', 'shirt', 'blouse', 'dress', 'skirt', 'pants', 'trousers', 'jeans', 'bra', 'underwear', 'lingerie', 'jacket', 'coat', 'robe', 'kimono', 'sweater', 'cardigan', 'uniform', 'stockings', 'socks', 'shoes'];

function hasTag(tags, candidates) {
  const tokens = tags.flatMap((tag) => tag.split(/[\s,]+/).filter(Boolean));
  return candidates.some((candidate) => (
    candidate.includes(' ')
      ? tags.some((tag) => tag.includes(candidate))
      : tokens.includes(candidate)
  ));
}

/** 中文标题长度（按字符计，不含空格与标点）。 */
export function chineseTitleLength(title) {
  return Array.from(String(title || '')).filter((ch) => /[\u3400-\u9fff]/.test(ch)).length;
}

/**
 * 对一条生图块的提示词做验收检查（D05 清单）。
 * @param {{title?:string,prompt?:string,characters?:string[],promptMode?:string}} block
 * @param {{expectedImages?:number,blockCount?:number,personaNames?:string[]}} options
 */
export function checkPromptBlock(block, { expectedImages = 6, blockCount = 1, personaNames = [] } = {}) {
  const prompt = String(block?.prompt || '');
  const promptMode = String(block?.promptMode || 'tags');
  const tags = splitTags(prompt).map(normalizeTag);
  const checks = [];
  const add = (id, ok, level, detail) => checks.push({ id, ok, level, detail });
  const isTags = promptMode === 'tags';

  add('prompt-present', Boolean(prompt.trim()), 'error', '提示词为空');
  if (!isTags) {
    add('tags-mode', false, 'warn', `提示词模式为 ${promptMode}（旧格式），标签规则不适用`);
    // 旧格式仍检查名字泄漏与数量。
  } else {
    add('tag-count', tags.length >= 30 && tags.length <= 50, 'error', `标签 ${tags.length} 个（要求 30~50）`);
    add('first-tag', tags[0] === 'photorealistic', 'error', `首标签 ${tags[0] || '（空）'}（要求 photorealistic）`);
    add('faceless-conflict', !(hasTag(tags, ['faceless']) && hasTag(tags, FACE_HAIR_TAGS)), 'error', 'faceless 与脸/发标签冲突');
    add('nude-conflict', !(hasTag(tags, NUDE_TAGS) && hasTag(tags, CLOTHES_TAGS)), 'error', '无衣物与衣物标签冲突');
  }

  const names = [...(Array.isArray(block?.characters) ? block.characters : []), ...(Array.isArray(personaNames) ? personaNames : [])]
    .map((name) => String(name || '').trim())
    .filter((name) => name.length >= 2);
  const promptLower = prompt.toLowerCase();
  const leaked = names.filter((name) => promptLower.includes(name.toLowerCase()));
  add('no-character-name', leaked.length === 0, 'error', leaked.length ? `提示词含角色名：${leaked.join('、')}` : '');

  const title = String(block?.title || '');
  const titleLength = chineseTitleLength(title);
  add('title-chinese-length', titleLength >= 6 && titleLength <= 14, 'error', titleLength ? `标题中文 ${titleLength} 字（要求 6~14）` : '标题不含中文');

  const countKnown = Number.isInteger(Number(blockCount)) && Number(blockCount) >= 0;
  add('image-count', !countKnown || Number(blockCount) === Number(expectedImages), 'error', `本轮 ${blockCount} 张（要求 ${expectedImages} 张）`);

  return { checks, failed: checks.filter((item) => !item.ok) };
}

/** 取一个会话最近的 assistant 生图轮次（按消息 createdAt 顺序）。 */
export function extractPromptRounds(state, { sessionId = '', sessionTitle = '', last = 10 } = {}) {
  const session = findSession(state, { sessionId, sessionTitle });
  if (!session) return { session: null, rounds: [] };
  const rounds = [];
  for (const message of session.messages || []) {
    if (!message || message.role !== 'assistant') continue;
    const version = message.versions?.[message.versionIndex ?? 0] || null;
    const blocks = Array.isArray(version?.images) ? version.images : [];
    if (!blocks.length) continue;
    rounds.push({
      messageId: message.id,
      createdAt: message.createdAt || '',
      imageExpected: Number(message.imageExpected) || 0,
      model: message.model || '',
      truncated: message.truncated === true,
      filtered: message.filtered === true,
      stopped: message.stopped === true,
      error: String(message.error || '').slice(0, 120),
      blocks: blocks.map((block) => ({
        id: block.id,
        title: block.title || '',
        prompt: block.prompt || '',
        characters: Array.isArray(block.characters) ? block.characters : [],
        promptMode: block.promptMode || 'tags',
        status: block.status || '',
        width: block.width,
        height: block.height,
      })),
    });
  }
  const n = Math.max(1, Number(last) || 10);
  return { session: { id: session.id, title: session.title || '' }, rounds: rounds.slice(-n) };
}

/** 生成可读的提示词报告（不包含密钥，不写文件）。 */
export function formatPromptReport(extracted, { expectedImages = 6, personaNames = [] } = {}) {
  if (!extracted.session) return '没有找到会话（state 里没有可用会话）。';
  const lines = [`会话：${extracted.session.title || extracted.session.id}`, `轮次：${extracted.rounds.length}`];
  let failed = 0;
  for (const [index, round] of extracted.rounds.entries()) {
    lines.push(`\n#${index + 1} ${round.createdAt} 模型=${round.model || '-'} 张数=${round.blocks.length}${round.imageExpected ? `（期望 ${round.imageExpected}）` : ''}`);
    round.blocks.forEach((block, blockIndex) => {
      const result = checkPromptBlock(block, { expectedImages: round.imageExpected || expectedImages, blockCount: round.blocks.length, personaNames });
      const tagCount = splitTags(block.prompt).length;
      lines.push(`  - [${blockIndex + 1}] ${block.title || '（无标题）'}  标签=${tagCount} 状态=${block.status || '-'}`);
      lines.push(`    prompt: ${String(block.prompt || '').slice(0, 160)}${String(block.prompt || '').length > 160 ? '…' : ''}`);
      for (const check of result.failed) {
        failed += 1;
        lines.push(`    ! ${check.id}: ${check.detail}`);
      }
    });
  }
  lines.push(`\n冲突/不符合项：${failed}`);
  return lines.join('\n');
}

/** 简单命令行解析：支持 --key value、--key=value、布尔开关与 -- 之后的原样参数。 */
export function parseCliArgs(argv = []) {
  const options = {};
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const raw = String(argv[index]);
    if (raw === '--') {
      positionals.push(...argv.slice(index + 1).map(String));
      break;
    }
    if (raw.startsWith('--')) {
      const [key, inline] = raw.slice(2).split('=', 2);
      if (inline !== undefined) { options[key] = inline; continue; }
      const next = argv[index + 1];
      if (next !== undefined && !String(next).startsWith('--')) { options[key] = String(next); index += 1; } else { options[key] = true; }
      continue;
    }
    positionals.push(raw);
  }
  return { command: positionals[0] || '', options, positionals: positionals.slice(1) };
}

/** 布尔选项：'true'/'1'/'yes' 为真；缺省按 fallback。 */
export function boolOption(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return /^(1|true|yes|on)$/i.test(String(value));
}

/** 端口校验（1..65535 的整数）。 */
export function normalizePort(value, fallback = 9227) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback;
  return port;
}

/** 只允许回环地址的 CDP 端口（调试工具连本机，不连外部）。 */
export function isLoopbackHost(host) {
  const raw = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return raw === '127.0.0.1' || raw === 'localhost' || raw === '::1';
}

/**
 * 依据会话最新消息判断本轮是否结束（纯函数，便于测试）。
 * 只认 assistant/error 收尾：用户消息、问候语不算本轮回复；
 * startedAtMs 应在点击发送之前记录，容差 500ms 只覆盖点击与 createdAt 的毫秒级误差，
 * 避免把上一轮刚结束的回复误当成本轮结果。
 */
export function isRoundFinished(session, { startedAtMs = 0 } = {}) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const last = messages[messages.length - 1];
  if (!last) return false;
  if (last.role !== 'assistant' && last.role !== 'error') return false;
  if (last.greeting === true) return false;
  const createdMs = Date.parse(last.createdAt || '');
  if (Number.isFinite(startedAtMs) && Number.isFinite(createdMs) && createdMs < startedAtMs - 500) return false;
  return last.streaming !== true;
}

/** 活跃图片任务（排队/运行中）。 */
export function activeImageTasks(state) {
  return (Array.isArray(state?.imageTasks) ? state.imageTasks : [])
    .filter((task) => task && (task.status === 'queued' || task.status === 'running'));
}

/** 本轮是否已经有完整图片块。 */
export function roundBlocksOf(session) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return [];
  return Array.isArray(last.versions?.[last.versionIndex ?? 0]?.images) ? last.versions[last.versionIndex ?? 0].images : [];
}

/** 汇总一次等待循环的状态，供超时提示。 */
export function describeWaitState(state, { sessionTitle = '' } = {}) {
  const session = findSession(state, { sessionTitle });
  const last = session?.messages?.[session.messages.length - 1] || null;
  const active = activeImageTasks(state);
  const blocks = session ? roundBlocksOf(session) : [];
  return {
    session: session ? { id: session.id, title: session.title || '', messages: session.messages.length } : null,
    lastMessage: last ? { role: last.role, streaming: last.streaming === true, createdAt: last.createdAt || '' } : null,
    blocks: blocks.length,
    activeImageTasks: active.map((task) => `${task.id}:${task.status}`),
  };
}
