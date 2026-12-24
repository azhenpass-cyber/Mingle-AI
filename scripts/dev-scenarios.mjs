#!/usr/bin/env node
/**
 * D05（可选）：批量场景 → 自动收提示词/标签数/冲突项，输出 Markdown + JSON 报告。
 *
 * 默认只打印计划（不会发消息、不调真实接口）；确认后再加 --run。
 * 场景文件格式：
 *   [{"name":"日常","prompt":"继续","until":"prompt","images":6}]
 * 或 {"scenarios":[...]}。
 *
 * 例：node scripts/dev-scenarios.mjs --data E:\codex\不重要\_agent-test-cdp ^
 *       --scenarios E:\codex\不重要\my-scenarios.json --out E:\codex\不重要\reports --run
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, boolOption, normalizePort, findSession, extractPromptRounds, activeImageTasks, checkPromptBlock, isProtectedDataDir } from './dev-tools-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const devCdp = path.join(here, 'dev-cdp.mjs');
const log = (...args) => console.log(...args);
const fail = (message) => { console.error(`错误：${message}`); process.exit(1); };

function normalizeScenarios(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.scenarios) ? raw.scenarios : null;
  if (!list) throw new Error('场景文件应为数组或 { scenarios: [...] }。');
  return list.map((item, index) => {
    const prompt = String(item?.prompt || '').trim();
    if (!prompt) throw new Error(`第 ${index + 1} 个场景缺少 prompt。`);
    return {
      name: String(item.name || `场景${index + 1}`).slice(0, 40),
      prompt,
      until: ['done', 'images', 'prompt'].includes(item.until) ? item.until : 'prompt',
      images: Number(item.images) || 6,
      session: String(item.session || ''),
      newSession: item.new === true,
    };
  });
}

function readState(dataDir) {
  const file = path.join(dataDir, 'state.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const session = findSession(state);
  return { state, session };
}

async function main() {
  const { options } = parseCliArgs(process.argv.slice(2));
  const rawDataDir = String(options.data || process.env.MINGLE_USER_DATA_DIR || '').trim();
  if (!rawDataDir) fail('缺少 --data <测试数据目录>。');
  const dataDir = path.resolve(rawDataDir);
  if (isProtectedDataDir(dataDir, { repoRoot })) fail(`--data 指向正式数据或发布包目录：${dataDir}（批量场景只应针对独立测试数据运行）。`);
  const scenariosPath = String(options.scenarios || '').trim();
  if (!scenariosPath) fail('缺少 --scenarios <场景.json>。仓库里可参考 scripts/dev-scenarios.example.json。');
  const port = normalizePort(options.port, 9227);
  const timeout = Math.max(10, Number(options.timeout) || 180);
  const run = boolOption(options.run, false);
  const outDir = path.resolve(String(options.out || path.join(os.tmpdir(), 'mingle-dev-reports', new Date().toISOString().replace(/[:.]/g, '-'))));
  const scenarios = normalizeScenarios(JSON.parse(fs.readFileSync(path.resolve(scenariosPath), 'utf8')));
  log(`场景 ${scenarios.length} 个；数据 ${dataDir}；端口 ${port}；${run ? '会发送消息（真实接口）' : '只打印计划（加 --run 才执行）'}`);
  for (const item of scenarios) log(`  - ${item.name}（until=${item.until} 期望 ${item.images} 张）`);

  if (!run) {
    log('未加 --run：不会发消息、不会调接口。');
    return;
  }

  await fsp.mkdir(outDir, { recursive: true });
  const records = [];
  for (const [index, scenario] of scenarios.entries()) {
    const startedAt = Date.now();
    log(`\n[${index + 1}/${scenarios.length}] ${scenario.name} …`);
    const args = [devCdp, 'send', '--data', dataDir, '--port', String(port), '--prompt', scenario.prompt, '--wait', '--until', scenario.until, '--images', String(scenario.images), '--timeout', String(timeout)];
    if (scenario.session) args.push('--session', scenario.session);
    if (scenario.newSession) args.push('--new');
    const result = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8' });
    const ok = result.status === 0;
    const sendOutput = String(result.stdout || '').trim();
    const sendError = String(result.stderr || '').trim();
    if (!ok) log(`  失败（exit=${result.status}）：${sendError || sendOutput}`);
    const { state } = readState(dataDir);
    const extracted = extractPromptRounds(state, { last: 1 });
    // 发送失败时 state 里可能还是上一轮的旧回复：只认本轮开始后创建的轮次，避免把旧结果算到当前场景。
    const candidate = extracted.rounds[0] || null;
    const round = candidate && Date.parse(candidate.createdAt || '') >= startedAt - 500 ? candidate : null;
    const personaNames = (Array.isArray(state.personas) ? state.personas : [])
      .map((persona) => String(persona?.name || '').trim())
      .filter(Boolean);
    const active = activeImageTasks(state).length;
    records.push({
      scenario, ok, durationMs: Date.now() - startedAt, exitCode: result.status,
      session: extracted.session, personaNames, round, activeImageTasks: active, sendError: sendError.slice(-400),
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const jsonPath = path.join(outDir, `scenarios-${stamp}.json`);
  const mdPath = path.join(outDir, `scenarios-${stamp}.md`);
  await fsp.writeFile(jsonPath, JSON.stringify({ dataDir, port, generatedAt: new Date().toISOString(), records }, null, 2), 'utf8');

  const lines = [`# 批量场景报告`, ``, `生成时间：${new Date().toLocaleString('zh-CN')}`, `数据目录：${dataDir}`, ``];
  lines.push(`| 场景 | 结果 | 耗时 | 模型 | 图片块 | 截断/过滤/停止 | 冲突项 |`);
  lines.push(`| --- | --- | --- | --- | --- | --- | --- |`);
  for (const record of records) {
    const round = record.round;
    let failed = 0;
    for (const block of round?.blocks || []) {
      failed += checkPromptBlock(block, { expectedImages: record.scenario.images, blockCount: round.blocks.length, personaNames: record.personaNames || [] }).failed.length;
    }
    const flags = round ? [round.truncated && '截断', round.filtered && '过滤', round.stopped && '停止', round.error].filter(Boolean).join('/') || '-' : '-';
    lines.push(`| ${record.scenario.name} | ${record.ok ? '完成' : `失败(${record.exitCode})`} | ${Math.round(record.durationMs / 1000)}s | ${round?.model || '-'} | ${round?.blocks?.length || 0} | ${flags} | ${failed} |`);
  }
  lines.push(``);
  for (const record of records.filter((item) => !item.ok)) {
    lines.push(`## 失败：${record.scenario.name}`, '```', record.sendError || '（无输出）', '```', '');
  }
  lines.push(`JSON：${jsonPath}`);
  await fsp.writeFile(mdPath, lines.join('\n'), 'utf8');
  log(`\n报告已写入：\n  ${mdPath}\n  ${jsonPath}`);
}

main().catch((error) => fail(error?.message || String(error)));
