import assert from 'node:assert/strict';
import {
  applyRegexRules,
  buildMemoryInfo,
  normalizeMemory,
  normalizeRegexImport,
  normalizeRegexRule,
  regexRuleError,
} from '../src/texttools.js';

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

test('texttools: normalizeRegexRule 默认值、字段强制与 flags 清理', () => {
  for (const input of [null, undefined, 'text', 42, []]) {
    const rule = normalizeRegexRule(input);
    assert.equal(typeof rule.id, 'string');
    assert.ok(rule.id.length > 0);
    assert.deepEqual(rule, {
      id: rule.id,
      name: '未命名规则',
      pattern: '',
      replacement: '',
      flags: 'g',
      enabled: true,
    });
  }

  const rule = normalizeRegexRule({
    id: 'r1', name: ' 规则 ', pattern: 5, replacement: null, flags: 'xgi', enabled: 0,
  });
  assert.equal(rule.id, 'r1');
  assert.equal(rule.name, '规则');
  assert.equal(rule.pattern, '5');
  assert.equal(rule.replacement, '');
  assert.equal(rule.flags, 'gi');
  assert.equal(rule.enabled, false);

  assert.equal(normalizeRegexRule({ flags: '' }).flags, 'g');
  assert.equal(normalizeRegexRule({ flags: undefined }).flags, 'g');
  assert.equal(normalizeRegexRule({ flags: 'i' }).flags, 'ig');
  assert.equal(normalizeRegexRule({ flags: 'gx' }).flags, 'g');
  assert.equal(normalizeRegexRule({ flags: 'x' }).flags, 'g');
  assert.equal(normalizeRegexRule({ flags: 'GIM' }).flags, 'g');
  assert.equal(normalizeRegexRule({ replacement: 0 }).replacement, '0');
  assert.equal(normalizeRegexRule({ id: 5 }).id.length > 0, true);
  assert.equal(normalizeRegexRule({ name: '   ' }).name, '未命名规则');

  assert.equal(normalizeRegexRule({}).enabled, true);
  assert.equal(normalizeRegexRule({ enabled: false }).enabled, false);
  assert.equal(normalizeRegexRule({ enabled: 0 }).enabled, false);
  assert.equal(normalizeRegexRule({ enabled: 'false' }).enabled, true);
});

test('texttools: regexRuleError 校验模式与清理后的 flags', () => {
  assert.equal(regexRuleError(null), '');
  assert.equal(regexRuleError({}), '');
  assert.equal(regexRuleError({ pattern: '' }), '');
  assert.equal(regexRuleError({ pattern: '   ' }), '');
  assert.equal(regexRuleError({ pattern: 'a' }), '');
  assert.equal(regexRuleError({ pattern: 'a', flags: 'i' }), '');
  assert.equal(regexRuleError({ pattern: 'a', flags: 'x' }), '');

  const badPattern = regexRuleError({ pattern: '(' });
  assert.equal(typeof badPattern, 'string');
  assert.ok(badPattern.length > 0);

  const badFlags = regexRuleError({ pattern: 'a', flags: 'gg' });
  assert.equal(typeof badFlags, 'string');
  assert.ok(badFlags.length > 0);
});

test('texttools: applyRegexRules 顺序应用、跳过禁用/无效规则并支持捕获替换', () => {
  const rules = [
    { pattern: 'foo', replacement: 'bar', flags: 'g', enabled: true },
    { pattern: 'disabled', replacement: 'x', flags: 'g', enabled: false },
    { pattern: '(', replacement: 'x', flags: 'g' },
    { pattern: '(\\d+)', replacement: '[$1]', flags: 'g' },
    { pattern: 'o', replacement: '0', flags: 'i' },
    { pattern: '', replacement: 'x' },
  ];
  assert.equal(
    applyRegexRules('foo Foo disabled 12 oO', rules),
    'bar F00 disabled [12] 00',
  );

  // 规则按顺序叠加；未指定 flags 时默认全局替换。
  assert.equal(
    applyRegexRules('ab', [
      { pattern: 'a', replacement: 'b' },
      { pattern: 'b', replacement: 'c' },
    ]),
    'cc',
  );
  assert.equal(
    applyRegexRules('oO', [{ pattern: 'o', replacement: 'x', flags: 'i' }]),
    'xx',
  );
  assert.equal(
    applyRegexRules('abc123', [{ pattern: '([a-z]+)(\\d+)', replacement: '$2-$1' }]),
    '123-abc',
  );

  // 空文本、非数组规则、非法规则项都不抛异常。
  assert.equal(applyRegexRules(null, rules), '');
  assert.equal(applyRegexRules(undefined, rules), '');
  assert.equal(applyRegexRules(123, []), '123');
  assert.equal(applyRegexRules('abc', null), 'abc');
  assert.equal(applyRegexRules('abc', 'x'), 'abc');
  assert.equal(applyRegexRules('abc', []), 'abc');
  assert.equal(
    applyRegexRules('abc', [null, 'x', { pattern: '', replacement: 'z' }, { pattern: 'a' }]),
    'bc',
  );
  assert.equal(
    applyRegexRules('abc', [{ pattern: 'a', replacement: 'x', enabled: undefined }]),
    'xbc',
  );
});

test('texttools: normalizeRegexImport 根数组、字段别名、默认开关与去重', () => {
  const imported = normalizeRegexImport([
    { id: 'r1', name: '甲', pattern: 'a', replacement: 'b', flags: 'i', enabled: false },
    { name: '乙', pattern: 'a', replacement: 'b', flags: 'ig' },
    { name: '丙', find_regex: 'foo', replace_string: 'bar', regexFlags: 'i', disabled: true },
    { regex: 'baz', replace: 'qux', comment: '注释名' },
    { searchRegex: 'quux', replacement: 'corge' },
    { pattern: '', replacement: 'skip' },
    { replacement: 'no-pattern' },
    null,
    'x',
  ]);
  assert.equal(imported.length, 4);
  assert.deepEqual(imported.map((rule) => rule.name), ['甲', '丙', '注释名', '导入规则']);
  assert.deepEqual(imported.map((rule) => rule.pattern), ['a', 'foo', 'baz', 'quux']);
  assert.deepEqual(imported.map((rule) => rule.replacement), ['b', 'bar', 'qux', 'corge']);
  assert.deepEqual(imported.map((rule) => rule.flags), ['ig', 'ig', 'g', 'g']);
  assert.deepEqual(imported.map((rule) => rule.enabled), [false, false, true, true]);
  assert.equal(imported[0].id, 'r1');
  assert.notEqual(imported[1].id, 'r1');
  assert.ok(imported[1].id.length > 0);

  // 根对象本身是规则；根对象规则与规则数组互斥时只导入数组。
  const rootRule = normalizeRegexImport({ pattern: 'root', replacement: 'r' });
  assert.equal(rootRule.length, 1);
  assert.equal(rootRule[0].pattern, 'root');
  assert.equal(rootRule[0].name, '导入规则');

  for (const key of ['regex_scripts', 'regexScripts', 'scripts', 'rules', 'regex', 'searchRegexScripts']) {
    const list = normalizeRegexImport({ [key]: [{ pattern: 'p', replacement: 'r' }] });
    assert.equal(list.length, 1, `key=${key}`);
    assert.equal(list[0].pattern, 'p');
  }

  assert.deepEqual(normalizeRegexImport(null), []);
  assert.deepEqual(normalizeRegexImport('text'), []);
  assert.deepEqual(normalizeRegexImport({}), []);
  assert.deepEqual(normalizeRegexImport([{ foo: 1 }]), []);
});

test('texttools: normalizeRegexImport 解析斜杠写法与嵌套包装', () => {
  const slash = normalizeRegexImport({
    regexScripts: [
      { scriptName: '斜杠', findRegex: '/a\\/b/gi', replaceString: 'c' },
      { title: '默认全局', findRegex: '/c/', replacement: 'd' },
    ],
  });
  assert.equal(slash.length, 2);
  assert.equal(slash[0].name, '斜杠');
  assert.equal(slash[0].pattern, 'a\\/b');
  assert.equal(slash[0].flags, 'gi');
  assert.equal(slash[0].replacement, 'c');
  assert.equal(slash[1].name, '默认全局');
  assert.equal(slash[1].pattern, 'c');
  assert.equal(slash[1].flags, 'g');

  for (const key of ['data', 'extensions', 'originalData', 'character_book', 'preset']) {
    const list = normalizeRegexImport({ [key]: { rules: [{ pattern: 'nested' }] } });
    assert.equal(list.length, 1, `key=${key}`);
    assert.equal(list[0].pattern, 'nested');
  }

  const deeplyNested = normalizeRegexImport({
    data: { extensions: { regex_scripts: [{ pattern: 'deep', replacement: 'd' }] } },
  });
  assert.equal(deeplyNested.length, 1);
  assert.equal(deeplyNested[0].pattern, 'deep');

  // 递归最多 4 层，再深一层不会被采集。
  assert.deepEqual(normalizeRegexImport({
    data: { data: { data: { data: { data: { regex_scripts: [{ pattern: 'too-deep' }] } } } } },
  }), []);

  // enabled 优先于 disabled；替换为空字符串时仍保留规则。
  const flags = normalizeRegexImport({
    regex_scripts: [
      { pattern: 'x', enabled: true, disabled: true },
      { pattern: 'y', enabled: false },
      { pattern: 'z', disabled: true },
      { pattern: 'w', findRegex: '', replacement: '' },
    ],
  });
  assert.deepEqual(flags.map((rule) => [rule.pattern, rule.enabled]), [
    ['x', true],
    ['y', false],
    ['z', false],
    ['w', true],
  ]);
});

test('texttools: normalizeMemory 归一化长期记忆条目', () => {
  for (const input of [null, undefined, 'text', 42, []]) {
    const memory = normalizeMemory(input);
    assert.equal(typeof memory.id, 'string');
    assert.ok(memory.id.length > 0);
    assert.deepEqual(memory, {
      id: memory.id,
      name: '未命名记忆',
      content: '',
      enabled: true,
      pinned: false,
      category: '',
    });
  }

  const memory = normalizeMemory({ id: 'm1', name: ' 设定 ', content: ' 内容 ', enabled: false, pinned: true, category: ' 世界观 ' });
  assert.deepEqual(memory, { id: 'm1', name: '设定', content: ' 内容 ', enabled: false, pinned: true, category: '世界观' });

  assert.equal(normalizeMemory({ id: 5 }).id.length > 0, true);
  assert.equal(normalizeMemory({ name: '   ' }).name, '未命名记忆');
  assert.equal(normalizeMemory({ content: 0 }).content, '');
  assert.equal(normalizeMemory({ content: null }).content, '');
  assert.equal(normalizeMemory({ enabled: 0 }).enabled, false);
  assert.equal(normalizeMemory({ enabled: true }).enabled, true);
});

test('texttools: buildMemoryInfo 过滤禁用/空内容并按格式拼接', () => {
  assert.equal(buildMemoryInfo(null), '');
  assert.equal(buildMemoryInfo(undefined), '');
  assert.equal(buildMemoryInfo('text'), '');
  assert.equal(buildMemoryInfo([]), '');

  assert.equal(
    buildMemoryInfo([{ name: '设定', content: '  A  ' }]),
    '【设定】\nA',
  );
  assert.equal(
    buildMemoryInfo([
      { name: ' 设定 ', content: '  A  ', enabled: true },
      { name: '', content: 'B' },
      { name: '关', content: 'C', enabled: false },
      { name: '空', content: '  ' },
      null,
      { content: 'D', enabled: undefined },
    ]),
    '【设定】\nA\n\n【记忆】\nB\n\n【记忆】\nD',
  );
  assert.equal(buildMemoryInfo([{ name: '关闭', content: 'X', enabled: false }]), '');
  assert.equal(buildMemoryInfo([{ name: '  ', content: '  ' }]), '');
});

test('texttools: 结构化记忆标签、重要记忆优先与预算', () => {
  const memories = [
    { name: '普通', content: 'NORMAL'.repeat(30), enabled: true },
    { name: '关系', content: 'PINNED', enabled: true, pinned: true, category: '人物' },
    { name: '另一条', content: 'OTHER'.repeat(30), enabled: true },
  ];
  const all = buildMemoryInfo(memories);
  assert.equal(all.startsWith('【重要｜人物｜关系】\nPINNED'), true);
  assert.equal(all.indexOf('PINNED') < all.indexOf('NORMAL'), true);
  const limited = buildMemoryInfo(memories, { tokenBudget: 30 });
  assert.equal(limited.includes('PINNED'), true);
  assert.equal(limited.includes('NORMAL'), false);
});

test('texttools: 导入正则后可直接用于显示替换', () => {
  const rules = normalizeRegexImport({
    regex_scripts: [
      { scriptName: '去掉括号', findRegex: '/（[^）]*）/g', replaceString: '' },
      { scriptName: '禁用', findRegex: '/foo/g', replaceString: 'bar', disabled: true },
      { scriptName: '大小写', findRegex: '/hello/i', replaceString: 'hi' },
    ],
  });
  assert.equal(rules.length, 3);
  assert.equal(rules[0].enabled, true);
  assert.equal(rules[1].enabled, false);
  assert.equal(applyRegexRules('你好（旁白）foo HELLO hello', rules), '你好foo hi hi');

  const single = normalizeRegexImport({ pattern: 'cat', replacement: 'dog' });
  assert.equal(applyRegexRules('cat cat', single), 'dog dog');
  assert.equal(applyRegexRules('CAT', single), 'CAT');
});

console.log(`\n${passed} texttools tests passed.`);
