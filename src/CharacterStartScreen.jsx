import React from 'react';
import { Bot, MessageSquareText, Plus, Settings2, Sparkles, Upload } from 'lucide-react';
import { SAMPLE_CHARACTERS, buildSamplePersona } from './firstRun.js';

export function CharacterStartScreen({ personas = [], onPick, onImport, onManage, onCreate, hasChatProvider = true, onConfigureApi }) {
  const list = Array.isArray(personas) ? personas : [];
  return <div className="character-start">
    <div className="character-start-head">
      <span className="eyebrow">CHOOSE A CHARACTER</span>
      <h2>{list.length ? '选择一张角色卡开始对话' : '还没有角色卡，先用示例角色或自己新建一张'}</h2>
      <p>{list.length ? '每次新建对话都需要先选择角色卡；选择后会按角色卡的开场白开始新对话。' : '没有 SillyTavern / 角色卡 PNG 也没关系：可以直接用内置示例角色开始，也可以导入 PNG / JSON 角色卡，或只填名字快速新建。'}</p>
    </div>
    {!hasChatProvider && <div className="start-api-banner" role="status">
      <MessageSquareText size={17} />
      <div className="start-api-banner-copy"><b>还没有可用的聊天接口</b><span>先连接并启用一个聊天模型（OpenAI 兼容、Anthropic、Gemini、Ollama 等），配置后就能开始对话。</span></div>
      <button type="button" className="save-button" onClick={onConfigureApi}><Settings2 size={14} />配置聊天接口</button>
    </div>}
    {list.length === 0 && <div className="character-start-samples">
      <div className="character-start-samples-head"><Sparkles size={15} aria-hidden="true" /><b>没有角色卡？先用示例角色开始</b><span>由程序本地提供，无需下载或导入</span></div>
      <div className="character-start-samples-grid">
        {SAMPLE_CHARACTERS.map((item) => {
          const sample = buildSamplePersona(item.sampleKey) || item;
          return <button
            key={item.sampleKey}
            type="button"
            className="character-start-sample"
            title={`和示例角色「${item.name}」开始聊天`}
            onClick={() => onPick?.(sample)}
          >
            <span className="first-run-avatar" style={{ background: item.color || '#337f74' }}>{String(item.name || '?').trim().slice(0, 1)}</span>
            <span className="character-start-sample-copy">
              <b>{item.name}</b>
              <small>{item.description || item.category || '示例角色'}</small>
            </span>
          </button>;
        })}
      </div>
    </div>}
    {list.length > 0 && <div className="character-start-grid">
      {list.map((item) => <button key={item.id} type="button" className="character-start-card" onClick={() => onPick?.(item)}>
        <span className="character-start-avatar" style={{ background: item.color || '#337f74' }}>
          {item.avatar ? <img src={item.avatar} alt={item.name || ''} /> : String(item.name || '?').trim().slice(0, 1) || '?'}
        </span>
        <span className="character-start-copy">
          <b>{item.name || '未命名角色'}</b>
          <small>{item.description || item.category || '角色卡'}</small>
          <span className="character-start-tags">
            {item.category && <em>{item.category}</em>}
            {(item.greetings?.length || 0) > 0 && <em>{item.greetings.length} 条开场白</em>}
          </span>
        </span>
      </button>)}
    </div>}
    <div className="character-start-actions">
      <button type="button" className="save-button" onClick={onCreate}><Plus size={15} />新建角色卡</button>
      <button type="button" className="test-button" onClick={onImport}><Upload size={15} />导入角色卡</button>
      <button type="button" className="test-button" onClick={onManage}><Bot size={15} />管理角色卡</button>
    </div>
  </div>;
}
