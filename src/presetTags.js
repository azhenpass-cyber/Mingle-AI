/**
 * 预设自定义标签展示处理：
 * 部分角色扮演预设会用 <tuiyan>、<ztl>、<zw>、<mph_actor_v1>、<Options> 等标签包裹
 * 沙盘、状态栏、正文、手机动态和选项。正文 <zw> 直接解包显示，其余区块收进可展开面板，
 * 避免原始 XML 标签直接糊在聊天正文里。
 *
 * 兼容“断点续写后模型重新输出一套标签”的情况：未闭合的旧面板会在遇到新的顶层标签时自动结束，
 * 不会把后面新输出的正文吞进折叠面板里。
 */
const PANEL_TITLES = {
  tuiyan: '创作沙盘',
  ztl: '状态栏',
  mph_actor_v1: '手机 / 动态',
  options: '剧情选项',
};

const TAG_RE = /<(\/?)\s*(tuiyan|ztl|mph_actor_v1|Options|zw)\b[^>]*>/gi;

export function extractPresetPanels(rawContent) {
  const content = String(rawContent ?? '');
  const panels = [];
  let output = '';
  let current = null; // { tag, title, bodyStart }
  let lastIndex = 0;
  let match;
  TAG_RE.lastIndex = 0;

  const closeCurrent = (endIndex, partial) => {
    if (!current) return;
    const tag = current.tag;
    panels.push({
      tag,
      title: PANEL_TITLES[tag] || tag,
      body: content.slice(current.bodyStart, endIndex).trim(),
      partial: Boolean(partial),
    });
    current = null;
  };

  while ((match = TAG_RE.exec(content))) {
    const closing = match[1] === '/';
    const tag = String(match[2] || '').toLowerCase();
    if (current) {
      if (closing && tag === current.tag) {
        // 正常闭合当前面板
        closeCurrent(match.index, false);
        lastIndex = TAG_RE.lastIndex;
        continue;
      }
      if (!closing && (tag === 'zw' || (PANEL_TITLES[tag] && tag !== current.tag))) {
        // 未闭合面板里出现了新的顶层区块：把旧面板截到此处，作为“未完成”收起，避免吞掉后面内容
        closeCurrent(match.index, true);
        lastIndex = TAG_RE.lastIndex;
        if (tag === 'zw') continue;
        current = { tag, title: PANEL_TITLES[tag] || tag, bodyStart: TAG_RE.lastIndex };
        continue;
      }
      // 当前面板内部的其他标签/正文先保持在面板 body 中
      continue;
    }
    if (closing) {
      // 孤立的闭合标签直接忽略
      output += content.slice(lastIndex, match.index);
      lastIndex = TAG_RE.lastIndex;
      continue;
    }
    if (tag === 'zw') {
      // 正文解包：<zw> 本身丢弃，内容正常进入正文
      output += content.slice(lastIndex, match.index);
      lastIndex = TAG_RE.lastIndex;
      continue;
    }
    if (PANEL_TITLES[tag]) {
      output += content.slice(lastIndex, match.index);
      current = { tag, title: PANEL_TITLES[tag], bodyStart: TAG_RE.lastIndex };
      lastIndex = TAG_RE.lastIndex;
      continue;
    }
  }

  if (current) {
    closeCurrent(content.length, true);
    lastIndex = content.length;
  } else {
    output += content.slice(lastIndex);
  }

  // 同一个标签出现多次（续写时模型重新输出沙盘/状态栏）时，保留最后一份，避免重复面板
  const seen = new Set();
  const deduped = [];
  for (let i = panels.length - 1; i >= 0; i -= 1) {
    if (seen.has(panels[i].tag)) continue;
    seen.add(panels[i].tag);
    deduped.unshift(panels[i]);
  }

  return { text: output.replace(/\n{3,}/g, '\n\n').trim(), panels: deduped };
}
