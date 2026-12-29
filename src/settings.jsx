import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, BookOpen, Bot, Brain, Check, ChevronRight, ChevronUp, CircleHelp, Copy, Database, Download,
  ExternalLink, Eye, EyeOff, FolderOpen, Image as ImageIcon, Info, Layers, LoaderCircle, Palette, Pin, Plus, Puzzle, RefreshCw, Regex, Save,
  ScrollText, Search, Settings2, SlidersHorizontal, Trash2, Upload, UserRound, Volume2, X,
} from 'lucide-react';
import { applyRegexRules, buildMemoryInfo, normalizeMemory, normalizeRegexImport, normalizeRegexRule, regexRuleError } from './texttools.js';
import { PluginsPanel } from './plugins.jsx';
import { confirmDialog } from './confirm.js';
import { getDirtyStates } from './dirtyBus.js';
import { TickCheck } from './TickCheck.jsx';
import { normalizeProviderBaseUrl, defaultGeneratePath } from './providerUrl.js';
import { normalizeImageLoras } from './imageOptions.js';
import {
  DEFAULT_IMAGE_RULE,
  detectWorldbookImageRuleConflicts,
  imageRuleSourceLabel,
  normalizeImageRule,
  normalizeImageRuleSource,
} from './imageRule.js';
import { buildImageRulePreview } from './chatImages.js';
import { collectCharacterAppearances } from './imageAppearance.js';
import { isRealisticWorkflow } from './imageRealism.js';

const templates = [
  { type: 'chat', kind: 'openai', name: 'OpenAI 兼容', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini', chatPath: '/v1/chat/completions' },
  { type: 'chat', kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-sonnet-latest', chatPath: '/v1/messages' },
  { type: 'chat', kind: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.0-flash', chatPath: '' },
  { type: 'chat', kind: 'ollama', name: 'Ollama 本地', baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b', chatPath: '/api/chat' },
  { type: 'chat', kind: 'openai', name: '阿里百炼 Token Plan', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', model: 'deepseek-v4.1-flash-1214', chatPath: '/v1/chat/completions' },
  { type: 'image', kind: 'openai-image', name: 'OpenAI 兼容生图', baseUrl: 'https://api.openai.com', model: 'gpt-image-1', generatePath: '/v1/images/generations' },
  { type: 'image', kind: 'openai-image', name: '中转站生图 API', baseUrl: '', model: '', generatePath: '/v1/images/generations' },
  { type: 'image', kind: 'gemini-image', name: 'Gemini 原生生图', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash-image', generatePath: '' },
  { type: 'image', kind: 'nai', name: 'NovelAI (NAI)', baseUrl: 'https://image.novelai.net', model: 'nai-diffusion-4-5-full', generatePath: '/ai/generate-image' },
  { type: 'image', kind: 'comfyui', name: 'ComfyUI', baseUrl: 'http://127.0.0.1:8188', model: '', generatePath: '/prompt', historyPath: '/history', viewPath: '/view' },
  { type: 'image', kind: 'sd-webui', name: 'Stable Diffusion WebUI', baseUrl: 'http://127.0.0.1:7860', model: '', generatePath: '/sdapi/v1/txt2img' },
  { type: 'image', kind: 'custom-image', name: '自定义生图接口', baseUrl: '', model: '', generatePath: '/', responsePath: 'data.0.b64_json' },
];
const makeId = () => crypto.randomUUID();
const blankJson = '{}';

/** 比较输入框文本与已保存值：数字按数值比较（0.70 与 0.7 视为相同），其余按文本比较。 */
function sameNumberText(raw, saved) {
  const text = String(raw ?? '').trim();
  const savedText = String(saved ?? '').trim();
  if (text === '' || savedText === '') return text === savedText;
  const a = Number(text);
  const b = Number(savedText);
  return Number.isFinite(a) && Number.isFinite(b) ? a === b : text === savedText;
}

/** 子面板把未保存状态汇报给 SettingsPage；卸载时自动清除该面板的登记。 */
function useDirtyFlag(onDirtyChange, key, label, dirty) {
  useEffect(() => {
    onDirtyChange?.(key, label, Boolean(dirty));
  }, [onDirtyChange, key, label, dirty]);
  useEffect(() => () => { onDirtyChange?.(key, label, false); }, [onDirtyChange, key, label]);
}

const NAV_ITEMS = [
  { key: 'image', label: '生图设置', icon: ImageIcon },
  { key: 'models', label: '模型与服务', icon: SlidersHorizontal },
  { key: 'characters', label: '角色', icon: Bot },
  { key: 'images', label: '图片创作', icon: ImageIcon },
  { key: 'workflows', label: '工作流中心', icon: Layers },
  { key: 'presets', label: '预设', icon: ScrollText },
  { key: 'worldbooks', label: '世界书', icon: BookOpen },
  { key: 'regex', label: '正则', icon: Regex },
  { key: 'memory', label: '记忆', icon: Brain },
  { key: 'plugins', label: '插件', icon: Puzzle },
  { key: 'general', label: '设置', icon: Settings2 },
];
const NAV_KEYWORDS = {
  image: '生图 API 接口 生图设置 每轮 图片数 数量 配图 滑块 画布 比例 分辨率 自定义 comfyui 工作流 提示词 角色外观 通用标签 用户外观 出图规则 配图规则 提示词规则 生图规则 AI 出图规则 标签数 英文标签 补充规则 规则来源 世界书优先 软件规则',
  models: '模型 接口 api 聊天 语音 朗读 tts 请求路径 模型列表 测试连接 v1',
  characters: '角色 角色卡 角色编辑器 删除角色',
  images: '图片 图片创作 生图 张数 数量 每轮 配图 滑块 画布 比例 分辨率 自定义 comfyui 工作流',
  workflows: '工作流 comfyui 节点 映射 提示词 lora',
  presets: '预设 提示词 条目 启用 打勾 默认预设',
  worldbooks: '世界书 设定 关键词 常驻 条目 启用 打勾 角色外观',
  regex: '正则 规则 替换 匹配 过滤 显示',
  memory: '记忆 长记忆 总结 全局记忆 前情提要 摘要',
  plugins: '插件 卸载 运行 安装 权限 错误',
  general: '设置 用户身份 用户描述 用户外观 用户外观标签 主角 人设 性别 年龄 身份 昵称 名字 头像 颜色 我 主题 外观 纸白 夜墨 青绿 暖砂 雾蓝 数据 目录 备份 恢复 导出 导入 反馈 报错 诊断 zip 关于 版本 便携 迁移 comfyui 检测',
};
/** 设置搜索的字段级结果：切换 section/panel 后按 data-settings-anchor 滚动到具体字段并短暂高亮。 */
const SEARCH_FIELDS = [
  {
    key: 'user-identity', label: '用户身份与描述', badge: '设置', icon: UserRound,
    section: 'general', panel: '', anchor: 'user-identity',
    keywords: '用户身份 用户描述 用户外观 用户外观标签 主角 人设 性别 年龄 身份 外貌 服装 性格 昵称 名字 头像 颜色 userName userDescription userAppearanceTags',
  },
  {
    key: 'chat-image-count', label: '每轮生成图片数', badge: '生图设置', icon: ImageIcon,
    section: 'image', panel: '', anchor: 'chat-image-count',
    keywords: '图片数 每轮 每轮图片数 配图数量 数量 张数 配图 滑块 聊天配图 chatImageCount',
  },
  {
    key: 'image-rule-source', label: '生图规则来源', badge: '生图设置', icon: ImageIcon,
    section: 'image', panel: '', anchor: 'image-rule-source',
    keywords: '规则来源 生图规则来源 世界书优先 软件规则 出图规则 配图规则 提示词规则 生图规则 imageRuleSource worldbook software 旧格式 冲突',
  },
  {
    key: 'ai-image-rule', label: 'AI 出图规则', badge: '生图设置', icon: ImageIcon,
    section: 'image', panel: '', anchor: 'ai-image-rule',
    keywords: '出图规则 配图规则 提示词规则 生图规则 规则 prompt rule 最小标签数 最大标签数 英文标签 标签数 补充规则 禁止堆叠 风格一致 固定外貌 可选字段',
  },
  {
    key: 'tts-settings', label: '语音设置', badge: '朗读', icon: Volume2,
    section: 'models', panel: 'tts-settings', anchor: 'tts-settings',
    keywords: '语音 语音服务 朗读 tts 试听 听 语速 自动朗读 声音 系统语音',
  },
  {
    key: 'data-backup', label: '数据与备份', badge: '设置', icon: Database,
    section: 'general', panel: '', anchor: 'data-backup',
    keywords: '备份 数据目录 数据 目录 恢复 导出数据 导入恢复 自动备份 快照 便携 迁移 comfyui 检测',
  },
];
const PANEL_TITLES = {
  'chat-api': '聊天 API', 'chat-settings': '模型设置',
  'tts-api': '朗读引擎', 'tts-settings': '语音设置',
  'image-api': '生图 API', 'image-settings': '生图设置',
};
const SECTION_TITLES = { image: '生图设置', images: '图片创作', workflows: '工作流中心', characters: '角色', presets: '预设', worldbooks: '世界书', regex: '正则', memory: '记忆', plugins: '插件', general: '设置' };
const EMBED_SECTIONS = ['images', 'workflows', 'characters', 'presets', 'worldbooks'];
const IDENTITY_COLORS = ['#c8795b', '#337f74', '#5576ad', '#9368a4', '#a77a36', '#52616b'];
const IMAGE_SIZES = [['1024x1024', '正方形 · 1:1'], ['1024x1536', '竖幅 · 2:3'], ['1536x1024', '横幅 · 3:2'], ['768x1360', '竖屏 · 9:16（768×1360，默认）'], ['1024x1792', '竖屏大图 · 1024×1792'], ['1792x1024', '宽屏 · 16:9']];
const API_LABELS = { chat: '聊天 API', image: '生图 API' };
const activeKeyOf = (type) => (type === 'image' ? 'activeImageProviderId' : 'activeProviderId');

function Row({ label, badge, warn, onClick }) {
  return <button className="st-row" onClick={onClick}>
    <b>{label}</b>
    <span className="st-row-end">{badge && <em className={warn ? 'warn' : ''}>{badge}</em>}<ChevronRight size={16} /></span>
  </button>;
}

function Group({ title, children }) {
  return <section className="st-group"><h2>{title}</h2><div className="st-card">{children}</div></section>;
}

export function SettingsPage({ state, initialSection = 'models', initialPanel = '', onBack, onUpdateSettings, onSaveProvider, onRemoveProvider, onSaveWorkflow, onSetMemories, onSetRegexRules, onToast, embedded = {}, plugins = [], onPluginsChange, hideNav = false, onOpenFeedback, onRegisterLeaveGuard }) {
  const [section, setSection] = useState(() => {
    const initial = initialSection || 'models';
    return initial === 'identity' || initial === 'theme' ? 'general' : initial;
  });
  const [panel, setPanel] = useState(initialPanel || '');
  const [navQuery, setNavQuery] = useState('');
  // 字段级搜索命中后要滚动/高亮的目标（anchor 对应 DOM 上的 data-settings-anchor）。
  const [searchFocus, setSearchFocus] = useState(null);
  const settingsScrollRef = useRef(null);
  // 未保存修改登记表：key = 面板标识，value = 展示给用户的名称。
  // 子面板通过 onDirtyChange(key, label, dirty) 汇报，SettingsPage 统一拦截所有离开入口。
  const dirtyRef = useRef(new Map());
  const leaveGuardRef = useRef(null);
  const [, setDirtyVersion] = useState(0);
  const reportDirty = useCallback((key, label, dirty) => {
    const map = dirtyRef.current;
    if (dirty) {
      if (map.get(key) === label) return;
      map.set(key, label);
    } else {
      if (!map.has(key)) return;
      map.delete(key);
    }
    setDirtyVersion((version) => version + 1);
  }, []);
  useEffect(() => {
    const sync = () => {
      for (const item of getDirtyStates()) reportDirty(item.key, item.label, Boolean(item.dirty));
    };
    const handler = (event) => {
      const detail = event.detail;
      if (detail && detail.key) reportDirty(detail.key, detail.label || '设置', Boolean(detail.dirty));
    };
    window.addEventListener('mingle:dirty-state', handler);
    sync();
    return () => window.removeEventListener('mingle:dirty-state', handler);
  }, [reportDirty]);

  const providers = state.providers || [];
  const settings = state.settings || {};
  const chatProvider = providers.find((item) => item.type === 'chat' && item.id === settings.activeProviderId) || null;
  const imageProvider = providers.find((item) => item.type === 'image' && item.id === settings.activeImageProviderId) || null;
  const dirtyLabels = Array.from(new Set(dirtyRef.current.values()));

  /** 有未保存修改时确认是否放弃；无修改时直接放行。 */
  async function confirmLeave() {
    if (!dirtyRef.current.size) return true;
    const names = Array.from(new Set(dirtyRef.current.values()));
    return confirmDialog({
      title: '有未保存的修改',
      message: `以下设置还有未保存的修改：${names.join('、')}。\n\n离开后这些修改将丢失，确定放弃并离开吗？`,
      confirmLabel: '放弃并离开',
      danger: true,
    });
  }
  // 供 App 顶部全局标签栏在离开设置页前复用同一套未保存确认；卸载时注销。
  leaveGuardRef.current = confirmLeave;
  useEffect(() => {
    if (!onRegisterLeaveGuard) return undefined;
    const guard = async () => (leaveGuardRef.current ? leaveGuardRef.current() : true);
    onRegisterLeaveGuard(guard);
    return () => onRegisterLeaveGuard(null);
    // 只在挂载/卸载时注册；guard 内部总是读取最新的 confirmLeave。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function goSection(item) {
    // 所有设置导航都在设置页内切换，不再跳出到单独页面
    const sameView = item.key === section && (panel === '' || item.key !== 'models');
    if (sameView) return;
    if (!(await confirmLeave())) return;
    setSection(item.key);
    setPanel('');
    setSearchFocus(null);
  }
  async function openPanel(key) {
    if (!(await confirmLeave())) return;
    if (key === 'image-api' || key === 'image-settings') { setSection('image'); setPanel(''); setSearchFocus(null); return; }
    setSection('models'); setPanel(key); setSearchFocus(null);
  }
  async function goPanelHome() {
    if (!(await confirmLeave())) return;
    setPanel('');
    setSearchFocus(null);
  }
  /** 字段级搜索结果：必要时切换 section/panel（先走未保存确认），再滚动到具体字段并高亮。 */
  async function goField(field) {
    const sameView = field.section === section && (field.panel || '') === panel;
    if (!sameView) {
      if (!(await confirmLeave())) return;
      setSection(field.section);
      setPanel(field.panel || '');
    }
    setSearchFocus({ anchor: field.anchor, at: Date.now() });
  }
  async function handleBack() {
    if (!(await confirmLeave())) return;
    onBack?.();
  }

  // 刷新 / 关闭窗口时同样拦截未保存修改（备份恢复重载通过 sessionStorage 跳过）
  useEffect(() => {
    const handleBeforeUnload = (event) => {
      try {
        if (sessionStorage.getItem('mingle:skip-settings-unload') === '1') {
          sessionStorage.removeItem('mingle:skip-settings-unload');
          return;
        }
        if (sessionStorage.getItem('mingle:skip-unload-save') === '1') return;
      } catch { /* ignore */ }
      if (!dirtyRef.current.size) return;
      // 交由主进程 will-prevent-unload 弹原生确认框，避免 beforeunload 内同步弹窗被 Electron 抑制
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // 字段级搜索：等内容渲染完成后滚动到 data-settings-anchor，并短暂高亮该字段。
  useEffect(() => {
    if (!searchFocus) return undefined;
    const root = settingsScrollRef.current;
    if (!root) return undefined;
    const target = root.querySelector(`[data-settings-anchor="${searchFocus.anchor}"]`);
    if (!target) return undefined;
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
    target.classList.add('st-search-hit');
    const timer = window.setTimeout(() => target.classList.remove('st-search-hit'), 2600);
    return () => {
      window.clearTimeout(timer);
      target.classList.remove('st-search-hit');
    };
  }, [searchFocus, section, panel]);

  const title = section === 'models' ? (panel ? PANEL_TITLES[panel] || '模型与服务' : '模型与服务') : SECTION_TITLES[section] || '设置';

  function renderModelsHome() {
    return <div className="st-groups">
      <Group title="聊天">
        <Row label="聊天 API" badge={chatProvider ? chatProvider.name : '未配置'} warn={!chatProvider} onClick={() => openPanel('chat-api')} />
        <Row label="模型设置" onClick={() => openPanel('chat-settings')} />
      </Group>
      <Group title="语音服务">
        <Row label="朗读引擎" badge="系统语音" onClick={() => openPanel('tts-api')} />
        <Row label="语音设置" onClick={() => openPanel('tts-settings')} />
      </Group>
    </div>;
  }

  function renderPanel() {
    const back = <button className="back-link st-panel-back" onClick={goPanelHome}><ArrowLeft size={14} />返回模型与服务</button>;
    const goApiHome = async () => { if (await confirmLeave()) setPanel(''); };
    const apiProps = { providers, settings, sessions: state.sessions || [], personas: state.personas || [], workflows: state.workflows || [], onSave: onSaveProvider, onRemove: onRemoveProvider, onSettings: onUpdateSettings, onToast, onBack: goApiHome, onDirtyChange: reportDirty };
    let body = null;
    if (panel === 'chat-api') body = <ApiManager type="chat" {...apiProps} />;
    else if (panel === 'chat-settings') body = <ChatSettingsPanel settings={settings} providers={providers} onUpdateSettings={onUpdateSettings} onToast={onToast} onDirtyChange={reportDirty} />;
    else if (panel === 'tts-api') body = <TtsApiPanel onOpen={async () => { if (await confirmLeave()) setPanel('tts-settings'); }} />;
    else if (panel === 'tts-settings') body = <TtsSettingsPanel settings={settings} onUpdateSettings={onUpdateSettings} onToast={onToast} onDirtyChange={reportDirty} />;
    // API 管理面板自己负责「返回模型与服务 / 返回接口列表」，避免重复返回按钮
    if (panel === 'chat-api') return body;
    return <>{back}{body}</>;
  }

  function renderSection() {
    if (section === 'image') return <ImageSettingsSection
      state={state}
      onSaveProvider={onSaveProvider}
      onRemoveProvider={onRemoveProvider}
      onSaveWorkflow={onSaveWorkflow}
      onUpdateSettings={onUpdateSettings}
      onToast={onToast}
      onDirtyChange={reportDirty}
    />;
    if (section === 'models') return panel ? renderPanel() : renderModelsHome();
    if (EMBED_SECTIONS.includes(section)) return embedded[section] || null;
    if (section === 'regex') return <RegexSection rules={state.regexRules || []} settings={state.settings || {}} onUpdateSettings={onUpdateSettings} onChange={onSetRegexRules} onToast={onToast} />;
    if (section === 'memory') return <MemorySection memories={state.memories || []} settings={state.settings || {}} providers={state.providers || []} onChange={onSetMemories} onUpdateSettings={onUpdateSettings} onToast={onToast} onDirtyChange={reportDirty} />;
    if (section === 'plugins') return <PluginsPanel plugins={plugins} onPluginsChange={onPluginsChange} onToast={onToast} onDirtyChange={reportDirty} />;
    if (section === 'general') return <GeneralSection state={state} onToast={onToast} onOpenFeedback={onOpenFeedback} onSaveProvider={onSaveProvider} onOpenImageSettings={() => { void goSection({ key: 'image' }); }} onUpdateSettings={onUpdateSettings} onDirtyChange={reportDirty} />;
    return null;
  }

  const isEmbed = EMBED_SECTIONS.includes(section) && Boolean(embedded[section]);
  // 顶部胶囊标签页 + 搜索：多关键词按空格拆分，全部命中才算匹配（与整串包含相比更适合「生图 数量」这类输入）。
  const navQueryText = navQuery.trim().toLowerCase();
  const navTokens = navQueryText ? navQueryText.split(/\s+/).filter(Boolean) : [];
  const navMatchesQuery = (haystack) => navTokens.every((token) => haystack.toLowerCase().includes(token));
  const navFieldMatches = navQueryText ? SEARCH_FIELDS.filter((item) => navMatchesQuery(`${item.label}\n${item.keywords}`)) : [];
  const navItemMatches = navQueryText ? NAV_ITEMS.filter((item) => navMatchesQuery(`${item.label}\n${NAV_KEYWORDS[item.key] || ''}`)) : [];

  return <main className={`main-panel full-panel settings-page ${isEmbed ? 'embedding' : ''} ${hideNav ? 'hide-nav' : ''}`}>
    {!hideNav && <header className="settings-topbar">
      <button type="button" className="settings-back" onClick={handleBack}><ArrowLeft size={15} />返回</button>
      <nav className="settings-tabs" aria-label="功能页面">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return <button key={item.key} type="button" className={`settings-tab ${section === item.key ? 'active' : ''}`} title={item.label} aria-current={section === item.key ? 'page' : undefined} onClick={() => goSection(item)}>
            <Icon size={14} aria-hidden="true" /><span>{item.label}</span>
          </button>;
        })}
      </nav>
      <label className="settings-search">
        <Search size={13} aria-hidden="true" />
        <input type="search" value={navQuery} onChange={(event) => setNavQuery(event.target.value)} placeholder="搜索设置，例如：图片数 / 语音 / 备份" aria-label="搜索设置" />
        {navQuery && <button type="button" onClick={() => setNavQuery('')} title="清除搜索" aria-label="清除搜索"><X size={12} /></button>}
      </label>
      {navQueryText && <div className="settings-search-panel" role="listbox" aria-label="设置搜索结果">
        {!navFieldMatches.length && !navItemMatches.length && <div className="settings-nav-empty">没有匹配的设置项</div>}
        {navFieldMatches.map((item) => {
          const Icon = item.icon;
          return <button key={`field-${item.key}`} type="button" role="option" className="settings-search-item st-search-field" title={`${item.label} · ${item.badge}`} onClick={() => { setNavQuery(''); void goField(item); }}>
            <Icon size={15} aria-hidden="true" /><span>{item.label}</span><small>{item.badge}</small>
          </button>;
        })}
        {navItemMatches.map((item) => {
          const Icon = item.icon;
          return <button key={item.key} type="button" role="option" className={`settings-search-item ${section === item.key ? 'active' : ''}`} onClick={() => { setNavQuery(''); void goSection(item); }}>
            <Icon size={15} aria-hidden="true" /><span>{item.label}</span>
          </button>;
        })}
      </div>}
    </header>}
    <section className="settings-content">
      <header className="settings-head">
        {hideNav && <button className="back-link settings-drawer-back" onClick={handleBack}><ArrowLeft size={14} />返回</button>}
        <h1>{title}{dirtyLabels.length > 0 && <em className="st-unsaved" title={`未保存的修改：${dirtyLabels.join('、')}`}>未保存</em>}</h1>
      </header>
      <div className={`settings-scroll ${isEmbed ? 'embed' : ''}`} ref={settingsScrollRef}>
        <div className={`settings-column ${isEmbed ? 'embed' : ''}`}>
          {isEmbed ? <div className="settings-embed" data-section={section}>{embedded[section]}</div> : renderSection()}
        </div>
      </div>
      {!isEmbed && dirtyLabels.length > 0 && <div className="st-unsaved-bar" role="status" aria-live="polite">
        <span className="st-unsaved-bar-dot" aria-hidden="true" />
        <span>有未保存的修改：<b>{dirtyLabels.join('、')}</b>。请点击当前表单里的保存按钮；直接离开会先确认是否放弃。</span>
      </div>}
    </section>
  </main>;
}

/* ---------------- 接口管理（内嵌版） ---------------- */

function ApiManager({ type, providers, settings, sessions = [], personas = [], workflows = [], onSave, onRemove, onSettings, onToast, onBack, onDirtyChange }) {
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(null);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [testOk, setTestOk] = useState(false);
  const [saveTesting, setSaveTesting] = useState(false);
  const [testingImage, setTestingImage] = useState(false);
  const [testImageResult, setTestImageResult] = useState(null);
  const [testImageError, setTestImageError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [apiError, setApiError] = useState('');
  const [models, setModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [manualModelMode, setManualModelMode] = useState(false);
  const baselineRef = useRef('');
  const autoFetchRef = useRef('');
  const editingRef = useRef(null);
  // 表单每次被修改都会递增；异步测试完成后用它判断“测试期间是否改过表单”，避免保存未经测试的内容
  const draftVersionRef = useRef(0);
  // 编辑会话/异步动作序号：关闭或重新打开编辑器后，旧请求的结果会被丢弃
  const actionSeqRef = useRef(0);
  const saveTestRunningRef = useRef(false);

  const items = providers.filter((provider) => provider.type === type);
  const activeKey = activeKeyOf(type);
  const activeId = settings[activeKey];
  const draftDirty = Boolean(editing && draft && JSON.stringify(draft) !== baselineRef.current);
  useDirtyFlag(onDirtyChange, `api-${type}`, '接口配置', draftDirty);
  const chatBusy = testing || saveTesting;
  const busy = chatBusy || testingImage;

  function begin(template, existing = null) {
    const base = existing ? { ...existing } : { ...template, id: makeId(), headersText: blankJson, requestBodyText: blankJson, enabled: true };
    if (base.baseUrl) base.baseUrl = normalizeProviderBaseUrl(base.baseUrl, base.kind);
    const nextDraft = { ...base, headersText: base.headersText || JSON.stringify(base.headers || {}, null, 2), requestBodyText: base.requestBodyText || JSON.stringify(base.requestBody || {}, null, 2) };
    baselineRef.current = JSON.stringify(nextDraft);
    actionSeqRef.current += 1;
    draftVersionRef.current += 1;
    editingRef.current = existing?.id || 'new';
    saveTestRunningRef.current = false;
    setDraft(nextDraft);
    setEditing(existing?.id || 'new'); setTestResult(''); setTestOk(false); setTesting(false); setSaveTesting(false); setTestingImage(false); setTestImageResult(null); setTestImageError(''); setApiError(''); setAdvanced(false); setModels([]); setShowKey(false); setManualModelMode(false); autoFetchRef.current = '';
  }

  // 编辑已有接口时自动拉一次模型列表，让模型下拉框直接有选项（只自动拉一次）
  useEffect(() => {
    if (!editing || editing === 'new' || !draft?.baseUrl) return;
    if (autoFetchRef.current === editing) return;
    autoFetchRef.current = editing;
    fetchModels(true);
  }, [editing]);
  async function closeEditor() {
    if (draftDirty) {
      const ok = await confirmDialog({
        title: '放弃接口修改',
        message: '当前接口配置有尚未保存的修改，返回接口列表将丢失这些修改。',
        confirmLabel: '放弃修改',
        danger: true,
      });
      if (!ok) return;
    }
    actionSeqRef.current += 1;
    draftVersionRef.current += 1;
    editingRef.current = null;
    saveTestRunningRef.current = false;
    setEditing(null); setDraft(null); setTestResult(''); setTestOk(false); setTesting(false); setSaveTesting(false); setTestingImage(false); setTestImageResult(null); setTestImageError(''); setApiError(''); setModels([]); setShowKey(false); setManualModelMode(false); autoFetchRef.current = '';
  }
  function update(field, value) {
    draftVersionRef.current += 1;
    setDraft((current) => ({ ...current, [field]: value }));
    setApiError(''); setTestResult(''); setTestOk(false);
  }
  function draftErrorMessage(error, fallback = '请检查表单内容。') {
    return error instanceof SyntaxError ? '请求头或附加请求体不是有效 JSON。' : (error?.message || fallback);
  }
  /** 去掉 Electron IPC 包装前缀（Error invoking remote method 'xxx': Error: ），只保留用户能看懂的原因。 */
  function readableError(error, fallback = '操作失败，请稍后重试。') {
    let message = String(error?.message || error || '').trim();
    message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
    return message || fallback;
  }
  function parseDraftFields() {
    const headers = JSON.parse(draft?.headersText || '{}');
    const requestBody = JSON.parse(draft?.requestBodyText || '{}');
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error('自定义请求头必须是 JSON 对象。');
    if (!requestBody || typeof requestBody !== 'object' || Array.isArray(requestBody)) throw new Error('附加请求参数必须是 JSON 对象。');
    return { headers, requestBody };
  }
  /** 测试连通性用的请求参数（不强制要求名称/模型，便于先测地址再补全）。 */
  function parsedDraft() {
    const { headers, requestBody } = parseDraftFields();
    return { ...draft, baseUrl: normalizeProviderBaseUrl(draft.baseUrl, draft.kind), headers, requestBody };
  }
  /** 校验表单并生成最终保存用的接口对象；「保存并测试」会用同一份对象测试与保存，避免参数不一致。 */
  function buildProviderPayload() {
    const { headers, requestBody } = parseDraftFields();
    if (!String(draft?.name || '').trim() || !String(draft?.baseUrl || '').trim()) throw new Error('请填写服务名称和接口地址。');
    const needsModel = draft.type === 'chat' || (draft.type === 'image' && ['openai-image', 'gemini-image', 'nai'].includes(draft.kind));
    if (needsModel && !String(draft.model || '').trim()) throw new Error('请选择或填写模型名称。');
    return {
      ...draft,
      baseUrl: normalizeProviderBaseUrl(draft.baseUrl, draft.kind),
      generatePath: draft.type === 'image' ? String(draft.generatePath || '').trim() : draft.generatePath,
      name: String(draft.name || '').trim(),
      model: String(draft.model || '').trim(),
      headers,
      requestBody,
      headersText: undefined,
      requestBodyText: undefined,
    };
  }

  async function test() {
    if (draft?.type !== 'chat' || chatBusy) return;
    const seq = ++actionSeqRef.current;
    const versionAtStart = draftVersionRef.current;
    setTesting(true); setTestResult(''); setTestOk(false);
    try {
      let requestProvider;
      try { requestProvider = parsedDraft(); }
      catch (error) {
        if (actionSeqRef.current === seq) { setTestResult(draftErrorMessage(error, '请检查表单内容。')); setTestOk(false); }
        return;
      }
      const result = await window.mingle.testProvider(requestProvider, draft.type);
      if (actionSeqRef.current !== seq || draftVersionRef.current !== versionAtStart) return;
      setTestResult(result || '连接成功。');
      setTestOk(true);
    }
    catch (error) {
      if (actionSeqRef.current === seq && draftVersionRef.current === versionAtStart) {
        setTestResult(readableError(error, '测试失败，请检查接口地址、密钥与模型设置。'));
        setTestOk(false);
      }
    }
    finally { if (actionSeqRef.current === seq) setTesting(false); }
  }
  async function saveAndTest() {
    if (draft?.type !== 'chat' || chatBusy || saveTestRunningRef.current) return;
    setApiError('');
    setTestResult(''); setTestOk(false);
    let payload;
    try { payload = buildProviderPayload(); }
    catch (error) {
      setApiError(draftErrorMessage(error, '请检查表单内容。'));
      return;
    }
    saveTestRunningRef.current = true;
    const seq = ++actionSeqRef.current;
    const versionAtStart = draftVersionRef.current;
    setSaveTesting(true);
    try {
      try {
        await window.mingle.testProvider(payload, 'chat');
      } catch (error) {
        if (actionSeqRef.current === seq && draftVersionRef.current === versionAtStart) {
          setTestResult(`测试未通过，尚未保存：${readableError(error, '请检查接口地址、密钥与模型设置。')}`);
          setTestOk(false);
        }
        return;
      }
      // 测试期间关闭了编辑器或改了表单：不自动保存，避免保存未经测试的内容
      if (actionSeqRef.current !== seq || !editingRef.current) return;
      if (draftVersionRef.current !== versionAtStart) {
        setTestResult('测试已通过，但测试期间表单有改动，尚未保存。请重新点击「保存并测试」。');
        setTestOk(false);
        return;
      }
      onSave(payload);
      editingRef.current = null;
      draftVersionRef.current += 1;
      setEditing(null); setDraft(null); setTestResult(''); setTestOk(false); setApiError('');
      onToast('测试通过，接口配置已保存。');
    } finally {
      if (actionSeqRef.current === seq) {
        saveTestRunningRef.current = false;
        setSaveTesting(false);
      }
    }
  }
  async function testGenerateImage() {
    if (draft?.type !== 'image' || testingImage || saveTesting) return;
    if (!String(draft.baseUrl || '').trim()) { setTestImageResult(null); setTestImageError('请先填写接口地址。'); return; }
    const needsModel = ['openai-image', 'gemini-image', 'nai'].includes(draft.kind);
    if (needsModel && !String(draft.model || '').trim()) { setTestImageResult(null); setTestImageError('请选择或填写模型名称。'); return; }
    let provider;
    try { provider = parsedDraft(); }
    catch (error) {
      setTestImageResult(null);
      setTestImageError(error instanceof SyntaxError ? '请求头或附加请求体不是有效 JSON。' : error.message);
      return;
    }
    let chosenWorkflow = null;
    if (provider.kind === 'comfyui') {
      chosenWorkflow = workflows.find((item) => item.id === settings.activeWorkflowId) || workflows[0] || null;
      if (!chosenWorkflow) {
        setTestImageResult(null);
        setTestImageError('请先在「工作流中心」导入一个工作流，并设为当前工作流后再测试。');
        return;
      }
    }
    const confirmed = await confirmDialog({
      title: '测试生图（会消耗额度）',
      message: '这会实际调用生图接口生成一张测试图片，通常会计入一次接口额度/费用（本地 ComfyUI / SD WebUI 则会占用本地算力）。\n\n确定继续吗？',
      confirmLabel: '消耗额度并测试',
      danger: false,
    });
    if (!confirmed) return;
    setTestingImage(true); setTestImageError(''); setTestImageResult(null);
    try {
      const requestId = 'test-image-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now());
      const res = await window.mingle.startImage(requestId, provider, {
        prompt: 'A simple red apple on a clean white table, photorealistic, soft daylight, minimal test image',
        width: 512,
        height: 512,
        ...(provider.model ? { model: provider.model } : {}),
        ...(provider.kind === 'comfyui' && chosenWorkflow ? { workflow: chosenWorkflow.json, mapping: chosenWorkflow.mapping, loras: chosenWorkflow.mapping?.loras || [] } : {}),
      });
      if (res?.ok && res.result?.dataUrl) setTestImageResult(res.result.dataUrl);
      else setTestImageError(res?.error || (res?.cancelled ? '已取消测试。' : '测试生图失败。'));
    } catch (error) {
      setTestImageError(readableError(error, '测试生图失败，请检查接口地址、密钥与模型设置。'));
    } finally {
      setTestingImage(false);
    }
  }
  async function fetchModels(auto = false) {
    if (testing || saveTesting || testingImage) return;
    if (!draft?.baseUrl) { if (!auto) setApiError('请先填写接口地址。'); return; }
    if (auto && ['comfyui', 'sd-webui'].includes(draft.kind)) return;
    setLoadingModels(true); setApiError('');
    try {
      let requestProvider;
      try { requestProvider = parsedDraft(); }
      catch (error) { if (!auto) setApiError(error instanceof SyntaxError ? '请求头或附加请求体不是有效 JSON。' : error.message); return; }
      const list = await window.mingle.listModels(requestProvider);
      setModels(list || []);
      if (!list?.length) { if (!auto) setApiError('接口没有返回任何模型，请选择“手动输入模型…”。'); }
      else if (!draft.model && !auto) update('model', list[0]);
    } catch (error) { if (!auto) setApiError(`获取模型列表失败：${readableError(error, '请检查接口地址与密钥。')}`); }
    finally { setLoadingModels(false); }
  }
  function save() {
    if (busy) return;
    try {
      const payload = buildProviderPayload();
      onSave(payload);
      editingRef.current = null;
      draftVersionRef.current += 1;
      setEditing(null); setDraft(null); setTestResult(''); setTestOk(false); setApiError('');
      onToast('接口配置已保存。');
    } catch (error) {
      setApiError(draftErrorMessage(error, '保存失败，请检查表单内容。'));
    }
  }
  async function deleteProvider(provider) {
    const providerId = provider.id;
    const usedBySessions = (sessions || []).filter((session) => session?.providerId === providerId).length;
    const imagePersonas = (personas || []).filter((persona) => persona?.imageStyle?.providerId === providerId).length;
    const settingFields = [
      ['activeProviderId', '默认聊天接口'],
      ['activeImageProviderId', '默认生图接口'],
      ['memoryProviderId', '长记忆接口'],
    ];
    const settingRefs = settingFields.filter(([key]) => settings?.[key] === providerId).map(([, label]) => label);
    const remainingSameType = (providers || []).filter((item) => item.type === provider.type && item.id !== providerId);
    const fallbackName = remainingSameType[0]?.name || '';
    const noRemainingHint = remainingSameType.length ? '' : '（当前没有其他同类接口可用）';
    const impacts = [];
    if (usedBySessions) impacts.push(`有 ${usedBySessions} 个会话正在指定此接口，删除后将回退到默认接口或剩余可用接口${noRemainingHint}。`);
    if (imagePersonas) impacts.push(`有 ${imagePersonas} 个角色的生图风格引用了此接口，删除后这些引用会被清除。`);
    if (settingRefs.length) impacts.push(`设置中的${settingRefs.join('、')}正在使用此接口，删除后将${fallbackName ? `回退到剩余接口「${fallbackName}」` : '被清空（没有其他可用的同类接口）'}。`);
    const lines = [
      `移除「${provider.name}」接口？`,
      '',
      '删除后该接口的配置与密钥将被永久移除，无法恢复。',
      '',
      impacts.length ? '影响范围：' : '当前没有会话、角色配置或默认设置引用此接口。',
      ...impacts.map((item) => `· ${item}`),
    ];
    const confirmed = await confirmDialog({
      title: '删除接口',
      message: lines.join('\n'),
      confirmLabel: '删除接口',
      danger: true,
    });
    if (!confirmed) return;
    onRemove(provider.id);
    onToast('接口已移除。');
  }

  if (editing) {
    return <div className="st-api-editor">
      <button type="button" className="back-link" onClick={closeEditor} title="返回接口列表（未保存的修改会先确认）"><ArrowLeft size={14} />返回接口列表</button>
      <div className="editor-title"><h3>{draft.name || '新接口'}</h3><span>{draft.kind}</span></div>
      <div className="form-grid">
        <label>服务名称<input value={draft.name} onChange={(event) => update('name', event.target.value)} /></label>
        <label>接口地址
          <input
            value={draft.baseUrl}
            onChange={(event) => update('baseUrl', event.target.value)}
            onBlur={() => { const next = normalizeProviderBaseUrl(draft.baseUrl, draft.kind); if (next !== draft.baseUrl) update('baseUrl', next); }}
            placeholder="https://api.example.com（自动补 /v1）"
          />
          <span className="field-hint">没有写路径时自动补 /v1；已有 /v1、/api 等路径则保持不变</span>
        </label>
        {(draft.type === 'chat' || (draft.type === 'image' && draft.kind !== 'comfyui' && draft.kind !== 'sd-webui')) && <label className="full-field">{draft.type === 'chat' ? '模型名称' : '生图模型'}
          <div className="model-field">
            {manualModelMode ? (
              <input value={draft.model || ''} onChange={(event) => update('model', event.target.value)} placeholder={draft.type === 'chat' ? '例如：gpt-4o-mini / qwen2.5:7b' : draft.kind === 'nai' ? '例如：nai-diffusion-4-5-full' : '例如：gpt-image-1 / dall-e-3 / gemini-2.5-flash-image'} />
            ) : (
              <select
                className="model-select"
                value={draft.model || ''}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === '__manual__') { setManualModelMode(true); return; }
                  update('model', value);
                }}
                aria-label="选择模型"
              >
                <option value="">{draft.type === 'chat' ? '请选择模型（留空跟随接口默认）' : '请选择模型'}</option>
                {draft.model && !models.includes(draft.model) && <option value={draft.model}>{draft.model}（当前）</option>}
                {models.map((item) => <option key={item} value={item}>{item}</option>)}
                <option value="__manual__">手动输入模型…</option>
              </select>
            )}
            {manualModelMode && models.length > 0 && <button type="button" className="test-button" onClick={() => setManualModelMode(false)}>从列表选择</button>}
            <button type="button" className="test-button" onClick={() => fetchModels(false)} disabled={loadingModels || busy}>{loadingModels ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}{models.length ? '刷新模型列表' : '获取模型列表'}</button>
          </div>
          {models.length > 0 && <span className="model-count">已获取 {models.length} 个模型，已改为下拉选择；需要列表外的模型可选“手动输入模型…”。</span>}
        </label>}
        {draft.kind !== 'ollama' && draft.kind !== 'comfyui' && draft.kind !== 'sd-webui' && <label className="full-field">API 密钥
          <div className="secret-field"><input type={showKey ? 'text' : 'password'} value={draft.apiKey || ''} onChange={(event) => update('apiKey', event.target.value)} placeholder="粘贴服务商提供的密钥" /><button type="button" onClick={() => setShowKey(!showKey)} title={showKey ? '隐藏密钥' : '显示密钥'}>{showKey ? <EyeOff size={15} /> : <Eye size={15} />}</button></div>
        </label>}
        {draft.type === 'chat' && <label>聊天请求路径<input value={draft.chatPath || ''} onChange={(event) => update('chatPath', event.target.value)} placeholder="/v1/chat/completions" /></label>}
        {draft.type === 'image' && draft.kind !== 'gemini-image' && <label>生成请求路径（可选）<input value={draft.generatePath || ''} onChange={(event) => update('generatePath', event.target.value)} placeholder={`留空自动使用 ${defaultGeneratePath(draft.kind)}`} /><span className="field-hint">留空即可，默认使用 {defaultGeneratePath(draft.kind)}</span></label>}
        {draft.kind === 'gemini-image' && <label className="full-field">生图请求路径（留空自动使用 /v1beta/models/模型:generateContent）<input value={draft.generatePath || ''} onChange={(event) => update('generatePath', event.target.value)} placeholder="留空即可" /></label>}
        {draft.kind === 'comfyui' && <>
          <label>历史查询路径<input value={draft.historyPath || ''} onChange={(event) => update('historyPath', event.target.value)} /></label>
          <label>图片读取路径<input value={draft.viewPath || ''} onChange={(event) => update('viewPath', event.target.value)} /></label>
          <label className="full-field">默认工作流 JSON（可选，推荐在「工作流中心」管理）<textarea rows={4} value={typeof draft.workflow === 'string' ? draft.workflow : JSON.stringify(draft.workflow || {}, null, 2)} onChange={(event) => update('workflow', event.target.value)} placeholder="粘贴 ComfyUI 的 API 格式工作流 JSON" /></label>
        </>}
        {draft.kind === 'custom-image' && <label className="full-field">图片字段路径<input value={draft.responsePath || ''} onChange={(event) => update('responsePath', event.target.value)} placeholder="data.0.b64_json" /></label>}
      </div>
      <button type="button" className="advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><ChevronUp size={14} style={{ transform: advanced ? 'none' : 'rotate(180deg)', transition: 'transform .14s' }} />高级请求设置</button>
      {advanced && <div className="advanced-fields">
        <label>自定义请求头 JSON<textarea rows={3} value={draft.headersText} onChange={(event) => update('headersText', event.target.value)} /></label>
        <label>附加请求参数 JSON<textarea rows={4} value={draft.requestBodyText} onChange={(event) => update('requestBodyText', event.target.value)} /></label>
      </div>}
      {draft.type === 'chat' && testResult && <div className={`test-result ${testOk ? 'ok' : 'bad'}`} role={testOk ? 'status' : 'alert'} aria-live="polite">{testResult}</div>}
      {apiError && <div className="form-error" role="alert">{apiError}</div>}
      {draft.type === 'chat' && <div className="st-save-test-hint">「保存并测试」会先校验表单并测试连通性，通过后才会保存；测试失败会留在本页并显示原因，不会改动已保存的接口。「保存接口」则不测试直接保存。</div>}
      <div className="editor-actions">
        {draft.type === 'chat' && <button type="button" className="test-button" onClick={test} disabled={chatBusy}>{testing ? <LoaderCircle className="spin" size={15} /> : <ExternalLink size={14} />}{testing ? '正在测试' : '测试连通性'}</button>}
        {draft.type === 'image' && <button type="button" className="test-button" onClick={testGenerateImage} disabled={busy} title="会实际生成一张图，可能消耗一次接口额度或占用本地算力">{testingImage ? <LoaderCircle className="spin" size={14} /> : <ImageIcon size={14} />}测试生图（消耗额度）</button>}
        <button type="button" className={draft.type === 'chat' ? 'test-button' : 'save-button'} onClick={save} disabled={busy} title={draft.type === 'chat' ? '不测试连通性，直接保存当前配置' : '保存生图接口配置'}><Save size={15} />保存接口</button>
        {draft.type === 'chat' && <button type="button" className="save-button st-save-and-test" onClick={saveAndTest} disabled={chatBusy} title="先校验表单并测试连通性，通过后才保存；失败不保存">{saveTesting ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}{saveTesting ? '正在测试并保存…' : '保存并测试'}</button>}
      </div>
      {draft.type === 'image' && <>
        <div className="test-image-hint">测试生图会实际生成一张图片，可能消耗一次接口额度/费用；本地接口会占用算力。</div>
        {(testingImage || testImageResult || testImageError) && <div className="test-image-result" aria-live="polite">
          {testingImage && <div className="test-image-status"><LoaderCircle className="spin" size={14} />正在生成测试图（会消耗额度/算力）…</div>}
          {!testingImage && testImageResult && <>
            <img className="test-image-preview" src={testImageResult} alt="测试生成的图片预览" />
            <div className="test-image-status">测试图生成成功（仅预览，未保存到图片库）</div>
          </>}
          {!testingImage && testImageError && <div className="form-error">{testImageError}</div>}
        </div>}
      </>}
    </div>;
  }

  return <>
    {onBack && <button className="back-link st-panel-back" onClick={onBack}><ArrowLeft size={14} />返回模型与服务</button>}
    <p className="st-panel-desc">{type === 'chat' ? '配置聊天模型接口，密钥保存在这台电脑上并加密存储。' : '配置生图接口：支持 OpenAI 兼容生图 / 中转站 /v1/images/generations、Gemini 原生生图、NovelAI (NAI)、ComfyUI、SD WebUI 与自定义接口。'}</p>
    <div className="st-api-list">
      {items.map((provider) => {
        const isActive = activeId === provider.id;
        return <article className={`st-api-card ${isActive ? 'on' : ''}`} key={provider.id}>
          <button
            type="button"
            className={`st-api-pick ${isActive ? 'chosen' : ''}`}
            title={isActive ? '当前默认接口（已选中）' : '点击将这张卡片设为当前默认接口'}
            aria-pressed={isActive}
            onClick={() => { if (!isActive) onSettings({ [activeKey]: provider.id }); }}
          >
            <span className="st-api-dot" aria-hidden="true"><span /></span>
            <span className="st-api-copy"><b>{provider.name}</b><small>{provider.model || provider.baseUrl} · {provider.kind}</small></span>
          </button>
          {isActive
            ? <em className="st-api-current"><Check size={12} aria-hidden="true" />当前</em>
            : <button type="button" className="st-set-active" title="设为当前默认接口" aria-label={`将「${provider.name}」设为当前默认接口`} onClick={() => onSettings({ [activeKey]: provider.id })}><Check size={13} aria-hidden="true" />设为当前</button>}
          <button type="button" className="icon-button small" title="编辑接口" aria-label={`编辑接口「${provider.name}」`} onClick={() => begin(provider, provider)}><Settings2 size={15} /></button>
          <button type="button" className="icon-button small danger" title="移除接口" aria-label={`移除接口「${provider.name}」`} onClick={() => deleteProvider(provider)}><Trash2 size={15} /></button>
        </article>;
      })}
      {!items.length && <div className="st-empty"><CircleHelp size={16} /><span>还没有配置{API_LABELS[type] || '接口'}，从下方选择服务类型开始。</span></div>}
    </div>
    <div className="st-templates">
      <div className="list-label">添加{API_LABELS[type] || '接口'}</div>
      <div className="template-grid">{templates.filter((item) => item.type === type).map((template) => <button key={`${template.kind}-${template.name}`} onClick={() => begin(template)}><span className="template-glyph">{template.name.slice(0, 1)}</span><span>{template.name}</span><Plus size={14} /></button>)}</div>
    </div>
  </>;
}

/* ---------------- 聊天 / 模型设置 ---------------- */

function ChatSettingsPanel({ settings, providers, onUpdateSettings, onToast, onDirtyChange }) {
  const chatProviders = providers.filter((item) => item.type === 'chat');
  const [providerId, setProviderId] = useState(settings.activeProviderId || '');
  const [temperature, setTemperature] = useState(settings.temperature ?? 0.7);
  const [maxTokens, setMaxTokens] = useState(settings.maxTokens ?? 2048);
  const [contextBudget, setContextBudget] = useState(settings.contextTokenBudget ?? 0);
  const [error, setError] = useState('');
  // 与 save() 一致：空温度会按 0 保存
  const effectiveTemperature = String(temperature ?? '').trim() === '' ? 0 : temperature;
  const dirty = providerId !== (settings.activeProviderId || '')
    || !sameNumberText(effectiveTemperature, settings.temperature ?? 0.7)
    || !sameNumberText(maxTokens, settings.maxTokens ?? 2048)
    || !sameNumberText(contextBudget, settings.contextTokenBudget ?? 0);
  useDirtyFlag(onDirtyChange, 'chat-settings', '模型设置', dirty);

  function save() {
    const temp = Number(temperature);
    const tokens = Number(maxTokens);
    const budget = Number(contextBudget);
    if (Number.isNaN(temp) || temp < 0 || temp > 2) { setError('温度需要在 0 到 2 之间。'); return; }
    if (!Number.isFinite(tokens) || tokens < 64 || tokens > 200000) { setError('最大输出长度需要在 64 到 200000 之间。'); return; }
    if (!Number.isFinite(budget) || budget < 0 || budget > 2000000) { setError('上下文预算需要在 0 到 2000000 之间（0 表示不限制）。'); return; }
    onUpdateSettings({ activeProviderId: providerId, temperature: temp, maxTokens: Math.round(tokens), contextTokenBudget: Math.round(budget) });
    setError('');
    onToast('模型设置已保存。');
  }

  return <>
    <p className="st-panel-desc">新会话默认使用的接口与采样参数；单个会话可在「模型与参数」里单独覆盖。</p>
    <div className="st-form">
      <label className="st-field">默认聊天接口
        <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
          <option value="">未选择（使用第一个可用接口）</option>
          {chatProviders.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
        </select>
      </label>
      <div className="st-row2">
        <label className="st-field">默认温度（0-2）<input type="number" step="0.1" min="0" max="2" value={temperature} onChange={(event) => setTemperature(event.target.value)} /></label>
        <label className="st-field">默认最大输出长度<input type="number" step="128" min="64" max="200000" value={maxTokens} onChange={(event) => setMaxTokens(event.target.value)} /></label>
      </div>
      <label className="st-field">上下文预算（输入+输出，0 = 不限制）
        <input type="number" min="0" max="2000000" step="512" value={contextBudget} onChange={(event) => setContextBudget(event.target.value)} />
        <small>按统一估算（中文约 1.6 字/token、英文约 4 字符/token；估算，不是账单）；超出预算时优先从最旧的历史消息裁剪，系统提示词、世界书、Post-History 和平台身份锁不会被裁掉。实际输入预算会扣除最大输出长度；发送前输入区会显示固定块/历史/总估算并默认阻止超预算发送，固定块本身超预算时裁剪历史无法降低固定块。</small>
      </label>
      {error && <div className="form-error" style={{ marginTop: 0 }}>{error}</div>}
      <div className="st-actions"><button className="save-button" onClick={save}><Save size={15} />保存设置</button></div>
    </div>
  </>;
}

/* ---------------- 语音（朗读） ---------------- */

function TtsApiPanel({ onOpen }) {
  return <>
    <p className="st-panel-desc">当前版本使用系统自带语音离线朗读，不需要配置在线接口。</p>
    <div className="st-info"><Volume2 size={16} /><div><b>朗读引擎：系统语音（speechSynthesis）</b><br />使用 Windows 自带中文语音，不消耗接口额度，断网也能朗读 AI 回复。语速和自动朗读可在「语音设置」里调整。</div></div>
    <div className="st-actions" style={{ justifyContent: 'flex-start' }}><button className="test-button" onClick={onOpen}>前往语音设置</button></div>
  </>;
}

function TtsSettingsPanel({ settings, onUpdateSettings, onToast, onDirtyChange }) {
  const [rate, setRate] = useState(Number(settings.ttsRate) || 1);
  const [autoSpeak, setAutoSpeak] = useState(Boolean(settings.autoSpeak));
  const dirty = !sameNumberText(rate, Number(settings.ttsRate) || 1) || autoSpeak !== Boolean(settings.autoSpeak);
  useDirtyFlag(onDirtyChange, 'tts-settings', '语音设置', dirty);

  function preview() {
    if (!('speechSynthesis' in window)) { onToast('当前系统不支持语音朗读。', 'error'); return; }
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance('你好，这是一段朗读试听，语速现在是 ' + Number(rate).toFixed(2) + ' 倍。');
    utterance.lang = 'zh-CN';
    utterance.rate = Math.min(2, Math.max(0.5, Number(rate) || 1));
    synth.speak(utterance);
  }
  function save() {
    onUpdateSettings({ ttsRate: Math.min(2, Math.max(0.5, Number(rate) || 1)), autoSpeak });
    onToast('语音设置已保存。');
  }

  return <>
    <p className="st-panel-desc">控制 AI 回复的朗读语速，以及生成完成后是否自动朗读。</p>
    <div className="st-form" data-settings-anchor="tts-settings">
      <div className="st-zoom-head"><span className="st-field" style={{ gap: 0 }}>朗读语速</span><b>{Number(rate).toFixed(2)}x</b></div>
      <input className="st-zoom-range" type="range" min="0.5" max="2" step="0.05" value={rate} onChange={(event) => setRate(Number(event.target.value))} />
      <div className="st-zoom-marks"><span>0.5x 慢</span><span>1.0x 正常</span><span>2.0x 快</span></div>
      <label className="st-check"><input type="checkbox" checked={autoSpeak} onChange={(event) => setAutoSpeak(event.target.checked)} />AI 回复生成完成后自动朗读</label>
      <div className="st-actions">
        <button className="test-button" onClick={preview}><Volume2 size={14} />试听</button>
        <button className="save-button" onClick={save}><Save size={15} />保存设置</button>
      </div>
    </div>
  </>;
}

/* ---------------- 生图设置 ---------------- */

function ImageSettingsSection({ state, onSaveProvider, onRemoveProvider, onSaveWorkflow, onUpdateSettings, onToast, onDirtyChange }) {
  const providers = state.providers || [];
  const settings = state.settings || {};
  const workflows = state.workflows || [];
  const apiProps = {
    providers, settings, sessions: state.sessions || [], personas: state.personas || [], workflows,
    onSave: onSaveProvider, onRemove: onRemoveProvider, onSettings: onUpdateSettings, onToast, onDirtyChange,
  };
  return <>
    <section className="st-group">
      <h2>生图 API</h2>
      <div className="st-card st-embed-card"><ApiManager type="image" {...apiProps} /></div>
    </section>
    <section className="st-group" style={{ marginTop: 18 }}>
      <h2>生图设置</h2>
      <ImageSettingsPanel settings={settings} providers={providers} workflows={workflows} state={state} onUpdateSettings={onUpdateSettings} onSaveWorkflow={onSaveWorkflow} onToast={onToast} onDirtyChange={onDirtyChange} />
    </section>
  </>;
}

function snapSizeSetting(value, fallback = 1024) {
  const numeric = Math.round(Number(value));
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(4096, Math.max(64, Math.round(numeric / 8) * 8));
}

function ImageSettingsPanel({ settings, providers, workflows, state, onUpdateSettings, onSaveWorkflow, onToast, onDirtyChange }) {
  const imageProviders = providers.filter((item) => item.type === 'image');
  const [providerId, setProviderId] = useState(settings.activeImageProviderId || '');
  const savedSize = String(settings.defaultImageSize || '768x1360');
  const presetSizeValues = IMAGE_SIZES.map(([value]) => value);
  const savedParts = savedSize.match(/^(\d+)x(\d+)$/i);
  const [sizePreset, setSizePreset] = useState(presetSizeValues.includes(savedSize) ? savedSize : 'custom');
  const [customWidth, setCustomWidth] = useState(savedParts ? savedParts[1] : '1024');
  const [customHeight, setCustomHeight] = useState(savedParts ? savedParts[2] : '1024');
  const customWidthNum = Number(customWidth);
  const customHeightNum = Number(customHeight);
  const customInvalid = sizePreset === 'custom' && (
    !Number.isFinite(customWidthNum) || !Number.isFinite(customHeightNum)
    || customWidthNum < 64 || customHeightNum < 64 || customWidthNum > 4096 || customHeightNum > 4096
  );
  const size = sizePreset === 'custom' ? `${snapSizeSetting(customWidth)}x${snapSizeSetting(customHeight)}` : sizePreset;
  const [workflowId, setWorkflowId] = useState(settings.activeWorkflowId || '');
  const activeWorkflow = workflows.find((item) => item.id === workflowId) || null;
  const activeWorkflowDefaults = activeWorkflow?.defaults || {};
  const [upscaleEnabled, setUpscaleEnabled] = useState(settings.imageUpscaleEnabled !== false);
  const [wfSteps, setWfSteps] = useState(activeWorkflowDefaults.steps ?? '');
  const [wfCfg, setWfCfg] = useState(activeWorkflowDefaults.cfg ?? '');
  const [wfSampler, setWfSampler] = useState(activeWorkflowDefaults.sampler || '');
  const [wfScheduler, setWfScheduler] = useState(activeWorkflowDefaults.scheduler || '');
  const [wfDenoise, setWfDenoise] = useState(activeWorkflowDefaults.denoise ?? '');
  const [wfLoras, setWfLoras] = useState(() => normalizeImageLoras(activeWorkflowDefaults.loras || []));
  function loadWorkflowParams(nextWorkflow) {
    const defaults = nextWorkflow?.defaults || {};
    setWfSteps(defaults.steps ?? '');
    setWfCfg(defaults.cfg ?? '');
    setWfSampler(defaults.sampler || '');
    setWfScheduler(defaults.scheduler || '');
    setWfDenoise(defaults.denoise ?? '');
    setWfLoras(normalizeImageLoras(defaults.loras || []));
  }
  function changeWorkflow(nextId) {
    setWorkflowId(nextId);
    loadWorkflowParams(workflows.find((item) => item.id === nextId) || null);
  }
  const parsedWfSteps = wfSteps === '' ? null : Math.round(Number(wfSteps));
  const parsedWfCfg = wfCfg === '' ? null : Number(wfCfg);
  const parsedWfDenoise = wfDenoise === '' ? null : Number(wfDenoise);
  const wfParamsInvalid = Boolean(activeWorkflow) && (
    (wfSteps !== '' && (!Number.isFinite(Number(wfSteps)) || Number(wfSteps) < 1 || Number(wfSteps) > 200))
    || (wfCfg !== '' && (!Number.isFinite(Number(wfCfg)) || Number(wfCfg) < 0 || Number(wfCfg) > 30))
    || (wfDenoise !== '' && (!Number.isFinite(Number(wfDenoise)) || Number(wfDenoise) < 0 || Number(wfDenoise) > 1))
  );
  const draftWfParams = activeWorkflow ? {
    steps: parsedWfSteps, cfg: parsedWfCfg,
    sampler: String(wfSampler || '').trim(), scheduler: String(wfScheduler || '').trim(),
    denoise: parsedWfDenoise, loras: normalizeImageLoras(wfLoras),
  } : null;
  const savedWfParams = activeWorkflow ? {
    steps: activeWorkflowDefaults.steps ?? null, cfg: activeWorkflowDefaults.cfg ?? null,
    sampler: String(activeWorkflowDefaults.sampler || '').trim(), scheduler: String(activeWorkflowDefaults.scheduler || '').trim(),
    denoise: activeWorkflowDefaults.denoise ?? null, loras: normalizeImageLoras(activeWorkflowDefaults.loras || []),
  } : null;
  const workflowParamsDirty = Boolean(activeWorkflow) && (wfParamsInvalid || JSON.stringify(draftWfParams) !== JSON.stringify(savedWfParams));
  function updateWfLora(index, patch) {
    setWfLoras((cur) => cur.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }
  const normalizeCount = (value, fallback = 3) => {
    const numeric = Math.round(Number(value));
    return Number.isFinite(numeric) && numeric >= 1 ? numeric : fallback;
  };
  const normalizeCountSetting = (value) => {
    const raw = String(value ?? 'story').trim();
    if (['off', 'auto', 'story'].includes(raw)) return raw;
    const soft = raw.match(/^soft:(\d+)$/i);
    if (soft) return `soft:${normalizeCount(soft[1])}`;
    return String(normalizeCount(raw));
  };
  const initialCount = normalizeCountSetting(settings.chatImageCount);
  const initialSoft = initialCount.match(/^soft:(\d+)$/);
  const initialFixed = /^\d+$/.test(initialCount);
  const [countMode, setCountMode] = useState(initialSoft ? 'fixed_soft' : (initialFixed ? 'fixed' : initialCount));
  const [countValue, setCountValue] = useState(initialSoft ? initialSoft[1] : (initialFixed ? initialCount : '3'));
  const [promptConfirm, setPromptConfirm] = useState(settings.imagePromptConfirm === true);
  // T35/T40：默认世界书优先；仅显式 software 时旧 T29/T33 软件规则生效。
  const savedImageRuleSource = normalizeImageRuleSource(settings.imageRuleSource);
  const [ruleSource, setRuleSource] = useState(savedImageRuleSource);
  // T32：出图提示词统一为标签（tags），不再暴露「角色外观提示词风格」下拉；保存时仍写 tags 兼容旧数据。
  const savedImageRule = normalizeImageRule(settings.imageRule);
  const [ruleMinWords, setRuleMinWords] = useState(String(savedImageRule.minWords));
  const [ruleMaxWords, setRuleMaxWords] = useState(String(savedImageRule.maxWords));
  const [ruleForbidStacking, setRuleForbidStacking] = useState(savedImageRule.forbidStacking);
  const [ruleStyleConsistency, setRuleStyleConsistency] = useState(savedImageRule.styleConsistency);
  const [ruleForbidFixedAppearance, setRuleForbidFixedAppearance] = useState(savedImageRule.forbidFixedAppearance);
  const [ruleAllowOptionalFields, setRuleAllowOptionalFields] = useState(savedImageRule.allowOptionalFields);
  const [ruleCustomInstruction, setRuleCustomInstruction] = useState(savedImageRule.customInstruction);
  const [rulePreviewOpen, setRulePreviewOpen] = useState(false);
  const ruleDraft = normalizeImageRule({
    minWords: ruleMinWords,
    maxWords: ruleMaxWords,
    forbidStacking: ruleForbidStacking,
    styleConsistency: ruleStyleConsistency,
    forbidFixedAppearance: ruleForbidFixedAppearance,
    allowOptionalFields: ruleAllowOptionalFields,
    customInstruction: ruleCustomInstruction,
  });
  const ruleDirty = JSON.stringify(ruleDraft) !== JSON.stringify(savedImageRule);
  const rawRuleMin = Number(ruleMinWords);
  const rawRuleMax = Number(ruleMaxWords);
  const ruleSwapHint = Number.isFinite(rawRuleMin) && Number.isFinite(rawRuleMax) && rawRuleMin > rawRuleMax;
  // 与 save() 的归一化保持一致，避免保存后因 "3" / "03" 之类的写法差异仍被判为未保存
  const fixedCount = normalizeCount(countValue);
  const effectiveCount = countMode === 'fixed'
    ? String(fixedCount)
    : (countMode === 'fixed_soft' ? `soft:${fixedCount}` : countMode);
  // 滑块没有硬上限：默认覆盖到 100，输入更大的数字时滑块范围会自动跟着扩展
  const sliderMax = Math.max(100, fixedCount);
  const ruleSourceLabel = imageRuleSourceLabel(ruleSource);
  const ruleSourceIsWorldbook = ruleSource === 'worldbook';
  const ruleSourceSaved = ruleSource === savedImageRuleSource;
  // T40：冲突检测始终按 worldbook 语义扫描启用世界书；只在当前选择世界书优先时提示。
  const worldbookConflicts = useMemo(
    () => detectWorldbookImageRuleConflicts(state?.worldBooks || [], { imageRuleSource: 'worldbook' }),
    [state?.worldBooks],
  );
  const showRuleConflict = ruleSourceIsWorldbook && worldbookConflicts.hasConflict;
  // 预览尽量贴近聊天实际请求：沿用当前/最近会话角色的外观档案（有档案时）；没有就不注入。
  const previewSession = (Array.isArray(state?.sessions) ? state.sessions : [])
    .find((item) => item?.id === state?.lastSessionId) || state?.sessions?.[0] || null;
  const previewPersona = (Array.isArray(state?.personas) ? state.personas : [])
    .find((item) => item?.id === previewSession?.personaId) || state?.personas?.[0] || null;
  const previewArchive = previewPersona?.id ? (state?.appearanceArchives?.[previewPersona.id] || null) : null;
  const rulePreviewOptions = {
    appearances: collectCharacterAppearances(state?.worldBooks || [], settings),
    realism: isRealisticWorkflow(activeWorkflow),
    rule: ruleDraft,
    imageRuleSource: ruleSource,
    ...(previewArchive ? { appearanceArchive: previewArchive } : {}),
  };
  // T40：预览必须按真实 imageRuleSource 分支生成（worldbook 不预览旧 software 文案），与聊天配图/补图保持一致。
  const rulePreview = buildImageRulePreview(effectiveCount, rulePreviewOptions);
  const rulePreviewText = rulePreview.instruction;
  const rulePreviewFillText = rulePreview.fillInstruction;
  const savedCountRaw = normalizeCountSetting(settings.chatImageCount ?? 'story');
  const savedCount = savedCountRaw;
  const dirty = providerId !== (settings.activeImageProviderId || '')
    || size !== savedSize
    || (sizePreset === 'custom' && customInvalid)
    || workflowId !== (settings.activeWorkflowId || '')
    || effectiveCount !== savedCount
    || promptConfirm !== (settings.imagePromptConfirm === true)
    || ruleSource !== savedImageRuleSource
    || ruleDirty
    || upscaleEnabled !== (settings.imageUpscaleEnabled !== false)
    || workflowParamsDirty;
  useDirtyFlag(onDirtyChange, 'image-settings', '生图设置', dirty);

  function save() {
    if (sizePreset === 'custom' && customInvalid) {
      onToast('自定义分辨率需在 64~4096 之间。', 'warning');
      return;
    }
    if (wfParamsInvalid) {
      onToast('工作流参数超出范围：步数 1~200、CFG 0~30、降噪 0~1。', 'warning');
      return;
    }
    const chatImageCount = countMode === 'fixed'
      ? String(normalizeCount(countValue))
      : (countMode === 'fixed_soft' ? `soft:${normalizeCount(countValue)}` : countMode);
    const imageRule = normalizeImageRule(ruleDraft);
    const imageRuleSource = normalizeImageRuleSource(ruleSource);
    const settingsPatch = {
      activeImageProviderId: providerId, defaultImageSize: size, activeWorkflowId: workflowId,
      chatImageCount, imagePromptConfirm: promptConfirm === true,
      imagePromptMode: 'tags',
      imageRule,
      imageRuleSource,
      imageUpscaleEnabled: upscaleEnabled !== false,
    };
    if (activeWorkflow) {
      const sanitizedLoras = normalizeImageLoras(wfLoras);
      const defaultsPatch = {
        steps: parsedWfSteps, cfg: parsedWfCfg,
        sampler: String(wfSampler || '').trim(), scheduler: String(wfScheduler || '').trim(),
        denoise: parsedWfDenoise, loras: sanitizedLoras,
      };
      onSaveWorkflow?.({
        ...activeWorkflow,
        defaults: { ...(activeWorkflow.defaults || {}), ...defaultsPatch },
        updatedAt: new Date().toISOString(),
      });
      const lastUsed = settings.workflowLastUsed?.[activeWorkflow.id];
      settingsPatch.workflowLastUsed = {
        ...(settings.workflowLastUsed || {}),
        [activeWorkflow.id]: {
          ...(lastUsed || {}),
          ...defaultsPatch,
        },
      };
    }
    onUpdateSettings(settingsPatch);
    // 把交换/截断后的合法值回填到表单，避免 min>max 或越界输入在保存后仍显示原始写法。
    setRuleMinWords(String(imageRule.minWords));
    setRuleMaxWords(String(imageRule.maxWords));
    setRuleCustomInstruction(imageRule.customInstruction);
    setRuleForbidStacking(imageRule.forbidStacking);
    setRuleStyleConsistency(imageRule.styleConsistency);
    setRuleForbidFixedAppearance(imageRule.forbidFixedAppearance);
    setRuleAllowOptionalFields(imageRule.allowOptionalFields);
    onToast('生图设置已保存。');
  }

  function resetImageRuleDefaults() {
    const defaults = normalizeImageRule(DEFAULT_IMAGE_RULE);
    setRuleMinWords(String(defaults.minWords));
    setRuleMaxWords(String(defaults.maxWords));
    setRuleForbidStacking(defaults.forbidStacking);
    setRuleStyleConsistency(defaults.styleConsistency);
    setRuleForbidFixedAppearance(defaults.forbidFixedAppearance);
    setRuleAllowOptionalFields(defaults.allowOptionalFields);
    setRuleCustomInstruction(defaults.customInstruction);
    setRulePreviewOpen(false);
  }

  const enabledLoraCount = wfLoras.filter((lora) => lora.enabled !== false).length;
  const workflowAdvancedParts = [];
  if (wfLoras.length) workflowAdvancedParts.push(`LoRA ${enabledLoraCount}/${wfLoras.length} 启用`);
  if (wfSteps !== '') workflowAdvancedParts.push(`步数 ${wfSteps}`);
  if (wfCfg !== '') workflowAdvancedParts.push(`CFG ${wfCfg}`);
  if (String(wfSampler || '').trim()) workflowAdvancedParts.push(`采样器 ${String(wfSampler).trim()}`);
  if (String(wfScheduler || '').trim()) workflowAdvancedParts.push(`调度器 ${String(wfScheduler).trim()}`);
  if (wfDenoise !== '') workflowAdvancedParts.push(`降噪 ${wfDenoise}`);
  const workflowAdvancedSummary = `${workflowAdvancedParts.length ? workflowAdvancedParts.join(' · ') : '使用工作流默认值'}${wfParamsInvalid ? ' · 参数超出范围' : ''}`;

  return <>
    <p className="st-panel-desc">设置图片工作室默认使用的接口、画布比例与 ComfyUI 工作流，以及聊天中每轮自动配图的张数、出图规则来源。</p>
    <div className="st-form">
      <div className="st-rule-source" data-settings-anchor="image-rule-source">
        <div className="st-rule-source-head">
          <span className="st-field-label">聊天配图的出图规则来源</span>
          <span className={`st-rule-source-current ${ruleSourceIsWorldbook ? 'is-worldbook' : 'is-software'}`}>
            当前生效：{ruleSourceLabel}{ruleSourceSaved ? '' : '（未保存）'}
          </span>
        </div>
        <div className="st-rule-source-options" role="radiogroup" aria-label="聊天配图的出图规则来源">
          <label className={`st-rule-source-option ${ruleSourceIsWorldbook ? 'on' : ''}`}>
            <input
              type="radio"
              name="image-rule-source"
              value="worldbook"
              checked={ruleSourceIsWorldbook}
              onChange={() => setRuleSource('worldbook')}
            />
            <span className="st-rule-source-copy">
              <b>世界书优先</b>
              <small>按世界书里的生图规则写提示词；软件只补充新 img JSON 格式、数量、位置、characters 与角色外观档案约束。旧的 AI 出图规则与剧情阶段规则不生效。</small>
            </span>
          </label>
          <label className={`st-rule-source-option ${ruleSourceIsWorldbook ? '' : 'on'}`}>
            <input
              type="radio"
              name="image-rule-source"
              value="software"
              checked={!ruleSourceIsWorldbook}
              onChange={() => setRuleSource('software')}
            />
            <span className="st-rule-source-copy">
              <b>软件规则</b>
              <small>使用下方 AI 出图规则（标签数/堆叠/风格/补充规则）与剧情阶段规则；适合旧版世界书，或不想依赖世界书内置生图规则的场景。</small>
            </span>
          </label>
        </div>
        <span className="field-hint">当前生效：{ruleSourceIsWorldbook ? '世界书优先（旧 AI 出图规则不生效）' : '软件规则（使用下方 AI 出图规则与剧情阶段规则）'}。切换后需点击下方「保存设置」；聊天配图、自动补图与「预览当前规则文本」都按这里选择的来源执行。</span>
        {showRuleConflict && <div className="st-rule-conflict" role="status">
          <Info size={15} aria-hidden="true" />
          <div className="st-rule-conflict-copy">
            <b>{worldbookConflicts.suggestion}。</b>
            <span>检测到 {worldbookConflicts.issues.length} 处疑似旧生图规则（{worldbookConflicts.labels.join('、')}）；不会阻止生成，但旧格式可能与世界书优先模式的新 img JSON 要求冲突：</span>
            <ul className="st-rule-conflict-list">
              {worldbookConflicts.issues.slice(0, 3).map((issue, index) => <li key={`${issue.kind}:${issue.bookName}:${issue.entryName}:${index}`}>
                <b>{issue.label}</b> · {issue.bookName} / {issue.entryName}：<code>{issue.excerpt}</code>
              </li>)}
            </ul>
            {worldbookConflicts.issues.length > 3 && <span>另有 {worldbookConflicts.issues.length - 3} 处疑似旧规则，建议先检查已启用的世界书条目。</span>}
            <div className="st-rule-conflict-actions">
              <button type="button" className="test-button" onClick={() => setRuleSource('software')}>切换到软件规则</button>
            </div>
          </div>
        </div>}
      </div>
      <label className="st-field">当前生图接口
        <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
          <option value="">未选择</option>
          {imageProviders.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.kind}</option>)}
        </select>
      </label>
      <div className="st-row2">
        <label className="st-field">默认画布比例
          <select value={sizePreset} onChange={(event) => setSizePreset(event.target.value)}>
            {IMAGE_SIZES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            <option value="custom">自定义分辨率（可输入宽 × 高）</option>
          </select>
        </label>
        <label className="st-field">当前 ComfyUI 工作流
          <select value={workflowId} onChange={(event) => changeWorkflow(event.target.value)}>
            <option value="">未选择</option>
            {workflows.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.category}</option>)}
          </select>
        </label>
      </div>
      {sizePreset === 'custom' && <div className="st-field">
        <span className="st-field-label">自定义分辨率（宽 × 高，64~4096，保存时自动吸附到 8 的倍数）</span>
        <div className="st-row2">
          <label className="st-field">宽（像素）<input type="number" min="64" max="4096" step="8" value={customWidth} onChange={(event) => setCustomWidth(event.target.value)} /></label>
          <label className="st-field">高（像素）<input type="number" min="64" max="4096" step="8" value={customHeight} onChange={(event) => setCustomHeight(event.target.value)} /></label>
        </div>
        {customInvalid
          ? <span className="field-hint" style={{ color: 'var(--t-danger, #b94a48)' }}>宽高需在 64~4096 之间。</span>
          : <span className="field-hint">将使用 {size}（按 8 的倍数取整）。云端接口会在切换接口时自动归一到最接近的标准尺寸。</span>}
      </div>}
      <div className="st-field">
        <label className="st-check"><input type="checkbox" checked={upscaleEnabled} onChange={(event) => setUpscaleEnabled(event.target.checked)} />启用工作流放大（2× 超分）</label>
        <span className="field-hint">当前工作流带 OmniSR 等放大节点时，开启会把基准分辨率放大（例如 768×1360 → 1536×2720）；关闭后直接输出基准分辨率。</span>
      </div>
      {activeWorkflow && <details className="st-workflow-advanced">
        <summary className="st-advanced-summary" title="展开/收起 LoRA 与工作流参数（不展开也会随保存提交）">
          <span className="st-advanced-head">
            <SlidersHorizontal size={15} aria-hidden="true" />
            <b>工作流高级参数</b>
          </span>
          <span className="st-advanced-values" title={workflowAdvancedSummary}>{workflowAdvancedSummary}</span>
          <ChevronUp size={15} className="st-details-chevron" aria-hidden="true" />
        </summary>
        <div className="st-advanced-body">
          <div className="st-field">
            <span className="st-field-label">LoRA 开关（当前工作流 · 保存后聊天配图与工作室都会使用）</span>
            {wfLoras.length ? wfLoras.map((lora, index) => <div key={`${lora.nodeId}:${lora.key || index}`} className="st-lora-row">
              <label className="st-check">
                <input type="checkbox" checked={lora.enabled !== false} onChange={(event) => updateWfLora(index, { enabled: event.target.checked })} />
                <span className="st-lora-name" title={lora.name || ''}>{lora.name || `LoRA ${index + 1}`}</span>
              </label>
              <label className="st-lora-weight">
                <span>权重</span>
                <input type="number" min="0" max="2" step="0.05" value={lora.weight ?? 1} onChange={(event) => { const value = event.target.value === '' ? 0 : Number(event.target.value); if (Number.isFinite(value)) updateWfLora(index, { weight: value }); }} aria-label="LoRA 权重" />
              </label>
            </div>) : <span className="field-hint">当前工作流没有识别到 LoRA 节点。</span>}
          </div>
          <div className="st-field">
            <span className="st-field-label">工作流参数（步数 / CFG / 采样器 / 调度器 / 降噪，保存后聊天配图与工作室默认都会使用）</span>
            <div className="st-row2">
              <label className="st-field">步数<input type="number" min="1" max="200" step="1" value={wfSteps} onChange={(event) => setWfSteps(event.target.value)} placeholder="例如 8" /></label>
              <label className="st-field">CFG<input type="number" min="0" max="30" step="0.5" value={wfCfg} onChange={(event) => setWfCfg(event.target.value)} placeholder="例如 1" /></label>
              <label className="st-field">采样器<input value={wfSampler} onChange={(event) => setWfSampler(event.target.value)} placeholder="例如 euler" /></label>
              <label className="st-field">调度器<input value={wfScheduler} onChange={(event) => setWfScheduler(event.target.value)} placeholder="例如 simple" /></label>
              <label className="st-field">降噪（仅参考图）<input type="number" min="0" max="1" step="0.05" value={wfDenoise} onChange={(event) => setWfDenoise(event.target.value)} placeholder="例如 0.65" /></label>
            </div>
            {wfParamsInvalid && <span className="field-hint" style={{ color: 'var(--t-danger, #b94a48)' }}>步数 1~200、CFG 0~30、降噪 0~1。</span>}
          </div>
          <span className="field-hint">这些值会随下方「保存设置」一起提交，不展开高级参数也不会丢失；当前工作流未识别的项保持工作流默认值。</span>
        </div>
      </details>}
      <div className="st-row2">
        <label className="st-field" data-settings-anchor="chat-image-count">每轮生成图片数
          <select value={countMode} onChange={(event) => setCountMode(event.target.value)}>
            <option value="story">仅剧情（推荐：普通问答/短回复不配图，剧情按篇幅自动）</option>
            <option value="auto">自动（按篇幅和剧情，最多 6 张）</option>
            <option value="fixed_soft">固定上限，短回复允许减少（最多 N 张，不强制凑图）</option>
            <option value="fixed">严格固定张数（输入多少就必须配满多少张）</option>
            <option value="off">关闭（聊天中不自动配图）</option>
          </select>
        </label>
        {(countMode === 'fixed' || countMode === 'fixed_soft') && <div className="st-field st-count-field">
          <span className="st-field-label">{countMode === 'fixed_soft' ? '每轮最多图片数（最低 1，无上限）' : '严格固定每轮图片数（最低 1，无上限）'}</span>
          <div className="st-count-control">
            <input
              type="range"
              className="st-count-slider"
              min="1"
              max={sliderMax}
              step="1"
              value={Math.min(fixedCount, sliderMax)}
              onChange={(event) => setCountValue(String(event.target.value))}
              aria-label="每轮生成图片数滑块"
            />
            <input
              type="number"
              className="st-count-input"
              min="1"
              step="1"
              value={countValue}
              onChange={(event) => setCountValue(event.target.value)}
              onBlur={() => setCountValue(String(normalizeCount(countValue)))}
              aria-label="每轮生成图片数"
            />
          </div>
          <span className="field-hint">{countMode === 'fixed_soft'
            ? '最多生成 N 张：短回复允许少配甚至 0 张；长剧情必须尽量配满，避免只给 1~3 张。'
            : '严格模式：无论长短都必须配满 N 张，短回复/选项也照常强行配满；只有明确需要固定张数时再用。'}</span>
        </div>}
      </div>
      <p className="field-hint" style={{ margin: 0 }}>角色外观由「角色外观档案」统一管理：世界书条目 →「角色外观 · 通用标签」与「设置 → 用户身份 → 用户外观标签」只用于首次生成档案种子（旧版 Moss 仅在通用标签为空时回退读取）；之后每轮 AI 会在回复末尾的 &lt;appearance&gt; 数据块里更新当前在场角色的眼睛/脸型/头发/体型/衣服/配饰/特征，配图按档案约束生成。旧的固定外观前缀不再自动拼进提示词。</p>
      <details
        className={`st-workflow-advanced ${ruleSourceIsWorldbook ? 'st-rule-inactive' : ''}`}
        data-settings-anchor="ai-image-rule"
        key={ruleSource}
        open={!ruleSourceIsWorldbook}
      >
        <summary className="st-advanced-summary" title={ruleSourceIsWorldbook ? '当前为世界书优先，旧 AI 出图规则不生效；切换到软件规则后可编辑' : '展开/收起全局 AI 出图规则'}>
          <span className="st-advanced-head">
            <SlidersHorizontal size={15} aria-hidden="true" />
            <b>AI 出图规则（全局）</b>
            {ruleSourceIsWorldbook && <span className="st-rule-off-badge">当前不生效</span>}
          </span>
          <span className="st-advanced-values">标签数 {ruleDraft.minWords}~{ruleDraft.maxWords} · {ruleDraft.forbidStacking ? '禁止堆叠' : '不强制堆叠'} · {ruleDraft.styleConsistency ? '沿用前文风格' : '不强制沿用风格'}</span>
          <ChevronUp size={15} className="st-details-chevron" aria-hidden="true" />
        </summary>
        <div className="st-advanced-body">
          {ruleSourceIsWorldbook && <div className="st-rule-mode-note off">
            当前生效：世界书优先（旧 AI 出图规则不生效）。下方选项已灰显且不会发送给模型；如需使用这些旧规则，请先在上方切换到「软件规则」。
          </div>}
          {!ruleSourceIsWorldbook && <div className="st-rule-mode-note on">
            当前生效：软件规则（使用下方 AI 出图规则与剧情阶段规则）。
          </div>}
          <p className="st-panel-desc" style={{ margin: 0 }}>只在当前生效为「软件规则」时影响聊天配图和自动补图时 AI 生成的 img 提示词（英文逗号标签风格）；图片工作室手动提示词与 AI 改写不受影响。修改后仍需点击下方「保存设置」。</p>
          <div className="st-row2">
            <label className="st-field">最小标签数（5~200）
              <input type="number" min="5" max="200" step="1" value={ruleMinWords} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleMinWords(event.target.value)} />
            </label>
            <label className="st-field">最大标签数（5~200）
              <input type="number" min="5" max="200" step="1" value={ruleMaxWords} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleMaxWords(event.target.value)} />
            </label>
          </div>
          {ruleSwapHint && <span className="field-hint" style={{ color: 'var(--t-danger, #b94a48)' }}>最小标签数大于最大标签数；保存时会自动交换为 {ruleDraft.minWords}~{ruleDraft.maxWords}。</span>}
          <div className="st-rule-checks">
            <label className="st-check"><input type="checkbox" checked={ruleForbidStacking} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleForbidStacking(event.target.checked)} />禁止 img 堆叠</label>
            <label className="st-check"><input type="checkbox" checked={ruleStyleConsistency} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleStyleConsistency(event.target.checked)} />沿用前文风格</label>
            <label className="st-check"><input type="checkbox" checked={ruleForbidFixedAppearance} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleForbidFixedAppearance(event.target.checked)} />不重复固定外貌</label>
            <label className="st-check"><input type="checkbox" checked={ruleAllowOptionalFields} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleAllowOptionalFields(event.target.checked)} />允许可选字段</label>
          </div>
          <label className="st-field">补充规则（最多 600 字）
            <textarea rows={3} maxLength={600} value={ruleCustomInstruction} disabled={ruleSourceIsWorldbook} onChange={(event) => setRuleCustomInstruction(event.target.value)} placeholder="例如：所有图优先使用自然光；不要出现文字水印……" />
            <small>{ruleCustomInstruction.length}/600；只在软件规则生效时追加到聊天配图/补图规则末尾，不得违反上面的格式、数量和角色规则。</small>
          </label>
          <div className="st-actions" style={{ justifyContent: 'flex-start' }}>
            <button type="button" className="test-button" disabled={ruleSourceIsWorldbook} onClick={resetImageRuleDefaults}>恢复默认</button>
          </div>
        </div>
      </details>
      <div className="st-rule-preview-panel" data-settings-anchor="image-rule-preview">
        <div className="st-rule-preview-head">
          <span className="st-field-label">配图规则预览</span>
          <span className="st-rule-preview-mode">当前模式：{ruleSourceLabel}{ruleSourceSaved ? '' : '（已切换，保存后生效）'}</span>
        </div>
        <span className="field-hint">{ruleSourceIsWorldbook
          ? '按「世界书优先」分支生成实际发送的规则：只包含新 img JSON 格式、数量、位置、characters、可用角色与角色外观档案约束；不包含旧 AI 出图规则、剧情阶段规则或旧固定外形前缀。'
          : '按「软件规则」分支生成实际发送的规则：包含下方 AI 出图规则（标签数/堆叠/风格/可选字段/补充规则）与剧情阶段规则，与聊天配图、自动补图一致。'}</span>
        <div className="st-actions" style={{ justifyContent: 'flex-start' }}>
          <button type="button" className="test-button" onClick={() => setRulePreviewOpen(true)}>预览当前规则文本</button>
          {rulePreviewOpen && <button type="button" className="test-button" onClick={() => setRulePreviewOpen(false)}>收起预览</button>}
        </div>
        {rulePreviewOpen && <div className="st-rule-preview-wrap">
          <div className="st-rule-preview-label">主配图指令（聊天回复时注入）</div>
          <pre className="st-rule-preview">{rulePreviewText}</pre>
          <div className="st-rule-preview-label">自动补图指令（模型漏图时补图）</div>
          <pre className="st-rule-preview st-rule-preview-fill">{rulePreviewFillText}</pre>
        </div>}
      </div>
      <div className="st-field">
        <label className="st-check"><input type="checkbox" checked={promptConfirm} onChange={(event) => setPromptConfirm(event.target.checked)} />生图前先确认提示词（默认关闭：AI 输出完直接生图）</label>
        <span className="field-hint">默认关闭：AI 输出后直接开始生图，不弹窗询问。只有手动开启后才会弹出提示词确认框，可修改标题/提示词/尺寸或让 AI 重写。</span>
      </div>
      <div className="st-actions"><button className="save-button" onClick={save}><Save size={15} />保存设置</button></div>
    </div>
  </>;
}

/* ---------------- 用户身份 ---------------- */

function IdentitySection({ settings, onUpdateSettings, onToast, onDirtyChange }) {
  const [name, setName] = useState(settings.userName || '你');
  const [color, setColor] = useState(settings.userColor || IDENTITY_COLORS[0]);
  const [description, setDescription] = useState(String(settings.userDescription || ''));
  const [appearanceTags, setAppearanceTags] = useState(String(settings.userAppearanceTags || ''));
  const display = name.trim() || '你';
  const savedDescription = String(settings.userDescription || '').trim();
  const savedAppearanceTags = String(settings.userAppearanceTags || '').trim();
  const nextDescription = description.trim();
  const nextAppearanceTags = appearanceTags.trim();
  const dirty = display !== (settings.userName || '你')
    || color !== (settings.userColor || IDENTITY_COLORS[0])
    || nextDescription !== savedDescription
    || nextAppearanceTags !== savedAppearanceTags;
  useDirtyFlag(onDirtyChange, 'identity', '用户身份', dirty);

  function save() {
    onUpdateSettings({
      userName: display,
      userColor: color,
      userDescription: nextDescription,
      userAppearanceTags: nextAppearanceTags,
    });
    onToast('用户身份已保存。');
  }

  return <>
    <p className="st-panel-desc">设置你在对话中的显示名称、头像颜色、用户描述与用户外观标签；前两项用于聊天气泡署名和对话导出，后两项用于 AI 角色扮演与生成你的外观档案种子（档案随后每轮由 AI 更新并用于配图约束）。</p>
    <div className="st-form" data-settings-anchor="user-identity">
      <div className="st-identity-preview">
        <span className="st-user-avatar" style={{ background: color }}>{display.slice(0, 1)}</span>
        <div><b style={{ fontSize: 13 }}>{display}</b><div style={{ fontSize: 11.5, color: 'var(--st-muted, #5f6b67)', marginTop: 3 }}>这是你在对话里的样子</div></div>
      </div>
      <label className="st-field">显示名称<input value={name} maxLength={24} onChange={(event) => setName(event.target.value)} placeholder="例如：小林 / 旅行者" /></label>
      <div className="st-field">头像颜色
        <div className="st-swatches">
          {IDENTITY_COLORS.map((swatch) => <button key={swatch} style={{ background: swatch, '--swatch': swatch }} className={color === swatch ? 'picked' : ''} title={swatch} onClick={() => setColor(swatch)}>{color === swatch && <Check size={13} />}</button>)}
        </div>
      </div>
      <label className="st-field">用户描述
        <textarea rows={4} maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="例如：示例用户，男，20 岁，大学生；黑色短发，常穿深色连帽外套；性格沉稳、话不多。" />
        <small>AI 每次都会读到，最高优先级；建议写清性别/年龄/身份/外貌/服装/性格。与预设或世界书冲突时以这里为准；留空则不注入。{description.length}/2000</small>
      </label>
      <label className="st-field">用户外观标签
        <input value={appearanceTags} maxLength={600} onChange={(event) => setAppearanceTags(event.target.value)} placeholder="例如：1boy, male, 20-year-old, short black hair, dark hoodie, jeans" />
        <small>英文逗号标签，只用于首次生成你的外观档案种子（例如 1boy, male, 18-year-old, short black hair, dark hoodie）；之后每轮由 AI 的 &lt;appearance&gt; 数据块更新档案，配图按档案约束生成，不再直接拼进提示词。留空则不生成用户档案。</small>
      </label>
      <div className="st-actions"><button className="save-button" onClick={save}><Save size={15} />保存设置</button></div>
    </div>
  </>;
}

/* ---------------- 主题 ---------------- */

const UI_THEMES = [
  { id: 'paper', name: '极简 · 纸白', desc: '白底黑字、细线分隔，最克制的极简', colors: ['#ffffff', '#f4f4f4', '#111111', '#8b8b8b'] },
  { id: 'mist', name: '极简 · 雾蓝', desc: '冷灰蓝调，安静清爽', colors: ['#f4f7fa', '#ffffff', '#3f6a9e', '#17212b'] },
  { id: 'sand', name: '极简 · 暖砂', desc: '米白暖调，柔和护眼', colors: ['#f8f5ef', '#fffdf9', '#9a6f45', '#2c2620'] },
  { id: 'ink', name: '极简 · 夜墨', desc: '深色极简，适合夜间', colors: ['#121315', '#1f2023', '#ececeb', '#80848a'] },
  { id: 'classic', name: '经典 · 青绿', desc: '原来的青绿配色', colors: ['#f1f3f2', '#ffffff', '#337f74', '#26353a'] },
];

function ThemeSection({ settings, onUpdateSettings }) {
  const [zoomPct, setZoomPct] = useState(Math.round((Number(settings.zoom) || 1.15) * 100));
  const activeTheme = settings.theme || 'paper';

  function apply(value) {
    const pct = Math.min(150, Math.max(85, Math.round(Number(value) || 100)));
    setZoomPct(pct);
    const factor = pct / 100;
    try { window.mingle.setZoom?.(factor)?.catch?.(() => {}); } catch { /* ignore */ }
    onUpdateSettings({ zoom: factor });
  }

  function pickTheme(themeId) {
    document.documentElement.dataset.theme = themeId;
    onUpdateSettings({ theme: themeId });
  }

  return <>
    <p className="st-panel-desc">选择界面风格（极简系列会同时改变整体配色、卡片与按钮样式，立即生效并自动保存）。</p>
    <div className="theme-grid">
      {UI_THEMES.map((theme) => <button type="button" key={theme.id} className={`theme-card ${activeTheme === theme.id ? 'active' : ''}`} onClick={() => pickTheme(theme.id)}>
        <span className="theme-swatches">{theme.colors.map((color) => <i key={color} style={{ background: color }} />)}</span>
        <b>{theme.name}</b>
        <small>{theme.desc}</small>
        {activeTheme === theme.id && <em className="theme-current">当前</em>}
      </button>)}
    </div>
    <div className="st-form" style={{ marginTop: 16 }}>
      <div className="st-zoom-head"><span className="st-field" style={{ gap: 0 }}>界面缩放</span><b>{zoomPct}%</b></div>
      <input className="st-zoom-range" type="range" min="85" max="150" step="5" value={zoomPct} onChange={(event) => apply(event.target.value)} />
      <div className="st-zoom-marks"><span>85% 紧凑</span><span>115% 默认</span><span>150% 大</span></div>
      <div className="st-actions"><button className="test-button" onClick={() => apply(115)}><RefreshCw size={14} />恢复默认（115%）</button></div>
    </div>
  </>;
}

/* ---------------- 正则 ---------------- */

function RegexSection({ rules, settings = {}, onUpdateSettings, onChange, onToast }) {
  const [sample, setSample] = useState('林深推了推眼镜，说道：“晚上好，旅行者。图书馆的灯一直为你留着。”');
  const list = Array.isArray(rules) ? rules : [];
  const preview = useMemo(() => applyRegexRules(sample, list), [sample, list]);
  const fileRef = useRef(null);

  function add() { onChange([...list, normalizeRegexRule({ name: '新规则', pattern: '', replacement: '', flags: 'g', enabled: false })]); }
  async function clearAll() {
    if (!list.length) return;
    if (!(await confirmDialog({ title: '清空正则规则', message: `确定删除全部 ${list.length} 条正则规则？删除后会立即自动保存，无法恢复。`, confirmLabel: '全部删除', danger: true }))) return;
    onChange([]);
    onToast?.('已清空全部正则规则。', 'info');
  }
  function patch(ruleId, change) { onChange(list.map((item) => (item.id === ruleId ? { ...item, ...change } : item))); }
  async function remove(ruleId) {
    const target = list.find((item) => item.id === ruleId);
    if (!(await confirmDialog({ title: '删除正则规则', message: `删除正则规则「${target?.name || '未命名规则'}」？此操作会自动保存。`, confirmLabel: '删除', danger: true }))) return;
    onChange(list.filter((item) => item.id !== ruleId));
  }

  function convertImportedRegex(raw) {
    const converted = normalizeRegexImport(raw);
    if (!converted.length) {
      throw new Error('无法识别正则文件格式（支持本应用导出格式、SillyTavern regex_scripts/regexScripts、角色卡 extensions.regex_scripts）。');
    }
    return converted.map((rule) => ({ ...rule, id: crypto.randomUUID ? crypto.randomUUID() : rule.id }));
  }

  async function importRegexFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const imported = convertImportedRegex(raw);
      if (!imported.length) throw new Error('文件里没有可导入的正则规则。');
      onChange([...list, ...imported]);
      const enabledCount = imported.filter((rule) => rule.enabled !== false).length;
      onToast?.(`已导入 ${imported.length} 条正则规则（按文件默认启用 ${enabledCount} 条）；可打勾调整。`, 'info');
    } catch (error) { onToast?.(`导入失败：${error.message}`, 'error'); }
  }

  async function exportRegex() {
    try {
      const saved = await window.mingle.exportConversation({ filename: 'regex-rules.json', content: JSON.stringify({ format: 'mingle-regex', version: 1, rules: list }, null, 2) });
      if (saved) onToast?.('正则规则已导出。');
    } catch (error) { onToast?.(`导出失败：${error.message}`, 'error'); }
  }

  return <>
    <p className="st-panel-desc">正则规则只作用于聊天中 AI 回复的显示效果，不修改保存的原文，也不会发送给模型。只有打勾的规则才会生效；规则的添加、删除和修改会立即自动保存。</p>
    <label className="st-check" style={{ marginBottom: 10 }}>
      <input
        type="checkbox"
        checked={settings.renderHtmlBlocks !== false}
        onChange={(event) => onUpdateSettings?.({ renderHtmlBlocks: event.target.checked })}
      />
      渲染 html 代码块（默认开启）
    </label>
    <p className="st-panel-desc" style={{ marginTop: -6 }}>开启后，正则替换出的 ```html 状态栏/小卡片会直接渲染显示（在隔离沙箱内运行，脚本无法访问聊天数据）；关闭后按普通代码高亮显示。</p>
    <div className="st-rule-list">
      {list.map((rule) => {
        const err = regexRuleError(rule);
        return <div className={`st-rule ${rule.enabled === false ? 'off' : ''}`} key={rule.id}>
          <div className="st-rule-head">
            <input className="st-rule-name" value={rule.name} onChange={(event) => patch(rule.id, { name: event.target.value })} placeholder="规则名称" />
            <TickCheck checked={rule.enabled !== false} onChange={(checked) => patch(rule.id, { enabled: checked })} label="启用" title="打勾后这条正则规则才会生效" />
            <button className="icon-button small danger" title="删除规则" onClick={() => remove(rule.id)}><Trash2 size={14} /></button>
          </div>
          <div className="st-rule-grid">
            <label>匹配（正则）<input className="mono" value={rule.pattern} onChange={(event) => patch(rule.id, { pattern: event.target.value })} placeholder="例如：旅行者" /></label>
            <label>替换为<input className="mono" value={rule.replacement} onChange={(event) => patch(rule.id, { replacement: event.target.value })} placeholder="例如：你" /></label>
            <label>标志<input className="mono" value={rule.flags} onChange={(event) => patch(rule.id, { flags: event.target.value })} placeholder="g" /></label>
          </div>
          {err && <div className="st-rule-error">表达式无效：{err}</div>}
        </div>;
      })}
      {!list.length && <div className="st-empty"><Regex size={16} /><span>还没有正则规则。</span></div>}
    </div>
    <div className="st-rule-toolbar">
      <button className="st-add-btn" onClick={add}><Plus size={14} />添加规则</button>
      <button className="st-add-btn" onClick={() => fileRef.current?.click()}><Upload size={14} />导入正则 JSON</button>
      <button className="st-add-btn" onClick={exportRegex}><Download size={14} />导出 JSON</button>
      {list.length > 0 && <button className="st-add-btn danger" onClick={clearAll}><Trash2 size={14} />清空全部</button>}
      <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importRegexFile} />
    </div>
    <div className="st-preview-box">
      <label className="st-field">效果预览<textarea rows={2} value={sample} onChange={(event) => setSample(event.target.value)} placeholder="输入一段示例文本" /></label>
      <span className="st-preview-label">替换结果</span>
      <div className="st-preview-out">{preview || <em>（空）</em>}</div>
    </div>
  </>;
}

/* ---------------- 记忆 ---------------- */

function LongMemoryPanel({ settings, providers, onUpdateSettings, onToast, onDirtyChange }) {
  const [enabled, setEnabled] = useState(settings.memoryEnabled !== false);
  const [shortCount, setShortCount] = useState(String(settings.shortMemoryCount ?? 50));
  const [interval, setIntervalValue] = useState(String(settings.memoryInterval ?? 20));
  const [providerId, setProviderId] = useState(settings.memoryProviderId || '');
  const [memoryBudget, setMemoryBudget] = useState(String(settings.memoryTokenBudget ?? 0));
  const chatProviders = (providers || []).filter((item) => item.type === 'chat');
  // 与 save() 的归一化保持一致：输入越界或为空时按保存后的实际值判断是否 dirty
  const effectiveShort = Math.min(200, Math.max(4, Math.round(Number(shortCount) || 50)));
  const effectiveGap = Math.min(200, Math.max(0, Math.round(Number(interval) || 0)));
  const effectiveBudget = Math.min(2000000, Math.max(0, Math.round(Number(memoryBudget) || 0)));
  const savedShort = Math.min(200, Math.max(4, Math.round(Number(settings.shortMemoryCount ?? 50) || 50)));
  const savedGap = Math.min(200, Math.max(0, Math.round(Number(settings.memoryInterval ?? 20) || 0)));
  const savedBudget = Math.min(2000000, Math.max(0, Math.round(Number(settings.memoryTokenBudget ?? 0) || 0)));
  const dirty = enabled !== (settings.memoryEnabled !== false)
    || effectiveShort !== savedShort
    || effectiveGap !== savedGap
    || effectiveBudget !== savedBudget
    || providerId !== (settings.memoryProviderId || '');
  useDirtyFlag(onDirtyChange, 'memory-long', '记忆设置', dirty);

  function save() {
    const short = Math.min(200, Math.max(4, Math.round(Number(shortCount) || 50)));
    const gap = Math.min(200, Math.max(0, Math.round(Number(interval) || 0)));
    onUpdateSettings({ memoryEnabled: enabled, shortMemoryCount: short, memoryInterval: gap, memoryProviderId: providerId, memoryTokenBudget: effectiveBudget });
    onToast('记忆设置已保存。');
  }

  return <section className="st-group">
    <h2>会话长记忆（AI 总结）</h2>
    <div className="st-card st-form">
      <div className="memory-row">
        <div><b>启用长期记忆</b><span>把短记忆窗口之外的早期对话总结成「前情提要」，每轮随系统提示词发给模型</span></div>
        <button type="button" className={`toggle-switch ${enabled ? 'on' : ''}`} title={enabled ? '已启用（点击停用）' : '已停用（点击启用）'} aria-pressed={enabled} onClick={() => setEnabled(!enabled)}><span /></button>
      </div>
      <div className="st-row2">
        <label className="st-field">短记忆长度（保留原文的消息条数）
          <input type="number" min="4" max="200" step="1" value={shortCount} onChange={(event) => setShortCount(event.target.value)} />
        </label>
        <label className="st-field">自动总结间隔（每 N 条可总结消息自动总结，0 = 仅手动）
          <input type="number" min="0" max="200" step="1" value={interval} onChange={(event) => setIntervalValue(event.target.value)} />
        </label>
      </div>
      <label className="st-field">全局记忆注入预算（tokens，0 = 不限制）
        <input type="number" min="0" max="2000000" step="256" value={memoryBudget} onChange={(event) => setMemoryBudget(event.target.value)} />
        <small>按统一估算（中文约 1.6 字/token、英文约 4 字符/token；估算，不是账单）；重要记忆始终保留，普通全局记忆按顺序填充到预算上限。会话级「重要事实」和摘要不受此单项预算裁剪。</small>
      </label>
      <label className="st-field">长记忆 API（调用哪个接口来总结）
        <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
          <option value="">跟随当前会话的聊天接口</option>
          {chatProviders.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
        </select>
      </label>
      <p className="st-panel-desc" style={{ margin: 0 }}>记忆策略：滚动摘要。每次总结会把「已有长期记忆 + 新增对话」合并成新的摘要；短记忆窗口内仍发送最近 N 条原文。聊天页右下角的记忆按钮可查看 / 编辑 / 手动总结当前会话的记忆。</p>
      <div className="st-actions"><button className="save-button" onClick={save}><Save size={15} />保存记忆设置</button></div>
    </div>
  </section>;
}

function MemorySection({ memories, settings, providers, onChange, onUpdateSettings, onToast, onDirtyChange }) {
  const list = Array.isArray(memories) ? memories : [];
  const enabledCount = list.filter((item) => item.enabled !== false && String(item.content || '').trim()).length;
  const preview = buildMemoryInfo(list, { tokenBudget: Number(settings.memoryTokenBudget) || 0 });

  function add() { onChange([...list, normalizeMemory({ name: '新记忆', content: '', enabled: true })]); }
  async function clearAll() {
    if (!list.length) return;
    if (!(await confirmDialog({ title: '清空全局记忆', message: `确定删除全部 ${list.length} 条全局长期记忆？删除后会立即自动保存，无法恢复。`, confirmLabel: '全部删除', danger: true }))) return;
    onChange([]);
    onToast?.('已清空全部全局记忆。', 'info');
  }
  function patch(memoryId, change) { onChange(list.map((item) => (item.id === memoryId ? { ...item, ...change } : item))); }
  async function remove(memoryId) {
    const target = list.find((item) => item.id === memoryId);
    if (!(await confirmDialog({ title: '删除全局记忆', message: `删除全局记忆「${target?.name || '未命名记忆'}」？此操作会自动保存。`, confirmLabel: '删除', danger: true }))) return;
    onChange(list.filter((item) => item.id !== memoryId));
  }

  return <>
    <LongMemoryPanel settings={settings || {}} providers={providers || []} onUpdateSettings={onUpdateSettings || (() => {})} onToast={onToast || (() => {})} onDirtyChange={onDirtyChange} />
    <p className="st-panel-desc">全局长期记忆（跨会话）：启用的条目会随每次对话注入系统提示词，让 AI 记住你的偏好和长期信息。当前已启用 {enabledCount} 条。条目的添加、删除和修改会立即自动保存。</p>
    <div className="st-memory-list">
      {list.map((memory) => <div className={`st-memory ${memory.enabled === false ? 'off' : ''}`} key={memory.id}>
        <div className="st-memory-head">
          <input className="st-rule-name" value={memory.name} onChange={(event) => patch(memory.id, { name: event.target.value })} placeholder="记忆名称，例如：写作偏好" />
          <button type="button" className={`icon-button small ${memory.pinned ? 'on' : ''}`} title={memory.pinned ? '重要记忆：始终优先注入，点击取消' : '设为重要记忆（优先注入、不受全局记忆预算裁剪）'} aria-pressed={memory.pinned === true} onClick={() => patch(memory.id, { pinned: !memory.pinned })}><Pin size={14} /></button>
          <button type="button" className={`toggle-switch ${memory.enabled !== false ? 'on' : ''}`} title={memory.enabled !== false ? '已启用（点击停用）' : '已停用（点击启用）'} aria-pressed={memory.enabled !== false} onClick={() => patch(memory.id, { enabled: memory.enabled === false })}><span /></button>
          <button className="icon-button small danger" title="删除记忆" onClick={() => remove(memory.id)}><Trash2 size={14} /></button>
        </div>
        <input className="st-memory-category" value={memory.category || ''} onChange={(event) => patch(memory.id, { category: event.target.value })} placeholder="分类（可选，例如：人物关系 / 世界观 / 写作偏好）" />
        <textarea rows={3} value={memory.content} onChange={(event) => patch(memory.id, { content: event.target.value })} placeholder="例如：回答时尽量使用简体中文，代码示例优先用 TypeScript。" />
      </div>)}
      {!list.length && <div className="st-empty"><Brain size={16} /><span>还没有记忆条目。</span></div>}
    </div>
    <div className="st-memory-toolbar">
      <button className="st-add-btn" onClick={add}><Plus size={14} />添加记忆</button>
      {list.length > 0 && <button className="st-add-btn danger" onClick={clearAll}><Trash2 size={14} />清空全部</button>}
    </div>
    {preview && <div className="st-preview-box">
      <span className="st-preview-label">将注入系统提示词的内容</span>
      <div className="st-preview-out">{preview}</div>
    </div>}
  </>;
}

/* ---------------- 通用设置 ---------------- */

const AUTO_BACKUP_REASON_LABELS = { auto: '自动', save: '自动', startup: '启动', manual: '手动', unknown: '未知' };

function autoBackupReasonLabel(reason) {
  return AUTO_BACKUP_REASON_LABELS[reason] || '未知';
}

function autoBackupTimeLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function autoBackupSizeLabel(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return '大小未知';
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function GeneralSection({ state, onToast, onOpenFeedback, onSaveProvider, onOpenImageSettings, onUpdateSettings, onDirtyChange }) {
  const [dir, setDir] = useState('');
  const [dirInfo, setDirInfo] = useState(null);
  const [dirInfoLoading, setDirInfoLoading] = useState(true);
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [comfyBusy, setComfyBusy] = useState(false);
  const [comfyResult, setComfyResult] = useState(null);
  const [autoBackups, setAutoBackups] = useState([]);
  const [autoBackupsLoading, setAutoBackupsLoading] = useState(true);
  const [autoBackupBusy, setAutoBackupBusy] = useState('');
  useEffect(() => { loadDirInfo(); }, []);
  useEffect(() => { loadAutoBackups(); }, []);

  async function loadDirInfo() {
    setDirInfoLoading(true);
    try {
      const api = window.mingle;
      let info = null;
      if (typeof api?.dataDirectoryInfo === 'function') info = await api.dataDirectoryInfo();
      else if (typeof api?.dataDirectory === 'function') {
        const value = await api.dataDirectory();
        info = value ? { dir: value, mode: 'appdata', modeLabel: '系统用户目录（AppData）' } : null;
      }
      setDir(info?.dir || '');
      setDirInfo(info || null);
    } catch (error) {
      setDir('');
      setDirInfo(null);
      onToast?.(`读取数据目录失败：${error.message}`, 'error');
    } finally {
      setDirInfoLoading(false);
    }
  }

  async function copyDir() {
    if (!dir) return;
    try { await window.mingle.copyText(dir); onToast('数据目录已复制。'); } catch (error) { onToast(`复制失败：${error.message}`, 'error'); }
  }
  async function openDir() {
    try { await window.mingle.openDataDirectory?.(); } catch (error) { onToast(`打开失败：${error.message}`, 'error'); }
  }

  async function migrateLegacy() {
    const legacy = dirInfo?.legacy;
    if (legacyBusy || !legacy?.available) return;
    const confirmed = await confirmDialog({
      title: '迁移旧数据',
      message: `检测到旧版本数据：\n${legacy.sourceDir}\n\n将复制到当前便携目录：\n${legacy.targetDir}\n\n只复制存在的项目；旧目录会保留，不会删除。API Key 由 Windows 用户/机器绑定加密，跨电脑或跨用户可能无法解密，需要重新填写。\n\n确定迁移吗？`,
      confirmLabel: '迁移旧数据',
      danger: false,
    });
    if (!confirmed) return;
    setLegacyBusy(true);
    try {
      const result = await window.mingle.migrateLegacyData?.();
      if (!result?.ok) { onToast?.(`迁移失败：${result?.error || '未知错误。'}`, 'error'); return; }
      try {
        const count = Array.isArray(result.copied) ? result.copied.length : 0;
        sessionStorage.setItem('mingle:reload-toast', `旧数据已迁移（${count} 项），旧目录保持不变。即将重新加载数据。`);
        sessionStorage.setItem('mingle:skip-unload-save', '1');
        sessionStorage.setItem('mingle:skip-settings-unload', '1');
      } catch { /* ignore */ }
      window.location.reload();
    } catch (error) {
      onToast?.(`迁移失败：${error.message}`, 'error');
    } finally {
      setLegacyBusy(false);
    }
  }

  async function detectComfy() {
    if (comfyBusy) return;
    const detect = window.mingle?.detectComfyUI;
    if (typeof detect !== 'function') {
      onToast?.('当前版本不支持 ComfyUI 自动检测，请在「模型与服务」中手动添加接口。', 'error');
      return;
    }
    setComfyBusy(true);
    setComfyResult(null);
    try {
      const result = await detect();
      setComfyResult(result || null);
      if (!result?.reachable) {
        onToast?.(result?.error || '未检测到 ComfyUI，请先启动 ComfyUI 后重试，或填写自定义地址。', 'warning');
        return;
      }
      const existing = (state.providers || []).find((item) => item.type === 'image' && item.kind === 'comfyui');
      if (existing) {
        onToast?.(`已检测到 ComfyUI（${result.url}）；已有接口「${existing.name || 'ComfyUI'}」保持不变。`, 'info');
        return;
      }
      const provider = {
        id: crypto.randomUUID(), type: 'image', kind: 'comfyui', name: 'ComfyUI 本地',
        baseUrl: normalizeProviderBaseUrl(result.url, 'comfyui'), model: '',
        generatePath: '/prompt', historyPath: '/history', viewPath: '/view',
      };
      onSaveProvider?.(provider);
      onToast?.(`已检测到 ComfyUI（${result.url}），并创建「ComfyUI 本地」接口。`, 'info');
    } catch (error) {
      onToast?.(`检测 ComfyUI 失败：${error.message}`, 'error');
    } finally {
      setComfyBusy(false);
    }
  }
  async function exportBackup() {
    try {
      const saved = await window.mingle.backupExport(state);
      if (saved) onToast('备份已导出（含图片与头像，不含接口密钥）。');
    } catch (error) { onToast(`导出失败：${error.message}`, 'error'); }
  }
  async function importBackup() {
    const confirmed = await confirmDialog({
      title: '导入恢复备份',
      message: '导入备份会覆盖当前所有对话、角色、图片和设置（本机接口密钥会尽量保留）。\n\n恢复前会自动把当前数据备份到一个可回滚的快照目录；如果恢复结果不符合预期，可以从该快照找回当前数据。\n\n确定继续恢复吗？',
      confirmLabel: '选择备份并恢复',
      danger: true,
    });
    if (!confirmed) return;
    try {
      const result = await window.mingle.backupImport();
      if (!result?.ok) return;
      const snapshotDir = typeof result.snapshotDir === 'string' ? result.snapshotDir.trim() : '';
      try {
        sessionStorage.setItem('mingle:reload-toast', snapshotDir ? `备份已恢复。恢复前数据已自动快照：${snapshotDir}` : '备份已恢复。');
        sessionStorage.setItem('mingle:skip-unload-save', '1');
        sessionStorage.setItem('mingle:skip-settings-unload', '1');
      } catch { /* ignore */ }
      window.location.reload();
    } catch (error) { onToast(`导入失败：${error.message}`, 'error'); }
  }

  async function loadAutoBackups() {
    const listAuto = window.mingle?.backupAutoList;
    if (typeof listAuto !== 'function') { setAutoBackups([]); setAutoBackupsLoading(false); return; }
    setAutoBackupsLoading(true);
    try {
      const list = await listAuto();
      setAutoBackups(Array.isArray(list) ? list : []);
    } catch (error) {
      onToast?.(`读取自动备份列表失败：${error.message}`, 'error');
    } finally {
      setAutoBackupsLoading(false);
    }
  }

  async function createAutoBackupNow() {
    if (autoBackupBusy) return;
    const createAuto = window.mingle?.backupAutoCreate;
    if (typeof createAuto !== 'function') { onToast?.('当前版本不支持自动备份。', 'error'); return; }
    setAutoBackupBusy('create');
    try {
      const result = await createAuto();
      if (!result?.ok) { onToast?.(`自动备份失败：${result?.error || '未知错误。'}`, 'error'); return; }
      onToast?.('自动备份已创建。');
      await loadAutoBackups();
    } catch (error) {
      onToast?.(`自动备份失败：${error.message}`, 'error');
    } finally {
      setAutoBackupBusy('');
    }
  }

  async function restoreAutoBackup(backup) {
    if (autoBackupBusy) return;
    const id = backup?.id;
    const confirmed = await confirmDialog({
      title: '恢复自动备份',
      message: '恢复会用这份快照覆盖当前对话/角色/设置（当前状态会先自动创建回滚快照；本机接口密钥会尽量保留）。确定继续吗？',
      confirmLabel: '恢复这份备份',
      danger: true,
    });
    if (!confirmed) return;
    const restoreAuto = window.mingle?.backupAutoRestore;
    if (typeof restoreAuto !== 'function') { onToast?.('当前版本不支持恢复自动备份。', 'error'); return; }
    setAutoBackupBusy(`restore:${id || ''}`);
    try {
      const result = await restoreAuto(id);
      if (!result?.ok) { onToast?.(`恢复失败：${result?.error || '未知错误。'}`, 'error'); return; }
      const snapshotDir = typeof result.snapshotDir === 'string' ? result.snapshotDir.trim() : '';
      try {
        sessionStorage.setItem('mingle:reload-toast', snapshotDir ? `自动备份已恢复。恢复前数据已自动快照：${snapshotDir}` : '自动备份已恢复。');
        sessionStorage.setItem('mingle:skip-unload-save', '1');
        sessionStorage.setItem('mingle:skip-settings-unload', '1');
      } catch { /* ignore */ }
      window.location.reload();
    } catch (error) {
      onToast?.(`恢复失败：${error.message}`, 'error');
    } finally {
      setAutoBackupBusy('');
    }
  }

  async function deleteAutoBackup(backup) {
    if (autoBackupBusy) return;
    const id = backup?.id;
    const confirmed = await confirmDialog({
      title: '删除自动备份',
      message: '确定删除这份自动备份吗？删除后无法再通过它恢复，但不会影响当前数据。',
      confirmLabel: '删除这份备份',
      danger: true,
    });
    if (!confirmed) return;
    const deleteAuto = window.mingle?.backupAutoDelete;
    if (typeof deleteAuto !== 'function') { onToast?.('当前版本不支持删除自动备份。', 'error'); return; }
    setAutoBackupBusy(`delete:${id || ''}`);
    try {
      const result = await deleteAuto(id);
      if (!result?.ok) { onToast?.(`删除失败：${result?.error || '未知错误。'}`, 'error'); return; }
      onToast?.('自动备份已删除。');
      await loadAutoBackups();
    } catch (error) {
      onToast?.(`删除失败：${error.message}`, 'error');
    } finally {
      setAutoBackupBusy('');
    }
  }

  const stats = [
    ['对话', (state.sessions || []).length],
    ['角色', (state.personas || []).length],
    ['预设', (state.presets || []).length],
    ['世界书', (state.worldBooks || []).length],
    ['工作流', (state.workflows || []).length],
    ['图片', (state.images || []).length],
    ['记忆', (state.memories || []).length],
    ['正则', (state.regexRules || []).length],
  ];
  const visibleAutoBackups = autoBackups.slice(0, 10);
  const modeLabel = dirInfo?.modeLabel || (dirInfo?.mode === 'portable' ? '便携目录（解压目录下）' : dirInfo?.mode === 'env' ? '环境变量目录（MINGLE_USER_DATA_DIR）' : '系统用户目录（AppData）');
  const comfyProviders = (state.providers || []).filter((item) => item.type === 'image' && item.kind === 'comfyui');

  return <>
    <section className="st-group">
      <h2>用户身份</h2>
      <IdentitySection settings={state.settings || {}} onUpdateSettings={onUpdateSettings} onToast={onToast} onDirtyChange={onDirtyChange} />
    </section>
    <section className="st-group">
      <h2>主题与外观</h2>
      <ThemeSection settings={state.settings || {}} onUpdateSettings={onUpdateSettings} />
    </section>
    <div className="st-stat-grid">{stats.map(([label, value]) => <div className="st-stat" key={label}><b>{value}</b><span>{label}</span></div>)}</div>
    <div className="st-form" data-settings-anchor="data-backup">
      <div className="st-field">数据目录
        <small className="field-hint">只聊天不需要修改这里：默认数据目录会保存聊天、角色、设置与备份；需要换机迁移或清理时再查看下方路径与迁移/备份按钮。</small>
        <div className="st-path"><span>{dir || '读取中…'}</span></div>
        <div className="st-data-meta">
          <span className={`st-data-mode ${dirInfo?.mode || ''}`}>{dirInfoLoading ? '读取中…' : modeLabel}</span>
          {dirInfo?.envOverride && <span className="st-data-note">由 MINGLE_USER_DATA_DIR 指定</span>}
          {dirInfo?.sessionDataApplied && <span className="st-data-note">缓存目录：{dirInfo.sessionDataDir}</span>}
        </div>
        {dirInfo?.fallbackReason && <div className="st-data-warn"><Info size={13} /><span>{dirInfo.fallbackReason}</span></div>}
        {dirInfo?.mode === 'appdata' && !dirInfo?.fallbackReason && <small className="field-hint">开发模式默认使用系统用户目录；打包版解压到普通可写目录运行时会优先使用解压目录下的 data/，不可写或位于系统/安装目录时回退到 AppData。</small>}
        {dirInfo?.mode === 'env' && <small className="field-hint">当前目录由环境变量指定（测试/高级用途）。</small>}
        {dirInfo?.mode === 'portable' && <small className="field-hint">解压目录下的 data/ 会随文件夹一起移动；聊天、图片、插件与备份都在其中。</small>}
        {dirInfo?.legacy?.legacyHasState && <small className="field-hint">检测到旧版本数据：{dirInfo.legacy.sourceDir}{dirInfo.legacy.available ? '，可迁移到当前便携目录（旧目录保留）。' : '；当前目录已有 state.json，不会自动覆盖。'}</small>}
        {dirInfo?.legacy?.declined && <small className="field-hint">此前已选择使用新的便携数据；旧数据仍保留在上面的位置。</small>}
      </div>
      <div className="st-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="test-button" onClick={copyDir}><Copy size={14} />复制路径</button>
        <button className="test-button" onClick={openDir}><FolderOpen size={14} />打开文件夹</button>
        <button className="test-button" onClick={loadDirInfo} disabled={dirInfoLoading}><RefreshCw size={14} className={dirInfoLoading ? 'spin' : ''} />重新读取</button>
        {dirInfo?.legacy?.available && <button className="test-button" onClick={migrateLegacy} disabled={legacyBusy}><Database size={14} />{legacyBusy ? '迁移中…' : '迁移旧数据'}</button>}
        <button className="test-button" onClick={exportBackup}><Download size={14} />导出数据备份</button>
        <button className="test-button" onClick={importBackup}><Upload size={14} />导入恢复备份</button>
      </div>
    </div>
    <div className="st-form" data-settings-anchor="comfy-detect">
      <div className="st-field">本机 ComfyUI 检测（可选）
        <small className="field-hint">只聊天不需要 ComfyUI；只有想用 ComfyUI 生图时才需要检测或配置。检测只探测本机 127.0.0.1 的 8188 / 8189 / 8190 端口的 /system_stats；不扫描磁盘、不自动启动 ComfyUI、不预检节点/模型。检测失败不影响聊天和其他功能。工作流在「工作流中心」导入。</small>
        {comfyProviders.length
          ? <div className="st-comfy-list">{comfyProviders.map((item) => <div className="st-comfy-row" key={item.id}><b>{item.name || 'ComfyUI'}</b><span>{item.baseUrl || '未填写地址'}</span></div>)}</div>
          : <div className="st-comfy-empty">还没有 ComfyUI 接口；检测成功后会自动创建「ComfyUI 本地」。</div>}
        {comfyResult && <div className={`st-comfy-result ${comfyResult.reachable ? 'ok' : 'bad'}`}>
          {comfyResult.reachable ? `已检测到 ComfyUI：${comfyResult.url}（已尝试 ${comfyResult.attempts?.length || 1} 个地址）` : (comfyResult.error || '未检测到 ComfyUI，请先启动 ComfyUI 后重试，或填写自定义地址。')}
        </div>}
      </div>
      <div className="st-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="test-button" onClick={detectComfy} disabled={comfyBusy}>
          {comfyBusy ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}{comfyBusy ? '检测中…' : '检测本机 ComfyUI'}
        </button>
        <button className="test-button" onClick={() => onOpenImageSettings?.()}><Settings2 size={14} />配置自定义地址</button>
      </div>
    </div>
    <div className="st-form st-auto-backup">
      <div className="st-auto-head">
        <div className="st-auto-head-copy">
          <div className="st-auto-title">自动备份</div>
          <p className="st-auto-desc">自动在后台保存最近 15 份本地快照（含对话、角色、设置与可用图片/头像；<b>不包含 API 密钥</b>），可用于误删/异常后恢复。</p>
        </div>
        <div className="st-auto-actions">
          <button type="button" className="test-button" onClick={createAutoBackupNow} disabled={Boolean(autoBackupBusy)}>
            {autoBackupBusy === 'create' ? <LoaderCircle className="spin" size={14} /> : <Database size={14} />}{autoBackupBusy === 'create' ? '备份中…' : '立即备份'}
          </button>
          <button type="button" className="test-button" onClick={() => loadAutoBackups()} disabled={autoBackupsLoading || Boolean(autoBackupBusy)}>
            <RefreshCw size={14} className={autoBackupsLoading ? 'spin' : ''} />刷新列表
          </button>
        </div>
      </div>
      {autoBackupsLoading && autoBackups.length === 0
        ? <div className="st-auto-empty">正在读取自动备份…</div>
        : visibleAutoBackups.length === 0
          ? <div className="st-auto-empty">还没有自动备份</div>
          : <div className="st-auto-list">
            {visibleAutoBackups.map((item) => {
              const restoring = autoBackupBusy === `restore:${item.id}`;
              const deleting = autoBackupBusy === `delete:${item.id}`;
              return <div className="st-auto-row" key={item.id}>
                <div className="st-auto-main">
                  <b title={autoBackupTimeLabel(item.createdAt)}>{autoBackupTimeLabel(item.createdAt)}</b>
                  <div className="st-auto-meta">
                    <span className="st-auto-badge">{autoBackupReasonLabel(item.reason)}</span>
                    <span>{autoBackupSizeLabel(item.valid ? item.sizeBytes : null)}</span>
                    <span>{!item.valid ? '图片未知' : item.includesImages ? '含图片' : '不含图片'}</span>
                    {item.valid && item.includesAvatars && <span>含头像</span>}
                    {!item.valid && <span className="st-auto-badge danger">不完整</span>}
                  </div>
                </div>
                <div className="st-auto-row-actions">
                  <button type="button" className="test-button" onClick={() => restoreAutoBackup(item)} disabled={!item.valid || Boolean(autoBackupBusy)} title={item.valid ? '用这份快照恢复' : '备份不完整，无法恢复'}>
                    {restoring ? <LoaderCircle className="spin" size={13} /> : <Upload size={13} />}{restoring ? '恢复中…' : '恢复'}
                  </button>
                  <button type="button" className="test-button st-auto-delete" onClick={() => deleteAutoBackup(item)} disabled={Boolean(autoBackupBusy)} title="删除这份自动备份">
                    {deleting ? <LoaderCircle className="spin" size={13} /> : <Trash2 size={13} />}{deleting ? '删除中…' : '删除'}
                  </button>
                </div>
              </div>;
            })}
          </div>}
      {autoBackups.length > 10 && <div className="st-auto-more">仅显示最近 10 份，共 {autoBackups.length} 份；自动保留最近 15 份。</div>}
    </div>
    <div className="st-info"><Info size={16} /><div><b>Mingle AI 0.1.0</b><br />本地优先的 AI 对话工作台：对话、角色卡、预设、世界书、工作流与图片都保存在这台电脑上；接口密钥经系统安全存储加密，导出备份包含图片与头像但不包含密钥；导入备份时会保留本机现有的接口密钥，并在恢复前自动为当前数据创建可回滚快照。</div></div>
    <div className="st-form">
      <div className="st-field">使用反馈 / 报错诊断
        <div className="st-info"><Info size={16} /><div><b>一键导出反馈 ZIP</b><br />遇到报错、显示异常或操作不方便时，把问题描述、版本与系统信息、报错日志、当前对话和界面截图打包成 ZIP；接口密钥不会包含，导出后可直接发给开发者分析。</div></div>
      </div>
      <div className="st-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="test-button" onClick={onOpenFeedback}><Download size={14} />导出反馈 / 报错 ZIP</button>
      </div>
    </div>
  </>;
}
