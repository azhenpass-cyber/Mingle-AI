import React, { useEffect, useMemo, useRef } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import markdownLanguage from 'highlight.js/lib/languages/markdown';
import sql from 'highlight.js/lib/languages/sql';
import yaml from 'highlight.js/lib/languages/yaml';
import cpp from 'highlight.js/lib/languages/cpp';
import java from 'highlight.js/lib/languages/java';
import csharp from 'highlight.js/lib/languages/csharp';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import php from 'highlight.js/lib/languages/php';
import diff from 'highlight.js/lib/languages/diff';
import 'highlight.js/styles/github.css';
import { loadOfflineLibs, needsOfflineLibReplace, replaceExternalLibsOffline } from './offlineAssets.js';

// 只注册常用语言，避免把 highlight.js 全量 190+ 语言打进主包（可减小主 JS 约 half）
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('json', json);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('markdown', markdownLanguage);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('java', java);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('go', go);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('php', php);
hljs.registerLanguage('diff', diff);

marked.setOptions({ gfm: true, breaks: true });

function safeParse(content) {
  try {
    const html = marked.parse(String(content || ''));
    return DOMPurify.sanitize(typeof html === 'string' ? html : '', { ADD_ATTR: ['target'] });
  } catch {
    const escaped = String(content || '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
    return `<p>${escaped.replace(/\n/g, '<br/>')}</p>`;
  }
}

let htmlFrameSeq = 0;

function looksLikeHtmlDocument(source) {
  const trimmed = String(source ?? '').replace(/^﻿/, '').trim();
  if (!trimmed) return false;
  const stripped = trimmed.replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
  return /^<!doctype\s+html\b/i.test(stripped) || /^<html[\s>]/i.test(stripped) || /^<body[\s>]/i.test(stripped);
}

function escapeJsonForInlineScript(value) {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** 沙箱 iframe 处于隔离源，直接访问 localStorage/sessionStorage 会抛 SecurityError；注入内存版 Storage 兼容卡片脚本。 */
function buildSandboxStorageShim() {
  return `<script>(function(){function make(){var d=Object.create(null);var api={getItem:function(k){k=String(k);return k in d?d[k]:null;},setItem:function(k,v){d[String(k)]=String(v);},removeItem:function(k){delete d[String(k)];},clear:function(){d=Object.create(null);},key:function(i){var ks=Object.keys(d);return i>=0&&i<ks.length?ks[i]:null;}};Object.defineProperty(api,'length',{get:function(){return Object.keys(d).length;}});try{return new Proxy(api,{get:function(t,p){if(p in t)return t[p];return typeof p==='string'&&p in d?d[p]:undefined;},set:function(t,p,v){if(p in t){t[p]=v;return true;}d[String(p)]=String(v);return true;},deleteProperty:function(t,p){delete d[String(p)];return true;}});}catch(e){return api;}}function install(name){try{window[name].getItem('__probe__');return;}catch(e){}try{var s=make();Object.defineProperty(window,name,{configurable:true,get:function(){return s;}});}catch(e){}}install('localStorage');install('sessionStorage');})();<\/script>`;
}

/** 给 HTML 卡片 iframe 注入 Mingle 上下文桥：状态栏卡常用 getChatMessages / getCurrentMessageId 读取 stat_data。 */
function buildHtmlContextBridge(context) {
  const safe = {
    messageId: String(context?.messageId || ''),
    message: String(context?.message || ''),
    stat_data: context?.stat_data && typeof context.stat_data === 'object' && !Array.isArray(context.stat_data) ? context.stat_data : {},
    worldbooks: Array.isArray(context?.worldbooks) ? context.worldbooks : [],
  };
  return `<script>(function(){var c=${escapeJsonForInlineScript(safe)};window.__MINGLE_HTML_CONTEXT__=c;window.getCurrentMessageId=function(){return c.messageId||'current';};window.getLastMessageId=function(){return c.messageId||'current';};window.getChatMessages=function(id){var msg={message_id:id||c.messageId||'current',message:c.message||'',data:{stat_data:c.stat_data||{}}};return [msg];};window.getVariables=function(){return c.stat_data||{};};window.getCharWorldbookNames=function(){var primary=c.worldbooks[0]?c.worldbooks[0].name:'';return {primary:primary,secondary:c.worldbooks.slice(1).map(function(b){return b.name;})};};window.getWorldbook=function(name){var book=c.worldbooks.find(function(b){return b.name===name;})||c.worldbooks[0];return Promise.resolve(book?book.entries:[]);};})();<\/script>`;
}

/** 状态栏 iframe 内部去掉滚动条并统一盒模型，避免卡片出现双滚动条；再注入高度上报脚本。 */
function withHtmlFrameSetup(source, frameId, context) {
  let out = String(source ?? '');
  const headInject = `<style>html,body{overflow:hidden!important}*,*::before,*::after{box-sizing:border-box!important}</style>${buildSandboxStorageShim()}${buildHtmlContextBridge(context)}`;
  if (/<head[^>]*>/i.test(out)) out = out.replace(/<head[^>]*>/i, (m) => `${m}${headInject}`);
  else if (/<html[^>]*>/i.test(out)) out = out.replace(/<html[^>]*>/i, (m) => `${m}<head>${headInject}</head>`);
  else out = `${headInject}${out}`;
  const bridge = `<script>(function(){var id=${JSON.stringify(frameId)};function send(){try{var doc=document;var h=Math.max(doc.documentElement?doc.documentElement.scrollHeight:0,doc.body?doc.body.scrollHeight:0);parent.postMessage({type:'mingle-html-block-height',id:id,height:h},'*');}catch(e){}}window.addEventListener('load',function(){setTimeout(send,60);});document.addEventListener('DOMContentLoaded',function(){setTimeout(send,80);});setTimeout(send,350);setTimeout(send,900);if(window.ResizeObserver&&document.body){try{new ResizeObserver(send).observe(document.body);}catch(e){}}})();<\/script>`;
  if (/<\/body\s*>/i.test(out)) return out.replace(/<\/body\s*>/i, `${bridge}</body>`);
  if (/<\/html\s*>/i.test(out)) return out.replace(/<\/html\s*>/i, `${bridge}</html>`);
  return `${out}
${bridge}`;
}

const RP_TEXT_RE = /(【[^【】\n]{1,60}】|「[^「」\n]{1,300}」|『[^『』\n]{1,300}』|（[^（）\n]{1,300}）)/g;

/** 软件层美化：把角色扮演正文里的【标签】、引号台词、括号动作包装成可样式化的 span，不改原文内容。 */
function enhanceRoleplayText(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue || '';
    if (!text || !/[【「『（]/.test(text)) continue;
    if (node.parentElement?.closest('pre,code,iframe,script,style,a,button,.md-code,.md-html,.md-rp-tag,.md-rp-quote,.md-rp-action')) continue;
    RP_TEXT_RE.lastIndex = 0;
    let match;
    let last = 0;
    let changed = false;
    const fragment = document.createDocumentFragment();
    while ((match = RP_TEXT_RE.exec(text))) {
      changed = true;
      if (match.index > last) fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
      const token = match[0];
      const span = document.createElement('span');
      span.className = token.startsWith('【') ? 'md-rp-tag' : token.startsWith('（') ? 'md-rp-action' : 'md-rp-quote';
      span.textContent = token;
      fragment.appendChild(span);
      last = match.index + token.length;
    }
    if (!changed) continue;
    if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(fragment, node);
  }
}

export function Markdown({ content, renderHtml = true, htmlContext = null }) {
  const ref = useRef(null);
  const html = useMemo(() => safeParse(content), [content]);
  const includeWorldbooks = /getWorldbook\s*\(/.test(String(content || ''));
  const htmlContextKey = useMemo(() => {
    try {
      if (!htmlContext) return '';
      return JSON.stringify({ ...htmlContext, worldbooks: includeWorldbooks ? htmlContext.worldbooks : [] });
    } catch { return ''; }
  }, [htmlContext, includeWorldbooks]);

  useEffect(() => {
    function onMessage(event) {
      const data = event.data;
      if (!data || typeof data !== 'object' || data.type !== 'mingle-html-block-height') return;
      const root = ref.current;
      if (!root) return;
      for (const frame of root.querySelectorAll('iframe[data-frame-id]')) {
        if (frame.contentWindow === event.source && frame.dataset.frameId === data.id) {
          const height = Number(data.height);
          if (Number.isFinite(height) && height > 0) {
            frame.style.height = `${Math.min(1200, Math.max(36, Math.ceil(height)))}px`;
          }
          break;
        }
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    let cancelled = false;
    // 切换 renderHtml 或内容变化时，从原始 sanitized HTML 重建 DOM，避免旧代码块/iframe 包裹残留。
    root.innerHTML = html;
    enhanceRoleplayText(root);
    root.querySelectorAll('pre').forEach((pre) => {
      if (pre.parentElement?.classList.contains('md-code')) return;
      const code = pre.querySelector('code');
      const lang = (code?.className.match(/language-([\w+-]+)/) || [])[1] || 'code';
      const source = (code ? code.textContent : pre.textContent) || '';
      // 正则/状态栏常输出 ```html 或 ```text 包裹的完整 HTML 文档：按 html 渲染到隔离沙箱 iframe，而不是当纯代码显示。
      if (renderHtml && (/^(html|htm)$/i.test(lang) || looksLikeHtmlDocument(source))) {
        const frameId = `md-html-${++htmlFrameSeq}`;
        const wrap = document.createElement('div');
        wrap.className = 'md-html';
        const iframe = document.createElement('iframe');
        iframe.className = 'md-html-frame';
        iframe.setAttribute('sandbox', 'allow-scripts');
        iframe.setAttribute('title', 'HTML 渲染');
        iframe.setAttribute('loading', 'lazy');
        iframe.setAttribute('referrerpolicy', 'no-referrer');
        iframe.dataset.frameId = frameId;
        const frameContext = htmlContext ? (includeWorldbooks ? htmlContext : { ...htmlContext, worldbooks: [] }) : null;
        const finishFrame = (htmlSource) => {
          if (cancelled || !iframe.isConnected) return;
          iframe.srcdoc = withHtmlFrameSetup(htmlSource, frameId, frameContext);
        };
        wrap.appendChild(iframe);
        pre.parentNode.insertBefore(wrap, pre);
        pre.remove();
        if (needsOfflineLibReplace(source)) {
          loadOfflineLibs()
            .then((libs) => finishFrame(replaceExternalLibsOffline(source, libs)))
            .catch(() => finishFrame(source));
        } else {
          finishFrame(source);
        }
        return;
      }
      const wrap = document.createElement('div');
      wrap.className = 'md-code';
      const head = document.createElement('div');
      head.className = 'md-code-head';
      const label = document.createElement('span');
      label.textContent = lang;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '复制代码';
      button.addEventListener('click', () => {
        const text = code ? code.innerText : pre.innerText;
        const done = () => { button.textContent = '已复制'; setTimeout(() => { button.textContent = '复制代码'; }, 1200); };
        if (window.mingle?.copyText) window.mingle.copyText(text).then(done).catch(() => {});
        else if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done).catch(() => {});
      });
      head.appendChild(label);
      head.appendChild(button);
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(head);
      wrap.appendChild(pre);
      if (code) { try { hljs.highlightElement(code); } catch { /* 高亮失败时保留纯文本 */ } }
    });
    return () => { cancelled = true; };
    // htmlContext 变化（例如新的 <UpdateVariable> 更新了 stat_data）时需要重建 iframe 刷新状态栏。
  }, [html, renderHtml, htmlContextKey]);

  function handleClick(event) {
    const anchor = event.target.closest?.('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      event.preventDefault();
      window.open(href, '_blank', 'noopener');
    }
  }

  return <div className="md" ref={ref} onClick={handleClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' 代码块 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_>~#]/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
