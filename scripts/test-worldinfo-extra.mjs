import assert from 'node:assert/strict';
import {
  buildWorldInfoDetailed,
  normalizeSelectiveLogic,
  normalizeWorldBook,
  worldBookCard,
} from '../src/library.js';

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
};

const messagesOf = (text) => [{ role: 'user', content: text }];
const makeBook = (entry, extra = {}) => normalizeWorldBook({
  name: '测试世界书',
  enabled: true,
  entries: [{ id: 'e1', name: '测试条目', content: 'HIT', ...entry }],
  ...extra,
});
const run = (entry, text, { book = {}, options = {} } = {}) => buildWorldInfoDetailed(
  [makeBook(entry, book)],
  messagesOf(text),
  { charName: '角色', userName: '你' },
  { charName: '角色', userName: '你', ...options },
);
const skipOf = (result, reason) => result.skipped.find((item) => item.reason === reason);

test('selectiveLogic：数值与字符串归一化', () => {
  assert.equal(normalizeSelectiveLogic(0), 'AND_ANY');
  assert.equal(normalizeSelectiveLogic(1), 'NOT_ALL');
  assert.equal(normalizeSelectiveLogic(2), 'NOT_ANY');
  assert.equal(normalizeSelectiveLogic(3), 'AND_ALL');
  assert.equal(normalizeSelectiveLogic('and_all'), 'AND_ALL');
  assert.equal(normalizeSelectiveLogic('not-any'), 'NOT_ANY');
  assert.equal(normalizeSelectiveLogic('2'), 'NOT_ANY');
  assert.equal(normalizeSelectiveLogic('bogus'), 'AND_ANY');
  assert.equal(normalizeSelectiveLogic(undefined, 'AND_ALL'), 'AND_ALL');
});

test('导入归一：保留新字段与未知字段，不丢 ST 高级字段', () => {
  const book = normalizeWorldBook({
    name: '导入测试',
    customBook: { keep: true },
    entries: [{
      id: 'e1',
      comment: '条目标题',
      keys: ['甲', '乙'],
      keysecondary: ['丙'],
      selective: true,
      selectiveLogic: 2,
      caseSensitive: 'true',
      matchWholeWords: '1',
      order: 7,
      position: 'after',
      depth: 4,
      role: 'system',
      probability: 50,
      group: 'g1',
      customEntry: { nested: [1, 2] },
      content: '内容',
    }],
  });
  assert.deepEqual(book.customBook, { keep: true });
  const entry = book.entries[0];
  assert.equal(entry.name, '条目标题');
  assert.equal(entry.priority, 7);
  assert.equal(entry.selectiveLogic, 'NOT_ANY');
  assert.equal(entry.caseSensitive, true);
  assert.equal(entry.matchWholeWords, true);
  assert.equal(entry.position, 'after');
  assert.equal(entry.depth, 4);
  assert.equal(entry.role, 'system');
  assert.equal(entry.probability, 50);
  assert.equal(entry.group, 'g1');
  assert.deepEqual(entry.customEntry, { nested: [1, 2] });
  assert.deepEqual(entry.keywords, ['甲', '乙']);
  assert.deepEqual(entry.secondaryKeys, ['丙']);
});

test('导入归一：selective=false 忽略次要关键词；世界书导出保留字段', () => {
  const book = normalizeWorldBook({
    name: '导出测试',
    customBook: 'book-extra',
    entries: [{
      id: 'e1', name: '条目', content: '内容', keywords: ['主'], secondaryKeys: ['次'], selective: false,
      selectiveLogic: 3, caseSensitive: true, matchWholeWords: true, position: 'before', depth: 2,
    }],
  });
  const entry = book.entries[0];
  assert.equal(entry.selective, false);
  assert.deepEqual(entry.secondaryKeys, []);
  const card = worldBookCard(book);
  assert.equal(card.customBook, 'book-extra');
  assert.equal(card.entries[0].position, 'before');
  assert.equal(card.entries[0].depth, 2);
  assert.equal(card.entries[0].selectiveLogic, 'AND_ALL');
  assert.equal(card.entries[0].caseSensitive, true);
  assert.equal(card.entries[0].matchWholeWords, true);
});

test('AND_ANY：默认行为与次关键词未命中 reason/detail', () => {
  const miss = run({ keywords: ['魔法'], secondaryKeys: ['学院', '教室'] }, '魔法');
  assert.equal(miss.matches.length, 0);
  const skip = skipOf(miss, 'secondary-missing');
  assert.ok(skip);
  assert.equal(skip.logic, 'AND_ANY');
  assert.match(skip.detail, /AND_ANY/);
  const hit = run({ keywords: ['魔法'], secondaryKeys: ['学院', '教室'] }, '魔法 学院');
  assert.equal(hit.matches.length, 1);
  assert.deepEqual(hit.matches[0].secondaryKeys, ['学院']);
  assert.equal(hit.matches[0].selectiveLogic, 'AND_ANY');
  assert.equal(hit.matches[0].reason, 'keyword');
});

test('AND_ALL：必须全部次要关键词命中', () => {
  const entry = { keywords: ['魔法'], secondaryKeys: ['学院', '教室'], selectiveLogic: 'AND_ALL' };
  assert.equal(run(entry, '魔法 学院').matches.length, 0);
  const skip = skipOf(run(entry, '魔法 学院'), 'secondary-missing');
  assert.match(skip.detail, /缺少：教室/);
  assert.equal(run(entry, '魔法 学院 教室').matches.length, 1);
});

test('NOT_ANY：次要关键词全部不命中才通过', () => {
  const entry = { keywords: ['魔法'], secondaryKeys: ['禁止', '封锁'], selectiveLogic: 'NOT_ANY' };
  assert.equal(run(entry, '魔法 学院').matches.length, 1);
  const blocked = run(entry, '魔法 禁止');
  assert.equal(blocked.matches.length, 0);
  const skip = skipOf(blocked, 'secondary-missing');
  assert.equal(skip.logic, 'NOT_ANY');
  assert.match(skip.detail, /实际命中：禁止/);
});

test('NOT_ALL：至少一个次要关键词不命中才通过', () => {
  const entry = { keywords: ['魔法'], secondaryKeys: ['学院', '教室'], selectiveLogic: 'NOT_ALL' };
  assert.equal(run(entry, '魔法 学院').matches.length, 1);
  const blocked = run(entry, '魔法 学院 教室');
  assert.equal(blocked.matches.length, 0);
  const skip = skipOf(blocked, 'secondary-missing');
  assert.equal(skip.logic, 'NOT_ALL');
  assert.match(skip.detail, /实际全部命中/);
});

test('selective=false 与数值 selectiveLogic 兼容', () => {
  const ignored = run({ keywords: ['魔法'], secondaryKeys: ['学院'], selective: false }, '魔法');
  assert.equal(ignored.matches.length, 1);
  assert.deepEqual(ignored.matches[0].secondaryKeys, []);
  const numeric = run({ keywords: ['魔法'], secondaryKeys: ['学院', '教室'], selectiveLogic: 3 }, '魔法 学院');
  assert.equal(numeric.matches.length, 0);
  assert.equal(run({ keywords: ['魔法'], secondaryKeys: ['学院', '教室'], selectiveLogic: 3 }, '魔法 学院 教室').matches.length, 1);
});

test('caseSensitive：普通关键词大小写敏感', () => {
  const entry = { keywords: ['Magic'], caseSensitive: true };
  assert.equal(run(entry, 'magic').matches.length, 0);
  assert.equal(run(entry, 'Magic').matches.length, 1);
  const insensitive = { keywords: ['Magic'] };
  assert.equal(run(insensitive, 'magic').matches.length, 1);
});

test('matchWholeWords：英文按词边界，中文仍按包含', () => {
  const entry = { keywords: ['cat'], matchWholeWords: true };
  assert.equal(run(entry, 'concatenate').matches.length, 0);
  assert.equal(run(entry, 'a cat.').matches.length, 1);
  assert.equal(run(entry, 'CAT').matches.length, 1);
  const chinese = { keywords: ['魔法'], matchWholeWords: true };
  assert.equal(run(chinese, '魔法学院').matches.length, 1);
});

test('正则关键词：caseSensitive 控制默认 i 标志', () => {
  assert.equal(run({ keywords: ['/Magic/'] }, 'magic').matches.length, 1);
  assert.equal(run({ keywords: ['/Magic/'], caseSensitive: true }, 'magic').matches.length, 0);
  assert.equal(run({ keywords: ['/Magic/'], caseSensitive: true }, 'Magic').matches.length, 1);
  assert.equal(run({ keywords: ['/Magic/i'], caseSensitive: true }, 'magic').matches.length, 1);
});

test('命中/跳过 reason：constant、disabled、empty、no-keyword、primary-missing', () => {
  const book = normalizeWorldBook({
    name: '原因测试',
    entries: [
      { id: 'c', name: '常驻', content: 'C', constant: true },
      { id: 'd', name: '停用', content: 'D', keywords: ['甲'], enabled: false },
      { id: 'e', name: '空', content: '', keywords: ['甲'] },
      { id: 'n', name: '无关键词', content: 'N' },
      { id: 'p', name: '未命中', content: 'P', keywords: ['不存在的词'] },
    ],
  });
  const result = buildWorldInfoDetailed([book], messagesOf('无关文本'), {}, {});
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].entryId, 'c');
  assert.equal(result.matches[0].reason, 'constant');
  assert.equal(skipOf(result, 'disabled').entryId, 'd');
  assert.equal(skipOf(result, 'empty').entryId, 'e');
  assert.equal(skipOf(result, 'no-keyword').entryId, 'n');
  const primary = skipOf(result, 'primary-missing');
  assert.equal(primary.entryId, 'p');
  assert.match(primary.detail, /主关键词未命中/);
});

test('递归与 scanDepth 行为不回归', () => {
  const book = normalizeWorldBook({
    name: '递归测试', recursiveScanning: true,
    entries: [
      { id: 'a', name: 'A', content: '秘密', constant: true },
      { id: 'b', name: 'B', content: 'B内容', keywords: ['秘密'] },
    ],
  });
  const recursive = buildWorldInfoDetailed([book], messagesOf('无'), {}, {});
  const hit = recursive.matches.find((item) => item.entryId === 'b');
  assert.ok(hit);
  assert.equal(hit.mode, 'recursive');
  assert.equal(hit.reason, 'recursive');
  assert.equal(hit.via, 'A');
  const noRecursion = buildWorldInfoDetailed([{ ...book, recursiveScanning: false }], messagesOf('无'), {}, {});
  assert.equal(noRecursion.matches.some((item) => item.entryId === 'b'), false);
  assert.equal(skipOf(noRecursion, 'primary-missing').entryId, 'b');

  const depthBook = normalizeWorldBook({
    name: '深度测试', scanDepth: 1,
    entries: [{ id: 'd', name: 'D', content: 'D', keywords: ['魔法'] }],
  });
  assert.equal(buildWorldInfoDetailed([depthBook], messagesOf('旧消息 魔法').concat(messagesOf('新消息')), {}, {}).matches.length, 0);
  assert.equal(buildWorldInfoDetailed([depthBook], messagesOf('新消息').concat(messagesOf('魔法')), {}, {}).matches.length, 1);
});

test('token 预算裁剪保留 reason/detail', () => {
  const book = normalizeWorldBook({
    name: '预算测试', tokenBudget: 1,
    entries: [{ id: 'b', name: 'B', content: '很长的内容'.repeat(100), constant: true }],
  });
  const result = buildWorldInfoDetailed([book], [], {}, {});
  assert.equal(result.matches.length, 0);
  const skip = skipOf(result, 'budget');
  assert.ok(skip);
  assert.match(skip.detail, /超出 Token 预算/);
});

test('SillyTavern 条目映射：数字键不会被当作世界书元数据保留', () => {
  const book = normalizeWorldBook({
    name: '映射书',
    '0': { key: ['甲'], content: 'A' },
    '1': { key: ['乙'], content: 'B' },
  });
  assert.equal(book.entries.length, 2);
  assert.equal(book['0'], undefined);
  assert.equal(book['1'], undefined);
  assert.equal(book.name, '映射书');
});

test('默认 AND_ANY 兼容旧 Mingle 数据（无 selectiveLogic/大小写/全词字段）', () => {
  const legacy = normalizeWorldBook({
    name: '旧数据',
    entries: [{ id: 'old', name: '旧条目', content: 'OLD', keywords: ['旧关键词'], secondaryKeys: ['次要'] }],
  });
  assert.equal(legacy.entries[0].selectiveLogic, 'AND_ANY');
  assert.equal(legacy.entries[0].caseSensitive, false);
  assert.equal(legacy.entries[0].matchWholeWords, false);
  assert.equal(buildWorldInfoDetailed([legacy], messagesOf('旧关键词'), {}, {}).matches.length, 0);
  assert.equal(buildWorldInfoDetailed([legacy], messagesOf('旧关键词 次要'), {}, {}).matches.length, 1);
});

console.log(`\n${passed} worldinfo-extra tests passed.`);
