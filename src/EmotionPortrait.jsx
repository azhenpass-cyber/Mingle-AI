import React, { useMemo } from 'react';
import './emotion.css';

const DATA_IMAGE_RE = /^data:image\//i;

function availableEmotions(persona) {
  const list = Array.isArray(persona?.emotions) ? persona.emotions : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label ?? '').trim();
    const image = typeof item.image === 'string' ? item.image.trim() : '';
    if (!label || !DATA_IMAGE_RE.test(image)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, image });
  }
  return out;
}

function parseEmotionTag(content) {
  const text = String(content ?? '');
  if (!text) return '';
  // {{emotion::happy}} / {{emotion:happy}} / {{emotion::happy::extra}}
  const braces = text.match(/\{\{\s*emotion\s*::?\s*([^{}]+?)\s*\}\}/i);
  if (braces) return braces[1].split('::')[0].trim();
  // [emotion:happy]
  const bracket = text.match(/\[emotion\s*[:：]\s*([^\]]+?)\s*\]/i);
  if (bracket) return bracket[1].split('::')[0].trim();
  // <emotion>happy</emotion>
  const xml = text.match(/<emotion>\s*([^<]+?)\s*<\/emotion>/i);
  if (xml) return xml[1].trim();
  // RisuAI 风格：@@emo happy
  const risu = text.match(/@@emo\s+([^\s@<>\[\]{}]+)/i);
  if (risu) return risu[1].replace(/[，。！？,.!?;:：；]+$/g, '').trim();
  return '';
}

/**
 * 从聊天内容中解析表情标签并匹配角色表情立绘。
 * 标签优先级：{{emotion::label}} → [emotion:label] → <emotion>label</emotion> → @@emo label；
 * 匹配不到时回退到 persona.defaultEmotion，再回退到第一张可用表情。返回 { label, image } 或 null。
 */
export function resolveEmotionForContent(persona, content = '') {
  const list = availableEmotions(persona);
  if (!list.length) return null;
  const find = (value) => {
    const wanted = String(value ?? '').trim().toLowerCase();
    if (!wanted) return null;
    return list.find((item) => item.label.toLowerCase() === wanted) || null;
  };
  const tag = parseEmotionTag(content);
  const hit = (tag && find(tag)) || find(persona?.defaultEmotion) || list[0];
  return hit ? { label: hit.label, image: hit.image } : null;
}

/**
 * 聊天区的表情立绘浮层：fixed 定位在聊天面板右侧、输入框上方；无可用表情 / visible=false 时渲染 null。
 * props: { persona, content = '', visible = true, className = '', onClick? }
 */
export function EmotionPortrait({ persona, content = '', visible = true, className = '', onClick }) {
  const resolved = useMemo(() => resolveEmotionForContent(persona, content), [persona, content]);
  if (visible === false || !resolved) return null;
  const charName = String(persona?.name || '').trim();
  const alt = charName ? `${charName} · ${resolved.label}` : `表情：${resolved.label}`;
  const clickable = typeof onClick === 'function';
  const frameKey = `${resolved.label}:${resolved.image.length}:${resolved.image.slice(-24)}`;
  const frameClass = `emotion-portrait-frame${clickable ? ' clickable' : ''}`;
  const contentNode = <>
    <img className="emotion-portrait-img" src={resolved.image} alt={alt} draggable={false} decoding="async" />
    <span className="emotion-portrait-caption">
      <b>{resolved.label}</b>
      {charName ? <small>{charName}</small> : null}
    </span>
  </>;
  return <div className={`emotion-portrait${className ? ` ${className}` : ''}`} data-emotion={resolved.label}>
    {clickable
      ? <button key={frameKey} type="button" className={frameClass} onClick={onClick} title={`当前情绪：${resolved.label}（点击切换）`}>{contentNode}</button>
      : <div key={frameKey} className={frameClass}>{contentNode}</div>}
  </div>;
}

export default EmotionPortrait;
