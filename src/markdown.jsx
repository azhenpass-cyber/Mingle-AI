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

export function Markdown({ content }) {
  const ref = useRef(null);
  const html = useMemo(() => safeParse(content), [content]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelectorAll('pre').forEach((pre) => {
      if (pre.parentElement?.classList.contains('md-code')) return;
      const code = pre.querySelector('code');
      const lang = (code?.className.match(/language-([\w+-]+)/) || [])[1] || 'code';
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
  }, [html]);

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
