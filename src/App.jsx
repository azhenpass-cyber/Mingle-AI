import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowUpRight, BookOpen, Bot, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleHelp, Copy, Download, FileText, GitBranch, Image as ImageIcon, Info, ListChecks, LoaderCircle, MessageSquareText, MessageSquarePlus, MoreHorizontal, Paperclip, Palette, Pencil, Pin, Play, Plus, Puzzle, RefreshCw, Regex, Save, ScrollText, Search, Send, Settings, Settings2, SlidersHorizontal, Sparkles, Square, SquarePen, Star, Trash2, UserRound, Volume2, VolumeX, WandSparkles, X } from 'lucide-react';
import { SessionSettingsModal, ImageDetailModal, ModelPicker, PersonaPicker } from './dialogs.jsx';
const CharacterCenter = lazy(() => import('./characters.jsx').then((module) => ({ default: module.CharacterCenter })));
const WorkflowCenter = lazy(() => import('./workflows.jsx').then((module) => ({ default: module.WorkflowCenter })));
const LibraryCenter = lazy(() => import('./library.jsx').then((module) => ({ default: module.LibraryCenter })));
const SettingsPage = lazy(() => import('./settings.jsx').then((module) => ({ default: module.SettingsPage })));
import { applyRegexRules, buildMemoryInfo, normalizeMemory, normalizeRegexImport, normalizeRegexRule } from './texttools.js';
import { buildStatusVariables, usesStatusPlaceholder } from './statusVariables.js';
import { simplifyPersona, simplifyWorldBook, simplifyRegexRules } from './chineseConvert.js';
import { activeWorldBooksForPersona, inferPromptOnlyRule, migrateCardScopes, regexRulesForPersona, scopedWorldBooksForPersona } from './cardScope.js';
import { Markdown, stripMarkdown } from './markdown.jsx';
import { buildChatMessagesWithMeta, mergePersonas, normalizePersona, toCharacterCardV2, toCharacterCardV3 } from './characters.js';
import { buildRoleGuardRetryMessage, detectReasoningIdentityLeak, detectRoleIdentityLeak, isIdentityMetaQuery } from './roleGuard.js';
import { analyzeWorkflow, defaultsFromAnalysis, normalizeWorkflow, promptMappingIssues, workflowSupportsReference } from './workflows.js';
import { IMAGE_SIZE_PRESETS, QUALITY_PRESETS, SIZE_SNAP_MULTIPLE, normalizeImageLoras, qualityStepsFor, seedForMode, snapImageDimension, validateImageSize } from './imageOptions.js';
import { applyImagePreset, createImagePresetFromStudio, mergeImagePresets, normalizeImagePreset, presetSummary } from './imagePresets.js';
const ImagePresetDialog = lazy(() => import('./ImagePresetDialog.jsx').then((module) => ({ default: module.ImagePresetDialog })));
// 模型拒绝/空回复保护：不要把拒绝文案当成“缺图”反复自动补图，避免界面长时间停在“补图中…”。
const looksLikeImageRefusal = (text) => {
  const raw = String(text || '');
  if (!raw.trim() || raw.includes('```img')) return false;
  return /(?:I\s+cannot\s+fulfill|I\s+can't\s+fulfill|I\s+cannot\s+assist|I\s+can't\s+assist|I'm\s+sorry,?\s+but|无法满足|不能提供|不能生成|不能协助|抱歉[，,]?\s*(?:我)?不能|拒绝生成)/i.test(raw);
};
// T36：在场角色按会话取；清理/小条不再使用整张角色卡共用的 present。
function archiveWithSessionPresent(archive, sessionId) {
  if (!archive || typeof archive !== 'object') return archive;
  const names = sessionId ? archive.presentBySession?.[sessionId] : null;
  return Array.isArray(names) ? { ...archive, present: names } : archive;
}
function lastAssistantAppearanceNames(session) {
  const list = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (!message || message.role !== 'assistant' || message.hidden) continue;
    const version = (message.versions || [])[message.versionIndex ?? 0] || {};
    const names = [];
    for (const image of version.images || []) {
      for (const name of image?.appearanceNames || []) {
        if (name && !names.includes(name)) names.push(name);
      }
    }
    if (names.length) return names;
  }
  return [];
}
import { aiPromptInstruction, insertPromptFragment } from './imagePromptTools.js';
import { DEFAULT_PRESET_ID, DEFAULT_PRESET_NAME, buildWorldInfo, buildWorldInfoDetailed, mergePresets, normalizeWorldBook, presetCard, presetImportFromRaw, presetPromptOf, resolveSessionPreset, worldBookCard } from './library.js';
import { buildImageFillInstruction, mergeBlocksIntoStory, parseImageBlocks, parseImageFillBlocks, repairImageBlockPlacement, sanitizeImageFillBlock, splitImageContent, storyContextTextOf, stripImageBlocks } from './chatImages.js';
import { collectCharacterAppearances, normalizeImagePromptMode } from './imageAppearance.js';
import {
  appearanceSummary, buildAppearanceImageConstraint, enforceNudityInPrompt, mergeAppearanceUpdate,
  parseAppearanceBlock, resolveAppearanceNames, seedAppearanceArchive, stripAppearanceBlock,
} from './appearanceArchive.js';
import { applyRealismLock, isRealisticWorkflow } from './imageRealism.js';
import { extractPresetPanels } from './presetTags.js';
import { pluginHost, tavoChatId, tavoMessageId, tavoMessageSummary, tavoChatSummary } from './pluginRuntime.js';
import { PluginFragmentMount, usePluginRuntimeVersion } from './plugins.jsx';
import { SmoothImage } from './SmoothImage.jsx';
import { ImageStudio } from './ImageStudio.jsx';
import { confirmDialog } from './confirm.js';
import { normalizeProviderBaseUrl } from './providerUrl.js';
import { normalizeImageRule } from './imageRule.js';
import { detectStoryState, resolveStoryState, storyStageMetaOf } from './storyState.js';
import { getDiagnostics, recordDiagnostic } from './diagnostics.js';
import { extractChatOptions } from './chatOptions.js';
import { extractChapterInfo, hasCompleteZw, stripIncompleteAuxTail, stripOldPartialAfterLastZw, unclosedAuxTag } from './chatMeta.js';
const ImagePromptDialog = lazy(() => import('./ImagePromptDialog.jsx').then((module) => ({ default: module.ImagePromptDialog })));
const RequestPreviewDialog = lazy(() => import('./RequestPreviewDialog.jsx').then((module) => ({ default: module.RequestPreviewDialog })));
const QuickPromptEditor = lazy(() => import('./QuickPromptEditor.jsx').then((module) => ({ default: module.QuickPromptEditor })));
import { EmotionPortrait } from './EmotionPortrait.jsx';
import { FirstRunSetup } from './FirstRunSetup.jsx';
import { needsFirstRunSetup, suggestedFirstLine } from './firstRun.js';
import { DisclaimerDialog } from './DisclaimerDialog.jsx';
import './disclaimer.css';
import {
  IMAGE_SIZE_LABELS, activeWorkflowLoras, chatImageParamsOf, defaultWorkflowLoras,
  findCachedImage, imageCacheKeyOf, imageSrc, isCloudStandardImageSize, nearestStandardImageSize, normalizeDenoiseValue,
  normalizeImageSizeForProvider, normalizeSeedValue, parseFixedImageCount, parseStudioSizeValue,
  removePromptFragment, studioParamsFromWorkflow, trimImageTasks,
} from './imageModel.js';
import {
  compactRequestSnapshot, normalizeMessage, normalizeSession, personaAuthorFields,
  sessionPreviewOf, sortSessionsByList, stripEmotionTagsForDisplay,
} from './sessionModel.js';
import './featureDialogs.css';

import { CharacterStartScreen } from './CharacterStartScreen.jsx';
import { CharacterPickerDialog, ExportDialog, FeedbackDialog, GreetingDialog, RewriteDialog, SelectionToolbar } from './AppDialogs.jsx';
import GroupChat, { GroupSidebarSection, loadGroupReadMap, saveGroupReadMap } from './GroupChat.jsx';
import { normalizeGroupChats } from './groupChatCore.js';
import { runGroupBurst, cancelGroupBurst, runPrivateMessage } from './groupRunner.js';
import {
  normalizePrivateThreads, ensureDirectThread, ensureWhisperThread, appendPrivateMessage, updatePrivateMessage,
  deletePrivateMessage, clearPrivateMessages, markThreadRead, findDirectThread, findWhisperThread, publishPrivateToGroup,
} from './groupPrivate.js';
import { buildAvatarPromptMessages, normalizeAvatarPromptResult, fallbackAvatarPrompt } from './groupMedia.js';
import { recordPrivateUsage, formatTokenCount } from './groupUsage.js';
import { summarizePreSendBudget } from './promptBudget.js';
import { estimateTokens, summarizePresetSize, summarizeWorldBookSize, TOKEN_ESTIMATE_NOTE } from './tokenEstimate.js';
import {
  DEFAULT_QUICK_PROMPTS, SESSION_DRAFTS_KEY, buildSession, chatErrorText, chatImagePolicyOption, defaults,
  id, loadStoredDrafts, memoryMessagesOf, memoryStatsOf, normalizeAppearanceArchives, normalizeImageRuleSource, resolveChatProvider, resolveImageProvider,
  resolvePersona, stamp, timeLabel, worldbookOptionsOf,
  MAX_MEMBER_NOTE_CHARS, normalizeGroupMemberNotes, mergeGroupMemberNotes, updateGroupMemberNote,
  collectLegacyMemberNotes, clearLegacyMemberNotes,
} from './appCore.js';

const DEFAULT_MESSAGE_WINDOW = 120;

/** 读取生成结果 data URL 的实际像素尺寸；工作流内置 2× 放大时元数据必须以实际输出为准。 */
function measureImageDataUrl(dataUrl) {
  return new Promise((resolve) => {
    try {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth || image.width || 0, height: image.naturalHeight || image.height || 0 });
      image.onerror = () => resolve(null);
      image.src = dataUrl;
    } catch {
      resolve(null);
    }
  });
}

/** 从聊天/私聊返回的 usage 对象提取 token 数（兼容 OpenAI/Anthropic/Gemini 常见字段）。 */
function chatTokensFromUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const pick = (...keys) => {
    for (const key of keys) {
      const value = Number(usage[key]);
      if (Number.isFinite(value) && value > 0) return value;
    }
    return null;
  };
  const prompt = pick('promptTokens', 'prompt_tokens', 'inputTokens', 'input_tokens');
  const completion = pick('completionTokens', 'completion_tokens', 'outputTokens', 'output_tokens');
  if (prompt !== null || completion !== null) return { promptTokens: prompt || 0, completionTokens: completion || 0 };
  const total = pick('totalTokens', 'total_tokens');
  if (total !== null) return { promptTokens: 0, completionTokens: total };
  return null;
}

/**
 * T39：发送前构造与 beginStream 相同口径的提示词投影（纯计算，不请求接口、不修改 state）。
 * 用于输入区上方的 Token 预检（固定块/历史/后置/预算）与超预算阻止发送。
 * 注意：不执行插件 generation:prepare 钩子，避免预检产生副作用；实际发送时仍由 beginStream 重新构建。
 */
function buildChatPromptProjection({ st, session, persona, history, draftText, attachments }) {
  if (!st || !session || !persona) return null;
  const draft = String(draftText ?? '');
  const attachmentList = Array.isArray(attachments) ? attachments : [];
  const effectiveHistory = Array.isArray(history) ? history.slice() : [];
  if (draft.trim() || attachmentList.length) {
    effectiveHistory.push({ role: 'user', content: draft, ...(attachmentList.length ? { attachments: attachmentList } : {}) });
  }
  const preset = resolveSessionPreset(st.presets, session.presetId);
  const worldbookOptions = worldbookOptionsOf(st);
  const projectionWorldBooks = scopedWorldBooksForPersona(st.worldBooks, persona, st.personas);
  const worldbookDetail = buildWorldInfoDetailed(
    projectionWorldBooks,
    effectiveHistory,
    { charName: persona.name, userName: st.settings.userName || '你' },
    { ...worldbookOptions, charName: persona.name || '角色', userName: st.settings.userName || '你' },
  );
  const memories = buildMemoryInfo(st.memories, { tokenBudget: Number(st.settings.memoryTokenBudget) || 0 });
  const imageProvider = resolveImageProvider(st);
  const imageWorkflow = imageProvider?.kind === 'comfyui'
    ? (st.workflows.find((item) => item.id === st.settings.activeWorkflowId) || null)
    : null;
  const canGenerateImages = Boolean(imageProvider) && (imageProvider.kind !== 'comfyui' || Boolean(imageWorkflow) || Boolean(imageProvider.workflow));
  const chatImageCount = st.settings.chatImageCount ?? 'auto';
  const imageAppearances = collectCharacterAppearances(projectionWorldBooks, st.settings);
  const archivePersona = resolvePersona(st, session);
  const appearanceArchive = archivePersona?.id ? (st.appearanceArchives?.[archivePersona.id] || null) : null;
  const storyContextText = storyContextTextOf(effectiveHistory, 6, 2400);
  const imageGen = canGenerateImages && chatImageCount !== 'off' && chatImageCount !== 0
    ? {
        count: chatImageCount,
        appearances: imageAppearances,
        promptMode: normalizeImagePromptMode(st.settings.imagePromptMode),
        realism: isRealisticWorkflow(st.workflows.find((item) => item.id === st.settings.activeWorkflowId) || null),
        rule: normalizeImageRule(st.settings.imageRule),
        imageRuleSource: normalizeImageRuleSource(st.settings.imageRuleSource),
        storyState: detectStoryState(storyContextText),
        ...(appearanceArchive ? { appearanceArchive } : {}),
      }
    : null;
  const shortCount = Math.min(200, Math.max(4, Number(st.settings.shortMemoryCount) || 50));
  const recentHistory = effectiveHistory.slice(-shortCount);
  const longMemory = st.settings.memoryEnabled !== false && session.memory?.enabled !== false
    ? String(session.memory?.summary || '').trim()
    : '';
  const options = {
    model: session.model || '',
    temperature: session.temperature ?? preset?.temperature ?? st.settings.temperature,
    maxTokens: session.maxTokens ?? preset?.maxTokens ?? st.settings.maxTokens,
  };
  const memoryFacts = st.settings.memoryEnabled !== false && session.memory?.enabled !== false
    ? (session.memory?.facts || []).filter((fact) => fact && fact.enabled !== false && String(fact.text || '').trim()).map((fact) => String(fact.text).trim())
    : [];
  const { messages, budget } = buildChatMessagesWithMeta(persona, recentHistory, {
    preset, worldInfo: worldbookDetail.text, memories, longMemory, memoryFacts,
    userName: st.settings.userName || '你',
    userDescription: st.settings.userDescription || '',
    contextTokenBudget: Number(st.settings.contextTokenBudget) || 0,
    maxOutputTokens: Number(options.maxTokens) || 0,
    ...(appearanceArchive ? { appearanceArchive } : {}),
    ...(imageGen ? { imageGen } : {}),
  });
  return { messages, budget, preset, worldbookDetail, options };
}

export default function App() {
  const [state, setState] = useState(defaults);
  const [ready, setReady] = useState(false);
  // 设置页未保存修改守卫：顶部全局标签栏切走前先调用 SettingsPage 注册的确认函数。
  const settingsLeaveGuardRef = useRef(null);
  // 左侧栏宽度：可拖动分隔条调整并持久化（默认 200px，范围 196–420px）。
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('mingle:sidebar-width'));
      return Number.isFinite(saved) && saved >= 196 && saved <= 420 ? Math.round(saved) : 200;
    } catch { return 200; }
  });
  useEffect(() => {
    try { localStorage.setItem('mingle:sidebar-width', String(sidebarWidth)); } catch { /* ignore */ }
  }, [sidebarWidth]);
  // G05：群聊视图、当前群、新建群请求与本地未读游标（未读游标只存 localStorage，不写入 state.groupChats）
  const [groupView, setGroupView] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState('');
  const [groupCreateSignal, setGroupCreateSignal] = useState(0);
  const [groupReadMap, setGroupReadMap] = useState(() => loadGroupReadMap());
  const [firstRunOpen, setFirstRunOpen] = useState(false);
  // T37：第 3 步进入聊天后的引导条与完成后的可选卡片（不遮挡输入区）。
  const [firstRunChatActive, setFirstRunChatActive] = useState(false);
  const [firstRunSuccess, setFirstRunSuccess] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [personaId, setPersonaId] = useState('');
  const [query, setQuery] = useState('');
  const [messageLimit, setMessageLimit] = useState(DEFAULT_MESSAGE_WINDOW);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState('');
  const [settingsTarget, setSettingsTarget] = useState({ section: 'models', panel: '', key: 0, open: false });
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(true);
  const [rightPanelOpen, setRightPanelOpen] = useState(() => {
    try { return localStorage.getItem('mingle:conversation-panel-open') === '1'; } catch { return false; }
  });
  const [libraryTab, setLibraryTab] = useState('presets');
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportTargetId, setExportTargetId] = useState('');
  const [imageDetail, setImageDetail] = useState(null);
  const [toast, setToastState] = useState(null);
  const [negative, setNegative] = useState('');
  const [prompt, setPrompt] = useState('');
  const [dimensions, setDimensions] = useState(defaults.settings.defaultImageSize);
  const [studioWidth, setStudioWidth] = useState(1024);
  const [studioHeight, setStudioHeight] = useState(1024);
  const [studioWidthInput, setStudioWidthInput] = useState('1024');
  const [studioHeightInput, setStudioHeightInput] = useState('1024');
  const [sizeLock, setSizeLock] = useState(true);
  const [sizeLockRatio, setSizeLockRatio] = useState(1);
  const [studioQuality, setStudioQuality] = useState('standard');
  const [studioSteps, setStudioSteps] = useState('');
  const [studioCfg, setStudioCfg] = useState('');
  const [studioSampler, setStudioSampler] = useState('');
  const [studioScheduler, setStudioScheduler] = useState('');
  const [studioSeedMode, setStudioSeedMode] = useState('random');
  const [studioSeed, setStudioSeed] = useState('');
  const [studioDenoise, setStudioDenoise] = useState('');
  const [studioLoras, setStudioLoras] = useState([]);
  const [studioCount, setStudioCount] = useState(1);
  const [studioPresetId, setStudioPresetId] = useState('');
  const [studioReferenceImage, setStudioReferenceImage] = useState('');
  const [studioReferenceName, setStudioReferenceName] = useState('');
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [presetDialogEditingId, setPresetDialogEditingId] = useState('');
  const [taskEditId, setTaskEditId] = useState('');
  const [taskEditPrompt, setTaskEditPrompt] = useState('');
  const [studioPromptBusyAction, setStudioPromptBusyAction] = useState('');
  const [studioAdvancedOpen, setStudioAdvancedOpen] = useState(() => {
    try { return localStorage.getItem('mingle:studio-advanced-open') === '1'; } catch { return false; }
  });
  const [studioPromptSuffix, setStudioPromptSuffix] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [speakingId, setSpeakingId] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [filterMode, setFilterMode] = useState('all');
  const [folderFilter, setFolderFilter] = useState('');
  const [personaFilter, setPersonaFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [editingSessionId, setEditingSessionId] = useState('');
  const [sessionDraft, setSessionDraft] = useState({ title: '', folder: '', tags: '' });
  const [editingMessageId, setEditingMessageId] = useState('');
  const [editingMessageText, setEditingMessageText] = useState('');
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryBusyId, setMemoryBusyId] = useState('');
  const [imageFillBusyId, setImageFillBusyId] = useState('');
  // T34：聊天底部“角色外观”小条，默认折叠；每轮 AI 回复完成 / 切换角色或会话时自动折叠。
  const [appearanceBarOpen, setAppearanceBarOpen] = useState(false);
  // 输入区辅助面板：'' | 'appearance' | 'quick'（默认收起，从输入框底栏图标点开，给聊天区腾出高度）。
  const [composerPanel, setComposerPanel] = useState('');
  const composerTextareaRef = useRef(null);
  const autoImageFillRef = useRef(new Set());
  const [requestPreview, setRequestPreview] = useState(null);
  const [selectionTool, setSelectionTool] = useState(null);
  const [rewriteDialog, setRewriteDialog] = useState(null);
  const [selectionMenuOpen, setSelectionMenuOpen] = useState(false);
  const [quickPromptEditorOpen, setQuickPromptEditorOpen] = useState(false);
  const [imagePromptDialog, setImagePromptDialog] = useState(null);
  const [studioPromptRewriting, setStudioPromptRewriting] = useState(false);
  const [chapterMenuOpen, setChapterMenuOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackCategory, setFeedbackCategory] = useState('使用不方便');
  const [feedbackText, setFeedbackText] = useState('');
  // 隐私默认：不附带当前对话与界面截图，由用户在反馈弹窗里按需勾选
  const [feedbackIncludeSession, setFeedbackIncludeSession] = useState(false);
  const [feedbackIncludeScreenshot, setFeedbackIncludeScreenshot] = useState(false);
  const [feedbackExporting, setFeedbackExporting] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [memoryFactsDraft, setMemoryFactsDraft] = useState('');
  const [memoryError, setMemoryError] = useState('');
  const [sessionMenu, setSessionMenu] = useState(null);
  const [plugins, setPlugins] = useState([]);
  const [greetingPicker, setGreetingPicker] = useState(null);
  const [personaPickerOpen, setPersonaPickerOpen] = useState(false);
  const [switchPersonaOpen, setSwitchPersonaOpen] = useState(false);
  const [pendingCharacterImport, setPendingCharacterImport] = useState(false);
  const [pendingCharacterCreate, setPendingCharacterCreate] = useState(false);
  const [pluginMenuOpen, setPluginMenuOpen] = useState(false);
  usePluginRuntimeVersion();

  const endRef = useRef(null);
  const chatBodyRef = useRef(null);
  const pendingPrependRef = useRef(null);
  const chatScrollMemoryRef = useRef(new Map());
  const draftsRef = useRef(null);
  if (draftsRef.current === null) draftsRef.current = loadStoredDrafts();
  const draftOwnerRef = useRef('');
  const stickRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const searchRef = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const currentRef = useRef(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const personaIdRef = useRef(personaId);
  personaIdRef.current = personaId;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const memoryOpenRef = useRef(memoryOpen);
  memoryOpenRef.current = memoryOpen;
  const textRef = useRef(text);
  textRef.current = text;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const busyRef = useRef(false);
  const submittingRef = useRef(false);
  const prevMessageMapRef = useRef(new Map());
  const prevChatMetaRef = useRef({ id: '', metaKey: '', summary: null });
  const activeRef = useRef(null);
  const deltaBufferRef = useRef('');
  const reasoningBufferRef = useRef('');
  const deltaTimerRef = useRef(null);
  const runningImageRef = useRef(new Map());
  const lastAppliedWorkflowRef = useRef('');
  const studioHydratedRef = useRef(false);
  const referencePrevDenoiseRef = useRef(null);
  const studioPromptRef = useRef('');
  studioPromptRef.current = prompt;
  const imagePromptWarningRef = useRef(0);
  const requestPreviewsRef = useRef(new Map());
  const memoryBusyRef = useRef(false);
  const selectionMenuOpenRef = useRef(false);
  const memoryAutoTriedRef = useRef(new Set());
  const lastPluginErrorRef = useRef('');
  const firstRunChatActiveRef = useRef(false);
  const firstRunSessionIdRef = useRef('');
  // MVU 变量卡状态栏：按会话缓存 stat_data，避免流式每帧重算。
  const statusVarsCacheRef = useRef({ sessionId: '', key: '', data: null });
  firstRunChatActiveRef.current = firstRunChatActive;

  const groupReadMapRef = useRef(groupReadMap);
  groupReadMapRef.current = groupReadMap;
  // T41：旧版成员便签 localStorage key 一次性迁移；等首次保存成功后清除旧 key，避免迁移中断丢数据。
  const pendingLegacyNoteKeysRef = useRef([]);
  // 群聊小手机：当前正在私聊/密语生成中的线程 id 与中止控制器；群图片/头像任务去重与等待。
  const [groupPrivateBusyThreadId, setGroupPrivateBusyThreadId] = useState('');
  const groupPrivateBusyRef = useRef('');
  groupPrivateBusyRef.current = groupPrivateBusyThreadId;
  const privateAbortRef = useRef(new Map());
  const groupImageEnqueuedRef = useRef(new Set());
  const groupMessageImagesRef = useRef(new Map());
  const groupAvatarWaitersRef = useRef(new Map());
  const groupAvatarGeneratingRef = useRef(new Set());
  const groupChats = Array.isArray(state.groupChats) ? state.groupChats : [];
  const hasStreamingGroupChat = groupChats.some((group) => (group.messages || []).some((message) => message?.status === 'streaming'));
  const hasStreamingPrivateChat = (Array.isArray(state.groupPrivateChats) ? state.groupPrivateChats : []).some((thread) => (thread.messages || []).some((message) => message?.status === 'streaming'));
  const current = state.sessions.find((item) => item.id === sessionId) || null;
  currentRef.current = current;
  const persona = state.personas.find((item) => item.id === (current?.personaId || personaId)) || state.personas[0] || null;
  // 世界书按角色卡隔离：只显示/使用当前角色卡绑定世界书与共享世界书，避免上一张卡的世界书串进来。
  const conversationWorldBooks = scopedWorldBooksForPersona(state.worldBooks || [], persona, state.personas || []);
  const personaRegexRules = regexRulesForPersona(state.regexRules, persona?.id);
  // 部分卡片（如“一体式美化状态栏/剧情推进”）的 HTML 脚本会读取原始消息内容与当前角色世界书。
  const htmlNeedsWorldbooks = personaRegexRules.some((rule) => /getWorldbook\s*\(/.test(String(rule.replacement || '')));
  const htmlWorldBookContext = htmlNeedsWorldbooks
    ? [...conversationWorldBooks].sort((a, b) => Number(Boolean(b.personaId)) - Number(Boolean(a.personaId))).map((book) => ({
      name: book.name || '',
      entries: (book.entries || []).map((entry) => ({ name: entry.name || entry.comment || '', content: entry.content || '', enabled: entry.enabled !== false })),
    }))
    : [];
  const activeProvider = resolveChatProvider(state, current);
  const activeImageProvider = resolveImageProvider(state);

  const activeWorkflow = state.workflows.find((item) => item.id === state.settings.activeWorkflowId) || null;
  const tailMessage = current?.messages?.length ? current.messages[current.messages.length - 1] : null;
  const regenerableId = tailMessage && !tailMessage.greeting && (tailMessage.role === 'assistant' || tailMessage.role === 'error') ? tailMessage.id : '';
  const latestAssistantText = useMemo(() => {
    const list = current?.messages || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const message = list[i];
      if (message && message.role === 'assistant' && !message.hidden) return stripAppearanceBlock(String(message.content || ''));
    }
    return '';
  }, [current]);
  // T34/T36：当前 persona 的角色外观档案与底部小条摘要；小条只显示当前会话的在场角色，避免切会话串场。
  const currentAppearanceArchive = persona?.id ? (state.appearanceArchives?.[persona.id] || null) : null;
  const currentSessionAppearanceNames = useMemo(() => {
    if (!current?.id) return [];
    const saved = currentAppearanceArchive?.presentBySession?.[current.id];
    if (Array.isArray(saved)) return saved;
    return lastAssistantAppearanceNames(current);
  }, [current, currentAppearanceArchive]);
  const appearanceEntries = useMemo(
    () => appearanceSummary(currentAppearanceArchive, currentSessionAppearanceNames),
    [currentAppearanceArchive, currentSessionAppearanceNames],
  );
  const currentAppearanceStale = useMemo(() => {
    const list = current?.messages || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const message = list[i];
      if (message?.role === 'assistant' && !message.hidden) return Boolean(message.appearanceStale);
    }
    return false;
  }, [current]);
  // 长会话分段渲染：默认只渲染最近 N 条可见消息，可手动加载更早消息，避免一次挂载全部历史 DOM。
  const allVisibleMessages = useMemo(() => (current?.messages || []).filter((message) => !message.hidden || message.streaming), [current]);
  const displayedMessages = useMemo(() => allVisibleMessages.slice(-messageLimit), [allVisibleMessages, messageLimit]);
  const hiddenMessageCount = Math.max(0, allVisibleMessages.length - displayedMessages.length);
  const displayedStartIndex = allVisibleMessages.length - displayedMessages.length;
  const chatBackgroundSrc = (() => {
    const background = current?.background;
    if (!background) return '';
    if (background.image) return background.image;
    if (background.imageId) {
      const image = (state.images || []).find((item) => item.id === background.imageId);
      return image ? imageSrc(image) : '';
    }
    return '';
  })();
  const quickPrompts = useMemo(() => {
    const list = Array.isArray(state.settings.quickPrompts) ? state.settings.quickPrompts : DEFAULT_QUICK_PROMPTS;
    return list.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 20);
  }, [state.settings.quickPrompts]);
  const chapterEntries = useMemo(() => {
    const rows = [];
    let lastKey = '';
    for (const message of current?.messages || []) {
      if (message.role !== 'assistant' || message.hidden || message.greeting) continue;
      const info = extractChapterInfo(message.content || '');
      if (!info?.title && !info?.label) continue;
      const key = `${info.chapter || ''}|${info.scene || ''}|${info.title || ''}`;
      if (key === lastKey) continue;
      lastKey = key;
      rows.push({ messageId: message.id, ...info, label: info.label || info.title });
    }
    return rows;
  }, [current]);
  const latestChapter = chapterEntries.length ? chapterEntries[chapterEntries.length - 1] : null;

  const folders = useMemo(() => Array.from(new Set(state.sessions.map((item) => item.folder).filter(Boolean))), [state.sessions]);
  const tags = useMemo(() => Array.from(new Set(state.sessions.flatMap((item) => (Array.isArray(item.tags) ? item.tags : [])).filter(Boolean))), [state.sessions]);
  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.sessions.filter((item) => {
      if (filterMode === 'favorite' && !item.favorite) return false;
      if (personaFilter && (item.personaId || state.personas[0]?.id || '') !== personaFilter) return false;
      if (folderFilter === '__none' && item.folder) return false;
      if (folderFilter && folderFilter !== '__none' && item.folder !== folderFilter) return false;
      if (tagFilter && !(item.tags || []).includes(tagFilter)) return false;
      if (!q) return true;
      if (item.title.toLowerCase().includes(q)) return true;
      if ((item.folder || '').toLowerCase().includes(q)) return true;
      if ((item.tags || []).some((tag) => tag.toLowerCase().includes(q))) return true;
      return item.messages.some((m) => !m.hidden && (m.content || '').toLowerCase().includes(q));
    });
  }, [state.sessions, query, filterMode, folderFilter, personaFilter, tagFilter, state.personas]);
  const orderedSessions = useMemo(() => sortSessionsByList(filteredSessions), [filteredSessions]);
  const personaFilterName = personaFilter ? (state.personas.find((item) => item.id === personaFilter)?.name || '未命名角色') : '';
  const folderFilterName = folderFilter ? (folderFilter === '__none' ? '未分类' : folderFilter) : '';
  const tagFilterName = tagFilter || '';
  const sessionFilterTitle = [filterMode === 'favorite' ? '收藏' : '全部聊天', personaFilterName ? `角色：${personaFilterName}` : '', folderFilterName ? `文件夹：${folderFilterName}` : '', tagFilterName ? `标签：${tagFilterName}` : ''].filter(Boolean).join(' · ');
  const activeSessionFilters = [];
  if (filterMode === 'favorite') activeSessionFilters.push({ key: 'favorite', label: '收藏' });
  if (personaFilter) activeSessionFilters.push({ key: 'persona', label: `角色：${personaFilterName}` });
  if (folderFilter) activeSessionFilters.push({ key: 'folder', label: `文件夹：${folderFilterName}` });
  if (tagFilter) activeSessionFilters.push({ key: 'tag', label: `标签：${tagFilterName}` });
  if (query.trim()) activeSessionFilters.push({ key: 'query', label: `搜索：${query.trim()}` });
  const hasActiveSessionFilters = activeSessionFilters.length > 0;
  const memoryStats = current ? memoryStatsOf(current, state.settings) : null;
  const memoryPending = memoryStats?.eligible?.length || 0;
  const sessionMemoryEnabled = current?.memory?.enabled !== false;
  // T39 发送前 Token 预检：固定块/历史/预算/预设体积/世界书命中摘要（估算，不是账单）。
  // 生成回复期间流式增量会频繁更新 state；此时复用上次投影，避免每个 delta 都重算世界书/提示词。
  const tokenPrecheckRef = useRef(null);
  const tokenPrecheck = useMemo(() => {
    if (!current || !persona) return null;
    if (busy && tokenPrecheckRef.current?.sessionId === current.id) return tokenPrecheckRef.current;
    try {
      const history = (current.messages || [])
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
        .map((m) => ({ role: m.role, content: String(m.content || ''), ...(Array.isArray(m.attachments) && m.attachments.length ? { attachments: m.attachments } : {}) }));
      const projection = buildChatPromptProjection({ st: state, session: current, persona, history, draftText: text, attachments });
      tokenPrecheckRef.current = projection ? { ...projection, sessionId: current.id } : null;
      return tokenPrecheckRef.current;
    } catch {
      return tokenPrecheckRef.current;
    }
  }, [state, current, persona, text, attachments, busy]);
  const tokenReport = useMemo(() => (tokenPrecheck ? summarizePreSendBudget(tokenPrecheck.budget) : null), [tokenPrecheck]);
  const tokenPresetSize = useMemo(() => (tokenPrecheck ? summarizePresetSize(tokenPrecheck.preset || {}) : null), [tokenPrecheck]);
  const tokenWorldHits = tokenPrecheck?.worldbookDetail?.matches || [];
  const tokenWorldSkippedBudget = (tokenPrecheck?.worldbookDetail?.skipped || []).filter((item) => item.reason === 'budget').length;
  const tokenHasDraft = Boolean(String(text || '').trim() || attachments.length);
  const tokenAlertActive = Boolean(tokenReport?.blocked && tokenHasDraft);
  // 预检条始终显示紧凑摘要（固定块/历史/总估算/预算），详情默认折叠；超预算且有输入时自动展开。
  const tokenPanelOpen = Boolean(tokenReport && (composerPanel === 'token' || tokenAlertActive));
  const tokenPanelVisible = Boolean(tokenReport);
  const menuSession = sessionMenu ? state.sessions.find((item) => item.id === sessionMenu.sessionId) : null;
  const pluginErrors = pluginHost.getPluginErrors();
  const pluginErrorKey = pluginErrors.map((item) => `${item.pluginId}:${(item.errors || []).length}`).join('|');
  const pluginSidebarActions = pluginHost.getSidebarActions();
  const pluginInputActions = pluginHost.getInputActions();
  const pluginLastMessageActions = pluginHost.getLastMessageActions();

  function openSettings(section = 'models', panel = '') {
    const el = chatBodyRef.current;
    const sid = sessionIdRef.current;
    if (el && sid) chatScrollMemoryRef.current.set(sid, { scrollTop: el.scrollTop, stick: stickRef.current });
    setSettingsTarget({ section, panel, key: Date.now(), open: true });
  }
  function closeSettings() {
    // 离开设置页时清掉一次性的角色自动导入/新建标记，避免下次进入角色页时误触发
    setPendingCharacterCreate(false);
    setPendingCharacterImport(false);
    setSettingsTarget((current) => ({ ...current, open: false }));
  }
  function toggleConversationPanel() {
    setRightPanelOpen((open) => {
      const next = !open;
      try { localStorage.setItem('mingle:conversation-panel-open', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }
  function closeConversationPanel() {
    setRightPanelOpen(false);
    try { localStorage.setItem('mingle:conversation-panel-open', '0'); } catch { /* ignore */ }
  }
  function handleStudioAdvancedToggle(open) {
    setStudioAdvancedOpen(open);
    try { localStorage.setItem('mingle:studio-advanced-open', open ? '1' : '0'); } catch { /* ignore */ }
  }
  function goView(next) {
    if (next === 'chat') { closeSettings(); setGroupView(false); return; }
    if (next === 'characters') { openSettings('characters'); return; }
    if (next === 'images') { openSettings('images'); return; }
    if (next === 'workflows') { openSettings('workflows'); return; }
    if (next === 'presets') { setLibraryTab('presets'); openSettings('presets'); return; }
    if (next === 'worldbooks') { setLibraryTab('worldbooks'); openSettings('worldbooks'); return; }
    if (next === 'library') { setLibraryTab('presets'); openSettings('presets'); return; }
    openSettings('models');
  }
  /** 拖动左侧栏右侧分隔条调整宽度；双击分隔条恢复默认 200px。 */
  function startSidebarResize(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const maxWidth = Math.max(196, Math.min(420, window.innerWidth - 560));
    const onMove = (moveEvent) => {
      const next = Math.min(maxWidth, Math.max(196, Math.round(startWidth + (moveEvent.clientX - startX))));
      setSidebarWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('sidebar-resizing');
    };
    document.body.classList.add('sidebar-resizing');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
  /** 顶部横向标签页：单聊 / 群聊 / 图片创作 / 角色中心 / 设置；离开设置页前先走未保存确认。 */
  async function switchAppTab(tab) {
    if (settingsTarget.open && settingsLeaveGuardRef.current) {
      const allowed = await settingsLeaveGuardRef.current();
      if (!allowed) return;
      settingsLeaveGuardRef.current = null;
    }
    if (tab === 'chat') { closeSettings(); setGroupView(false); return; }
    if (tab === 'group') { closeSettings(); openGroupView(activeGroupId); return; }
    if (tab === 'images') { goView('images'); return; }
    if (tab === 'characters') { goView('characters'); return; }
    openSettings('general');
  }
  /* ---------- G05 群聊入口与未读游标（不改单聊 sessions） ---------- */
  function markGroupRead(groupId) {
    if (!groupId) return;
    const list = Array.isArray(stateRef.current.groupChats) ? stateRef.current.groupChats : [];
    const group = list.find((item) => item.id === groupId);
    const messages = Array.isArray(group?.messages) ? group.messages : [];
    const lastMessage = messages.length ? messages[messages.length - 1] : null;
    if (!lastMessage?.id) return;
    const previous = groupReadMapRef.current || {};
    if (previous[groupId] === lastMessage.id) return;
    const next = { ...previous, [groupId]: lastMessage.id };
    groupReadMapRef.current = next;
    setGroupReadMap(next);
    saveGroupReadMap(next);
  }
  function openGroupView(groupId = '') {
    const list = Array.isArray(stateRef.current.groupChats) ? stateRef.current.groupChats : [];
    if (groupId && list.some((item) => item.id === groupId)) setActiveGroupId(groupId);
    else if (!activeGroupId || !list.some((item) => item.id === activeGroupId)) setActiveGroupId(list[0]?.id || '');
    setGroupView(true);
    setSessionMenu(null);
  }
  function openGroupList() {
    openGroupView(activeGroupId);
  }
  function openCreateGroup() {
    setGroupView(true);
    setSessionMenu(null);
    setGroupCreateSignal((value) => value + 1);
  }
  function handleChangeGroups(next) {
    setState((old) => {
      const currentGroups = Array.isArray(old.groupChats) ? old.groupChats : [];
      const resolved = typeof next === 'function' ? next(currentGroups) : next;
      if (!Array.isArray(resolved) || resolved === currentGroups) return old;
      return { ...old, groupChats: resolved };
    });
  }

  /** T41：保存成员小手机便签到 state.groupMemberNotes（不可变更新；空便签删除对应记录）。 */
  function handleSaveGroupMemberNote(groupId, memberId, note) {
    const gid = String(groupId || '').trim();
    const mid = String(memberId || '').trim();
    if (!gid || !mid) throw new Error('群聊或成员信息无效，无法保存便签。');
    const clean = String(note ?? '').slice(0, MAX_MEMBER_NOTE_CHARS);
    setState((old) => {
      const base = old.groupMemberNotes && typeof old.groupMemberNotes === 'object' && !Array.isArray(old.groupMemberNotes)
        ? old.groupMemberNotes
        : {};
      const groupMap = base[gid] && typeof base[gid] === 'object' ? base[gid] : null;
      const current = groupMap && Object.prototype.hasOwnProperty.call(groupMap, mid) ? groupMap[mid] : '';
      if (current === clean) return old;
      return { ...old, groupMemberNotes: updateGroupMemberNote(base, gid, mid, clean) };
    });
    return true;
  }

  /* ---------- 群聊小手机：私聊/密语线程（App 接线） ---------- */
  function upsertPrivateThread(threads, thread) {
    const list = Array.isArray(threads) ? threads : [];
    if (!thread?.id) return list;
    const index = list.findIndex((item) => item?.id === thread.id);
    if (index < 0) return [...list, thread];
    if (list[index] === thread) return list;
    const next = list.slice();
    next[index] = thread;
    return next;
  }

  function changeGroupPrivateThreads(next) {
    setState((old) => {
      const currentThreads = Array.isArray(old.groupPrivateChats) ? old.groupPrivateChats : [];
      const resolved = typeof next === 'function' ? next(currentThreads) : next;
      if (!Array.isArray(resolved) || resolved === currentThreads) return old;
      return { ...old, groupPrivateChats: resolved };
    });
  }

  function replaceGroupPrivateThread(thread) {
    if (!thread?.id) return;
    changeGroupPrivateThreads((threads) => upsertPrivateThread(threads, thread));
  }

  function markGroupPrivateRead(threadId) {
    if (!threadId) return;
    setState((old) => {
      const threads = Array.isArray(old.groupPrivateChats) ? old.groupPrivateChats : [];
      const index = threads.findIndex((item) => item?.id === threadId);
      if (index < 0) return old;
      const currentThread = threads[index];
      const nextThread = markThreadRead(currentThread);
      if (!nextThread || nextThread === currentThread) return old;
      const next = threads.slice();
      next[index] = nextThread;
      return { ...old, groupPrivateChats: next };
    });
  }

  /** 清空线程消息，或只删除指定私聊消息（GroupChat 传入 messageId 时按单条删除）。 */
  function clearGroupPrivateMessages(threadId, messageId = '') {
    if (!threadId) return;
    setState((old) => {
      const threads = Array.isArray(old.groupPrivateChats) ? old.groupPrivateChats : [];
      const index = threads.findIndex((item) => item?.id === threadId);
      if (index < 0) return old;
      const currentThread = threads[index];
      const nextThread = messageId ? deletePrivateMessage(currentThread, messageId) : clearPrivateMessages(currentThread);
      if (!nextThread || nextThread === currentThread) return old;
      const next = threads.slice();
      next[index] = nextThread;
      return { ...old, groupPrivateChats: next };
    });
  }

  /** 把一条私聊/密语发布到群聊公开消息：更新 groups，并在私聊消息上标记已发布用于去重。 */
  function publishGroupPrivateMessage(payloadOrGroup, maybeThread, maybeMessage) {
    const payload = payloadOrGroup && typeof payloadOrGroup === 'object'
      && (Object.prototype.hasOwnProperty.call(payloadOrGroup, 'thread') || Object.prototype.hasOwnProperty.call(payloadOrGroup, 'message') || Object.prototype.hasOwnProperty.call(payloadOrGroup, 'group'))
      ? payloadOrGroup
      : { group: payloadOrGroup, thread: maybeThread, message: maybeMessage };
    const { group, thread, message, options } = payload || {};
    const st = stateRef.current;
    const groupId = String(group?.id || thread?.groupId || '').trim();
    if (!groupId) return;
    const sourceThread = (st.groupPrivateChats || []).find((item) => item?.id === thread?.id) || thread;
    const messageId = String(message?.id || '').trim();
    if (!sourceThread || !messageId) return;
    const targetMessage = (sourceThread.messages || []).find((item) => item?.id === messageId) || message;
    if (!targetMessage) return;
    if (targetMessage.publishedToGroup || targetMessage.published || targetMessage.meta?.publishedToGroup || targetMessage.meta?.privatePublished || targetMessage.meta?.publishedMessageId) {
      setToast('这条私聊消息已经发到群里了。', 'info');
      return;
    }
    const latestGroup = (st.groupChats || []).find((item) => item?.id === groupId) || group;
    if (!latestGroup) { setToast('群聊不存在，无法发布。', 'warning'); return; }
    let nextGroup = null;
    try {
      const published = publishPrivateToGroup(latestGroup, sourceThread, targetMessage, options || {});
      nextGroup = published?.group && published.group.id ? published.group : published;
    } catch (error) {
      setToast(`发到群里失败：${error?.message || error}`, 'error');
      return;
    }
    const publishedMessageId = String(
      ((nextGroup?.messages || []).filter((entry) => (
        entry?.meta?.privatePublished === true
        && entry?.meta?.fromThreadId === sourceThread.id
        && entry?.meta?.originalMessageId === messageId
      )).slice(-1)[0]?.id) || '',
    );
    if (nextGroup && nextGroup.id) {
      setState((old) => ({
        ...old,
        groupChats: (old.groupChats || []).map((item) => (item?.id === groupId ? nextGroup : item)),
      }));
    }
    setState((old) => ({
      ...old,
      groupPrivateChats: (old.groupPrivateChats || []).map((item) => {
        if (item?.id !== sourceThread.id) return item;
        return {
          ...item,
          updatedAt: item.updatedAt || stamp(),
          messages: (item.messages || []).map((entry) => (
            entry?.id !== messageId ? entry : {
              ...entry,
              published: true,
              publishedToGroup: true,
              publishedMessageId,
              meta: {
                ...(entry.meta || {}),
                publishedToGroup: true,
                privatePublished: true,
                publishedMessageId,
              },
            }
          )),
        };
      }),
    }));
    setToast('已把这条私聊发到群里。', 'success');
  }

  function stopGroupPrivateMessage(threadId) {
    const key = String(threadId || groupPrivateBusyRef.current || '');
    if (!key) return;
    const controller = privateAbortRef.current.get(key);
    if (controller) { try { controller.abort(); } catch { /* ignore */ } }
  }

  /** 发送群聊私聊消息：追加用户消息与 streaming 占位，调用 runPrivateMessage 并把线程更新写回 state。 */
  async function sendGroupPrivateMessage({ group, member, threadId, text } = {}) {
    const st = stateRef.current;
    const groupId = String(group?.id || '').trim();
    const memberId = String(member?.id || '').trim();
    const content = String(text || '').trim();
    if (!groupId || !memberId || !content) return;
    if (groupPrivateBusyRef.current) {
      setToast('当前有私聊消息正在生成，请稍候或先停止。', 'info');
      return;
    }
    const latestGroup = (st.groupChats || []).find((item) => item?.id === groupId) || group;
    const latestMember = (latestGroup?.members || []).find((item) => item?.id === memberId) || member;
    if (!latestGroup || !latestMember) { setToast('群成员不存在。', 'warning'); return; }
    const currentThreads = Array.isArray(st.groupPrivateChats) ? st.groupPrivateChats : [];
    let workingThreads = currentThreads;
    let thread = threadId ? currentThreads.find((item) => item?.id === threadId) : null;
    if (!thread) {
      const ensured = ensureDirectThread(workingThreads, latestGroup, latestMember);
      workingThreads = Array.isArray(ensured?.threads) ? ensured.threads : workingThreads;
      thread = ensured?.thread || null;
    }
    if (!thread?.id) { setToast('无法创建私聊线程。', 'error'); return; }
    const userMessageId = id();
    const assistantMessageId = id();
    let nextThread = appendPrivateMessage(thread, {
      id: userMessageId, messageId: userMessageId, senderType: 'user', senderId: 'user',
      senderName: st.settings.userName || '用户', content, status: 'done', error: '', meta: {}, createdAt: stamp(),
    });
    nextThread = appendPrivateMessage(nextThread, {
      id: assistantMessageId, messageId: assistantMessageId, senderType: 'bot', senderId: memberId,
      senderName: latestMember.name || member?.name || '成员', content: '', status: 'streaming', error: '',
      requestId: '', meta: {}, createdAt: stamp(),
    });
    workingThreads = upsertPrivateThread(workingThreads, nextThread);
    setState((old) => ({
      ...old,
      groupPrivateChats: upsertPrivateThread(Array.isArray(old.groupPrivateChats) ? old.groupPrivateChats : [], nextThread),
    }));
    const controller = new AbortController();
    privateAbortRef.current.set(thread.id, controller);
    groupPrivateBusyRef.current = thread.id;
    setGroupPrivateBusyThreadId(thread.id);
    let doneUsage = null;
    let doneUsageEstimate = null;
    let doneContent = '';
    const applyUpdatedThread = (updatedThread) => {
      if (!updatedThread?.id) return;
      setState((old) => ({
        ...old,
        groupPrivateChats: upsertPrivateThread(Array.isArray(old.groupPrivateChats) ? old.groupPrivateChats : [], updatedThread),
      }));
    };
    let result = null;
    let requestFailed = false;
    try {
      result = await runPrivateMessage({
        group: latestGroup,
        member: latestMember,
        state: stateRef.current,
        thread: nextThread,
        assistantMessageId,
        chatClient: window.mingle,
        signal: controller.signal,
        onUpdate: (updatedThread, event) => {
          if (updatedThread?.id) applyUpdatedThread(updatedThread);
          if (event?.type === 'private-done') {
            if (event.usage) doneUsage = event.usage;
            if (event.usageEstimate) doneUsageEstimate = event.usageEstimate;
            if (typeof event.content === 'string') doneContent = event.content;
          }
        },
      });
    } catch (error) {
      requestFailed = true;
      const message = String(error?.message || error || '私聊请求失败');
      setState((old) => ({
        ...old,
        groupPrivateChats: (old.groupPrivateChats || []).map((item) => {
          if (item?.id !== thread.id) return item;
          const next = updatePrivateMessage(item, assistantMessageId, { status: 'error', error: message, requestId: '' });
          return next || item;
        }),
      }));
      setToast(`私聊请求失败：${message}`, 'error');
    } finally {
      privateAbortRef.current.delete(thread.id);
      if (groupPrivateBusyRef.current === thread.id) {
        groupPrivateBusyRef.current = '';
        setGroupPrivateBusyThreadId('');
      }
    }
    if (result?.thread?.id) applyUpdatedThread(result.thread);
    const outcome = result?.outcome || (requestFailed || result?.error ? 'error' : 'done');
    if (outcome === 'done') {
      const replyContent = String(doneContent || result?.content || '');
      const usageForRecord = doneUsage || result?.usage || null;
      const estimate = doneUsageEstimate || result?.usageEstimate || null;
      const realTokens = chatTokensFromUsage(usageForRecord);
      // T39：私聊 promptTokens 基于 buildPrivateMessages 的完整提示词估算（由 runPrivateMessage 返回 usageEstimate），
      // 仅在拿不到估算时才退回对用户输入文本的粗略估算；provider 真实 usage 优先。
      const promptTokens = realTokens && realTokens.promptTokens > 0
        ? realTokens.promptTokens
        : (estimate && Number.isFinite(Number(estimate.promptTokens)) ? Number(estimate.promptTokens) : estimateTokens(content));
      const completionTokens = realTokens && realTokens.completionTokens > 0
        ? realTokens.completionTokens
        : (estimate && Number.isFinite(Number(estimate.completionTokens)) ? Number(estimate.completionTokens) : estimateTokens(replyContent));
      const promptTokensEstimated = !(realTokens && realTokens.promptTokens > 0);
      const completionTokensEstimated = !(realTokens && realTokens.completionTokens > 0);
      const rawCost = usageForRecord && typeof usageForRecord === 'object'
        ? Number(usageForRecord.cost ?? usageForRecord.estimatedCost ?? usageForRecord.total_cost)
        : NaN;
      const usagePatch = {
        turns: 1,
        promptTokens,
        completionTokens,
        ...(promptTokensEstimated ? { promptTokensEstimated: true } : {}),
        ...(completionTokensEstimated ? { completionTokensEstimated: true } : {}),
        ...(estimate && Number.isFinite(Number(estimate.estimatedPromptChars)) && Number(estimate.estimatedPromptChars) > 0
          ? { estimatedPromptChars: Number(estimate.estimatedPromptChars) } : {}),
        ...(estimate && Number.isFinite(Number(estimate.estimatedCompletionChars)) && Number(estimate.estimatedCompletionChars) > 0
          ? { estimatedCompletionChars: Number(estimate.estimatedCompletionChars) } : {}),
        ...(Number.isFinite(rawCost) && rawCost > 0 ? { cost: rawCost } : {}),
      };
      setState((old) => ({
        ...old,
        groupChats: (old.groupChats || []).map((item) => {
          if (item?.id !== groupId) return item;
          const nextUsage = recordPrivateUsage(item.usage, memberId, usagePatch);
          return nextUsage ? { ...item, usage: nextUsage } : item;
        }),
      }));
    }
  }

  function navigateFromSettings(target, tab = '') {
    if (target === 'library') { const nextTab = tab === 'worldbooks' ? 'worldbooks' : 'presets'; setLibraryTab(nextTab); openSettings(nextTab); return; }
    if (target === 'settings') { openSettings('general'); return; }
    openSettings(target);
  }

  /* ---------- 群聊小手机：成员发图 / 密语 / 头像（App 接线） ---------- */
  function groupImageEntryChanged(prev, next) {
    if (!prev || !next) return true;
    return ['id', 'taskId', 'imageId', 'file', 'status', 'error', 'width', 'height', 'prompt', 'title'].some((key) => prev[key] !== next[key]);
  }

  function mergeGroupMessageImageEntries(message, entries) {
    const existing = Array.isArray(message.images) ? message.images : [];
    const byId = new Map();
    for (const item of existing) { if (item && item.id) byId.set(item.id, item); }
    let changed = false;
    for (const entry of entries) {
      if (!entry?.id) continue;
      const previous = byId.get(entry.id);
      if (!previous) { byId.set(entry.id, entry); changed = true; continue; }
      if (groupImageEntryChanged(previous, entry)) {
        byId.set(entry.id, { ...previous, ...entry });
        changed = true;
      }
    }
    return changed ? { ...message, images: [...byId.values()] } : message;
  }

  function rememberGroupMessageImage(groupId, messageId, entry) {
    if (!groupId || !messageId || !entry?.id) return;
    const key = `${groupId}:${messageId}`;
    const map = groupMessageImagesRef.current;
    const list = Array.isArray(map.get(key)) ? map.get(key).slice() : [];
    const index = list.findIndex((item) => item?.id === entry.id);
    if (index >= 0) list[index] = { ...list[index], ...entry };
    else list.push(entry);
    map.set(key, list);
  }

  /** 把已记录的群消息图片（占位/完成/失败）合并回 state.groupChats 的对应 message.images。 */
  function applyRememberedGroupImages(old, groupId) {
    const map = groupMessageImagesRef.current;
    if (!groupId) return old;
    const prefix = `${groupId}:`;
    let hasAny = false;
    for (const key of map.keys()) { if (key.startsWith(prefix)) { hasAny = true; break; } }
    if (!hasAny) return old;
    let groupsChanged = false;
    const nextGroups = (old.groupChats || []).map((group) => {
      if (group?.id !== groupId) return group;
      let messagesChanged = false;
      const messages = (group.messages || []).map((message) => {
        const entries = map.get(`${groupId}:${message?.id}`);
        if (!entries?.length) return message;
        const nextMessage = mergeGroupMessageImageEntries(message, entries);
        if (nextMessage !== message) messagesChanged = true;
        return nextMessage;
      });
      if (!messagesChanged) return group;
      groupsChanged = true;
      return { ...group, messages };
    });
    return groupsChanged ? { ...old, groupChats: nextGroups } : old;
  }

  function reapplyGroupMessageImages(groupId) {
    if (!groupId) return;
    setState((old) => applyRememberedGroupImages(old, groupId));
  }

  function patchGroupMessageEntry(task, patch) {
    const groupImage = task?.groupImage;
    if (!groupImage?.groupId || !groupImage?.messageId || !groupImage?.placeholderId) return;
    const request = groupImage.request && typeof groupImage.request === 'object' ? groupImage.request : {};
    rememberGroupMessageImage(groupImage.groupId, groupImage.messageId, {
      id: groupImage.placeholderId,
      taskId: task.id,
      title: task.title || request.title || '',
      prompt: task.prompt || request.prompt || '',
      characters: Array.isArray(task.characters) && task.characters.length
        ? task.characters
        : (Array.isArray(request.characters) ? request.characters : []),
      width: Number(task.width) || 0,
      height: Number(task.height) || 0,
      ...patch,
    });
    reapplyGroupMessageImages(groupImage.groupId);
  }

  function applyGroupImageTaskDone(task, image) {
    if (!task?.groupImage) return;
    const patch = {
      imageId: image?.id || '',
      file: image?.file || '',
      status: 'done',
      error: '',
    };
    if (image?.width) patch.width = Number(image.width);
    if (image?.height) patch.height = Number(image.height);
    if (image?.prompt) patch.prompt = image.prompt;
    if (image?.title) patch.title = image.title;
    patchGroupMessageEntry(task, patch);
  }

  function applyGroupImageTaskFailure(task, error) {
    if (!task?.groupImage) return;
    patchGroupMessageEntry(task, { status: 'error', error: String(error || '生成失败。') });
  }

  function createGroupImageTaskForRequest({ groupId, messageId, index = 0, memberId = '', memberName = '', request, entryId = '' }) {
    if (!groupId || !messageId || !request || !String(request.prompt || '').trim()) return null;
    const st = stateRef.current;
    const provider = resolveImageProvider(st);
    if (!provider) { setToast('还没有可用的生图接口，无法生成群成员图片。', 'warning'); return null; }
    const workflow = provider.kind === 'comfyui'
      ? (st.workflows.find((item) => item.id === st.settings.activeWorkflowId) || null)
      : null;
    if (provider.kind === 'comfyui' && !workflow && !provider.workflow) {
      setToast('先在工作流中心选择 ComfyUI 工作流，再生成群成员图片。', 'warning');
      return null;
    }
    const promptProblem = workflowPromptProblem(workflow);
    if (promptProblem) { setToast(promptProblem, 'warning'); return null; }
    const sizeText = request.width && request.height
      ? `${request.width}x${request.height}`
      : (st.settings.defaultImageSize || '1024x1024');
    const [width, height] = normalizeImageSizeForProvider(provider, sizeText).split('x').map(Number);
    const workflowNeg = String(workflow?.defaults?.negativePrompt || '').trim();
    const negativePrompt = request.negativePrompt !== undefined
      ? request.negativePrompt
      : (workflowNeg ? '' : null);
    const task = buildImageTaskRecord({
      title: request.title || `${memberName || '成员'} 的图片`,
      prompt: String(request.prompt || '').trim(),
      negativePrompt,
      width, height,
      upscaleEnabled: st.settings.imageUpscaleEnabled !== false,
      characters: Array.isArray(request.characters) ? request.characters : [],
      promptMode: request.promptMode || 'tags',
      provider, workflow, model: provider.model || '',
      loras: request.loras !== undefined ? request.loras : (workflow ? defaultWorkflowLoras(workflow) : []),
      steps: request.steps, cfg: request.cfg, sampler: request.sampler, scheduler: request.scheduler,
      seed: request.seed, seedMode: request.seedMode || 'random', denoise: request.denoise,
      force: Boolean(request.force),
      progress: '排队中',
    });
    const placeholderId = entryId || request.id || `gimg-${task.id}`;
    task.groupImage = {
      groupId, messageId, requestIndex: index, memberId, memberName, placeholderId,
      request: { ...request },
    };
    const entry = {
      id: placeholderId, taskId: task.id, imageId: '', file: '',
      title: task.title, prompt: task.prompt,
      characters: Array.isArray(request.characters) ? request.characters : [],
      width: task.width, height: task.height,
      status: 'queued', error: '', createdAt: stamp(),
    };
    rememberGroupMessageImage(groupId, messageId, entry);
    setState((old) => {
      const freshTasks = old.imageTasks.some((item) => item?.id === task.id) ? [] : [task];
      const base = freshTasks.length ? { ...old, imageTasks: trimImageTasks([...old.imageTasks, ...freshTasks]) } : old;
      return applyRememberedGroupImages(base, groupId);
    });
    return task;
  }

  function applyGroupBurstWhispers(updatedGroup, event) {
    const groupId = updatedGroup?.id || event?.groupId || '';
    if (!groupId) return;
    const sourceId = String(event.memberId || '');
    const sourceName = String(event.memberName || '');
    const publicMessageId = String(event.messageId || '');
    setState((old) => {
      const groupNow = (old.groupChats || []).find((item) => item?.id === groupId) || updatedGroup;
      const members = Array.isArray(groupNow?.members)
        ? groupNow.members
        : (Array.isArray(updatedGroup?.members) ? updatedGroup.members : []);
      const sourceMember = members.find((item) => item?.id === sourceId)
        || (sourceId ? { id: sourceId, name: sourceName || sourceId } : null);
      if (!sourceMember) return old;
      let threads = Array.isArray(old.groupPrivateChats) ? old.groupPrivateChats : [];
      let changed = false;
      event.whispers.forEach((whisper, whisperIndex) => {
        if (!whisper) return;
        const content = String(whisper.content || '').trim();
        if (!content) return;
        const targetId = String(whisper.toMemberId || '');
        const targetName = String(whisper.toName || '');
        let targetMember = targetId ? members.find((item) => item?.id === targetId) : null;
        if (!targetMember && targetName) targetMember = members.find((item) => item?.name === targetName) || null;
        if (!targetMember && targetId) targetMember = { id: targetId, name: targetName || targetId };
        if (!targetMember?.id) return;
        const ensured = ensureWhisperThread(threads, groupNow, sourceMember, targetMember);
        let thread = ensured?.thread || null;
        if (!thread?.id) return;
        const duplicate = (thread.messages || []).some((message) => (
          message?.meta?.whisper === true
          && message?.meta?.publicMessageId === publicMessageId
          && message?.senderId === sourceMember.id
          && message?.meta?.whisperIndex === whisperIndex
        ));
        if (duplicate) return;
        const nextMessage = {
          id: id(), senderType: 'bot', senderId: sourceMember.id, senderName: sourceMember.name || sourceName || '成员',
          content, status: 'done', error: '', createdAt: stamp(),
          meta: { whisper: true, publicMessageId, whisperIndex, toMemberId: targetMember.id, toName: targetMember.name || targetName },
        };
        thread = appendPrivateMessage(thread, nextMessage);
        if (typeof thread.unread === 'number') thread = { ...thread, unread: thread.unread + 1 };
        threads = upsertPrivateThread(Array.isArray(ensured?.threads) ? ensured.threads : threads, thread);
        changed = true;
      });
      return changed ? { ...old, groupPrivateChats: threads } : old;
    });
  }

  function handleGroupBurstMediaEvent(updatedGroup, event) {
    const groupId = updatedGroup?.id || event?.groupId || '';
    if (!groupId || !event) return;
    if (event.type === 'member-done' && Array.isArray(event.imageRequests) && event.imageRequests.length) {
      const messageId = String(event.messageId || '');
      if (messageId) {
        event.imageRequests.forEach((request, index) => {
          if (!request || !String(request.prompt || '').trim()) return;
          const key = `${groupId}:${messageId}:${index}`;
          if (groupImageEnqueuedRef.current.has(key)) return;
          groupImageEnqueuedRef.current.add(key);
          const task = createGroupImageTaskForRequest({
            groupId, messageId, index,
            memberId: event.memberId || '', memberName: event.memberName || '', request,
          });
          if (!task) groupImageEnqueuedRef.current.delete(key);
        });
      }
    }
    if ((event.type === 'member-done' || event.type === 'member-whisper') && Array.isArray(event.whispers) && event.whispers.length) {
      applyGroupBurstWhispers(updatedGroup, event);
    }
    // runner 后续 onUpdate 携带的 group.messages 可能不含 App 添加的图片占位，这里重新合并回来。
    reapplyGroupMessageImages(groupId);
  }

  /** 包装 runGroupBurst：透传事件并处理成员发图请求、密语与占位图重放。 */
  async function runGroupBurstWithMedia(options = {}) {
    const originalOnUpdate = typeof options?.onUpdate === 'function' ? options.onUpdate : () => {};
    const wrapped = {
      ...options,
      onUpdate: (updatedGroup, event) => {
        try { originalOnUpdate(updatedGroup, event); } catch (error) { console.error('runBurst onUpdate 异常', error); }
        try { handleGroupBurstMediaEvent(updatedGroup, event); } catch (error) { console.error('处理群聊媒体事件失败', error); }
      },
    };
    const result = await runGroupBurst(wrapped);
    const resultGroupId = result?.group?.id || options?.group?.id || '';
    if (resultGroupId) {
      // GroupChat 在 runBurst 返回后还会用 result.group 覆盖一次消息，延后一拍重放占位/完成图片。
      setTimeout(() => { reapplyGroupMessageImages(resultGroupId); }, 0);
    }
    return result;
  }

  function retryGroupImage(groupId, messageId, imageId) {
    if (!groupId || !messageId) return;
    const st = stateRef.current;
    const group = (st.groupChats || []).find((item) => item?.id === groupId);
    const message = (group?.messages || []).find((item) => item?.id === messageId);
    if (!group || !message) return;
    const remembered = groupMessageImagesRef.current.get(`${groupId}:${messageId}`) || [];
    const fromMessage = (Array.isArray(message.images) ? message.images : []).find((item) => item && (item.imageId === imageId || item.id === imageId || item.taskId === imageId));
    const entry = fromMessage || remembered.find((item) => item && (item.imageId === imageId || item.id === imageId || item.taskId === imageId));
    if (!entry) return;
    const task = (st.imageTasks || []).find((item) => item?.id === entry.taskId)
      || (st.imageTasks || []).find((item) => (
        item?.groupImage?.groupId === groupId
        && item?.groupImage?.messageId === messageId
        && item?.groupImage?.placeholderId === entry.id
      ));
    if (task) {
      if (task.status === 'queued' || task.status === 'running') return;
      updateTask(task.id, {
        status: 'queued', error: '', progress: '排队中（重试）', finishedAt: undefined,
        startedAt: undefined, startedAtMs: undefined, durationMs: undefined, imageId: undefined,
      });
      rememberGroupMessageImage(groupId, messageId, { ...entry, taskId: task.id, status: 'queued', error: '', imageId: '', file: '' });
      reapplyGroupMessageImages(groupId);
      return;
    }
    if (!entry.prompt) return;
    rememberGroupMessageImage(groupId, messageId, { ...entry, status: 'queued', error: '', imageId: '', file: '' });
    createGroupImageTaskForRequest({
      groupId, messageId, index: entry.index || 0, memberId: '', memberName: '',
      request: {
        title: entry.title || '', prompt: entry.prompt,
        characters: Array.isArray(entry.characters) ? entry.characters : [],
        width: entry.width, height: entry.height,
      },
      entryId: entry.id,
    });
    reapplyGroupMessageImages(groupId);
  }

  /* ---------- 群聊小手机：群成员头像生成 ---------- */
  function avatarMemberUpdater(task, updater) {
    const ref = task?.groupAvatar;
    if (!ref?.groupId || !ref?.memberId) return;
    setState((old) => {
      let changed = false;
      const nextGroups = (old.groupChats || []).map((group) => {
        if (group?.id !== ref.groupId) return group;
        const members = Array.isArray(group.members) ? group.members : [];
        let membersChanged = false;
        const nextMembers = members.map((member) => {
          if (!member || member.id !== ref.memberId) return member;
          const patch = typeof updater === 'function' ? updater(member) : updater;
          if (!patch) return member;
          membersChanged = true;
          return { ...member, ...patch };
        });
        if (!membersChanged) return group;
        changed = true;
        return { ...group, members: nextMembers };
      });
      return changed ? { ...old, groupChats: nextGroups } : old;
    });
  }

  function settleGroupAvatarWaiters(groupId, memberId, result) {
    const key = `${groupId}:${memberId}`;
    const list = groupAvatarWaitersRef.current.get(key);
    if (!list?.length) return;
    groupAvatarWaitersRef.current.delete(key);
    for (const resolve of list) { try { resolve(result); } catch { /* ignore */ } }
  }

  function waitForGroupAvatar(groupId, memberId) {
    const key = `${groupId}:${memberId}`;
    return new Promise((resolve) => {
      const list = groupAvatarWaitersRef.current.get(key) || [];
      list.push(resolve);
      groupAvatarWaitersRef.current.set(key, list);
    });
  }

  async function applyGroupAvatarSuccess(task, image) {
    const ref = task?.groupAvatar;
    if (!ref?.groupId || !ref?.memberId) return;
    let display = typeof image?.dataUrl === 'string' && image.dataUrl.startsWith('data:image/') ? image.dataUrl : '';
    if (!display && image) {
      try { display = await imageToDataUrl(image); } catch { display = imageSrc(image) || ''; }
    }
    if (!display && image) display = imageSrc(image) || '';
    const meta = {
      prompt: task.prompt || image?.prompt || '',
      providerId: task.providerId || image?.providerId || '',
      providerName: task.providerName || image?.providerName || '',
      model: task.model || image?.model || '',
      workflowId: image?.workflowId || task.workflowId || '',
      workflowName: image?.workflowName || task.workflowName || '',
      imageId: image?.id || '',
      createdAt: image?.createdAt || stamp(),
      size: `${image?.width || task.width || 0}x${image?.height || task.height || 0}`,
      ...(task.avatarPromptMeta?.promptModel ? { promptModel: task.avatarPromptMeta.promptModel } : {}),
    };
    avatarMemberUpdater(task, () => ({
      avatar: display,
      // 新头像先以 dataUrl 展示；下次保存由主进程写入 avatars/group-*.png 并回填 avatarFile。
      avatarFile: '',
      avatarImageId: image?.id || '',
      avatarStatus: 'ready',
      avatarError: '',
      avatarMeta: meta,
      avatarPrompt: task.prompt || image?.prompt || '',
    }));
    settleGroupAvatarWaiters(ref.groupId, ref.memberId, { ok: true, imageId: image?.id || '', image });
  }

  function applyGroupAvatarFailure(task, error, options = {}) {
    const ref = task?.groupAvatar;
    if (!ref?.groupId || !ref?.memberId) return;
    avatarMemberUpdater(task, (member) => ({
      avatarStatus: options.cancelled
        ? (task.avatarPreviousStatus || (member.avatar ? 'ready' : 'none'))
        : 'error',
      avatarError: String(error || ''),
    }));
    settleGroupAvatarWaiters(ref.groupId, ref.memberId, { ok: false, error: String(error || '生成失败。'), cancelled: Boolean(options.cancelled) });
  }

  function resolveAvatarChatProvider(member, st) {
    const chatProviders = (st?.providers || []).filter((item) => item && item.type === 'chat');
    if (!chatProviders.length) return null;
    const memberProvider = member?.providerId ? chatProviders.find((item) => item.id === member.providerId) || null : null;
    const provider = memberProvider
      || chatProviders.find((item) => item.id === st?.settings?.activeProviderId)
      || chatProviders[0];
    if (!provider) return null;
    return { provider, model: String(member?.model || provider.model || '').trim() };
  }

  async function generateGroupAvatarForMember(groupId, memberId) {
    if (!groupId || !memberId) return { ok: false, error: '成员不存在。' };
    const key = `${groupId}:${memberId}`;
    if (groupAvatarGeneratingRef.current.has(key)) return { ok: false, skipped: true };
    const st = stateRef.current;
    const group = (st.groupChats || []).find((item) => item?.id === groupId);
    const member = (group?.members || []).find((item) => item?.id === memberId);
    if (!group || !member) { setToast('找不到群成员，无法生成头像。', 'warning'); return { ok: false, error: '成员不存在。', toasted: true }; }
    if (member.avatarStatus === 'generating') return { ok: false, skipped: true };
    const providerNow = resolveImageProvider(st);
    if (!providerNow) { setToast('还没有可用的生图接口，请先在设置里添加生图接口。', 'warning'); return { ok: false, error: 'no-image-provider', toasted: true }; }
    const workflowNow = providerNow.kind === 'comfyui' ? (st.workflows.find((item) => item.id === st.settings.activeWorkflowId) || null) : null;
    if (providerNow.kind === 'comfyui' && !workflowNow && !providerNow.workflow) {
      setToast('请先在「工作流中心」选择一个 ComfyUI 工作流，再生成头像。', 'warning');
      return { ok: false, error: 'no-workflow', toasted: true };
    }
    const promptProblemNow = workflowPromptProblem(workflowNow);
    if (promptProblemNow) { setToast(promptProblemNow, 'warning'); return { ok: false, error: promptProblemNow, toasted: true }; }
    const previousStatus = member.avatarStatus && member.avatarStatus !== 'generating'
      ? member.avatarStatus
      : (member.avatar ? 'ready' : 'none');
    groupAvatarGeneratingRef.current.add(key);
    avatarMemberUpdater({ groupAvatar: { groupId, memberId } }, { avatarStatus: 'generating', avatarError: '' });
    try {
      let avatarPrompt = '';
      let promptProviderId = '';
      let promptModel = '';
      const chatChoice = resolveAvatarChatProvider(member, st);
      if (chatChoice) {
        try {
          const messages = buildAvatarPromptMessages({ group, member, state: st, styleHint: '' });
          const res = await window.mingle.completeChat(chatChoice.provider, messages, {
            model: chatChoice.model, temperature: 0.7, maxTokens: 400,
          });
          avatarPrompt = normalizeAvatarPromptResult(res?.content || '');
          promptProviderId = chatChoice.provider.id || '';
          promptModel = chatChoice.model || chatChoice.provider.model || '';
        } catch { avatarPrompt = ''; }
      }
      if (!avatarPrompt) {
        try { avatarPrompt = String(fallbackAvatarPrompt({ group, member, state: stateRef.current }) || '').trim(); } catch { avatarPrompt = ''; }
      }
      if (!avatarPrompt) avatarPrompt = `${member.name || 'character'}, portrait, soft lighting, anime style`;
      const fresh = stateRef.current;
      const freshGroup = (fresh.groupChats || []).find((item) => item?.id === groupId);
      const freshMember = (freshGroup?.members || []).find((item) => item?.id === memberId);
      if (!freshGroup || !freshMember) return { ok: false, error: '成员不存在。' };
      const activeTask = (fresh.imageTasks || []).find((item) => (
        item?.groupAvatar?.groupId === groupId
        && item?.groupAvatar?.memberId === memberId
        && (item.status === 'queued' || item.status === 'running')
      ));
      if (activeTask) return { ok: false, skipped: true };
      const provider = resolveImageProvider(fresh);
      if (!provider) {
        avatarMemberUpdater({ groupAvatar: { groupId, memberId } }, { avatarStatus: previousStatus });
        setToast('还没有可用的生图接口。', 'warning');
        return { ok: false, error: 'no-image-provider', toasted: true };
      }
      const workflow = provider.kind === 'comfyui' ? (fresh.workflows.find((item) => item.id === fresh.settings.activeWorkflowId) || null) : null;
      if (provider.kind === 'comfyui' && !workflow && !provider.workflow) {
        avatarMemberUpdater({ groupAvatar: { groupId, memberId } }, { avatarStatus: previousStatus });
        setToast('请先选择 ComfyUI 工作流。', 'warning');
        return { ok: false, error: 'no-workflow', toasted: true };
      }
      const promptProblem = workflowPromptProblem(workflow);
      if (promptProblem) {
        avatarMemberUpdater({ groupAvatar: { groupId, memberId } }, { avatarStatus: previousStatus });
        setToast(promptProblem, 'warning');
        return { ok: false, error: promptProblem, toasted: true };
      }
      const [width, height] = normalizeImageSizeForProvider(provider, '1024x1024').split('x').map(Number);
      const workflowNeg = String(workflow?.defaults?.negativePrompt || '').trim();
      const task = buildImageTaskRecord({
        title: `${freshMember.name || freshMember.id || '成员'} 头像`,
        prompt: avatarPrompt,
        negativePrompt: workflowNeg ? '' : null,
        width, height,
        upscaleEnabled: false,
        provider, workflow, model: provider.model || '',
        loras: workflow ? defaultWorkflowLoras(workflow) : [],
        seed: seedForMode('random', null, fresh.settings.lastImageSeed),
        seedMode: 'random',
        force: false,
        progress: '正在生成头像…',
      });
      task.groupAvatar = { groupId, memberId };
      task.avatarPreviousStatus = previousStatus;
      task.avatarPromptMeta = { promptModel, promptProviderId, requestedAt: stamp() };
      const waitPromise = waitForGroupAvatar(groupId, memberId);
      setState((old) => ({ ...old, imageTasks: trimImageTasks([...old.imageTasks, task]) }));
      const result = await waitPromise;
      return result || { ok: false, error: '生成结果丢失。' };
    } catch (error) {
      const message = String(error?.message || error || '生成头像失败');
      avatarMemberUpdater({ groupAvatar: { groupId, memberId } }, { avatarStatus: previousStatus, avatarError: message });
      settleGroupAvatarWaiters(groupId, memberId, { ok: false, error: message });
      return { ok: false, error: message };
    } finally {
      groupAvatarGeneratingRef.current.delete(key);
    }
  }

  async function generateGroupAvatar(groupId, memberId) {
    const targetGroupId = groupId && typeof groupId === 'object' ? groupId.groupId : groupId;
    const targetMemberId = groupId && typeof groupId === 'object' ? groupId.memberId : memberId;
    if (!targetGroupId || !targetMemberId) { setToast('找不到群成员，无法生成头像。', 'warning'); return { ok: false, error: '成员不存在。' }; }
    const result = await generateGroupAvatarForMember(targetGroupId, targetMemberId);
    if (result?.ok) setToast('成员头像已生成。', 'success');
    else if (result?.cancelled) setToast('已取消头像生成。', 'info');
    else if (result?.error && !result.toasted && !result.skipped) setToast(`生成头像失败：${result.error}`, 'error');
    return result;
  }

  async function generateGroupAvatars(groupId, memberIds) {
    if (!groupId) { setToast('请先保存群聊，再批量生成成员头像。', 'info'); return; }
    const st = stateRef.current;
    const group = (st.groupChats || []).find((item) => item?.id === groupId);
    if (!group) return;
    const members = Array.isArray(group.members) ? group.members : [];
    let ids = Array.isArray(memberIds) ? memberIds.map(String).filter(Boolean) : [];
    if (!ids.length) ids = members.filter((member) => member && member.enabled !== false && !member.avatar && member.avatarStatus !== 'ready').map((member) => member.id);
    ids = ids.filter((memberId) => members.some((member) => member?.id === memberId && member.avatarStatus !== 'generating'));
    if (!ids.length) { setToast('没有需要生成头像的成员。', 'info'); return; }
    setToast(`开始为 ${ids.length} 个成员生成头像…`, 'info');
    const results = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < ids.length) {
        const memberId = ids[cursor];
        cursor += 1;
        try { results.push(await generateGroupAvatarForMember(groupId, memberId)); }
        catch (error) { results.push({ ok: false, error: String(error?.message || error || '生成失败') }); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, ids.length) }, () => worker()));
    const okCount = results.filter((item) => item?.ok).length;
    const cancelled = results.filter((item) => item?.cancelled).length;
    const failed = results.filter((item) => item && item.ok === false && !item.skipped && !item.cancelled);
    if (!okCount && !failed.length && cancelled) setToast('已取消头像生成。', 'info');
    else if (!okCount && !failed.length) setToast('头像正在生成中，请稍候。', 'info');
    else if (!okCount && failed.length) setToast(`头像生成失败：${failed[0].error || '未知错误'}`, 'error');
    else if (failed.length) setToast(`头像生成完成：成功 ${okCount} 个，失败 ${failed.length} 个。`, 'warning');
    else setToast(`已生成 ${okCount} 个成员头像。`, 'success');
  }

  /** 打开群聊图片大图：优先从 state.images 解析 imageId/file，找不到时用传入字段构造临时图片对象。 */
  function openGroupImage(image) {
    if (!image) return;
    const st = stateRef.current;
    let resolved = null;
    if (typeof image === 'string') {
      resolved = (st.images || []).find((item) => item?.id === image || item?.file === image) || null;
    } else if (typeof image === 'object') {
      const idValue = image.imageId || image.id || '';
      resolved = (idValue && (st.images || []).find((item) => item?.id === idValue))
        || (image.file && (st.images || []).find((item) => item?.file === image.file))
        || null;
      if (!resolved && (image.dataUrl || image.file)) resolved = image;
    }
    if (resolved) setImageDetail(resolved);
  }

  /* ---------- 初始化与持久化 ---------- */
  useEffect(() => {
    window.mingle.loadState().then((saved) => {
      const next = { ...defaults, ...saved, settings: { ...defaults.settings, ...(saved.settings || {}) } };
      next.providers = (Array.isArray(saved.providers) ? saved.providers : [])
        .filter((provider) => provider && typeof provider === 'object' && provider.type !== 'speech')
        .map((provider) => ({ ...provider, baseUrl: normalizeProviderBaseUrl(provider.baseUrl, provider.kind) || provider.baseUrl || '' }));
      delete next.settings.activeSpeechProviderId;
      delete next.settings.autoSendTranscript;
      next.settings.quickPrompts = Array.isArray(next.settings.quickPrompts)
        ? next.settings.quickPrompts.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 20)
        : DEFAULT_QUICK_PROMPTS.slice();
      next.settings.disclaimerAccepted = next.settings.disclaimerAccepted === true;
      next.settings.imagePromptConfirm = next.settings.imagePromptConfirm === true;
      next.settings.imagePromptMode = normalizeImagePromptMode(next.settings.imagePromptMode);
      next.settings.userDescription = String(next.settings.userDescription ?? '').trim();
      next.settings.userAppearanceTags = String(next.settings.userAppearanceTags ?? '').trim();
      // 首次启动向导：没有可用接口且尚未完成时展示；点「稍后设置」也会写入 true
      next.settings.firstRunDone = next.settings.firstRunDone === true;
      next.settings.imageRule = normalizeImageRule(next.settings.imageRule);
      // T35：生图指令来源；旧 state 没有该字段时按默认 worldbook，非法值回退 worldbook。
      next.settings.imageRuleSource = normalizeImageRuleSource(next.settings.imageRuleSource);
      next.settings.imageUpscaleEnabled = next.settings.imageUpscaleEnabled !== false;
      next.settings.worldbookScanDepth = Math.min(50, Math.max(1, Math.round(Number(next.settings.worldbookScanDepth) || 6)));
      next.settings.worldbookRecursive = next.settings.worldbookRecursive === true;
      next.settings.worldbookTokenBudget = Math.max(0, Math.round(Number(next.settings.worldbookTokenBudget) || 0));
      next.settings.renderHtmlBlocks = next.settings.renderHtmlBlocks !== false;
      next.settings.contextTokenBudget = Math.min(2000000, Math.max(0, Math.round(Number(next.settings.contextTokenBudget) || 0)));
      next.settings.memoryTokenBudget = Math.min(2000000, Math.max(0, Math.round(Number(next.settings.memoryTokenBudget) || 0)));
      next.imagePresets = mergeImagePresets(saved.imagePresets);
      // G05：群聊独立存储于 state.groupChats；旧数据缺失/非法字段由 G01 归一化。
      next.groupChats = normalizeGroupChats(saved.groupChats).map((group) => {
        if (!Array.isArray(group.messages) || !group.messages.some((message) => message.status === 'streaming')) return group;
        // 上次退出时仍在流式的消息视为被中断：保留已生成内容并标记为已停止，避免重启后一直显示“输入中”。
        return { ...group, messages: group.messages.map((message) => (message.status === 'streaming' ? { ...message, status: 'stopped', error: '' } : message)) };
      });
      // 私聊用量字段（private*）不在 groupChatCore 的 usage 白名单里，加载时从原始 state 补回，避免重启后私聊用量细分丢失。
      const rawGroupUsages = new Map((Array.isArray(saved.groupChats) ? saved.groupChats : [])
        .filter((item) => item && typeof item === 'object' && item.id)
        .map((item) => [String(item.id), item.usage]));
      next.groupChats = next.groupChats.map((group) => {
        const rawUsage = rawGroupUsages.get(group.id);
        if (!rawUsage || typeof rawUsage !== 'object') return group;
        const baseUsage = group.usage && typeof group.usage === 'object' ? group.usage : {};
        const mergedUsage = { ...baseUsage };
        let usageChanged = false;
        for (const key of ['privateTurns', 'privatePromptTokens', 'privateCompletionTokens', 'privateEstimatedCost']) {
          const value = Number(rawUsage[key]);
          if (Number.isFinite(value) && value > 0 && mergedUsage[key] !== value) { mergedUsage[key] = value; usageChanged = true; }
        }
        if (rawUsage.byMember && typeof rawUsage.byMember === 'object') {
          const byMember = { ...(baseUsage.byMember || {}) };
          for (const [memberId, row] of Object.entries(rawUsage.byMember)) {
            if (!row || typeof row !== 'object' || !byMember[memberId]) continue;
            for (const key of ['privateTurns', 'privatePromptTokens', 'privateCompletionTokens', 'privateCost']) {
              const value = Number(row[key]);
              if (Number.isFinite(value) && value > 0 && byMember[memberId][key] !== value) {
                byMember[memberId] = { ...byMember[memberId], [key]: value };
                usageChanged = true;
              }
            }
          }
          if (usageChanged) mergedUsage.byMember = byMember;
        }
        return usageChanged ? { ...group, usage: mergedUsage } : group;
      });
      // 群聊小手机：私聊/密语线程随 state 持久化；上次退出时仍在流式的私聊消息同样标记为已停止。
      next.groupPrivateChats = normalizePrivateThreads(saved.groupPrivateChats || []).map((thread) => {
        if (!Array.isArray(thread.messages) || !thread.messages.some((message) => message?.status === 'streaming')) return thread;
        return { ...thread, messages: thread.messages.map((message) => (message?.status === 'streaming' ? { ...message, status: 'stopped', error: '' } : message)) };
      });
      // T41：成员便签（我的备注）存入 state.groupMemberNotes，随保存/备份/旧数据迁移；旧 localStorage 一次性迁入。
      next.groupMemberNotes = normalizeGroupMemberNotes(saved.groupMemberNotes);
      try {
        const legacyNotes = collectLegacyMemberNotes(window.localStorage);
        if (legacyNotes.keys.length) {
          next.groupMemberNotes = mergeGroupMemberNotes(next.groupMemberNotes, legacyNotes.notes);
          pendingLegacyNoteKeysRef.current = legacyNotes.keys;
        }
      } catch { /* localStorage 不可用时跳过旧便签迁移 */ }
      // 默认 9:16 画布切换为 768×1360；旧版默认 1024×1792 自动迁移一次
      if (!String(next.settings.defaultImageSize || '').trim() || String(next.settings.defaultImageSize) === '1024x1792') {
        next.settings.defaultImageSize = '768x1360';
      }
      if (String(next.settings.imageStudioSize || '') === '1024x1792') next.settings.imageStudioSize = '768x1360';
      next.settings.imageStudioSize = /^\d+x\d+$/.test(String(next.settings.imageStudioSize || '')) ? String(next.settings.imageStudioSize) : String(next.settings.defaultImageSize || '768x1360');
      next.settings.imageStudioKeepSize = next.settings.imageStudioKeepSize === true;
      next.settings.lastImageSeed = Math.max(0, Math.min(4294967295, Math.round(Number(next.settings.lastImageSeed) || 0)));
      next.settings.workflowLastUsed = next.settings.workflowLastUsed && typeof next.settings.workflowLastUsed === 'object' && !Array.isArray(next.settings.workflowLastUsed) ? next.settings.workflowLastUsed : {};
      next.settings.recentImagePresets = Array.isArray(next.settings.recentImagePresets) ? next.settings.recentImagePresets.map(String).filter(Boolean).slice(0, 20) : [];
      next.settings.recentPrompts = Array.isArray(next.settings.recentPrompts) ? next.settings.recentPrompts.map(String).filter(Boolean).slice(0, 10) : [];
      next.settings.promptSnippets = Array.isArray(next.settings.promptSnippets) ? next.settings.promptSnippets : [];
      next.personas = mergePersonas(saved.personas).map(simplifyPersona);
      next.presets = mergePresets(saved.presets);
      next.settings.defaultPresetId = resolveSessionPreset(next.presets, next.settings.defaultPresetId)?.id || DEFAULT_PRESET_ID;
      next.memories = Array.isArray(saved.memories) ? saved.memories.filter((item) => item && typeof item === 'object').map(normalizeMemory) : [];
      next.regexRules = Array.isArray(saved.regexRules) ? simplifyRegexRules(saved.regexRules.filter((item) => item && typeof item === 'object').map(normalizeRegexRule)) : [];
      next.worldBooks = Array.isArray(saved.worldBooks) ? saved.worldBooks.filter((item) => item && typeof item === 'object').map(normalizeWorldBook).map(simplifyWorldBook) : [];
      {
        const scoped = migrateCardScopes({ personas: next.personas, worldBooks: next.worldBooks, regexRules: next.regexRules });
        next.personas = scoped.personas;
        next.worldBooks = scoped.worldBooks;
        next.regexRules = scoped.regexRules;
      }
      // 一次性迁移：角色卡自带世界书重新自动挂上启用（之后用户手动取消会保留）；共享世界书不动。
      if (next.settings.cardWorldbookScopeMigrated !== true) {
        next.worldBooks = next.worldBooks.map((book) => (book && book.personaId ? { ...book, enabled: true } : book));
        next.settings.cardWorldbookScopeMigrated = true;
      }
      next.appearanceArchives = normalizeAppearanceArchives(saved.appearanceArchives);
      next.workflows = Array.isArray(saved.workflows) ? saved.workflows.map(normalizeWorkflow) : [];
      // 图片缓存：图片文件已持久化，按提示词索引；重启后先对齐聊天图片块，避免重复生图
      const savedImages = Array.isArray(saved.images) ? saved.images.filter((img) => img && img.id) : [];
      next.images = savedImages;
      const imageIds = new Set(savedImages.map((img) => img.id));
      const cachedByPrompt = new Map();
      for (const img of savedImages) {
        const promptKey = String(img.prompt || '').trim();
        if (!promptKey) continue;
        const list = cachedByPrompt.get(promptKey) || [];
        list.push(img);
        cachedByPrompt.set(promptKey, list);
      }
      const taskMap = new Map((Array.isArray(saved.imageTasks) ? saved.imageTasks : []).filter((task) => task && task.id).map((task) => [task.id, { ...task }]));
      next.sessions = Array.isArray(saved.sessions) ? saved.sessions.map(normalizeSession) : [];
      // 预设必选：旧会话未选或引用了不存在的预设时，自动回落到默认预设「沉浸式角色扮演」
      next.sessions = next.sessions.map((session) => ({
        ...session,
        presetId: resolveSessionPreset(next.presets, session.presetId)?.id || next.settings.defaultPresetId,
      }));
      const resumedTaskIds = new Set();
      for (const session of next.sessions) {
        for (const message of session.messages) {
          for (const version of message.versions || []) {
            for (const block of version.images || []) {
              if (!block || typeof block !== 'object') continue;
              if (block.status === 'awaiting') { block.status = 'error'; block.error = '确认提示词时应用已关闭，可点击重试。'; continue; }
              if (block.imageId && imageIds.has(block.imageId)) { block.status = 'done'; block.error = undefined; continue; }
              if (block.status === 'done' && block.imageId && !imageIds.has(block.imageId)) {
                block.status = 'error';
                block.imageId = undefined;
                block.error = '图片文件丢失，可点击重试。';
                continue;
              }
              if (block.status === 'cancelled') { block.error = undefined; continue; }
              if (block.status === 'error') { block.imageId = undefined; continue; }
              // 只对仍在排队/运行的块尝试缓存恢复；必须匹配 cacheScope/接口/工作流/尺寸/种子，禁止仅凭提示词串用旧图
              if (!block.status || block.status === 'queued' || block.status === 'running') {
                const candidates = block.prompt ? (cachedByPrompt.get(String(block.prompt).trim()) || []) : [];
                const cached = candidates.find((img) => {
                  if (block.cacheScope && img.cacheScope !== block.cacheScope) return false;
                  if (block.providerId && img.providerId && block.providerId !== img.providerId) return false;
                  if (block.workflowId && img.workflowId && block.workflowId !== img.workflowId) return false;
                  if (Number(block.width) && Number(img.width) && Number(block.width) !== Number(img.width)) return false;
                  if (Number(block.height) && Number(img.height) && Number(block.height) !== Number(img.height)) return false;
                  if (block.seed !== undefined && block.seed !== null && block.seed !== '' && img.seed !== undefined && img.seed !== null && Number(block.seed) !== Number(img.seed)) return false;
                  if (img.usedReference && !block.usedReference) return false;
                  return true;
                });
                if (cached) {
                  block.imageId = cached.id;
                  block.status = 'done';
                  block.error = undefined;
                  const task = taskMap.get(block.taskId);
                  if (task) { task.status = 'done'; task.imageId = cached.id; task.progress = '已完成（使用缓存）'; task.finishedAt = task.finishedAt || stamp(); }
                  continue;
                }
              }
              const task = taskMap.get(block.taskId);
              // 以已保存任务状态为准，避免已取消/失败任务在重启时被聊天块旧状态重新排队
              if (task && block.status !== 'done' && block.status !== 'error' && block.status !== 'cancelled') {
                if (task.status === 'cancelled') { block.status = 'cancelled'; block.error = undefined; continue; }
                if (task.status === 'error') { block.status = 'error'; block.error = task.error || '生成失败，可点击重试。'; continue; }
                if (task.status === 'done') { block.status = 'error'; block.imageId = undefined; block.error = '图片文件丢失，可点击重试。'; continue; }
              }
              const wasInterrupted = (task && (task.status === 'running' || task.status === 'queued')) || block.status === 'queued' || block.status === 'running';
              if (wasInterrupted) {
                if (task) {
                  task.status = 'queued';
                  task.progress = '排队中（已恢复）';
                  task.error = '';
                  resumedTaskIds.add(task.id);
                  block.status = 'queued';
                  block.imageId = undefined;
                  block.error = undefined;
                } else {
                  block.status = 'error';
                  block.error = '上次退出时任务丢失，可点击重试。';
                }
              } else if (block.status === 'done' && !block.imageId) {
                block.status = 'error';
                block.error = '图片缓存丢失，可点击重试。';
              }
            }
          }
        }
      }
      next.imageTasks = [...taskMap.values()].map((task) => {
        if (task.status !== 'running' && task.status !== 'queued') return task;
        if (resumedTaskIds.has(task.id)) return { ...task, status: 'queued', progress: task.progress || '排队中（已恢复）', error: '' };
        return { ...task, status: 'error', error: '上次退出时任务未完成，可点击重试。', progress: '' };
      });
      // 群成员头像：上次退出时任务未恢复的 generating 状态复位，避免头像一直转圈。
      const activeGroupAvatarKeys = new Set(
        next.imageTasks
          .filter((task) => task && (task.status === 'queued' || task.status === 'running') && task.groupAvatar?.groupId && task.groupAvatar?.memberId)
          .map((task) => `${task.groupAvatar.groupId}:${task.groupAvatar.memberId}`),
      );
      next.groupChats = next.groupChats.map((group) => {
        const members = Array.isArray(group.members) ? group.members : [];
        if (!members.some((member) => member?.avatarStatus === 'generating' && !activeGroupAvatarKeys.has(`${group.id}:${member.id}`))) return group;
        return {
          ...group,
          members: members.map((member) => (
            member?.avatarStatus === 'generating' && !activeGroupAvatarKeys.has(`${group.id}:${member.id}`)
              ? { ...member, avatarStatus: member.avatar ? 'ready' : 'none' }
              : member
          )),
        };
      });
      // 不再自动创建空白会话：有角色卡时恢复上一次会话，没有角色卡时等待角色选择/导入
      const lastSavedSession = next.sessions.find((item) => item.id === next.lastSessionId) || null;
      const newestSession = [...next.sessions].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] || null;
      const hasPersonas = (next.personas || []).length > 0;
      const startupSession = hasPersonas ? (lastSavedSession || newestSession) : null;
      next.lastSessionId = startupSession?.id || '';
      const needsFirstRun = needsFirstRunSetup(next.settings, next.providers);
      setState(next);
      setFirstRunOpen(needsFirstRun);
      setFirstRunChatActive(false);
      firstRunChatActiveRef.current = false;
      firstRunSessionIdRef.current = '';
      setFirstRunSuccess(false);
      setSessionId(startupSession?.id || '');
      setPersonaId(startupSession ? (startupSession.personaId || next.personas[0]?.id || '') : '');
      setDimensions(next.settings.defaultImageSize || '768x1360');
      const zoom = Math.min(1.5, Math.max(0.85, Number(next.settings.zoom) || 1.15));
      try { window.mingle.setZoom?.(zoom)?.catch?.(() => {}); } catch { /* ignore */ }
      try {
        sessionStorage.removeItem('mingle:skip-unload-save');
        let openSection = sessionStorage.getItem('mingle:open-settings');
        if (openSection) sessionStorage.removeItem('mingle:open-settings');
        // 没有任何角色卡时停在聊天起始页：展示「新建 / 导入角色卡」与聊天接口引导，
        // 不再一启动就弹出系统文件选择框，避免新用户还没了解界面就被迫选文件。
        if (openSection) {
          setSettingsTarget({ section: openSection, panel: '', key: Date.now(), open: true });
        }
        const reloadToast = sessionStorage.getItem('mingle:reload-toast');
        if (reloadToast) { sessionStorage.removeItem('mingle:reload-toast'); setToast(reloadToast); }
      } catch { /* ignore */ }
      setReady(true);
    }).catch((error) => { setToast(`读取本地数据失败：${error.message}`, 'error'); setReady(true); });
  }, []);

  // T37：如果首启期间打开了设置页（如启动跳转或外部入口），视为跳过向导，避免关闭设置后首启卡片/遮罩残留再次弹出。
  useEffect(() => {
    if (!firstRunOpen || !settingsTarget.open) return;
    setFirstRunOpen(false);
    setFirstRunChatActive(false);
    firstRunChatActiveRef.current = false;
    setState((old) => (old.settings?.firstRunDone === true ? old : { ...old, settings: { ...old.settings, firstRunDone: true } }));
  }, [firstRunOpen, settingsTarget.open]);

  // 插件桥接：让插件访问当前状态/输入框/消息操作
  useEffect(() => {
    pluginHost.attach({
      getState: () => stateRef.current,
      getCurrentSession: () => {
        const st = stateRef.current;
        return (st.sessions || []).find((item) => item.id === sessionIdRef.current) || null;
      },
      getCurrentPersona: () => {
        const st = stateRef.current;
        const session = (st.sessions || []).find((item) => item.id === sessionIdRef.current) || (st.sessions || [])[0] || null;
        return (st.personas || []).find((item) => item.id === session?.personaId) || (st.personas || [])[0] || null;
      },
      updateState: (mutator) => {
        const prev = stateRef.current;
        const next = typeof mutator === 'function' ? mutator(prev) : { ...prev, ...mutator };
        stateRef.current = next;
        setState(next);
        return next;
      },
      toast: (message) => setToast(String(message ?? '')),
      getInput: () => textRef.current,
      setInput: (value) => { textRef.current = String(value ?? ''); setText(textRef.current); },
      appendInput: (value) => { textRef.current = `${textRef.current || ''}${String(value ?? '')}`; setText(textRef.current); },
      sendInput: () => submitMessage(),
    });
  }, []);

  // 加载已启用插件（entry.js / HTML 片段 / 动作 / 文件处理器）
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    window.mingle.pluginList().then((list) => {
      if (cancelled) return;
      setPlugins(Array.isArray(list) ? list : []);
      Promise.resolve(pluginHost.setPlugins(Array.isArray(list) ? list : [])).catch((error) => console.warn('加载插件失败', error));
    }).catch((error) => console.warn('读取插件列表失败', error));
    return () => { cancelled = true; };
  }, [ready]);

  useEffect(() => {
    busyRef.current = busy;
    try { window.mingle.setGenerating?.(Boolean(busy)); } catch { /* ignore */ }
  }, [busy]);

  useEffect(() => {
    if (!ready) return;
    if (!pluginErrorKey) { lastPluginErrorRef.current = ''; return; }
    if (pluginErrorKey !== lastPluginErrorRef.current) {
      lastPluginErrorRef.current = pluginErrorKey;
      setToast({ message: `有 ${pluginErrors.length} 个插件启动或运行异常，可在右侧「插件」查看详情。`, type: 'error', duration: 8000 });
    }
  }, [ready, pluginErrorKey]);

  // 记住上一次打开的会话，下次启动直接恢复
  useEffect(() => {
    if (!ready) return;
    setState((old) => {
      const valid = Boolean(sessionId && (old.sessions || []).some((item) => item.id === sessionId));
      const nextId = valid ? sessionId : '';
      if ((old.lastSessionId || '') === nextId) return old;
      return { ...old, lastSessionId: nextId };
    });
  }, [ready, sessionId]);

  // T34：进入会话 / 切换角色 / 世界书或用户外观变化时，按当前 persona 生成种子档案。
  // seedAppearanceArchive 只补缺失字段，不覆盖已有（含 AI 更新过的）字段；跨会话保留。
  useEffect(() => {
    if (!ready || !persona?.id) return;
    const st = stateRef.current;
    const existing = st.appearanceArchives?.[persona.id] || null;
    const seeded = seedAppearanceArchive({ worldBooks: scopedWorldBooksForPersona(st.worldBooks, persona, st.personas), settings: st.settings, existing });
    const hasCharacters = Object.keys(seeded.characters || {}).length > 0;
    if (!hasCharacters && !existing) return;
    const comparable = (value) => (value ? JSON.stringify({ ...value, updatedAt: '' }) : '');
    if (existing && comparable(seeded) === comparable(existing)) return;
    setState((old) => ({ ...old, appearanceArchives: { ...(old.appearanceArchives || {}), [persona.id]: seeded } }));
  }, [ready, persona?.id, state.worldBooks, state.settings.userName, state.settings.userAppearanceTags]);

  // 切换角色 / 会话时收起外观小条与输入区辅助面板。
  useEffect(() => { setAppearanceBarOpen(false); setComposerPanel(''); }, [persona?.id, sessionId]);
  // 世界书自动跟随当前聊天：当前角色卡的绑定书启用，其它角色卡的绑定书停用；共享世界书保持不变。
  useEffect(() => {
    if (!ready) return;
    const activePersonaId = current?.personaId || persona?.id || '';
    if (!activePersonaId) return;
    setState((old) => {
      const worldBooks = old.worldBooks || [];
      const nextBooks = activeWorldBooksForPersona(worldBooks, activePersonaId);
      if (nextBooks.every((book, index) => book === worldBooks[index])) return old;
      return { ...old, worldBooks: nextBooks };
    });
  }, [ready, current?.id, current?.personaId, persona?.id]);

  // 输入框高度自适应：默认 38px 单行，随内容增长最高 160px（避免 rows=2 常驻占高）。
  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(38, el.scrollHeight))}px`;
  }, [text, sessionId, composerPanel]);

  useEffect(() => { document.documentElement.dataset.theme = state.settings.theme || 'paper'; }, [state.settings.theme]);

  useEffect(() => {
    setMemoryDraft(current?.memory?.summary || '');
    setMemoryFactsDraft((current?.memory?.facts || []).map((fact) => fact.text || '').filter(Boolean).join('\n'));
    setMemoryError('');
  }, [current?.id, current?.memory?.summary, current?.memory?.facts]);

  useEffect(() => {
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    setSpeakingId('');
  }, [sessionId]);

  // 自动总结：短记忆窗口之外、尚未总结的消息达到「自动总结间隔」时，后台调用 AI 总结记忆
  useEffect(() => {
    if (!ready || !current || busy) return;
    const st = stateRef.current;
    if (st.settings.memoryEnabled === false || current.memory?.enabled === false) return;
    const interval = Number(st.settings.memoryInterval) || 0;
    if (interval <= 0) return;
    const stats = memoryStatsOf(current, st.settings);
    if (stats.eligible.length < interval) return;
    const key = `${current.id}:${stats.eligible[0].id}:${stats.eligible.length}`;
    if (memoryAutoTriedRef.current.has(key)) return;
    memoryAutoTriedRef.current.add(key);
    summarizeMemory(current.id, { manual: false });
  }, [ready, busy, current?.id, current?.messages, state.settings.memoryEnabled, state.settings.memoryInterval, state.settings.shortMemoryCount]);

  useEffect(() => {
    if (!sessionMenu) return undefined;
    const closeOnDown = (event) => { if (!event.target.closest?.('.session-menu')) setSessionMenu(null); };
    const onKey = (event) => { if (event.key === 'Escape') setSessionMenu(null); };
    const onResize = () => setSessionMenu(null);
    window.addEventListener('mousedown', closeOnDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('mousedown', closeOnDown); window.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); };
  }, [sessionMenu]);

  useEffect(() => {
    if (folderFilter && folderFilter !== '__none' && !folders.includes(folderFilter)) setFolderFilter('');
  }, [folders, folderFilter]);

  useEffect(() => {
    if (personaFilter && !(state.personas || []).some((item) => item.id === personaFilter)) setPersonaFilter('');
  }, [state.personas, personaFilter]);

  useEffect(() => {
    if (tagFilter && !tags.includes(tagFilter)) setTagFilter('');
  }, [tags, tagFilter]);

  useEffect(() => {
    if (!filterMenuOpen) return undefined;
    const closeOnDown = (event) => { if (!event.target.closest?.('.tavo-filter-pop, .tavo-list-title')) setFilterMenuOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape') setFilterMenuOpen(false); };
    const onResize = () => setFilterMenuOpen(false);
    window.addEventListener('mousedown', closeOnDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('mousedown', closeOnDown); window.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); };
  }, [filterMenuOpen]);

  /** 保存当前状态：已落盘的图片 / 头像只传文件名，保存后把新资源的文件名回填到内存。 */
  function persistSnapshot(snapshotOverride) {
    const snapshot = snapshotOverride || stateRef.current;
    const stripImages = snapshot.images.some((img) => img.file && img.dataUrl);
    const stripAvatars = snapshot.personas.some((p) => p.avatarFile && p.avatar);
    // 群聊小手机：群成员头像外置为 avatars/group-*.png；已落盘的成员头像只传文件名。
    const stripGroupAvatars = (snapshot.groupChats || []).some((group) => (group?.members || []).some((member) => member && member.avatarFile && member.avatar));
    const payload = stripImages || stripAvatars || stripGroupAvatars
      ? {
        ...snapshot,
        ...(stripImages ? { images: snapshot.images.map((img) => (img.file ? { ...img, dataUrl: undefined } : img)) } : {}),
        ...(stripAvatars ? { personas: snapshot.personas.map((p) => (p.avatarFile && p.avatar ? { ...p, avatar: undefined } : p)) } : {}),
        ...(stripGroupAvatars ? {
          groupChats: (snapshot.groupChats || []).map((group) => ({
            ...group,
            members: (group?.members || []).map((member) => (member && member.avatarFile && member.avatar ? { ...member, avatar: undefined } : member)),
          })),
        } : {}),
      }
      : snapshot;
    return window.mingle.saveState(payload).then((res) => {
      if (pendingLegacyNoteKeysRef.current.length) {
        try { clearLegacyMemberNotes(window.localStorage, pendingLegacyNoteKeysRef.current); } catch { /* ignore */ }
        pendingLegacyNoteKeysRef.current = [];
      }
      const files = res?.files;
      const avatarFiles = res?.avatarFiles;
      const groupAvatarFiles = res?.groupAvatarFiles;
      if (!files && !avatarFiles && !groupAvatarFiles) return;
      setState((old) => {
        let changed = false;
        const images = files ? old.images.map((img) => {
          if (img.file || !files[img.id]) return img;
          changed = true;
          const { dataUrl, ...rest } = img;
          return { ...rest, file: files[img.id] };
        }) : old.images;
        const personas = avatarFiles ? old.personas.map((p) => {
          if (p.avatarFile || !avatarFiles[p.id]) return p;
          changed = true;
          return { ...p, avatarFile: avatarFiles[p.id] };
        }) : old.personas;
        let groupChats = old.groupChats;
        if (groupAvatarFiles) {
          let groupsChanged = false;
          const mappedGroups = (old.groupChats || []).map((group) => {
            const members = Array.isArray(group?.members) ? group.members : [];
            let membersChanged = false;
            const nextMembers = members.map((member) => {
              if (!member || member.avatarFile) return member;
              const file = groupAvatarFiles[`${group.id}:${member.id}`];
              if (!file) return member;
              membersChanged = true;
              return { ...member, avatarFile: file };
            });
            if (!membersChanged) return group;
            groupsChanged = true;
            return { ...group, members: nextMembers };
          });
          if (groupsChanged) { groupChats = mappedGroups; changed = true; }
        }
        return changed ? { ...old, images, personas, ...(groupAvatarFiles ? { groupChats } : {}) } : old;
      });
    }).catch((error) => setToast(`保存失败：${error.message}`, 'error'));
  }

  useEffect(() => {
    if (!ready || busyRef.current) return undefined;
    // 群聊流式输出期间不频繁整份落盘；本轮结束后消息状态变为 done/stopped/error 会再次触发保存。
    if (hasStreamingGroupChat) return undefined;
    const timer = setTimeout(() => { persistSnapshot(); }, 250);
    return () => clearTimeout(timer);
  }, [state, ready]);

  // G05：群聊视图下维持当前群有效，并把当前群最后一条消息记为已读（游标只存本地，不写入群数据）。
  useEffect(() => {
    if (!groupView) return;
    const list = Array.isArray(state.groupChats) ? state.groupChats : [];
    const exists = activeGroupId && list.some((item) => item.id === activeGroupId);
    if (exists) {
      markGroupRead(activeGroupId);
      return;
    }
    if (list.length) setActiveGroupId(list[0].id);
    else if (activeGroupId) setActiveGroupId('');
  }, [groupView, activeGroupId, state.groupChats]);

  function restoreChatScroll(sessionIdValue) {
    const el = chatBodyRef.current;
    if (!el) return;
    const saved = chatScrollMemoryRef.current.get(sessionIdValue);
    if (saved && !saved.stick) {
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.min(saved.scrollTop || 0, maxTop);
      stickRef.current = false;
      setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
    } else {
      stickRef.current = true;
      setAtBottom(true);
      el.scrollTop = el.scrollHeight;
    }
  }

  useEffect(() => {
    restoreChatScroll(sessionId);
  }, [sessionId]);

  // 切换会话时恢复默认消息窗口；加载更早消息时保持当前阅读位置不跳动。
  useEffect(() => {
    setMessageLimit(DEFAULT_MESSAGE_WINDOW);
  }, [sessionId]);

  useLayoutEffect(() => {
    const pending = pendingPrependRef.current;
    if (!pending) return;
    pendingPrependRef.current = null;
    const el = chatBodyRef.current;
    if (!el) return;
    el.scrollTop = pending.top + (el.scrollHeight - pending.height);
  }, [messageLimit]);

  function persistDraftsToStorage() {
    try {
      const data = {};
      draftsRef.current.forEach((draft, idValue) => {
        if (draft && ((draft.text || '') || (draft.attachments || []).length)) data[idValue] = draft;
      });
      localStorage.setItem(SESSION_DRAFTS_KEY, JSON.stringify(data));
    } catch { /* 忽略存储配额/隐私模式失败，内存草稿仍可用 */ }
  }

  // 输入框草稿按会话隔离：切换会话时保存当前草稿并恢复目标会话的草稿
  useEffect(() => {
    if (!ready) return;
    const owner = draftOwnerRef.current;
    let changed = false;
    if (owner && owner !== sessionId && (stateRef.current.sessions || []).some((item) => item.id === owner)) {
      const draft = { text: textRef.current || '', attachments: attachmentsRef.current || [] };
      if (draft.text || draft.attachments.length) draftsRef.current.set(owner, draft);
      else draftsRef.current.delete(owner);
      changed = true;
    }
    draftOwnerRef.current = sessionId;
    const saved = sessionId ? draftsRef.current.get(sessionId) : null;
    const nextText = saved?.text || '';
    const nextAttachments = saved?.attachments || [];
    textRef.current = nextText;
    attachmentsRef.current = nextAttachments;
    setText(nextText);
    setAttachments(nextAttachments);
    if (changed) persistDraftsToStorage();
  }, [sessionId, ready]);

  // 输入草稿自动落盘（重启后仍可恢复），350ms 防抖
  useEffect(() => {
    if (!ready || !sessionId) return undefined;
    const timer = setTimeout(() => {
      const draft = { text: textRef.current || '', attachments: attachmentsRef.current || [] };
      if (draft.text || draft.attachments.length) draftsRef.current.set(sessionId, draft);
      else draftsRef.current.delete(sessionId);
      persistDraftsToStorage();
    }, 350);
    return () => clearTimeout(timer);
  }, [text, attachments, sessionId, ready]);

  // 从设置页返回聊天时，聊天 DOM 是重新挂载的，恢复离开前的滚动位置
  useEffect(() => {
    if (settingsTarget.open) return;
    restoreChatScroll(sessionIdRef.current);
  }, [settingsTarget.open]);

  useEffect(() => {
    const el = chatBodyRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [current?.messages, busy]);

  function handleChatScroll() {
    const el = chatBodyRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stickRef.current = nearBottom;
    const sid = sessionIdRef.current;
    if (sid) chatScrollMemoryRef.current.set(sid, { scrollTop: el.scrollTop, stick: nearBottom });
    setAtBottom((cur) => (cur === nearBottom ? cur : nearBottom));
  }
  function scrollChatToBottom() {
    const el = chatBodyRef.current;
    if (!el) return;
    stickRef.current = true;
    setAtBottom(true);
    el.scrollTop = el.scrollHeight;
    const sid = sessionIdRef.current;
    if (sid) chatScrollMemoryRef.current.set(sid, { scrollTop: el.scrollTop, stick: true });
  }
  function loadEarlierMessages() {
    const el = chatBodyRef.current;
    if (el) pendingPrependRef.current = { top: el.scrollTop, height: el.scrollHeight };
    setMessageLimit((cur) => cur + DEFAULT_MESSAGE_WINDOW);
  }
  useEffect(() => { if (state.settings.defaultImageSize) setDimensions(state.settings.defaultImageSize); }, [state.settings.defaultImageSize]);
  // 美术工作室：启动时从上次尺寸 / 当前工作流的上次参数恢复；外部切换工作流时自动应用其默认/上次参数
  useEffect(() => {
    if (!ready) return;
    const workflow = activeImageProvider?.kind === 'comfyui' ? activeWorkflow : null;
    const workflowIdValue = workflow?.id || '';
    if (!studioHydratedRef.current) {
      studioHydratedRef.current = true;
      lastAppliedWorkflowRef.current = workflowIdValue;
      const saved = parseStudioSizeValue(
        stateRef.current.settings.imageStudioSize || stateRef.current.settings.defaultImageSize || '768x1360',
      );
      if (workflow) applyWorkflowDefaults(workflow, { keepSize: false, initialSize: saved });
      else setStudioDimensions(saved.width, saved.height, { updateRatio: true, persist: false });
      return;
    }
    if (workflowIdValue === lastAppliedWorkflowRef.current) return;
    const prevWorkflowId = lastAppliedWorkflowRef.current;
    if (prevWorkflowId && prevWorkflowId !== workflowIdValue) {
      const prevWorkflow = stateRef.current.workflows.find((item) => item.id === prevWorkflowId) || null;
      const prevParams = currentStudioParams();
      setState((old) => ({
        ...old,
        settings: {
          ...old.settings,
          workflowLastUsed: {
            ...(old.settings.workflowLastUsed || {}),
            [prevWorkflowId]: {
              ...prevParams,
              steps: prevParams.steps ?? prevWorkflow?.defaults?.steps ?? null,
              cfg: prevParams.cfg ?? prevWorkflow?.defaults?.cfg ?? null,
              sampler: prevParams.sampler || prevWorkflow?.defaults?.sampler || '',
              scheduler: prevParams.scheduler || prevWorkflow?.defaults?.scheduler || '',
              negativePrompt: String(prevParams.negativePrompt || '').trim(),
              updatedAt: stamp(),
            },
          },
        },
      }));
    }
    lastAppliedWorkflowRef.current = workflowIdValue;
    if (workflow) applyWorkflowDefaults(workflow, { keepSize: stateRef.current.settings.imageStudioKeepSize === true });
  }, [ready, activeImageProvider?.id, activeImageProvider?.kind, activeWorkflow?.id]);
  // 记录当前工作流上次使用的尺寸/参数（防抖），切回该工作流时恢复
  useEffect(() => {
    if (!ready || !studioHydratedRef.current) return;
    if (activeImageProvider?.kind !== 'comfyui' || !activeWorkflow?.id) return;
    const workflow = activeWorkflow;
    const timer = setTimeout(() => {
      const params = currentStudioParams();
      setState((old) => ({
        ...old,
        settings: {
          ...old.settings,
          workflowLastUsed: {
            ...(old.settings.workflowLastUsed || {}),
            [workflow.id]: {
              ...params,
              steps: params.steps ?? workflow.defaults?.steps ?? null,
              cfg: params.cfg ?? workflow.defaults?.cfg ?? null,
              sampler: params.sampler || workflow.defaults?.sampler || '',
              scheduler: params.scheduler || workflow.defaults?.scheduler || '',
              negativePrompt: String(params.negativePrompt || '').trim(),
              updatedAt: stamp(),
            },
          },
        },
      }));
    }, 900);
    return () => clearTimeout(timer);
  }, [ready, activeImageProvider?.kind, activeWorkflow?.id, studioWidth, studioHeight, studioQuality, studioSteps, studioCfg, studioSampler, studioScheduler, studioSeedMode, studioSeed, studioDenoise, negative, studioLoras]);
  // 云端生图接口只支持标准画布比例：切到云端时若当前是工作流自定义尺寸，自动归一到最接近的标准比例
  useEffect(() => {
    if (!ready || !activeImageProvider) return;
    const customAllowed = ['comfyui', 'sd-webui', 'custom-image'].includes(activeImageProvider.kind || '');
    if (customAllowed) return;
    if (!isCloudStandardImageSize(`${studioWidth}x${studioHeight}`)) {
      const target = nearestStandardImageSize(studioWidth, studioHeight);
      setStudioPresetId('');
      setStudioDimensions(target.width, target.height, { updateRatio: true, persist: true });
    }
    // 聊天配图默认尺寸如果是工作流自定义/非标准尺寸，切到云端接口时也同步归一，避免 UI/状态残留非法尺寸
    setState((old) => {
      const currentDefault = String(old.settings.defaultImageSize || '');
      if (isCloudStandardImageSize(currentDefault)) return old;
      const parsedDefault = parseStudioSizeValue(currentDefault || '1024x1024');
      const targetDefault = nearestStandardImageSize(parsedDefault.width, parsedDefault.height);
      return { ...old, settings: { ...old.settings, defaultImageSize: `${targetDefault.width}x${targetDefault.height}` } };
    });
  }, [ready, activeImageProvider?.id, activeImageProvider?.kind, studioWidth, studioHeight, state.settings.defaultImageSize]);
  function setToast(value, options = {}) {
    const opts = typeof options === 'string' ? { type: options } : (options || {});
    if (!value) { setToastState(null); return; }
    if (typeof value === 'string') {
      // 类型由调用处显式传入，不再根据文案猜测（避免角色名/普通提示被误判）
      const type = opts.type || 'success';
      if (type === 'error') recordDiagnostic('toast.error', value);
      setToastState({ id: `${Date.now()}-${Math.random()}`, message: value, type, ...opts });
      return;
    }
    if (value && value.type === 'error' && value.message) recordDiagnostic('toast.error', value.message);
    setToastState({ id: `${Date.now()}-${Math.random()}`, ...value });
  }

  useEffect(() => {
    if (!toast) return undefined;
    const duration = toast.duration ?? (toast.type === 'error' ? 8000 : toast.type === 'warning' ? 6000 : toast.type === 'info' ? 5000 : 3600);
    const timer = setTimeout(() => setToastState(null), duration);
    return () => clearTimeout(timer);
  }, [toast]);

  // 流式生成期间定时落盘，避免中途关闭软件丢失这一轮内容
  useEffect(() => {
    if (!ready || !busy) return undefined;
    const interval = setInterval(() => { persistSnapshot(); }, 2000);
    return () => clearInterval(interval);
  }, [ready, busy]);

  // G05：群聊/私聊流式期间同样每 2 秒落盘一次（与单聊一致），避免中途关闭软件丢失本轮已生成内容。
  useEffect(() => {
    if (!ready || (!hasStreamingGroupChat && !hasStreamingPrivateChat)) return undefined;
    const interval = setInterval(() => { persistSnapshot(); }, 2000);
    return () => clearInterval(interval);
  }, [ready, hasStreamingGroupChat, hasStreamingPrivateChat]);

  useEffect(() => {
    const onUnload = () => {
      try {
        const owner = draftOwnerRef.current;
        if (owner) {
          const draft = { text: textRef.current || '', attachments: attachmentsRef.current || [] };
          if (draft.text || draft.attachments.length) draftsRef.current.set(owner, draft);
          else draftsRef.current.delete(owner);
          persistDraftsToStorage();
        }
        if (sessionStorage.getItem('mingle:skip-unload-save') === '1') {
          sessionStorage.removeItem('mingle:skip-unload-save');
          return;
        }
        persistSnapshot();
      } catch { /* ignore */ }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // Esc 关闭当前弹窗/浮层（快捷键已全部移除，仅保留这个通用关闭键）
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (greetingPicker) { setGreetingPicker(null); return; }
      if (switchPersonaOpen) { setSwitchPersonaOpen(false); return; }
      if (personaPickerOpen) { setPersonaPickerOpen(false); return; }
      if (pluginMenuOpen) { setPluginMenuOpen(false); return; }
      if (sessionMenu) { setSessionMenu(null); return; }
      if (exportOpen) { setExportOpen(false); setExportTargetId(''); return; }
      if (imageDetail) {
        // 全屏看图时 Esc 先退出全屏，窗口模式再按 Esc 才关闭查看器
        if (document.querySelector('.image-detail-dialog.is-fullscreen')) {
          event.preventDefault();
          event.stopImmediatePropagation();
          document.querySelector('.image-detail-fullscreen-toggle')?.click();
          return;
        }
        setImageDetail(null);
        return;
      }
      if (modelPickerOpen) { setModelPickerOpen(false); return; }
      if (sessionSettingsOpen) { setSessionSettingsOpen(false); return; }
      // 改写弹窗与反馈弹窗：生成/导出中不关闭，避免打断进行中的请求
      if (rewriteDialog) {
        if (!rewriteDialog.busy) { event.preventDefault(); setRewriteDialog(null); }
        return;
      }
      if (feedbackOpen) {
        if (!feedbackExporting) { event.preventDefault(); setFeedbackOpen(false); }
        return;
      }
      if (memoryOpen) { setMemoryOpen(false); return; }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [greetingPicker, switchPersonaOpen, personaPickerOpen, pluginMenuOpen, sessionMenu, exportOpen, imageDetail, modelPickerOpen, sessionSettingsOpen, rewriteDialog, feedbackOpen, feedbackExporting, memoryOpen]);

  // 聊天/消息插件钩子
  const currentChatMetaKey = current ? JSON.stringify([current.title, current.personaId, current.providerId, current.model, current.presetId, current.memory?.summary || '', current.background || null]) : '';
  useEffect(() => {
    if (!ready) return;
    const previous = prevChatMetaRef.current;
    const currentId = current?.id || '';
    if (previous.id !== currentId) {
      if (previous.id) pluginHost.emit('chat:closed', { chatId: tavoChatId(previous.id), chat: previous.summary || null });
      if (current) pluginHost.emit('chat:opened', { chatId: tavoChatId(current.id), chat: tavoChatSummary(current) });
    } else if (current && previous.metaKey !== currentChatMetaKey) {
      pluginHost.emit('chat:updated', { chatId: tavoChatId(current.id), chat: tavoChatSummary(current) });
      pluginHost.emit('chat:changed', { type: 'chat:updated', chatId: tavoChatId(current.id), chat: tavoChatSummary(current) });
    }
    prevChatMetaRef.current = { id: currentId, metaKey: currentChatMetaKey, summary: current ? tavoChatSummary(current) : null };
  }, [ready, current?.id, currentChatMetaKey]);

  useEffect(() => {
    if (!ready || !current) return;
    const map = prevMessageMapRef.current;
    const previousMap = map.get(current.id);
    const nextMap = new Map();
    for (let index = 0; index < (current.messages || []).length; index += 1) {
      const message = current.messages[index];
      if (message.streaming) {
        // 流式中的占位消息不算新增/删除；保留旧快照，结束后再按内容变化发 updated/added
        if (previousMap?.has(message.id)) nextMap.set(message.id, previousMap.get(message.id));
        continue;
      }
      if (!['user', 'assistant', 'error'].includes(message.role)) continue;
      const summary = tavoMessageSummary(message, current, index);
      const fingerprint = JSON.stringify([message.role, message.content || '', message.hidden || false, message.reasoning || '', message.versionIndex ?? 0, (message.versions || []).map((v) => v.content || '').join('\u0001')]);
      nextMap.set(message.id, { fingerprint, summary });
    }
    map.set(current.id, nextMap);
    if (!previousMap) return; // 首次打开会话只初始化，不补发历史消息事件
    const chatId = tavoChatId(current.id);
    const emitMessageEvent = (change, summary) => {
      const type = `message:${change}`;
      pluginHost.emit(type, { type, chatId, change, message: summary });
      pluginHost.emit('message:changed', { type: 'message:changed', chatId, change, message: summary });
    };
    const changed = [];
    for (const [messageId, entry] of nextMap) {
      const before = previousMap.get(messageId);
      if (!before) changed.push(['added', entry.summary]);
      else if (before.fingerprint !== entry.fingerprint) changed.push(['updated', entry.summary]);
    }
    for (const [messageId, before] of previousMap) {
      if (!nextMap.has(messageId)) changed.push(['deleted', before.summary]);
    }
    for (const [change, summary] of changed) emitMessageEvent(change, summary);
  }, [ready, current?.id, current?.messages]);

  /* ---------- 流式聊天事件 ---------- */
  useEffect(() => {
    const applyDelta = (sid, mid, delta, reasoningDelta = '', fixedVersionIndex = null) => {
      setState((old) => ({
        ...old,
        sessions: old.sessions.map((s) => {
          if (s.id !== sid) return s;
          return {
            ...s,
            messages: s.messages.map((m) => {
              if (m.id !== mid) return m;
              const versions = (m.versions && m.versions.length ? m.versions : [{ content: m.content || '', createdAt: m.createdAt || stamp(), model: '' }]).slice();
              const rawIndex = fixedVersionIndex === null || fixedVersionIndex === undefined
                ? (m.versionIndex ?? versions.length - 1)
                : fixedVersionIndex;
              const index = Math.min(Math.max(0, rawIndex), versions.length - 1);
              versions[index] = {
                ...versions[index],
                content: (versions[index].content || '') + (delta || ''),
                ...(reasoningDelta ? { reasoning: (versions[index].reasoning || '') + reasoningDelta } : {}),
              };
              return { ...m, content: versions[index].content, reasoning: versions[index].reasoning || '', versions, versionIndex: index };
            }),
          };
        }),
      }));
    };
    const handler = async (payload) => {
      const active = activeRef.current;
      if (!active || payload.requestId !== active.requestId) return;
      const { sessionId: sid, messageId: mid, versionIndex: activeVersionIndex } = active;
      if (payload.type === 'delta') {
        if (active.roleGuard?.suppressUi) return;
        // 合并流式增量：约每 50ms 刷新一次界面，避免每个 token 都重渲染整段 Markdown
        if (payload.delta) deltaBufferRef.current += payload.delta;
        if (payload.reasoningDelta) reasoningBufferRef.current += payload.reasoningDelta;
        if (!deltaTimerRef.current && (payload.delta || payload.reasoningDelta)) {
          deltaTimerRef.current = setTimeout(() => {
            deltaTimerRef.current = null;
            const buffered = deltaBufferRef.current;
            const bufferedReasoning = reasoningBufferRef.current;
            deltaBufferRef.current = '';
            reasoningBufferRef.current = '';
            const nowActive = activeRef.current;
            if ((buffered || bufferedReasoning) && nowActive) applyDelta(nowActive.sessionId, nowActive.messageId, buffered, bufferedReasoning, nowActive.versionIndex);
          }, 50);
        }
        return;
      }
      if (deltaTimerRef.current) { clearTimeout(deltaTimerRef.current); deltaTimerRef.current = null; }
      const bufferedDelta = deltaBufferRef.current;
      const bufferedReasoning = reasoningBufferRef.current;
      deltaBufferRef.current = '';
      reasoningBufferRef.current = '';
      const suppressUi = Boolean(active.roleGuard?.suppressUi);
      if (!suppressUi && (bufferedDelta || bufferedReasoning)) applyDelta(sid, mid, bufferedDelta, bufferedReasoning, activeVersionIndex);
      const clearActive = () => {
        activeRef.current = null;
        busyRef.current = false;
        setBusy(false);
        setStreamingMessageId('');
      };
      const resetGuardMessage = (activeNow, versionIndexValue) => {
        const base = activeNow.appendMode ? String(activeNow.baseContent || '') : '';
        setState((old) => ({
          ...old,
          sessions: old.sessions.map((s) => {
            if (s.id !== sid) return s;
            return { ...s, messages: s.messages.map((m) => {
              if (m.id !== mid) return m;
              const rawIndex = Number.isFinite(versionIndexValue) ? versionIndexValue : (m.versionIndex ?? 0);
              const index = Math.min(Math.max(0, rawIndex), Math.max(0, (m.versions?.length || 1) - 1));
              const versions = (m.versions || []).map((v, i) => (i === index ? { ...v, content: base, reasoning: '' } : v));
              return { ...m, content: base, reasoning: '', versions, versionIndex: index, streaming: true };
            }) };
          }),
        }));
      };
      const blockGuardMessage = (activeNow, versionIndexValue) => {
        const base = activeNow.appendMode ? String(activeNow.baseContent || '') : '';
        setState((old) => ({
          ...old,
          sessions: old.sessions.map((s) => {
            if (s.id !== sid) return s;
            return { ...s, messages: s.messages.map((m) => {
              if (m.id !== mid) return m;
              const rawIndex = Number.isFinite(versionIndexValue) ? versionIndexValue : (m.versionIndex ?? 0);
              if (activeNow.appendMode) {
                const index = Math.min(Math.max(0, rawIndex), Math.max(0, (m.versions?.length || 1) - 1));
                const versions = (m.versions || []).map((v, i) => (i === index ? { ...v, content: base, reasoning: '' } : v));
                return { ...m, content: base, reasoning: '', versions, streaming: undefined, stopped: true, roleGuardBlocked: true };
              }
              const versions = m.versions || [];
              if (versions.length > 1) {
                const kept = versions.slice(0, -1);
                const index = kept.length - 1;
                return { ...m, streaming: undefined, versions: kept, versionIndex: index, content: kept[index]?.content || '', model: kept[index]?.model || m.model, roleGuardBlocked: true };
              }
              return { ...m, streaming: undefined, role: 'error', content: '角色身份保护已拦截这条回复，请重新生成。', reasoning: '', versions: undefined, versionIndex: undefined, model: undefined, roleGuardBlocked: true };
            }) };
          }),
        }));
      };
      const generationId = payload.requestId || active.requestId;
      const currentChatId = sid ? tavoChatId(sid) : 0;
      if (payload.type === 'done') {
        const guardContext = {
          metaQuery: Boolean(active.roleGuard?.meta),
          model: active.roleGuard?.options?.model || active.options?.model || '',
          providerName: active.provider?.name || '',
          providerKind: active.provider?.kind || '',
        };
        const candidateOf = (text) => {
          if (!active.appendMode) return text;
          const base = String(active.baseContent || '');
          return hasCompleteZw(text) && hasCompleteZw(base)
            ? `${stripOldPartialAfterLastZw(base)}\n\n${text}`
            : `${base}${text}`;
        };
        const rawCandidate = candidateOf(payload.content || '');
        const rawReasoning = typeof payload.reasoning === 'string' ? payload.reasoning : '';
        const rawContentLeak = detectRoleIdentityLeak(rawCandidate, guardContext);
        const rawReasoningLeak = detectReasoningIdentityLeak(rawReasoning, guardContext);
        const rawLeak = rawContentLeak || rawReasoningLeak;
        let appendedContent = '';
        if (!rawLeak) {
          const successEvent = { type: 'generation:success', generationId, chatId: currentChatId, source: 'reply', text: payload.content || '' };
          await pluginHost.runHook('generation:success', successEvent);
          appendedContent = typeof successEvent.text === 'string' && successEvent.text.trim() ? successEvent.text : (payload.content || '');
        } else {
          appendedContent = payload.content || '';
        }
        const finalCandidate = candidateOf(appendedContent);
        const contentLeak = rawContentLeak || detectRoleIdentityLeak(finalCandidate, guardContext);
        const reasoningLeak = rawReasoningLeak;
        const finalLeak = contentLeak || reasoningLeak;
        const roleGuard = active.roleGuard || { meta: false, attempt: 0, maxAttempts: 1, suppressUi: false };
        if (finalLeak && (contentLeak || reasoningLeak)) {
          if ((roleGuard.attempt || 0) < (roleGuard.maxAttempts ?? 1)) {
            const retryId = id();
            const retryMessages = [...(active.messages || []), { role: 'system', content: buildRoleGuardRetryMessage() }];
            resetGuardMessage(active, activeVersionIndex);
            // 重试请求才是产生最终回复的请求：同步刷新内存预览与持久化快照。
            const snapshotKey = `${mid}:${activeVersionIndex}`;
            const previousPreview = requestPreviewsRef.current.get(snapshotKey);
            if (previousPreview) {
              const retryPreview = {
                ...previousPreview,
                messages: retryMessages.map((item) => ({ role: item.role || 'user', content: String(item.content ?? '') })),
                retryAttempt: (roleGuard.attempt || 0) + 1,
                note: '这是防出戏自动重试后实际发送的请求快照。',
              };
              requestPreviewsRef.current.set(snapshotKey, retryPreview);
              const retrySnapshot = compactRequestSnapshot(retryPreview);
              setState((old) => ({
                ...old,
                sessions: old.sessions.map((s) => (s.id !== sid ? s : {
                  ...s,
                  messages: s.messages.map((m) => (m.id !== mid ? m : {
                    ...m,
                    requestSnapshot: retrySnapshot,
                    versions: (m.versions || []).map((v, indexValue) => (indexValue === activeVersionIndex ? { ...v, requestSnapshot: retrySnapshot } : v)),
                  })),
                })),
              }));
            }
            activeRef.current = {
              ...active,
              requestId: retryId,
              roleGuard: { ...roleGuard, attempt: (roleGuard.attempt || 0) + 1, suppressUi: true },
            };
            window.mingle.startChat(retryId, active.provider, retryMessages, active.options).catch((error) => {
              if (activeRef.current?.requestId !== retryId) return;
              clearActive();
              const message = String(error?.message || error || '请求失败');
              setState((old) => ({
                ...old,
                sessions: old.sessions.map((s) => (s.id !== sid ? s : {
                  ...s,
                  messages: s.messages.map((m) => (m.id !== mid ? m : {
                    ...m,
                    streaming: undefined,
                    error: message,
                    versions: (m.versions || []).map((v, indexValue) => (indexValue === activeVersionIndex ? { ...v, content: v.content || '' } : v)),
                  })),
                })),
              }));
              setToast(`请求失败：${message}`, 'error');
              pluginHost.emit('generation:error', { type: 'generation:error', generationId: retryId, chatId: currentChatId, source: active.source || 'reply', error: { code: 'ipc_failed', message } });
            });
            return;
          }
          if (contentLeak) {
            clearActive();
            blockGuardMessage(active, activeVersionIndex);
            setToast('回复触发了角色身份保护，已拦截，请重新生成。', 'error');
            pluginHost.emit('generation:error', { type: 'generation:error', generationId, chatId: currentChatId, source: active.source || 'reply', error: { code: 'role_guard_blocked', message: '角色身份保护已拦截' } });
            return;
          }
          // 只有思考过程泄漏而正文安全：不丢弃正文，落库前清除思考过程即可。
        }
        clearActive();
        if (active.appendMode && !appendedContent.trim()) {
          setState((old) => ({
            ...old,
            sessions: old.sessions.map((s) => (s.id !== sid ? s : {
              ...s,
              messages: s.messages.map((m) => (m.id !== mid ? m : { ...m, streaming: undefined, stopped: true })),
            })),
          }));
          setToast('续写没有返回新内容，可以再点一次继续写。', 'info');
          return;
        }
        let finalContent = appendedContent;
        if (active.appendMode) {
          const base = String(active.baseContent || '');
          if (hasCompleteZw(appendedContent) && hasCompleteZw(base)) {
            // 续写时模型重新输出了一整套 <tuiyan>/<ztl>/<zw>：只保留旧正文，丢掉旧手机块残余，再接新正文/新面板
            finalContent = `${stripOldPartialAfterLastZw(base)}\n\n${appendedContent}`;
          } else {
            finalContent = `${base}${appendedContent}`;
          }
        }
        finalContent = repairImageBlockPlacement(finalContent);
        const stNow = stateRef.current;
        const sessionNow = stNow.sessions.find((s) => s.id === sid);
        const messageNow = sessionNow?.messages.find((m) => m.id === mid);
        const doneVersionIndex = Math.min(
          Math.max(0, Number.isFinite(activeVersionIndex) ? activeVersionIndex : (messageNow?.versionIndex ?? 0)),
          Math.max(0, ((messageNow?.versions?.length || 1) - 1)),
        );
        // 若服务端 done 没带回已流式输出的正文（截断/兼容异常），保留界面已经收到的内容，
        // 绝不能把已经展示给用户的消息整条清空或替换成空回复。
        const streamedContent = String(messageNow?.content ?? messageNow?.versions?.[doneVersionIndex]?.content ?? '');
        if (!String(finalContent || '').trim() && streamedContent.trim()) {
          finalContent = streamedContent;
          finalContent = repairImageBlockPlacement(finalContent);
        }
        const finishReason = String(payload.finishReason || '').toLowerCase();
        const filtered = finishReason === 'content_filter';
        const truncated = !filtered && ['length', 'max_tokens', 'max_output_tokens', 'max_tokens_reached'].includes(finishReason);
        const oldImages = messageNow?.versions?.[doneVersionIndex]?.images || [];
        // T34/T36：解析回复开头的 <appearance> 数据块；显示内容去掉该块（旧外观前缀不再拼接）。
        const rawFinalContent = finalContent;
        const hasAppearanceBlock = /<appearance\b/i.test(rawFinalContent);
        const parsedAppearance = parseAppearanceBlock(rawFinalContent);
        finalContent = repairImageBlockPlacement(stripAppearanceBlock(rawFinalContent));
        const personaForArchive = resolvePersona(stNow, sessionNow);
        const archiveKey = personaForArchive?.id || sessionNow?.personaId || '';
        const archiveBase = archiveKey ? (stNow.appearanceArchives?.[archiveKey] || null) : null;
        const knownNames = [
          ...collectCharacterAppearances(scopedWorldBooksForPersona(stNow.worldBooks, personaForArchive, stNow.personas), stNow.settings),
          { name: stNow.settings.userName || '你', isUser: true, aliases: ['你', '用户', '主角'] },
        ];
        // T36：只有本轮真的输出了 <appearance> 才更新档案/衣服；过滤/截断/漏块时保留上一轮 present，
        // 并且本轮不做旧 nude 清理，避免旧档案把新正文写出的衣服又扒掉。
        const archiveAfter = hasAppearanceBlock
          ? mergeAppearanceUpdate(archiveBase, parsedAppearance, knownNames, { sessionId: sessionNow?.id || sid })
          : archiveBase;
        const cleanupArchive = hasAppearanceBlock ? archiveWithSessionPresent(archiveAfter || archiveBase, sessionNow?.id || sid) : null;
        // 当前回复正文（去掉 img 块）用于本地阶段检测；与 AI 自报的 stage 合并出最终阶段。
        const replyStoryText = stripImageBlocks(finalContent).slice(-3000);
        const parsedBlocks = (finalContent ? parseImageBlocks(finalContent) : []).map((item) => {
          // 无衣物后置清理：只有本图涉及角色全部为 nude 时才删除衣物标签（保守规则）；无外观块时跳过。
          const nudity = enforceNudityInPrompt(item.prompt, item.characters, cleanupArchive);
          const resolved = resolveStoryState({ aiStage: item.stage, text: replyStoryText });
          const appearanceNames = hasAppearanceBlock
            ? resolveAppearanceNames(archiveAfter || archiveBase, item.characters, { fallbackPresent: true })
            : [];
          return {
            ...item,
            prompt: nudity.prompt,
            promptMode: 'tags',
            ...(appearanceNames.length ? { appearanceNames } : {}),
            storyStage: storyStageMetaOf(resolved),
          };
        });
        const blocks = [];
        const tasks = [];
        const imageProvider = resolveImageProvider(stNow);
        const imageWorkflow = imageProvider?.kind === 'comfyui'
          ? (stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null)
          : null;
        const imageWorkflowPromptProblem = imageWorkflow ? workflowPromptProblem(imageWorkflow) : '';
        const canImage = Boolean(imageProvider) && (imageProvider.kind !== 'comfyui' || Boolean(imageWorkflow) || Boolean(imageProvider.workflow)) && !imageWorkflowPromptProblem;
        if (parsedBlocks.length && imageWorkflowPromptProblem) setToast(imageWorkflowPromptProblem, 'warning');
        const fixedExpected = parseFixedImageCount(stNow.settings.chatImageCount);
        const expectedImages = fixedExpected && canImage ? fixedExpected : 0;
        // D02（仅开发/测试）：MINGLE_DEV_TOOLS 启动且 state 里 settings.imageDryRun=true 时，
        // 只解析 img 块/提示词，不创建生图任务、不弹提示词确认，正式环境永远不会命中。
        const imageDryRun = Boolean(window.mingle?.devTools) && stNow.settings.imageDryRun === true;
        if (parsedBlocks.length && canImage) {
          {
            const [width, height] = normalizeImageSizeForProvider(imageProvider, stNow.settings.defaultImageSize || '1024x1024').split('x').map(Number);
            for (const [blockIndex, item] of parsedBlocks.entries()) {
              const rawParams = chatImageParamsOf(item, width, height);
              const locked = applyRealismLock(item.prompt, rawParams.negativePrompt, isRealisticWorkflow(imageWorkflow));
              item.prompt = locked.prompt;
              const itemParams = { ...rawParams, negativePrompt: locked.negativePrompt };
              // 只复用同位置且提示词相同的旧块，避免同一回复里重复提示词的两个剧情位置串用同一张图
              const previous = oldImages[blockIndex] && oldImages[blockIndex].prompt === item.prompt
                && (oldImages[blockIndex].imageId || oldImages[blockIndex].taskId)
                ? oldImages[blockIndex] : null;
              if (previous) {
                blocks.push({
                  ...previous, messageId: mid, versionIndex: doneVersionIndex, blockIndex,
                  // 流式提前生图时阶段可能只基于半截正文；done 后用完整回复重新判定的阶段覆盖，保持元数据一致。
                  ...(item.storyStage ? { storyStage: item.storyStage } : {}),
                  ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
                });
                continue;
              }
              const blockId = id();
              const taskId = id();
              const cacheScope = `${sid}:${mid}:${blockId}`;
              blocks.push({
                id: blockId, messageId: mid, versionIndex: doneVersionIndex, blockIndex, cacheScope,
                title: item.title, think: item.think, prompt: item.prompt, taskId: imageDryRun ? '' : taskId, status: imageDryRun ? 'dry-run' : 'queued',
                characters: Array.isArray(item.characters) ? item.characters : [], promptMode: item.promptMode || 'tags',
                ...(item.storyStage ? { storyStage: item.storyStage } : {}),
                ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
                upscaleEnabled: stNow.settings.imageUpscaleEnabled !== false,
                width: itemParams.width, height: itemParams.height,
                providerId: imageProvider.id, providerName: imageProvider.name,
                workflowId: imageWorkflow?.id || '', workflowName: imageWorkflow?.name || '', workflowStamp: imageWorkflow?.updatedAt || '',
                model: imageProvider.model || '', loras: imageWorkflow ? activeWorkflowLoras(imageWorkflow) : [],
                negativePrompt: itemParams.negativePrompt,
                ...(itemParams.seed !== undefined ? { seed: itemParams.seed } : {}),
              });
              if (!imageDryRun) tasks.push({
                id: taskId, prompt: item.prompt, negativePrompt: itemParams.negativePrompt,
                characters: Array.isArray(item.characters) ? item.characters : [], promptMode: item.promptMode || 'tags',
                ...(item.storyStage ? { storyStage: item.storyStage } : {}),
                ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
                upscaleEnabled: stNow.settings.imageUpscaleEnabled !== false,
                width: itemParams.width, height: itemParams.height, seed: itemParams.seed, cacheScope,
                ...(itemParams.seedMode ? { seedMode: itemParams.seedMode } : {}),
                providerId: imageProvider.id, providerName: imageProvider.name, workflowId: imageWorkflow?.id || '', workflowName: imageWorkflow?.name || '',
                workflowStamp: imageWorkflow?.updatedAt || '', model: imageProvider.model || '', loras: imageWorkflow ? activeWorkflowLoras(imageWorkflow) : [], status: 'queued', progress: '排队中', error: '', createdAt: stamp(),
                chat: { sessionId: sid, messageId: mid, versionIndex: doneVersionIndex, blockId },
              });
            }
          }
        }
        const needImageReview = stNow.settings.imagePromptConfirm !== false && tasks.length > 0;
        if (needImageReview) {
          const pendingIds = new Set(tasks.map((task) => task.chat?.blockId));
          for (const block of blocks) if (pendingIds.has(block.id)) block.status = 'awaiting';
        }
        // 复用块/已完成图片的阶段可能来自流式半截正文；用 done 后完整回复的阶段同步到任务与图片元数据。
        const storyStageByTaskId = new Map();
        const storyStageByImageId = new Map();
        for (const block of blocks) {
          if (!block?.storyStage) continue;
          if (block.taskId) storyStageByTaskId.set(block.taskId, block.storyStage);
          if (block.imageId) storyStageByImageId.set(block.imageId, block.storyStage);
        }
        setState((old) => ({
          ...old,
          sessions: old.sessions.map((s) => {
            if (s.id !== sid) return s;
            const messages = s.messages.map((m) => {
              if (m.id !== mid) return m;
              const content = finalContent;
              const index = Math.min(Math.max(0, Number.isFinite(activeVersionIndex) ? activeVersionIndex : (m.versionIndex ?? 0)), Math.max(0, (m.versions?.length || 1) - 1));
              const rawOldReasoning = m.versions?.[index]?.reasoning || m.reasoning || '';
              const oldReasoning = rawOldReasoning && !detectRoleIdentityLeak(rawOldReasoning, guardContext) ? rawOldReasoning : '';
              const rawIncomingReasoning = typeof payload.reasoning === 'string' && payload.reasoning.trim() ? payload.reasoning : '';
              // 思考过程可能被用户展开查看：任何现实身份自指都不落库。正文安全时只清 reasoning，不丢掉角色回复。
              const incomingReasoning = rawIncomingReasoning && !detectRoleIdentityLeak(rawIncomingReasoning, guardContext) ? rawIncomingReasoning : '';
              const finalReasoning = active.appendMode ? [oldReasoning, incomingReasoning].filter(Boolean).join('\n') : (incomingReasoning || oldReasoning);
              const currentImages = m.versions?.[index]?.images || [];
              if (!content.trim()) {
                // 已流式输出（尤其只有思考过程/已开始的配图）时，空回复/截断绝不能把消息清空。
                if (finalReasoning || currentImages.length) {
                  const versions = (m.versions || []).map((v, i) => (i === index ? { ...v, content, ...(finalReasoning ? { reasoning: finalReasoning } : {}) } : v));
                  return {
                    ...m, content: '', ...(finalReasoning ? { reasoning: finalReasoning } : {}),
                    truncated: truncated || undefined, filtered: filtered || undefined, stopped: undefined,
                    versions, versionIndex: index, streaming: undefined,
                    error: filtered || truncated ? undefined : '服务商没有返回正文内容。',
                  };
                }
                const versions = m.versions || [];
                if (versions.length > 1) {
                  const kept = versions.slice(0, -1);
                  const keptIndex = Math.max(0, kept.length - 1);
                  return { ...m, streaming: undefined, versions: kept, versionIndex: keptIndex, content: kept[keptIndex]?.content || '', model: kept[keptIndex]?.model || m.model, error: '服务商返回了空回复。' };
                }
                return { ...m, role: 'error', content: '服务商返回了空回复。', versions: undefined, versionIndex: undefined, model: undefined, streaming: undefined };
              }
              const versions = (m.versions || []).map((v, i) => (i === index ? { ...v, content, ...(blocks.length ? { images: blocks } : {}), ...(finalReasoning ? { reasoning: finalReasoning } : {}) } : v));
              return {
                ...m, content, ...(finalReasoning ? { reasoning: finalReasoning } : {}),
                truncated: truncated || undefined, filtered: filtered || undefined, stopped: undefined,
                imageExpected: expectedImages || undefined,
                imageShortfall: expectedImages && !imageDryRun && parsedBlocks.length < expectedImages ? { expected: expectedImages, actual: parsedBlocks.length, at: stamp() } : undefined,
                ...(hasAppearanceBlock ? {} : { appearanceStale: true }),
                versions, versionIndex: index, streaming: undefined, error: undefined,
              };
            });
            let title = s.title;
            const firstUser = messages.find((m) => m.role === 'user');
            const firstUserTitle = String(firstUser?.content || '').trim().slice(0, 24);
            const chapterInfo = extractChapterInfo(finalContent);
            const titleLooksAuto = !title || title === '新对话' || title === '未命名对话' || title === firstUserTitle
              || /^\d+$/.test(String(title).trim()) || /^第\s*\d+(?:\.\d+)?\s*(?:章|节|卷)/.test(String(title));
            if (chapterInfo?.title && titleLooksAuto) title = chapterInfo.title;
            else if (title === '新对话' && firstUserTitle) title = firstUserTitle;
            return { ...s, title, messages, updatedAt: stamp() };
          }),
          imageTasks: (tasks.length && !needImageReview ? trimImageTasks([...old.imageTasks, ...tasks]) : old.imageTasks)
            .map((task) => (storyStageByTaskId.has(task.id) ? { ...task, storyStage: storyStageByTaskId.get(task.id) } : task)),
          images: storyStageByImageId.size
            ? old.images.map((image) => (storyStageByImageId.has(image.id) ? { ...image, storyStage: storyStageByImageId.get(image.id) } : image))
            : old.images,
          // T34：本轮外观档案（按 persona 持久化）；每轮 done 后底部小条自动折叠。
          ...(archiveAfter && archiveKey ? { appearanceArchives: { ...(old.appearanceArchives || {}), [archiveKey]: archiveAfter } } : {}),
        }));
        setAppearanceBarOpen(false);
        const shortfallCount = expectedImages && parsedBlocks.length < expectedImages ? expectedImages - parsedBlocks.length : 0;
        if (!needImageReview && !imageDryRun && shortfallCount > 0) {
          // 数量不足自动补图，不再等用户手动点“补足剩余 N 张”
          const autoKey = `${mid}:${parsedBlocks.length}`;
          if (!autoImageFillRef.current.has(autoKey)) {
            autoImageFillRef.current.add(autoKey);
            setTimeout(() => {
              if (currentRef.current?.id !== sid) return;
              const stLatest = stateRef.current;
              const sessionLatest = stLatest.sessions.find((item) => item.id === sid);
              const msgLatest = sessionLatest?.messages.find((item) => item.id === mid);
              if (!msgLatest?.imageShortfall) return;
              // T36：本轮没有外观块（过滤/截断/漏块）时不自动补图，避免继续用旧服装档案生成冲突图片。
              if (msgLatest.appearanceStale) return;
              if (looksLikeImageRefusal(stripAppearanceBlock(String(msgLatest.content || '')))) return;
              fillMissingImages(msgLatest);
            }, 900);
          }
        }
        if (needImageReview) {
          setImagePromptDialog({
            kind: 'pending',
            sessionId: sid,
            messageId: mid,
            versionIndex: doneVersionIndex,
            tasks,
            items: tasks.map((task) => {
              const block = blocks.find((item) => item.id === task.chat?.blockId);
              return {
                blockId: task.chat?.blockId || block?.id || id(),
                title: block?.title || task.title || '生成的图片',
                prompt: task.prompt || block?.prompt || '',
                characters: Array.isArray(block?.characters) ? block.characters : (Array.isArray(task.characters) ? task.characters : []),
                width: Number(task.width || block?.width) || 1024,
                height: Number(task.height || block?.height) || 1024,
              };
            }),
          });
        }
        if (stateRef.current.settings.autoSpeak) {
          const speech = stripImageBlocks(finalContent);
          if (speech) speakText(speech, mid);
        }
        return;
      }
      if (payload.type === 'aborted') {
        clearActive();
        const preSession = stateRef.current.sessions.find((s) => s.id === sid);
        const preMessage = preSession?.messages.find((m) => m.id === mid);
        const partialContent = Boolean(String(preMessage?.content || '').trim() || bufferedDelta);
        const partialReasoning = Boolean(String(preMessage?.reasoning || '').trim() || bufferedReasoning);
        const partialImages = Boolean((preMessage?.versions?.[preMessage?.versionIndex ?? 0]?.images || []).length);
        const keptPartial = partialContent || partialReasoning || partialImages;
        setState((old) => ({
          ...old,
          sessions: old.sessions.map((s) => {
            if (s.id !== sid) return s;
            const messages = s.messages.flatMap((m) => {
              if (m.id !== mid) return [m];
              const content = stripAppearanceBlock(m.content || '');
              const reasoning = m.reasoning || '';
              const currentIndex = Math.min(Math.max(0, m.versionIndex ?? 0), Math.max(0, (m.versions?.length || 1) - 1));
              const partialImages = (m.versions?.[currentIndex]?.images || []).length;
              if (content.trim() || reasoning.trim() || partialImages) {
                const index = currentIndex;
                return [{
                  ...m,
                  streaming: undefined,
                  stopped: true,
                  versions: (m.versions || []).map((v, i) => (i === index ? { ...v, content, ...(reasoning ? { reasoning } : {}) } : v)),
                }];
              }
              const versions = m.versions || [];
              if (versions.length > 1) {
                const kept = versions.slice(0, -1);
                const index = kept.length - 1;
                return [{ ...m, streaming: undefined, versions: kept, versionIndex: index, content: kept[index]?.content || '', reasoning: kept[index]?.reasoning || '', model: kept[index]?.model || m.model }];
              }
              return [];
            });
            return { ...s, messages, updatedAt: stamp() };
          }),
        }));
        setToast(keptPartial
          ? (partialContent ? '已停止生成，已保留当前内容，可点击「从这里继续写」。' : (partialReasoning ? '已停止生成，已保留当前思考过程；可以重新生成。' : '已停止生成，已保留已开始的配图。'))
          : '已停止生成。', 'info');
        pluginHost.emit('generation:cancelled', { generationId, chatId: currentChatId, source: 'reply', partial: keptPartial });
        return;
      }
      if (payload.type === 'error') {
        clearActive();
        setState((old) => ({
          ...old,
          sessions: old.sessions.map((s) => {
            if (s.id !== sid) return s;
            const messages = s.messages.flatMap((m) => {
              if (m.id !== mid) return [m];
              const versions = m.versions || [];
              const index = Math.min(Math.max(0, m.versionIndex ?? 0), Math.max(0, versions.length - 1));
              const hasPartial = Boolean(String(m.content || '').trim() || String(m.reasoning || '').trim() || (versions[index]?.images || []).length);
              if (hasPartial) {
                return [{
                  ...m,
                  content: stripAppearanceBlock(m.content || ''),
                  versions: (m.versions || []).map((v, i) => (i === index ? { ...v, content: stripAppearanceBlock(v.content || '') } : v)),
                  streaming: undefined,
                  error: payload.message,
                }];
              }
              if (versions.length > 1) {
                const kept = versions.slice(0, -1);
                const keptIndex = Math.max(0, kept.length - 1);
                return [{ ...m, streaming: undefined, versions: kept, versionIndex: keptIndex, content: kept[keptIndex]?.content || '', reasoning: kept[keptIndex]?.reasoning || '', model: kept[keptIndex]?.model || m.model }];
              }
              return [{ ...m, streaming: undefined, role: 'error', content: payload.message || '请求失败。', versions: undefined, versionIndex: undefined }];
            });
            return { ...s, messages, updatedAt: stamp() };
          }),
        }));
        setToast(`请求失败：${payload.message}`, 'error');
        pluginHost.emit('generation:error', { generationId, chatId: currentChatId, source: 'reply', error: { code: 'generation_failed', message: String(payload.message || '请求失败。') } });
      }
    };
    window.mingle.onChatEvent(handler);
    return () => { window.mingle.offChatEvent(handler); if (deltaTimerRef.current) { clearTimeout(deltaTimerRef.current); deltaTimerRef.current = null; } };
  }, []);

  // 流式阶段一旦出现完整 img 代码块就立刻入队生图：长回复/截断时不必等整条消息结束。
  // 自动确认提示词开启时仍等 done 后的确认流程；防出戏元问题/重试的缓冲内容不提前生图。
  useEffect(() => {
    if (!ready || !current) return;
    const stNow = stateRef.current;
    if (stNow.settings.imagePromptConfirm !== false) return;
    // D02：提示词测试模式不提前生图（等 done 后也只保留 img 块/提示词，不建任务）。
    if (Boolean(window.mingle?.devTools) && stNow.settings.imageDryRun === true) return;
    if (activeRef.current?.roleGuard?.suppressUi) return;
    const streamingMessage = current.messages.find((m) => m.streaming);
    if (!streamingMessage || streamingMessage.role !== 'assistant') return;
    const versionIndex = streamingMessage.versionIndex ?? 0;
    const version = streamingMessage.versions?.[versionIndex];
    const content = version?.content || streamingMessage.content || '';
    if (!content.includes('```') && !content.includes('<image')) return;
    const rawClosedBlocks = splitImageContent(content, true).filter((segment) => segment.type === 'image').map((segment) => segment.block);
    const streamingProvider = resolveImageProvider(stNow);
    const streamingWorkflow = streamingProvider?.kind === 'comfyui'
      ? (stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null)
      : null;
    const streamingRealism = isRealisticWorkflow(streamingWorkflow);
    // T34：流式阶段若已出现完整 <appearance> 块，先用它临时合并档案做无衣物清理；否则沿用已有档案。
    const streamingPersona = resolvePersona(stNow, current);
    const streamingArchiveKey = streamingPersona?.id || current?.personaId || '';
    const streamingArchiveBase = streamingArchiveKey ? (stNow.appearanceArchives?.[streamingArchiveKey] || null) : null;
    const streamingAppearance = parseAppearanceBlock(content);
    const hasStreamingAppearance = /<appearance\b/i.test(content);
    // 流式内容里还没有完整外观块时，不能把 present 清空；只有解析到本轮外观块才临时合并。
    const streamingArchive = streamingAppearance.entries.length
      ? mergeAppearanceUpdate(streamingArchiveBase, streamingAppearance, [
        ...collectCharacterAppearances(scopedWorldBooksForPersona(stNow.worldBooks, streamingPersona, stNow.personas), stNow.settings),
        { name: stNow.settings.userName || '你', isUser: true, aliases: ['你', '用户', '主角'] },
      ], { sessionId: current?.id || '' })
      : streamingArchiveBase;
    // T36：流式还没看到外观块时，不拿上一轮旧 nude 档案做清理，避免误删新正文的衣服。
    const streamingCleanupArchive = hasStreamingAppearance
      ? archiveWithSessionPresent(streamingArchive, current?.id || '')
      : null;
    const streamingStoryText = stripImageBlocks(stripAppearanceBlock(content)).slice(-3000);
    const closedBlocks = rawClosedBlocks
      .map((item) => {
        const nudity = enforceNudityInPrompt(item.prompt, item.characters, streamingCleanupArchive);
        const rawParams = chatImageParamsOf({ ...item, prompt: nudity.prompt }, 1024, 1024);
        const locked = applyRealismLock(nudity.prompt, rawParams.negativePrompt, streamingRealism);
        const resolved = resolveStoryState({ aiStage: item.stage, text: streamingStoryText });
        const appearanceNames = resolveAppearanceNames(streamingArchive, item.characters, { fallbackPresent: true });
        return {
          ...item,
          prompt: locked.prompt,
          promptMode: 'tags',
          realismNegative: locked.negativePrompt,
          ...(appearanceNames.length ? { appearanceNames } : {}),
          storyStage: storyStageMetaOf(resolved),
        };
      });
    if (!closedBlocks.length) return;
    const existing = version?.images || [];
    const needsEnqueue = closedBlocks.some((block, index) => {
      const old = existing[index];
      return !old || old.prompt !== block.prompt || !old.taskId || !old.id;
    });
    if (!needsEnqueue) return;
    const imageProvider = resolveImageProvider(stNow);
    if (!imageProvider) return;
    const imageWorkflow = imageProvider.kind === 'comfyui'
      ? (stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null)
      : null;
    const canImage = imageProvider.kind !== 'comfyui' || ((Boolean(imageWorkflow) || Boolean(imageProvider.workflow)) && !workflowPromptProblem(imageWorkflow));
    if (!canImage) return;
    const [width, height] = normalizeImageSizeForProvider(imageProvider, stNow.settings.defaultImageSize || '1024x1024').split('x').map(Number);
    const nextBlocks = [...existing];
    const tasks = [];
    closedBlocks.forEach((item, index) => {
      const old = nextBlocks[index];
      if (old && old.prompt === item.prompt && old.taskId) {
        if (old.title !== item.title || (old.think || '') !== (item.think || '') || (!old.storyStage && item.storyStage) || (!old.appearanceNames && item.appearanceNames)) {
          nextBlocks[index] = {
            ...old, title: item.title, think: item.think,
            ...(old.storyStage || !item.storyStage ? {} : { storyStage: item.storyStage }),
            ...(old.appearanceNames || !item.appearanceNames ? {} : { appearanceNames: item.appearanceNames }),
          };
        }
        return;
      }
      const blockId = id();
      const taskId = id();
      const cacheScope = `${current.id}:${streamingMessage.id}:${blockId}`;
      const rawParams = chatImageParamsOf(item, width, height);
      const itemParams = { ...rawParams, ...(item.realismNegative !== undefined ? { negativePrompt: item.realismNegative } : {}) };
      const block = {
        id: blockId, messageId: streamingMessage.id, versionIndex, blockIndex: index, cacheScope,
        title: item.title, think: item.think, prompt: item.prompt, taskId, status: 'queued',
        characters: Array.isArray(item.characters) ? item.characters : [], promptMode: item.promptMode || 'tags',
        ...(item.storyStage ? { storyStage: item.storyStage } : {}),
        ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
        upscaleEnabled: stNow.settings.imageUpscaleEnabled !== false,
        width: itemParams.width, height: itemParams.height,
        providerId: imageProvider.id, providerName: imageProvider.name,
        workflowId: imageWorkflow?.id || '', workflowName: imageWorkflow?.name || '', workflowStamp: imageWorkflow?.updatedAt || '',
        model: imageProvider.model || '', loras: imageWorkflow ? activeWorkflowLoras(imageWorkflow) : [],
        negativePrompt: itemParams.negativePrompt,
        ...(itemParams.seed !== undefined ? { seed: itemParams.seed } : {}),
        createdAt: stamp(),
      };
      nextBlocks[index] = block;
      tasks.push({
        id: taskId, prompt: item.prompt, negativePrompt: itemParams.negativePrompt,
        characters: Array.isArray(item.characters) ? item.characters : [], promptMode: item.promptMode || 'tags',
        ...(item.storyStage ? { storyStage: item.storyStage } : {}),
        ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
        upscaleEnabled: stNow.settings.imageUpscaleEnabled !== false,
        width: itemParams.width, height: itemParams.height, seed: itemParams.seed, cacheScope,
        ...(itemParams.seedMode ? { seedMode: itemParams.seedMode } : {}),
        providerId: imageProvider.id, providerName: imageProvider.name, workflowId: imageWorkflow?.id || '', workflowName: imageWorkflow?.name || '',
        workflowStamp: imageWorkflow?.updatedAt || '', model: imageProvider.model || '', loras: imageWorkflow ? activeWorkflowLoras(imageWorkflow) : [],
        status: 'queued', progress: '排队中', error: '', createdAt: stamp(),
        chat: { sessionId: current.id, messageId: streamingMessage.id, versionIndex, blockId },
      });
    });
    const blocksToStore = nextBlocks.slice(0, closedBlocks.length);
    setState((old) => {
      const oldSession = old.sessions.find((s) => s.id === current.id);
      const oldMessage = oldSession?.messages.find((m) => m.id === streamingMessage.id);
      const oldVersion = oldMessage?.versions?.[versionIndex];
      const already = oldVersion?.images || [];
      const same = closedBlocks.every((block, index) => already[index]?.prompt === block.prompt && already[index]?.taskId);
      if (same) return old;
      const freshTasks = tasks.filter((task) => !old.imageTasks.some((item) => item.id === task.id));
      return {
        ...old,
        imageTasks: freshTasks.length ? trimImageTasks([...old.imageTasks, ...freshTasks]) : old.imageTasks,
        sessions: old.sessions.map((s) => (s.id !== current.id ? s : {
          ...s,
          messages: s.messages.map((m) => {
            if (m.id !== streamingMessage.id) return m;
            const versions = (m.versions || []).map((v, i) => (i === versionIndex ? { ...v, images: blocksToStore } : v));
            return { ...m, versions };
          }),
        })),
      };
    });
  }, [ready, current?.id, current?.messages, state.settings.activeImageProviderId, state.settings.activeWorkflowId, state.settings.defaultImageSize, state.workflows]);

  /* ---------- 生图事件 ---------- */
  useEffect(() => {
    const handler = (payload) => {
      if (payload.type !== 'progress') return;
      setState((old) => ({ ...old, imageTasks: old.imageTasks.map((task) => (task.id === payload.requestId ? { ...task, progress: payload.message || task.progress } : task)) }));
    };
    window.mingle.onImageEvent(handler);
    return () => window.mingle.offImageEvent(handler);
  }, []);

  useEffect(() => () => { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } }, []);

  /* ---------- 会话 ---------- */
  function updateSession(idToUpdate, change) {
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id === idToUpdate ? { ...item, ...change, updatedAt: stamp() } : item)) }));
  }
  function enableBoundWorldBooks(worldBooks, walletPersonaId) {
    return (worldBooks || []).map((book) => (book && book.personaId && book.personaId === walletPersonaId && book.enabled === false ? { ...book, enabled: true } : book));
  }
  function newSession(nextPersonaId = personaId, greetingIndex = 0) {
    const personas = stateRef.current.personas || [];
    if (!personas.length) {
      setPersonaPickerOpen(false);
      setPendingCharacterCreate(false);
      setPendingCharacterImport(true);
      openSettings('characters');
      setToast('先新建或导入一个角色卡，再开始对话。', 'error');
      return false;
    }
    const target = personas.find((item) => item.id === nextPersonaId);
    if (!target) {
      setPersonaPickerOpen(true);
      return false;
    }
    const defaultPresetId = resolveSessionPreset(stateRef.current.presets, stateRef.current.settings?.defaultPresetId)?.id || DEFAULT_PRESET_ID;
    const session = buildSession(personas, target.id, greetingIndex, stateRef.current.settings?.userName || '你', defaultPresetId);
    setState((old) => ({ ...old, worldBooks: enableBoundWorldBooks(old.worldBooks, target.id), sessions: [session, ...old.sessions], lastSessionId: session.id }));
    setSessionId(session.id); setPersonaId(session.personaId); setPersonaPickerOpen(false); goView('chat');
    return true;
  }
  function openNewChatPicker() {
    if (!(stateRef.current.personas || []).length) {
      setPendingCharacterCreate(false);
      setPendingCharacterImport(true);
      openSettings('characters');
      setToast('先新建或导入一个角色卡，再开始对话。', 'error');
      return;
    }
    setPersonaPickerOpen(true);
  }
  function openCharacterCreate() {
    setPersonaPickerOpen(false);
    setPendingCharacterImport(false);
    setPendingCharacterCreate(true);
    openSettings('characters');
  }
  function openChatApiSettings() {
    setPersonaPickerOpen(false);
    openSettings('models', 'chat-api');
  }
  function removeSessionFilter(key) {
    if (key === 'favorite') setFilterMode('all');
    else if (key === 'persona') setPersonaFilter('');
    else if (key === 'folder') setFolderFilter('');
    else if (key === 'tag') setTagFilter('');
    else if (key === 'query') setQuery('');
  }
  function clearSessionFilters() {
    setFilterMode('all');
    setPersonaFilter('');
    setFolderFilter('');
    setTagFilter('');
    setQuery('');
    setFilterMenuOpen(false);
  }
  function startNewSessionForPersona(personaItem) {
    if (!personaItem?.id) { openNewChatPicker(); return; }
    // 示例角色在起始页/选择弹窗里首次使用时才写入 state.personas；已有同 sampleKey 的角色直接复用。
    let target = (stateRef.current.personas || []).find((item) => item.id === personaItem.id || (personaItem.sampleKey && item.sampleKey === personaItem.sampleKey)) || null;
    if (!target && personaItem.sampleKey) {
      target = normalizePersona({ ...personaItem, builtin: false, createdAt: personaItem.createdAt || stamp(), updatedAt: stamp() });
      const next = { ...stateRef.current, personas: [...(stateRef.current.personas || []), target] };
      stateRef.current = next;
      setState(next);
    }
    if (!target) { openNewChatPicker(); return; }
    setPersonaPickerOpen(false);
    if (Array.isArray(target.greetings) && target.greetings.length > 1) {
      setGreetingPicker(target);
      return;
    }
    newSession(target.id, 0);
  }
  async function deleteSelectedSessions() {
    if (!selectedIds.length) return;
    const ok = await confirmDialog({
      title: '删除所选对话',
      message: `确定删除所选的 ${selectedIds.length} 个对话？删除后可在提示条中撤销。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (ok) deleteSessions(selectedIds);
  }

  /** 撤销删除：按删除前顺序放回会话，并恢复当前会话、选中项、草稿与记忆抽屉状态。 */
  function restoreDeletedSessions(snapshot) {
    if (!snapshot) return;
    const oldSessions = snapshot.sessions || [];
    const oldIds = new Set(oldSessions.map((item) => item.id));
    setState((prev) => {
      const prevById = new Map(prev.sessions.map((item) => [item.id, item]));
      const restored = oldSessions.map((item) => prevById.get(item.id) || item);
      // 删除后新建的会话保留在最上方，其余按删除前顺序恢复
      const extras = prev.sessions.filter((item) => !oldIds.has(item.id));
      const sessions = [...extras, ...restored];
      const fallbackId = sortSessionsByList(sessions)[0]?.id || '';
      const nextId = sessions.some((item) => item.id === snapshot.sessionId) ? snapshot.sessionId : fallbackId;
      const lastId = sessions.some((item) => item.id === snapshot.lastSessionId) ? snapshot.lastSessionId : nextId;
      return { ...prev, sessions, lastSessionId: lastId };
    });
    snapshot.drafts.forEach((draft, idValue) => draftsRef.current.set(idValue, draft));
    persistDraftsToStorage();
    setSessionId(snapshot.sessionId);
    setPersonaId(snapshot.personaId);
    setSelectedIds(snapshot.selectedIds);
    setMemoryOpen(snapshot.memoryOpen);
    setToast('已恢复删除的对话。');
  }

  function deleteSessions(ids) {
    const targetIds = Array.from(new Set(ids || [])).filter(Boolean);
    if (!targetIds.length) return;
    const old = stateRef.current;
    const oldSession = old.sessions.find((item) => item.id === sessionIdRef.current) || null;
    const deletedDrafts = new Map();
    targetIds.forEach((idValue) => {
      if (draftsRef.current.has(idValue)) deletedDrafts.set(idValue, draftsRef.current.get(idValue));
      draftsRef.current.delete(idValue);
    });
    persistDraftsToStorage();
    const snapshot = {
      sessions: old.sessions,
      sessionId: sessionIdRef.current,
      personaId: oldSession?.personaId || personaIdRef.current || '',
      lastSessionId: old.lastSessionId || '',
      selectedIds: selectedIdsRef.current.slice(),
      memoryOpen: memoryOpenRef.current,
      drafts: deletedDrafts,
    };
    const sessions = old.sessions.filter((item) => !targetIds.includes(item.id));
    const removedCount = old.sessions.length - sessions.length;
    const toastOptions = { type: 'info', actionLabel: '撤销', onAction: () => restoreDeletedSessions(snapshot), duration: 9000 };
    const toastMessage = removedCount > 1 ? `已删除 ${removedCount} 个对话。` : '对话已删除。';
    if (!sessions.length) {
      setState((prev) => ({ ...prev, sessions: [], lastSessionId: '' }));
      setSessionId('');
      setPersonaId('');
      setSelectedIds([]);
      setMemoryOpen(false);
      setToast({ message: toastMessage, ...toastOptions });
      return;
    }
    const sortedRemaining = sortSessionsByList(sessions);
    const nextId = sessions.some((item) => item.id === sessionIdRef.current) ? sessionIdRef.current : sortedRemaining[0].id;
    const nextSession = sessions.find((item) => item.id === nextId) || sortedRemaining[0];
    setState((prev) => ({ ...prev, sessions, lastSessionId: nextId }));
    setSessionId(nextId);
    setPersonaId(nextSession?.personaId || '');
    setSelectedIds([]);
    setToast({ message: toastMessage, ...toastOptions });
  }
  function toggleSessionFlag(session, field) {
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id === session.id ? { ...item, [field]: !item[field] } : item)) }));
  }
  function newSessionFrom(session) {
    const defaultPresetId = resolveSessionPreset(stateRef.current.presets, stateRef.current.settings?.defaultPresetId)?.id || DEFAULT_PRESET_ID;
    const base = buildSession(stateRef.current.personas, session.personaId, 0, stateRef.current.settings?.userName || '你', defaultPresetId);
    const next = { ...base, providerId: session.providerId || '', model: session.model || '', presetId: resolveSessionPreset(stateRef.current.presets, session.presetId)?.id || defaultPresetId, temperature: session.temperature ?? null, maxTokens: session.maxTokens ?? null };
    setState((old) => ({ ...old, worldBooks: enableBoundWorldBooks(old.worldBooks, next.personaId), sessions: [next, ...old.sessions] }));
    setSessionId(next.id); setPersonaId(next.personaId); goView('chat');
    setToast('已开始新聊天。');
  }
  function duplicateSession(session) {
    const copy = structuredClone(session);
    copy.id = id();
    copy.title = `${session.title || '新对话'} 副本`;
    copy.pinned = false;
    copy.favorite = false;
    copy.createdAt = stamp();
    copy.updatedAt = stamp();
    copy.memory = { summary: '', summarizedUntilId: '', summarizedAt: '', enabled: true };
    setState((old) => {
      const index = old.sessions.findIndex((item) => item.id === session.id);
      const sessions = [...old.sessions];
      sessions.splice(index >= 0 ? index + 1 : 0, 0, copy);
      return { ...old, sessions };
    });
    setToast(`已复制对话「${copy.title}」。`);
  }

  /* ---------- 会话长期记忆 ---------- */
  async function summarizeMemory(sessionIdValue, { manual = false } = {}) {
    const st = stateRef.current;
    const session = st.sessions.find((item) => item.id === sessionIdValue);
    if (!session) return;
    if (manual && memoryDraft.trim() !== String(session.memory?.summary || '').trim()) {
      const ok = await confirmDialog({
        title: '覆盖记忆草稿',
        message: '当前长期记忆草稿有未保存的修改，AI 总结完成后会覆盖这份草稿。',
        confirmLabel: '继续总结',
      });
      if (!ok) return;
    }
    if (memoryBusyRef.current) { if (manual) setToast('正在总结中，请稍候。', 'info'); return; }
    const stats = memoryStatsOf(session, st.settings);
    let target = stats.eligible;
    if (!target.length && manual) {
      // 对话还没超出短记忆窗口时，手动总结除最近两条外的未总结消息
      const end = Math.max(stats.summarizedIndex + 1, stats.list.length - 2);
      target = stats.list.slice(stats.summarizedIndex + 1, end);
    }
    if (!target.length) { if (manual) setToast('还没有可总结的新内容（可以等对话再长一些）。', 'info'); return; }
    const pickedProvider = st.settings.memoryProviderId ? st.providers.find((item) => item.id === st.settings.memoryProviderId && item.type === 'chat') : null;
    const provider = pickedProvider || resolveChatProvider(st, session);
    if (!provider) { if (manual) { setMemoryError('没有可用的聊天接口，请先配置模型接口。'); setToast('先配置聊天接口，再总结记忆。', 'error'); } return; }
    memoryBusyRef.current = true;
    setMemoryBusyId(session.id);
    if (manual) setMemoryError('');
    try {
      const personaObj = resolvePersona(st, session);
      const charName = personaObj?.name || '角色';
      const userName = st.settings.userName || '你';
      const transcript = target.map((m) => `${m.role === 'user' ? userName : charName}：${m.content.slice(0, 800)}`).join('\n');
      const oldSummary = String(session.memory?.summary || '').trim();
      const model = pickedProvider ? provider.model : (session.model || provider.model);
      const messages = [
        { role: 'system', content: '你是长期记忆整理助手。请把「已有长期记忆」和「新增对话」合并整理成一段新的长期记忆（前情提要）。\n要求：\n1. 只保留对后续剧情/对话有用的客观事实：人物（姓名、身份、外貌特征、关系）、已发生的事件、承诺与约定、地点、重要物品、时间线进展、关系变化。\n2. 用第三人称简洁叙述，可分条列出，控制在 300~800 字。\n3. 不要编造，不要评价文风，不要复述系统指令，不要输出解释或额外开场白。\n4. 直接输出整理后的记忆正文。' },
        { role: 'user', content: `【已有长期记忆】\n${oldSummary || '（暂无）'}\n\n【新增对话】\n${transcript}` },
      ];
      const res = await window.mingle.completeChat(provider, messages, { model, temperature: 0.3, maxTokens: 1200 });
      if (!res?.ok || !String(res.content || '').trim()) throw new Error(res?.error || '总结接口没有返回内容。');
      const summary = String(res.content).trim();
      const lastId = target[target.length - 1].id;
      setState((old) => ({
        ...old,
        sessions: old.sessions.map((item) => (item.id !== sessionIdValue ? item : { ...item, memory: { ...(item.memory || {}), summary, summarizedUntilId: lastId, summarizedAt: stamp(), enabled: item.memory?.enabled !== false } })),
      }));
      if (sessionIdRef.current === sessionIdValue) setMemoryDraft(summary);
      if (manual) setToast(`记忆已总结（整理 ${target.length} 条消息）。`);
    } catch (error) {
      const msg = error?.message || String(error);
      if (manual) { setMemoryError(`总结失败：${msg}`); setToast(`记忆总结失败：${msg}`, 'error'); }
    } finally {
      memoryBusyRef.current = false;
      setMemoryBusyId('');
    }
  }
  function saveMemoryDraft() {
    if (!current) return;
    const summary = memoryDraft.trim();
    const existingFacts = Array.isArray(current.memory?.facts) ? current.memory.facts : [];
    const facts = memoryFactsDraft
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text, index) => ({ id: existingFacts[index]?.id || id(), text, enabled: true }));
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id !== current.id ? item : { ...item, memory: { ...(item.memory || {}), summary, facts, enabled: item.memory?.enabled !== false } })) }));
    setToast('记忆已保存。');
  }

  async function clearSessionMemory() {
    if (!current) return;
    const ok = await confirmDialog({
      title: '清空会话长期记忆',
      message: `清空当前对话「${current.title || '未命名对话'}」的长期记忆摘要和全部「重要事实」？重要事实不会参与自动总结，确认后这两类记忆都会清空；早期对话内容本身不会删除。`,
      confirmLabel: '清空记忆',
      danger: true,
    });
    if (!ok) return;
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((item) => (
        item.id !== current.id ? item : {
          ...item,
          memory: { ...(item.memory || {}), summary: '', facts: [], summarizedUntilId: '', summarizedAt: '', enabled: item.memory?.enabled !== false },
        }
      )),
    }));
    setMemoryDraft('');
    setMemoryFactsDraft('');
    setToast('当前会话的长期记忆已清空。', 'info');
  }
  function toggleSessionMemory() {
    if (!current) return;
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id !== current.id ? item : { ...item, memory: { ...(item.memory || {}), enabled: item.memory?.enabled === false } })) }));
  }
  function beginEditSession(session) {
    setEditingSessionId(session.id);
    setSessionDraft({ title: session.title || '', folder: session.folder || '', tags: (session.tags || []).join('，') });
  }
  function saveSessionMeta(session) {
    const title = sessionDraft.title.trim() || '未命名对话';
    const folder = sessionDraft.folder.trim();
    const tags = sessionDraft.tags.split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id === session.id ? { ...item, title, folder, tags } : item)) }));
    setEditingSessionId('');
    setToast('对话信息已更新。');
  }
  function toggleSelected(sessionIdValue) {
    setSelectedIds((cur) => (cur.includes(sessionIdValue) ? cur.filter((item) => item !== sessionIdValue) : [...cur, sessionIdValue]));
  }
  /* ---------- 角色 ---------- */
  function savePersona(saved) {
    setState((old) => {
      const exists = old.personas.some((item) => item.id === saved.id);
      const prev = old.personas.find((item) => item.id === saved.id);
      // 头像有变化时清掉旧的 avatarFile，让新头像重新落盘
      let nextSaved = saved;
      if (exists && prev && prev.avatar !== saved.avatar && saved.avatarFile) {
        const { avatarFile, ...rest } = saved;
        nextSaved = rest;
      }
      return { ...old, personas: exists ? old.personas.map((item) => (item.id === saved.id ? nextSaved : item)) : [...old.personas, nextSaved] };
    });
    setToast(`角色「${saved.name}」已保存。`);
  }
  async function removePersona(personaIdToRemove) {
    const currentState = stateRef.current;
    const target = (currentState.personas || []).find((item) => item.id === personaIdToRemove);
    const remaining = (currentState.personas || []).filter((item) => item.id !== personaIdToRemove);
    const affected = (currentState.sessions || []).filter((item) => item.personaId === personaIdToRemove);
    let confirmText = `删除角色「${target?.name || '未命名角色'}」？`;
    if (affected.length) {
      confirmText += `\n\n有 ${affected.length} 个对话正在使用该角色。`;
      confirmText += remaining.length
        ? `删除后这些对话将改绑到「${remaining[0].name || '剩余角色'}」，可稍后在对话里切换角色。`
        : '这是最后一个角色，删除后将回到角色导入/选择页；历史对话会保留，但导入新角色前不会显示。';
    }
    const confirmed = await confirmDialog({
      title: '删除角色',
      message: confirmText,
      confirmLabel: '删除角色',
      danger: true,
    });
    if (!confirmed) return false;
    const fallbackId = remaining[0]?.id || '';
    setState((old) => {
      const personas = old.personas.filter((item) => item.id !== personaIdToRemove);
      const nextFallbackId = personas[0]?.id || '';
      return {
        ...old,
        personas,
        // 删除角色后，引用它的会话改绑到剩余的第一个角色；没有角色时置空，由界面回到角色导入/选择状态
        sessions: old.sessions.map((session) => (session.personaId === personaIdToRemove ? { ...session, personaId: nextFallbackId } : session)),
      };
    });
    setPersonaId((prev) => (prev === personaIdToRemove ? fallbackId : prev));
    if (!remaining.length) setSessionId('');
    setToast(affected.length ? `角色已删除，${affected.length} 个对话已改绑${remaining.length ? `到「${remaining[0].name || '剩余角色'}」` : '待重新选择角色'}。` : '角色已删除。');
    return true;
  }
  async function exportPersona(target, format = 'mingle') {
    try {
      if (format === 'v2' || format === 'v3') {
        const card = format === 'v3' ? toCharacterCardV3(target) : toCharacterCardV2(target);
        const safeName = String(target?.name || 'character').replace(/[\\/:*?"<>|]/g, '_') || 'character';
        const saved = await window.mingle.exportConversation({
          filename: `${safeName}.${format}.json`,
          content: JSON.stringify(card, null, 2),
        });
        if (saved) setToast(`角色卡已导出（标准 ${format.toUpperCase()}）：${target.name}`);
        return;
      }
      const saved = await window.mingle.exportCharacter(target);
      if (saved) setToast(`角色卡已导出：${target.name}`);
    } catch (error) {
      setToast(`导出失败：${error.message}`, 'error');
    }
  }
  async function importPersona(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.name) throw new Error('角色卡缺少 name 字段。');
    const imported = normalizePersona({ ...raw, id: id(), builtin: false, createdAt: stamp(), updatedAt: stamp() });
    setState((old) => ({ ...old, personas: [...old.personas, imported] }));
    setToast(`已导入角色「${imported.name}」。`);
    return imported;
  }
  function importRegexRulesFromCard(rawCard, personaId = '') {
    const rules = simplifyRegexRules(normalizeRegexImport(rawCard)).map((rule) => ({ ...inferPromptOnlyRule(rule), ...(personaId ? { personaId } : {}) }));
    if (!rules.length) return 0;
    const oldRules = stateRef.current.regexRules || [];
    const keys = new Set(oldRules.map((rule) => `${rule.personaId || ''}\u0000${rule.pattern}\u0000${rule.flags}\u0000${rule.replacement}`));
    const fresh = rules.filter((rule) => {
      const key = `${rule.personaId || ''}\u0000${rule.pattern}\u0000${rule.flags}\u0000${rule.replacement}`;
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
    if (fresh.length) setState((old) => ({ ...old, regexRules: [...(old.regexRules || []), ...fresh] }));
    return fresh.length;
  }

  /* ---------- 预设与世界书 ---------- */
  function savePreset(saved) {
    setState((old) => {
      const exists = old.presets.some((item) => item.id === saved.id);
      return { ...old, presets: exists ? old.presets.map((item) => (item.id === saved.id ? saved : item)) : [...old.presets, saved] };
    });
  }
  function deletePreset(presetIdValue) {
    if (presetIdValue === DEFAULT_PRESET_ID) return;
    setState((old) => {
      const remaining = old.presets.filter((item) => item.id !== presetIdValue);
      const fallbackId = resolveSessionPreset(remaining, old.settings?.defaultPresetId)?.id || DEFAULT_PRESET_ID;
      return {
        ...old,
        presets: remaining,
        settings: { ...old.settings, defaultPresetId: fallbackId },
        sessions: old.sessions.map((session) => (session.presetId === presetIdValue ? { ...session, presetId: fallbackId } : session)),
      };
    });
  }

  function setActivePreset(presetIdValue) {
    const currentState = stateRef.current;
    const preset = resolveSessionPreset(currentState.presets, presetIdValue);
    if (!preset) return;
    const currentId = currentRef.current?.id || '';
    setState((old) => ({
      ...old,
      settings: { ...old.settings, defaultPresetId: preset.id },
      sessions: old.sessions.map((session) => (session.id === currentId ? { ...session, presetId: preset.id } : session)),
    }));
    setToast(`预设「${preset.name}」已打勾启用${currentId ? '（当前对话 + 新对话默认）' : '（新对话默认）'}。`);
  }
  function importPreset(raw, filename = '') {
    const imported = presetImportFromRaw(raw, filename);
    setState((old) => ({ ...old, presets: [...old.presets, imported] }));
    const size = summarizePresetSize(imported);
    const enabledEntries = imported.entries.filter((entry) => entry.enabled !== false).length;
    if (size.overWarn) {
      setToast(
        `已导入预设「${imported.name}」（${imported.entries.length} 条，按默认启用 ${enabledEntries} 条），但体积${size.status === 'danger' ? '过大' : '偏大'}：启用内容约 ${size.estimatedTokens} tokens（${TOKEN_ESTIMATE_NOTE}），可能挤占上下文；可在预设列表停用部分条目或换用轻量预设。`,
        'warning',
      );
    } else {
      setToast(`已导入预设「${imported.name}」（${imported.entries.length} 条，按默认启用 ${enabledEntries} 条）。`);
    }
    return imported;
  }
  function saveWorldBook(saved) {
    setState((old) => {
      const exists = old.worldBooks.some((item) => item.id === saved.id);
      return { ...old, worldBooks: exists ? old.worldBooks.map((item) => (item.id === saved.id ? saved : item)) : [...old.worldBooks, saved] };
    });
  }
  function deleteWorldBook(bookId) {
    setState((old) => ({ ...old, worldBooks: old.worldBooks.filter((item) => item.id !== bookId) }));
  }
  function toggleWorldBookEnabled(bookId, enabled) {
    setState((old) => ({
      ...old,
      worldBooks: old.worldBooks.map((book) => (book.id === bookId ? { ...book, enabled: Boolean(enabled) } : book)),
    }));
  }
  function importWorldBook(raw, filename = '', personaId = '') {
    if (!raw || typeof raw !== 'object') throw new Error('世界书文件格式不正确。');
    const fallbackName = String(filename || '').replace(/\.json$/i, '').trim();
    const hasEntries = Array.isArray(raw.entries) || (raw.entries && typeof raw.entries === 'object') || Array.isArray(raw);
    if (!raw.name && !fallbackName && !hasEntries) throw new Error('世界书文件缺少 name 字段。');
    const explicitEnabled = typeof raw.enabled === 'boolean' ? raw.enabled
      : typeof raw.disable === 'boolean' ? !raw.disable
        : typeof raw.disabled === 'boolean' ? !raw.disabled
          : null;
    const baseBook = Array.isArray(raw)
      ? { name: fallbackName || '导入的世界书', entries: raw }
      : { ...raw, ...(raw.name ? {} : { name: fallbackName || '导入的世界书' }) };
    const imported = simplifyWorldBook(normalizeWorldBook({ ...baseBook, ...(personaId ? { personaId } : {}), id: id(), builtin: false, createdAt: stamp(), updatedAt: stamp() }));
    // 角色卡自带世界书/带明确 enabled 的书按文件状态；普通世界书文件默认仍不启用
    if (explicitEnabled !== null) imported.enabled = explicitEnabled;
    // 角色卡自带世界书是绑定本卡的，导入时自动帮用户挂上启用；其它卡的世界书不会自动挂到新卡。
    if (personaId) imported.enabled = true;
    setState((old) => ({ ...old, worldBooks: [...old.worldBooks, imported] }));
    const size = summarizeWorldBookSize(imported);
    const sizeNote = size.overWarn
      ? `；体积${size.status === 'danger' ? '过大' : '偏大'}：启用内容约 ${size.estimatedTokens} tokens（${TOKEN_ESTIMATE_NOTE}），可能挤占上下文`
      : '';
    setToast(imported.enabled
      ? `已导入世界书「${imported.name}」（${imported.entries.length} 条）并启用${sizeNote}。`
      : `已导入世界书「${imported.name}」（${imported.entries.length} 条）${sizeNote}。默认未启用，请在列表中打勾启用这本世界书并勾选需要的条目。`,
      size.overWarn ? 'warning' : 'info');
    return imported;
  }
  async function exportJson(filename, data) {
    try { const saved = await window.mingle.exportConversation({ filename, content: JSON.stringify(data, null, 2) }); if (saved) setToast('已导出。'); }
    catch (error) { setToast(`导出失败：${error.message}`, 'error'); }
  }

  /* ---------- 工作流 ---------- */
  /** 正向必选；负向必须选择或显式确认无负向；其他高级映射为空不阻止。 */
  function workflowPromptIssues(workflow) {
    return workflow ? promptMappingIssues(workflow.mapping) : [];
  }
  function workflowPromptProblem(workflow) {
    const issues = workflowPromptIssues(workflow);
    return issues.length ? `当前工作流还不能生成：${issues.join('；')}。` : '';
  }
  function saveWorkflow(saved) {
    setState((old) => {
      const exists = old.workflows.some((item) => item.id === saved.id);
      return { ...old, workflows: exists ? old.workflows.map((item) => (item.id === saved.id ? saved : item)) : [...old.workflows, saved] };
    });
  }
  function deleteWorkflow(workflowId) {
    setState((old) => {
      const workflowLastUsed = { ...(old.settings.workflowLastUsed || {}) };
      delete workflowLastUsed[workflowId];
      const wasActive = old.settings.activeWorkflowId === workflowId;
      return {
        ...old,
        workflows: old.workflows.filter((item) => item.id !== workflowId),
        settings: { ...old.settings, activeWorkflowId: wasActive ? '' : old.settings.activeWorkflowId, workflowLastUsed },
      };
    });
    if (stateRef.current.settings.activeWorkflowId === workflowId) lastAppliedWorkflowRef.current = '';
    setToast('工作流已删除。');
  }
  async function importWorkflow(name, json) {
    let workflow = normalizeWorkflow({ name, category: '通用', json });
    const analysis = analyzeWorkflow(json);
    if (analysis) {
      workflow = normalizeWorkflow({ ...workflow, mapping: analysis.mapping, defaults: defaultsFromAnalysis(analysis) });
    }
    setState((old) => ({
      ...old,
      workflows: [...old.workflows, workflow],
      // 首个工作流导入后自动设为当前，避免回工作室还要再手动点一次
      settings: { ...old.settings, activeWorkflowId: old.settings.activeWorkflowId || workflow.id },
    }));
    const promptIssues = workflowPromptIssues(workflow);
    if (analysis) {
      const missing = analysis.report?.missing?.length || 0;
      setToast(`已导入工作流「${workflow.name}」，自动识别 ${analysis.nodes.length} 个节点${missing ? `，${missing} 项需确认` : ''}${promptIssues.length ? '；请在工作流中心手动指定提示词节点' : ''}。`, promptIssues.length ? 'warning' : 'info');
    } else {
      setToast(`已导入工作流「${workflow.name}」。`);
    }
    return workflow;
  }
  async function exportWorkflow(workflow) {
    try { const saved = await window.mingle.exportConversation({ filename: `${String(workflow.name || 'workflow').replace(/[\\/:*?"<>|]/g, '_')}.json`, content: workflow.json }); if (saved) setToast('工作流 JSON 已导出。'); }
    catch (error) { setToast(`导出失败：${error.message}`, 'error'); }
  }

  /* ---------- 聊天发送 ---------- */
  async function beginStream({ sid, messageId, versionIndex = 0, provider, personaObj, history, source = 'reply', appendMode = false, baseContentOverride = null }) {
    const requestId = id();
    deltaBufferRef.current = '';
    reasoningBufferRef.current = '';
    if (deltaTimerRef.current) { clearTimeout(deltaTimerRef.current); deltaTimerRef.current = null; }
    const sourceMessage = appendMode ? stateRef.current.sessions.find((item) => item.id === sid)?.messages.find((item) => item.id === messageId) : null;
    const baseContent = appendMode ? String(baseContentOverride !== null && baseContentOverride !== undefined ? baseContentOverride : (sourceMessage?.versions?.[versionIndex]?.content ?? sourceMessage?.content ?? '')) : '';
    activeRef.current = { requestId, sessionId: sid, messageId, versionIndex, appendMode, baseContent };
    busyRef.current = true;
    setBusy(true);
    setStreamingMessageId(messageId);
    // 生成前钩子：允许插件改写本轮最后一条用户消息（仅影响发给模型的内容，不修改保存的消息）
    let effectiveHistory = history;
    let lastUserIndex = -1;
    for (let i = history.length - 1; i >= 0; i -= 1) { if (history[i].role === 'user') { lastUserIndex = i; break; } }
    if (lastUserIndex >= 0) {
      const prepareEvent = { type: 'generation:prepare', generationId: requestId, chatId: tavoChatId(sid), source, text: String(history[lastUserIndex].content || '') };
      await pluginHost.runHook('generation:prepare', prepareEvent);
      if (typeof prepareEvent.text === 'string') {
        effectiveHistory = history.map((item, index) => (index === lastUserIndex ? { ...item, content: prepareEvent.text } : item));
      }
    }
    const stNow = stateRef.current;
    const sessionNow = stNow.sessions.find((item) => item.id === sid);
    const preset = resolveSessionPreset(stNow.presets, sessionNow?.presetId);
    if (preset && sessionNow && sessionNow.presetId !== preset.id) {
      // 会话必须带有有效预设；缺失时顺手写回默认预设，确保后续界面一致
      setTimeout(() => updateSession(sessionNow.id, { presetId: preset.id }), 0);
    }
    const scopedWorldBooks = scopedWorldBooksForPersona(stNow.worldBooks, personaObj || resolvePersona(stNow, sessionNow), stNow.personas);
    const worldbookDetail = buildWorldInfoDetailed(
      scopedWorldBooks,
      effectiveHistory,
      { charName: personaObj?.name, userName: stNow.settings.userName || '你' },
      {
        ...worldbookOptionsOf(stNow),
        charName: personaObj?.name || '角色',
        userName: stNow.settings.userName || '你',
      },
    );
    const worldInfo = worldbookDetail.text;
    const memories = buildMemoryInfo(stNow.memories, { tokenBudget: Number(stNow.settings.memoryTokenBudget) || 0 });
    const imageProvider = resolveImageProvider(stNow);
    const imageWorkflow = imageProvider?.kind === 'comfyui'
      ? (stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null)
      : null;
    const canGenerateImages = Boolean(imageProvider) && (imageProvider.kind !== 'comfyui' || Boolean(imageWorkflow) || Boolean(imageProvider.workflow));
    const chatImageCount = stNow.settings.chatImageCount ?? 'auto';
    const imageAppearances = collectCharacterAppearances(scopedWorldBooks, stNow.settings);
    // T34：当前 persona 的角色外观档案；聊天系统块与配图指令都使用它（旧外观前缀不再拼进 prompt）。
    const archivePersona = resolvePersona(stNow, sessionNow);
    const appearanceArchive = archivePersona?.id ? (stNow.appearanceArchives?.[archivePersona.id] || null) : null;
    // 剧情阶段参考：取最近 6 条消息正文（去掉 img 块，避免英文提示词标签干扰阶段判断），截断到合理长度。
    const storyContextText = storyContextTextOf(effectiveHistory, 6, 2400);
    const imageGen = canGenerateImages && chatImageCount !== 'off' && chatImageCount !== 0
      ? {
          count: chatImageCount,
          appearances: imageAppearances,
          promptMode: normalizeImagePromptMode(stNow.settings.imagePromptMode),
          realism: isRealisticWorkflow(stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null),
          rule: normalizeImageRule(stNow.settings.imageRule),
          imageRuleSource: normalizeImageRuleSource(stNow.settings.imageRuleSource),
          storyState: detectStoryState(storyContextText),
          ...(appearanceArchive ? { appearanceArchive } : {}),
        }
      : null;
    const shortCount = Math.min(200, Math.max(4, Number(stNow.settings.shortMemoryCount) || 50));
    // 短记忆：只把最近 N 条原始消息发给模型；更早的内容由长期记忆摘要提供
    const recentHistory = effectiveHistory.slice(-shortCount);
    const longMemory = stNow.settings.memoryEnabled !== false && sessionNow?.memory?.enabled !== false
      ? String(sessionNow?.memory?.summary || '').trim()
      : '';
    const options = {
      model: sessionNow?.model || provider.model,
      temperature: sessionNow?.temperature ?? preset?.temperature ?? stNow.settings.temperature,
      maxTokens: sessionNow?.maxTokens ?? preset?.maxTokens ?? stNow.settings.maxTokens,
    };
    const memoryFacts = stNow.settings.memoryEnabled !== false && sessionNow?.memory?.enabled !== false
      ? (sessionNow?.memory?.facts || []).filter((fact) => fact && fact.enabled !== false && String(fact.text || '').trim()).map((fact) => String(fact.text).trim())
      : [];
    const { messages, budget: promptBudget } = buildChatMessagesWithMeta(personaObj, recentHistory, {
      preset, worldInfo, memories, longMemory, memoryFacts,
      userName: stNow.settings.userName || '你',
      userDescription: stNow.settings.userDescription || '',
      contextTokenBudget: Number(stNow.settings.contextTokenBudget) || 0,
      maxOutputTokens: Number(options.maxTokens) || 0,
      ...(appearanceArchive ? { appearanceArchive } : {}),
      ...(imageGen ? { imageGen } : {}),
    });
    const lastUserText = lastUserIndex >= 0 ? String(effectiveHistory[lastUserIndex]?.content || '') : '';
    const roleGuardMeta = isIdentityMetaQuery(lastUserText);
    if (activeRef.current?.requestId === requestId) {
      activeRef.current = {
        ...activeRef.current,
        provider,
        options,
        messages,
        roleGuard: {
          meta: roleGuardMeta,
          attempt: 0,
          maxAttempts: 1,
          suppressUi: roleGuardMeta,
        },
      };
    }
    // 记录本轮最终发送给模型的内容概览，供“本轮发送了什么”预览使用（仅本次运行保留）
    try {
      const preparedText = lastUserIndex >= 0 ? String(effectiveHistory[lastUserIndex]?.content || '') : '';
      const originalText = lastUserIndex >= 0 ? String(history[lastUserIndex]?.content || '') : '';
      const preview = {
        at: stamp(),
        source,
        providerName: provider.name || '',
        providerKind: provider.kind || '',
        providerBaseUrl: provider.baseUrl || '',
        model: options.model || '',
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        personaName: personaObj?.name || '',
        presetName: preset?.name || '',
        presetEntries: (preset?.entries || []).map((entry) => ({ name: entry.name || '未命名条目', enabled: entry.enabled !== false })),
        presetChars: String(presetPromptOf(preset) || '').length,
        worldInfo,
        worldInfoMatches: (worldbookDetail.matches || []).map((item) => ({
          bookId: item.bookId, bookName: item.bookName, entryId: item.entryId, entryName: item.entryName,
          mode: item.mode, keywords: item.keywords || [], secondaryKeys: item.secondaryKeys || [], chars: item.chars, tokens: item.tokens, via: item.via || '',
        })),
        worldInfoSkipped: (worldbookDetail.skipped || [])
          .filter((item) => item.reason === 'budget' || item.reason === 'secondary-missing')
          .slice(0, 80)
          .map((item) => ({ bookName: item.bookName, entryName: item.entryName, reason: item.reason, tokens: item.tokens || 0 })),
        worldInfoStats: {
          scannedDepth: worldbookDetail.scannedDepth,
          recursiveScanning: worldbookDetail.recursiveScanning,
          budgetTokens: worldbookDetail.budgetTokens,
          usedTokens: worldbookDetail.usedTokens,
          totalChars: worldbookDetail.totalChars,
          matches: (worldbookDetail.matches || []).length,
          skippedBudget: (worldbookDetail.skipped || []).filter((item) => item.reason === 'budget').length,
          bookStats: (worldbookDetail.bookStats || []).map((item) => ({
            bookName: item.bookName, scanDepth: item.scanDepth, budgetTokens: item.budgetTokens,
            scanDepthOverridden: item.scanDepthOverridden, budgetOverridden: item.budgetOverridden,
          })),
          scanDepthMixed: Boolean(worldbookDetail.scanDepthMixed),
          budgetMixed: Boolean(worldbookDetail.budgetMixed),
        },
        worldBooks: scopedWorldBooks.map((book) => ({ name: book.name || '未命名世界书', enabled: book.enabled !== false, entries: (book.entries || []).filter((entry) => entry.enabled !== false).length })),
        memories: memories || '',
        longMemory,
        regexRules: (stNow.regexRules || []).map((rule) => ({ name: rule.name || '未命名规则', enabled: rule.enabled !== false })),
        imageGen: imageGen ? { count: imageGen.count, promptMode: imageGen.promptMode, imageRuleSource: imageGen.imageRuleSource, characters: (imageGen.appearances || []).map((item) => item.name), storyStage: imageGen.storyState?.stage || '', appearanceNames: Object.keys(appearanceArchive?.characters || {}) } : null,
        imageProviderName: imageProvider?.name || '',
        imageProviderModel: imageProvider?.model || '',
        imageWorkflowName: imageWorkflow?.name || '',
        historyCount: history.length,
        recentCount: recentHistory.length,
        promptBudget,
        pluginPreparedText: preparedText !== originalText ? preparedText : '',
        messages: messages.map((item) => ({ role: item.role || 'user', content: String(item.content ?? '') })),
      };
      requestPreviewsRef.current.set(`${messageId}:${versionIndex}`, preview);
      if (requestPreviewsRef.current.size > 40) {
        const firstKey = requestPreviewsRef.current.keys().next().value;
        if (firstKey !== undefined) requestPreviewsRef.current.delete(firstKey);
      }
      // 随助手消息版本持久化一份精简快照，重启/切换版本后仍能查看各版本当时发送给模型的内容
      const persistedSnapshot = compactRequestSnapshot(preview);
      setState((old) => ({
        ...old,
        sessions: old.sessions.map((s) => (s.id !== sid ? s : {
          ...s,
          messages: s.messages.map((m) => (m.id === messageId ? {
            ...m,
            requestSnapshot: persistedSnapshot,
            versions: (m.versions || []).map((v, idx) => (idx === versionIndex ? { ...v, requestSnapshot: persistedSnapshot } : v)),
          } : m)),
        })),
      }));
    } catch { /* 预览失败不影响发送 */ }
    if (activeRef.current?.requestId !== requestId) return;
    window.mingle.startChat(requestId, provider, messages, options).catch((error) => {
      if (activeRef.current?.requestId !== requestId) return;
      activeRef.current = null; busyRef.current = false; setBusy(false); setStreamingMessageId('');
      if (deltaTimerRef.current) { clearTimeout(deltaTimerRef.current); deltaTimerRef.current = null; }
      const message = String(error?.message || error || '请求失败');
      setState((old) => ({
        ...old,
        sessions: old.sessions.map((item) => (item.id !== sid ? item : {
          ...item,
          messages: item.messages.map((entry) => (entry.id !== messageId ? entry : {
            ...entry,
            streaming: false,
            error: message,
            versions: (entry.versions || []).map((version, index) => (index === versionIndex ? { ...version, content: version.content || '' } : version)),
          })),
        })),
      }));
      setToast(`请求失败：${message}`, 'error');
      pluginHost.emit('generation:error', { type: 'generation:error', generationId: requestId, chatId: tavoChatId(sid), source, error: { code: 'ipc_failed', message } });
    });
  }

  async function submitMessage(rawText, opts = {}) {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      let content = String(rawText ?? textRef.current).trim() || (attachmentsRef.current.length ? '请阅读我附上的文件内容。' : '');
      if (busyRef.current) { setToast({ message: '当前对话正在生成回复，请等待完成或先停止生成。', type: 'info', duration: 3000 }); return; }
      if (!content) return;
      const session = opts.session || currentRef.current;
      if (!session) return;
      if (!(stateRef.current.personas || []).length) {
        setPendingCharacterImport(true);
        openSettings('characters');
        setToast('先新建或导入一个角色卡，再开始对话。', 'error');
        return;
      }
      if (!opts.skipInputHook) {
        const beforeEvent = {
          type: 'input:beforeSend', chatId: tavoChatId(session.id), source: opts.source || 'ui', text: content,
          cancelled: false, cancelReason: '',
          cancel(reason = '') { this.cancelled = true; this.cancelReason = String(reason || ''); },
        };
        await pluginHost.runHook('input:beforeSend', beforeEvent);
        if (beforeEvent.cancelled) return;
        if (typeof beforeEvent.text === 'string') content = beforeEvent.text.trim();
        if (!content) return;
      }
      const provider = resolveChatProvider(stateRef.current, session);
      if (!provider) { openSettings('models', 'chat-api'); setToast('先添加一个聊天模型接口，再开始对话。', 'error'); return; }
      const personaObj = resolvePersona(stateRef.current, session);
      const attachmentsNow = Array.isArray(opts.preserveAttachments) ? opts.preserveAttachments.slice() : (opts.keepAttachments ? [] : attachmentsRef.current.slice());
      const user = { id: id(), role: 'user', content, createdAt: stamp(), ...(attachmentsNow.length ? { attachments: attachmentsNow } : {}) };
      const base = opts.history || session.messages.filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'error');
      // T39 发送前预算预检：默认阻止超预算发送，必须由用户显式点击「仍然发送 / 裁剪历史并发送」。
      if (!opts.allowOverBudget) {
        try {
          const projection = buildChatPromptProjection({
            st: stateRef.current,
            session,
            persona: personaObj,
            history: base
              .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
              .map((m) => ({ role: m.role, content: String(m.content || ''), ...(Array.isArray(m.attachments) && m.attachments.length ? { attachments: m.attachments } : {}) })),
            draftText: content,
            attachments: attachmentsNow,
          });
          const precheck = projection ? summarizePreSendBudget(projection.budget) : null;
          if (precheck?.blocked) {
            setComposerPanel('token');
            setToast({ message: precheck.message, type: 'warning', duration: 6000 });
            return;
          }
        } catch { /* 预检异常不阻塞发送；beginStream 仍会按预算自动裁剪历史 */ }
      }
      const history = [...base, user];
      const model = session.model || provider.model;
      const placeholder = { id: id(), role: 'assistant', content: '', createdAt: stamp(), model, ...personaAuthorFields(personaObj), versions: [{ content: '', createdAt: stamp(), model }], versionIndex: 0, streaming: true };
      const title = session.title === '新对话' ? (content.slice(0, 24) || session.title) : session.title;
      stickRef.current = true;
      setAtBottom(true);
      textRef.current = '';
      attachmentsRef.current = [];
      draftsRef.current.delete(session.id);
      persistDraftsToStorage();
      setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id === session.id ? { ...item, title, messages: [...history, placeholder], updatedAt: stamp() } : item)) }));
      setText(''); setAttachments([]);
      if (firstRunChatActiveRef.current && firstRunSessionIdRef.current === session.id) completeFirstRunChat();
      beginStream({ sid: session.id, messageId: placeholder.id, versionIndex: 0, provider, personaObj, history, source: opts.source || 'reply' });
      pluginHost.emit('input:afterSend', { type: 'input:afterSend', text: content, chatId: tavoChatId(session.id), source: opts.source || 'ui' });
    } finally {
      submittingRef.current = false;
    }
  }

  function sendMessage(event) {
    event?.preventDefault();
    submitMessage();
  }

  /** T39 预检动作：换轻量预设（打开预设列表，列表直接显示体积/token）。 */
  function openLighterPreset() {
    try { setLibraryTab('presets'); openSettings('presets'); } catch { /* ignore */ }
    setToast(`换用体积更小的轻量预设可降低固定块 token 占用（${TOKEN_ESTIMATE_NOTE}）。`, 'info');
  }

  /** T39 预检动作：用户显式确认后发送（“裁剪历史并发送”与“仍然发送”都会跳过发送前阻止；beginStream 仍按预算自动裁剪历史）。 */
  function sendWithTokenOverride() {
    submitMessage(undefined, { allowOverBudget: true });
  }

  function stopGeneration() {
    const active = activeRef.current;
    if (active) window.mingle.cancelChat(active.requestId);
  }

  function regenerate(message) {
    if (busyRef.current) return;
    const session = currentRef.current;
    if (!session) return;
    const provider = resolveChatProvider(stateRef.current, session);
    if (!provider) { openSettings('models', 'chat-api'); setToast('先添加一个聊天模型接口，再开始对话。', 'error'); return; }
    const personaObj = resolvePersona(stateRef.current, session);
    const index = session.messages.findIndex((item) => item.id === message.id);
    if (index < 0) return;
    const historyBefore = session.messages.slice(0, index).filter((m) => m.role === 'user' || m.role === 'assistant');
    const model = session.model || provider.model;
    let updatedMessage;
    if (message.role === 'error' || message.role === 'user') {
      updatedMessage = { id: id(), role: 'assistant', content: '', createdAt: stamp(), model, ...personaAuthorFields(personaObj), versions: [{ content: '', createdAt: stamp(), model }], versionIndex: 0, streaming: true };
    } else {
      const versions = [...(message.versions?.length ? message.versions : [{ content: message.content || '', createdAt: message.createdAt || stamp(), model: '' }]), { content: '', createdAt: stamp(), model }];
      updatedMessage = { ...message, ...personaAuthorFields(personaObj), content: '', reasoning: '', createdAt: stamp(), model, versions, versionIndex: versions.length - 1, streaming: true, error: undefined, stopped: undefined, truncated: undefined, imageExpected: undefined, imageShortfall: undefined };
    }
    const messages = [...session.messages.slice(0, index), updatedMessage];
    const targetVersionIndex = message.role === 'error' || message.role === 'user' ? 0 : (updatedMessage.versionIndex ?? 0);
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id === session.id ? { ...item, messages, updatedAt: stamp() } : item)) }));
    beginStream({ sid: session.id, messageId: updatedMessage.id, versionIndex: targetVersionIndex, provider, personaObj, history: historyBefore, source: 'regeneration' });
  }

  function switchVersion(message, nextIndex) {
    const session = currentRef.current;
    if (!session || message.streaming) return;
    const versions = message.versions || [];
    if (!versions.length) return;
    const index = Math.min(Math.max(0, nextIndex), versions.length - 1);
    if (index === (message.versionIndex ?? 0)) return;
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((s) => (s.id === session.id ? { ...s, messages: s.messages.map((m) => (m.id === message.id ? { ...m, versionIndex: index, content: versions[index].content, reasoning: versions[index].reasoning || '', model: versions[index].model || m.model } : m)) } : s)),
    }));
  }

  function beginEditMessage(message) {
    if (busyRef.current) return;
    setEditingMessageId(message.id);
    setEditingMessageText(message.content);
  }

  async function saveEditedMessage(message) {
    const content = editingMessageText.trim();
    if (!content) { setToast('消息内容不能为空。', 'error'); return; }
    const session = currentRef.current;
    if (!session) return;
    const index = session.messages.findIndex((item) => item.id === message.id);
    if (index < 0) return;
    const following = session.messages.slice(index + 1).filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'error');
    if (following.length > 1 || following.some((m) => m.role === 'user')) {
      const ok = await confirmDialog({
        title: '编辑并重发',
        message: `编辑并重发会删除这条消息之后的 ${following.length} 条消息，并重新生成回复。`,
        confirmLabel: '删除并重发',
        danger: true,
      });
      if (!ok) return;
    }
    const before = session.messages.slice(0, index);
    const original = session.messages[index];
    setEditingMessageId(''); setEditingMessageText('');
    submitMessage(content, {
      session: { ...session, messages: before },
      history: before,
      keepAttachments: true,
      preserveAttachments: Array.isArray(original?.attachments) ? original.attachments : [],
    });
  }

  function deleteMessage(message) {
    if (busyRef.current && message.streaming) return;
    const session = currentRef.current;
    if (!session) return;
    const sessionIdValue = session.id;
    const index = session.messages.findIndex((item) => item.id === message.id);
    if (index < 0) return;
    const removed = structuredClone(session.messages[index]);
    setState((old) => ({ ...old, sessions: old.sessions.map((item) => (item.id === sessionIdValue ? { ...item, messages: item.messages.filter((m) => m.id !== removed.id), updatedAt: stamp() } : item)) }));
    setToast({
      message: '已删除一条消息。',
      type: 'info',
      duration: 7000,
      actionLabel: '撤销',
      onAction: () => {
        setState((old) => ({
          ...old,
          sessions: old.sessions.map((item) => {
            if (item.id !== sessionIdValue || item.messages.some((m) => m.id === removed.id)) return item;
            const messages = [...item.messages];
            messages.splice(Math.min(index, messages.length), 0, removed);
            return { ...item, messages, updatedAt: stamp() };
          }),
        }));
        setToast('已恢复被删除的消息。');
      },
    });
  }

  function continueGeneration(message, options = {}) {
    if (busyRef.current) return;
    const session = currentRef.current;
    if (!session || !message) return;
    const provider = resolveChatProvider(stateRef.current, session);
    if (!provider) { openSettings('models', 'chat-api'); setToast('先添加一个对话模型接口，再开始对话。', 'error'); return; }
    const personaObj = resolvePersona(stateRef.current, session);
    const index = session.messages.findIndex((item) => item.id === message.id);
    if (index < 0) return;
    const versionIndex = message.versionIndex ?? 0;
    const skipAux = Boolean(options.skipAux);
    const rawMessageContent = String(message.content || '');
    const cleanedContent = skipAux ? stripIncompleteAuxTail(rawMessageContent) : rawMessageContent;
    const instructionText = skipAux
      ? '请从正文停下的地方继续写故事：不要补完未完成的辅助标签（如手机/状态栏/沙盘标签），也不要重新输出一整轮开场；不要重复已经写过的正文，不要加开场说明，直接从断点继续输出正文。如果必须重新使用预设格式，只输出新增的正文和必要标签。'
      : '请紧接着你上一条回复的最后一个字符继续写：不要从头重写整段回复，不要重复已经输出过的剧情，不要重新输出已经输出过的 <tuiyan>、<ztl>、<zw>、<mph_actor_v1> 等区块；如果上一条停在某个标签内部，就继续写完该标签的内容并正常闭合，然后从断点接着写。不要加开场说明，直接输出续写内容。';
    const instruction = { id: id(), role: 'user', createdAt: stamp(), hidden: true, content: instructionText };
    const historyMessage = skipAux ? {
      ...message,
      content: cleanedContent,
      versions: (message.versions?.length ? message.versions : [{ content: rawMessageContent, createdAt: message.createdAt, model: message.model }]).map((v, i) => (i === versionIndex ? { ...v, content: cleanedContent } : v)),
    } : message;
    const history = [...session.messages.slice(0, index), historyMessage, instruction];
    stickRef.current = true;
    setAtBottom(true);
    // 不新建助手气泡，直接在原消息断点处继续累加内容；跳过旧标签时先移除未完成的辅助块
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((item) => (item.id !== session.id ? item : {
        ...item,
        messages: item.messages.map((m) => (m.id !== message.id ? m : {
          ...m,
          ...(skipAux ? {
            content: cleanedContent,
            versions: (m.versions?.length ? m.versions : [{ content: rawMessageContent, createdAt: m.createdAt, model: m.model }]).map((v, i) => (i === versionIndex ? { ...v, content: cleanedContent } : v)),
          } : {}),
          streaming: true,
          stopped: undefined,
          truncated: undefined,
          filtered: undefined,
          error: undefined,
          imageShortfall: undefined,
        })),
        updatedAt: stamp(),
      })),
    }));
    beginStream({ sid: session.id, messageId: message.id, versionIndex, provider, personaObj, history, source: 'continuation', appendMode: true, baseContentOverride: skipAux ? cleanedContent : null });
  }

  async function fillMissingImages(message) {
    if (imageFillBusyId || busyRef.current) return;
    const session = currentRef.current;
    if (!session || !message) return;
    const stNow = stateRef.current;
    // D02：提示词测试模式下“补图”也只会白等图片，直接提示先关掉 dryRun。
    if (Boolean(window.mingle?.devTools) && stNow.settings.imageDryRun === true) {
      setToast('提示词测试模式（imageDryRun）下不出图；要真出图请先关掉 dryRun。', 'info');
      return;
    }
    const provider = resolveChatProvider(stNow, session);
    if (!provider) { openSettings('models', 'chat-api'); setToast('先添加一个对话模型接口，再补图。', 'error'); return; }
    const imageProvider = resolveImageProvider(stNow);
    const imageWorkflow = imageProvider?.kind === 'comfyui'
      ? (stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null)
      : null;
    const canImage = Boolean(imageProvider) && (imageProvider.kind !== 'comfyui' || Boolean(imageWorkflow) || Boolean(imageProvider.workflow));
    if (!canImage) { openSettings('image'); setToast('先配置可用的生图接口，再补图。', 'error'); return; }
    const promptProblem = workflowPromptProblem(imageWorkflow);
    if (promptProblem) { setToast(promptProblem, 'warning'); return; }
    const versionIndex = message.versionIndex ?? 0;
    const existingBlocks = message.versions?.[versionIndex]?.images || [];
    const expected = Number(message.imageShortfall?.expected || message.imageExpected || 0);
    const actual = existingBlocks.length;
    const missing = expected - actual;
    if (missing <= 0) { setToast('本轮图片数量已满足要求。', 'info'); return; }
    setImageFillBusyId(message.id);
    try {
      const personaObj = resolvePersona(stNow, session);
      const fillArchiveKey = personaObj?.id || session?.personaId || '';
      const fillArchive = fillArchiveKey ? archiveWithSessionPresent(stNow.appearanceArchives?.[fillArchiveKey] || null, session.id) : null;
      const index = session.messages.findIndex((item) => item.id === message.id);
      const history = session.messages.slice(0, index + 1)
        .map((item) => ({ role: item.role, content: String(item.content || '') }))
        .filter((item) => item.role === 'user' || item.role === 'assistant');
      // 补图请求用精简直连请求：不注入长预设/世界书，避免新世界书的旧 <image> 格式把模型带偏
      const recentHistory = history.slice(-8).map((item) => ({
        role: item.role,
        content: stripImageBlocks(item.content),
      }));
      // 补图发生在回复之后：优先用当前回复正文（history 最后一条）+ 最近几条上下文判断阶段。
      const fillStoryText = storyContextTextOf(history, 4, 2400);
      const fillStoryState = detectStoryState(fillStoryText);
      const fillWorkflow = imageProvider.kind === 'comfyui'
        ? (stNow.workflows.find((item) => item.id === stNow.settings.activeWorkflowId) || null)
        : null;
      // T35：补图指令来源；worldbook（默认）只补新格式 img 块，software 回退旧 T29/T33 行为。
      const imageRuleSource = normalizeImageRuleSource(stNow.settings.imageRuleSource);
      let validBlocks = [];
      let lastError = '';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const needNow = missing - validBlocks.length;
        if (needNow <= 0) break;
        const summaryBlocks = [...existingBlocks, ...validBlocks];
        const existingSummary = summaryBlocks.map((block, blockIndex) => `${blockIndex + 1}. ${block.title || '图片'}`).join('；');
        const fillInstruction = buildImageFillInstruction({
          missing: needNow, expected, actual: actual + validBlocks.length,
          appearances: collectCharacterAppearances(scopedWorldBooksForPersona(stNow.worldBooks, personaObj, stNow.personas), stNow.settings),
          promptMode: normalizeImagePromptMode(stNow.settings.imagePromptMode),
          realism: isRealisticWorkflow(fillWorkflow),
          styleExamples: [...existingBlocks, ...validBlocks].map((block) => block.prompt).filter(Boolean),
          rule: normalizeImageRule(stNow.settings.imageRule),
          imageRuleSource,
          storyState: fillStoryState,
          ...(fillArchive ? { appearanceArchive: fillArchive } : {}),
        })
          + (existingSummary ? `\n- 已生成的图片（不要重复标题和画面）：${existingSummary}。` : '')
          // T35：worldbook 模式下不再追加 T29/T33 文案（至少 10 个英文标签、stage、旧 <image> 禁令等）；
          // 这些补充只保留给 software 回退路径。
          + (imageRuleSource === 'software'
            ? '\n- 每个代码块必须有非空 title 和完整剧情 prompt（场景+动作/互动+景别），不要大头照/证件照；至少 10 个英文标签，不要用 HTML 标签。'
              + '\n- 严格只输出 ```img 代码块：每个代码块一行 JSON，格式 {"title":"短标题","stage":"阶段","characters":["角色名"],"prompt":"英文提示词"}（"stage" 可选，填中文或英文阶段名）；不要使用 <image> 标签、Danbooru 标签列表或其它格式。'
            : '');
        const historyForAttempt = attempt === 0 ? recentHistory : recentHistory.slice(-3);
        const messages = [
          {
            role: 'system',
            content: '你是生图提示词补全器。只输出用户要求的 ```img 代码块（每个代码块一行 JSON），不要写剧情正文、解释、列表或任何其它格式。'
              + (attempt > 0 ? '上一次输出没有可用的 ```img JSON 代码块；这一次必须输出带 title 的完整剧情画面提示词，只输出 ```img 代码块。' : ''),
          },
          ...historyForAttempt,
          { role: 'user', content: fillInstruction },
        ];
        const res = await window.mingle.completeChat(provider, messages, {
          model: session.model || provider.model,
          temperature: 0.4,
          maxTokens: Math.min(Number(session.maxTokens || stNow.settings.maxTokens || 8000) || 8000, 8000),
        });
        if (!res?.ok || !String(res.content || '').trim()) {
          lastError = res?.error || '补图请求没有返回内容。';
          continue;
        }
        if (looksLikeImageRefusal(String(res.content))) {
          lastError = '模型拒绝补图，已停止自动补图。';
          break;
        }
        const found = parseImageFillBlocks(String(res.content))
          .map(sanitizeImageFillBlock)
          .filter(Boolean);
        for (const block of found) {
          if (validBlocks.length >= missing) break;
          if (validBlocks.some((item) => item.prompt === block.prompt && item.title === block.title)) continue;
          validBlocks.push(block);
        }
      }
      if (!validBlocks.length) throw new Error(lastError || 'AI 没有返回可用的图片提示词。');
      const parsed = validBlocks.slice(0, missing).map((item) => {
        // T34：补图同样按档案做无衣物清理；不再拼接旧固定外观前缀。
        const nudity = enforceNudityInPrompt(item.prompt, item.characters, fillArchive);
        const resolved = resolveStoryState({ aiStage: item.stage, text: fillStoryText });
        const appearanceNames = resolveAppearanceNames(fillArchive, item.characters, { fallbackPresent: true });
        return {
          ...item,
          prompt: nudity.prompt,
          promptMode: 'tags',
          ...(appearanceNames.length ? { appearanceNames } : {}),
          storyStage: storyStageMetaOf(resolved),
        };
      });
      if (!parsed.length) throw new Error('AI 没有返回可用的图片提示词。');
      const [width, height] = normalizeImageSizeForProvider(imageProvider, stNow.settings.defaultImageSize || '1024x1024').split('x').map(Number);
      const newBlocks = [];
      const tasks = [];
      for (const item of parsed) {
        const blockId = id();
        const taskId = id();
        const cacheScope = `${session.id}:${message.id}:${blockId}`;
        const rawParams = chatImageParamsOf(item, width, height);
        const locked = applyRealismLock(item.prompt, rawParams.negativePrompt, isRealisticWorkflow(imageWorkflow));
        item.prompt = locked.prompt;
        const itemParams = { ...rawParams, negativePrompt: locked.negativePrompt };
        const blockIndex = actual + newBlocks.length;
        newBlocks.push({
          id: blockId, messageId: message.id, versionIndex, blockIndex, cacheScope,
          title: item.title, think: item.think, prompt: item.prompt, taskId, status: 'queued',
          characters: Array.isArray(item.characters) ? item.characters : [], promptMode: item.promptMode || 'tags',
          ...(item.storyStage ? { storyStage: item.storyStage } : {}),
          ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
          upscaleEnabled: stNow.settings.imageUpscaleEnabled !== false,
          width: itemParams.width, height: itemParams.height,
          providerId: imageProvider.id, providerName: imageProvider.name,
          workflowId: imageWorkflow?.id || '', workflowName: imageWorkflow?.name || '', workflowStamp: imageWorkflow?.updatedAt || '',
          model: imageProvider.model || '', loras: imageWorkflow ? activeWorkflowLoras(imageWorkflow) : [],
          negativePrompt: itemParams.negativePrompt,
          ...(itemParams.seed !== undefined ? { seed: itemParams.seed } : {}),
        });
        tasks.push({
          id: taskId, prompt: item.prompt, negativePrompt: itemParams.negativePrompt,
          characters: Array.isArray(item.characters) ? item.characters : [], promptMode: item.promptMode || 'tags',
          ...(item.storyStage ? { storyStage: item.storyStage } : {}),
          ...(item.appearanceNames ? { appearanceNames: item.appearanceNames } : {}),
          upscaleEnabled: stNow.settings.imageUpscaleEnabled !== false,
          width: itemParams.width, height: itemParams.height, seed: itemParams.seed, cacheScope,
          ...(itemParams.seedMode ? { seedMode: itemParams.seedMode } : {}),
          providerId: imageProvider.id, providerName: imageProvider.name, workflowId: imageWorkflow?.id || '', workflowName: imageWorkflow?.name || '',
          workflowStamp: imageWorkflow?.updatedAt || '', model: imageProvider.model || '', loras: imageWorkflow ? activeWorkflowLoras(imageWorkflow) : [],
          status: 'queued', progress: '排队中', error: '', createdAt: stamp(),
          chat: { sessionId: session.id, messageId: message.id, versionIndex, blockId },
        });
      }
      const nextActual = actual + newBlocks.length;
      const rawNewBlocks = newBlocks.map((block) => {
        const data = { title: block.title || '', characters: Array.isArray(block.characters) ? block.characters : [], prompt: block.prompt };
        if (block.storyStage?.stage) data.stage = block.storyStage.stage;
        if (block.negativePrompt) data.negativePrompt = block.negativePrompt;
        if (block.width && block.height) { data.width = block.width; data.height = block.height; }
        if (block.seed !== undefined) data.seed = block.seed;
        return '```img\n' + JSON.stringify(data) + '\n```';
      });
      const merged = mergeBlocksIntoStory(message.content || '', rawNewBlocks);
      let orderedBlocks = [];
      if (merged.order.length) {
        orderedBlocks = merged.order.map((label) => {
          const [kind, indexValue] = String(label).split(':');
          return kind === 'existing' ? existingBlocks[Number(indexValue)] : newBlocks[Number(indexValue)];
        }).filter(Boolean);
      }
      for (const block of [...existingBlocks, ...newBlocks]) {
        if (block && !orderedBlocks.includes(block)) orderedBlocks.push(block);
      }
      orderedBlocks = orderedBlocks.map((block, indexValue) => ({ ...block, blockIndex: indexValue }));
      const needReview = stNow.settings.imagePromptConfirm !== false && tasks.length > 0;
      if (needReview) for (const block of newBlocks) block.status = 'awaiting';
      setState((old) => ({
        ...old,
        sessions: old.sessions.map((item) => (item.id !== session.id ? item : {
          ...item,
          messages: item.messages.map((m) => {
            if (m.id !== message.id) return m;
            const versions = (m.versions || []).map((version, indexValue) => (
              indexValue !== versionIndex ? version : { ...version, content: merged.content, images: orderedBlocks }
            ));
            return {
              ...m,
              content: merged.content,
              versions,
              imageShortfall: nextActual < expected ? { expected, actual: nextActual, at: stamp() } : undefined,
            };
          }),
          updatedAt: stamp(),
        })),
        imageTasks: needReview ? old.imageTasks : trimImageTasks([...old.imageTasks, ...tasks]),
      }));
      if (needReview) {
        setImagePromptDialog({
          kind: 'pending',
          sessionId: session.id,
          messageId: message.id,
          versionIndex,
          tasks,
          items: tasks.map((task) => {
            const block = newBlocks.find((item) => item.id === task.chat?.blockId);
            return {
              blockId: task.chat?.blockId || block?.id || id(),
              title: block?.title || '生成的图片',
              prompt: task.prompt || block?.prompt || '',
              characters: Array.isArray(block?.characters) ? block.characters : (Array.isArray(task.characters) ? task.characters : []),
              width: Number(task.width || block?.width) || 1024,
              height: Number(task.height || block?.height) || 1024,
            };
          }),
        });
        setToast(`已补出 ${newBlocks.length} 张图的提示词，请确认后生成。`, 'info');
      } else {
        setToast(`已补齐 ${newBlocks.length} 张图的提示词，正在生成。`);
      }
    } catch (error) {
      setToast(`补齐图片失败：${error?.message || error}`, 'error');
    } finally {
      setImageFillBusyId('');
    }
  }

  function chooseChatOption(option) {
    if (!option || busyRef.current) return;
    if (option.custom) {
      setToast('请在输入框写下你的自定义行动，然后发送。', 'info');
      requestAnimationFrame(() => document.querySelector('.composer textarea')?.focus());
      return;
    }
    const content = String(option.text || '').trim();
    if (content) submitMessage(content);
  }

  function openBlockImageEdit(message, stateBlock) {
    if (!message || !stateBlock?.id) return;
    setImagePromptDialog({
      kind: 'block',
      sessionId: currentRef.current?.id || '',
      messageId: message.id,
      versionIndex: message.versionIndex ?? 0,
      blockId: stateBlock.id,
      force: true,
      includeOption: false,
      items: [{
        blockId: stateBlock.id,
        title: stateBlock.title || '生成的图片',
        prompt: stateBlock.prompt || '',
        characters: Array.isArray(stateBlock.characters) ? stateBlock.characters : [],
        width: Number(stateBlock.width) || 1024,
        height: Number(stateBlock.height) || 1024,
      }],
    });
  }

  async function rewriteImagePrompt(item) {
    const st = stateRef.current;
    const session = currentRef.current;
    const provider = resolveChatProvider(st, session) || (st.providers || []).find((p) => p.type === 'chat');
    if (!provider) throw new Error('请先配置一个对话模型接口，才能让 AI 重写提示词。');
    // T34：改词重画时把当前外观档案约束交给 AI，保留稳定特征与无衣物状态。
    const archivePersona = resolvePersona(st, session);
    const archive = archivePersona?.id ? (st.appearanceArchives?.[archivePersona.id] || null) : null;
    const appearanceConstraint = buildAppearanceImageConstraint(archive, { presentNames: Array.isArray(item.characters) ? item.characters : [] });
    const constraintText = appearanceConstraint
      ? `\n${appearanceConstraint}\n重写时必须保留档案里的稳定外观特征与当前衣服/无衣物状态；无衣物角色不得添加任何衣物/鞋袜/内衣标签。`
      : '';
    const res = await window.mingle.completeChat(provider, [
      { role: 'system', content: '你是专业的 AI 绘画提示词编辑。根据给出的画面标题和原提示词，将其改写为更清晰、更有画面感的英文生图提示词；保留原有主体、人数、场景与构图意图，补充光线、镜头、材质和氛围细节。只输出重写后的提示词本身，不要解释、不要编号、不要引号、不要代码块。' },
      { role: 'user', content: `画面标题：${item.title || '未命名'}\n原提示词：${item.prompt || ''}${constraintText}\n请重写一份提示词。` },
    ], { model: session?.model || provider.model, temperature: 0.8, maxTokens: 500 });
    if (!res?.ok || !String(res.content || '').trim()) throw new Error(res?.error || 'AI 没有返回重写后的提示词。');
    return String(res.content).trim().replace(/^```[a-z]*\n?|\n?```$/gi, '').trim();
  }

  async function transformStudioPrompt(actionId = 'rewrite') {
    if (studioPromptRewriting) return;
    if (!String(prompt || '').trim()) { setToast('先写一段画面描述，再让 AI 改写。', 'warning'); return; }
    const st = stateRef.current;
    const session = currentRef.current;
    const provider = resolveChatProvider(st, session) || (st.providers || []).find((p) => p.type === 'chat');
    if (!provider) { openSettings('models', 'chat-api'); setToast('先配置一个对话模型接口，才能让 AI 改写提示词。', 'error'); return; }
    const actionLabels = { polish_en: '润色成英文标签', shorten: '缩短标签', expand: '扩写标签', rewrite: '重写标签' };
    const sourcePrompt = String(prompt || '').trim();
    setStudioPromptRewriting(true);
    setStudioPromptBusyAction(actionId);
    try {
      const res = await window.mingle.completeChat(provider, [
        { role: 'system', content: aiPromptInstruction(actionId) },
        { role: 'user', content: `原始画面描述：${sourcePrompt}\n请按要求输出改写后的英文生图提示词。` },
      ], {
        model: session?.model || provider.model,
        temperature: 0.8,
        maxTokens: actionId === 'expand' ? 700 : 500,
      });
      if (!res?.ok || !String(res.content || '').trim()) throw new Error(res?.error || 'AI 没有返回改写后的提示词。');
      const rewritten = String(res.content).trim().replace(/^```[a-z]*\n?|\n?```$/gi, '').trim();
      if (!rewritten) throw new Error('AI 返回了空提示词。');
      const latestPrompt = String(studioPromptRef.current || '').trim();
      if (latestPrompt !== sourcePrompt) {
        setToast('等待 AI 改写期间提示词已被修改，未覆盖当前输入；可重新点击改写。', 'warning');
        return;
      }
      setPrompt(rewritten);
      setState((old) => {
        const prev = Array.isArray(old.settings.recentPrompts) ? old.settings.recentPrompts : [];
        const next = [rewritten, ...prev.filter((item) => item !== rewritten)].slice(0, 10);
        return { ...old, settings: { ...old.settings, recentPrompts: next } };
      });
      setToast(`AI 已${actionLabels[actionId] || '改写提示词'}。`);
    } catch (error) {
      setToast(`AI 改写提示词失败：${error?.message || error}`, 'error');
    } finally {
      setStudioPromptRewriting(false);
      setStudioPromptBusyAction('');
    }
  }
  async function rewriteStudioPrompt() { return transformStudioPrompt('rewrite'); }

  function confirmImagePromptDialog(updatedItems, options = {}) {
    const dialog = imagePromptDialog;
    if (!dialog) return;
    const skipNext = Boolean(options.skipNext);
    const cleanItems = (Array.isArray(updatedItems) ? updatedItems : []).map((item) => ({
      ...item,
      title: String(item.title || '').trim() || '生成的图片',
      prompt: String(item.prompt || '').trim(),
      width: snapImageDimension(Number(item.width) || 1024),
      height: snapImageDimension(Number(item.height) || 1024),
    })).filter((item) => item.prompt);
    if (!cleanItems.length) { setToast('提示词不能为空。', 'error'); return; }
    // T34：用户确认前若改过提示词，按当前档案再做一次无衣物清理（只清理全 nude 的图）。
    const stForDialog = stateRef.current;
    const dialogSession = stForDialog.sessions.find((s) => s.id === dialog.sessionId) || currentRef.current;
    const dialogPersona = resolvePersona(stForDialog, dialogSession);
    const dialogArchiveRaw = dialogPersona?.id ? (stForDialog.appearanceArchives?.[dialogPersona.id] || null) : null;
  const dialogArchive = archiveWithSessionPresent(dialogArchiveRaw, imagePromptDialog?.sessionId || current?.id || '');
    const taskByBlockId = new Map((dialog.tasks || []).map((task) => [task.chat?.blockId, task]));
    const finalItems = dialog.kind === 'pending'
      ? cleanItems.map((item) => {
        const task = taskByBlockId.get(item.blockId);
        const nudity = enforceNudityInPrompt(item.prompt, task?.characters, dialogArchive);
        return nudity.changed ? { ...item, prompt: nudity.prompt } : item;
      })
      : cleanItems;
    if (dialog.kind === 'block') {
      const item = finalItems[0];
      const session = stateRef.current.sessions.find((s) => s.id === dialog.sessionId) || currentRef.current;
      const message = session?.messages.find((m) => m.id === dialog.messageId);
      const block = message?.versions?.[dialog.versionIndex]?.images?.find((b) => b.id === dialog.blockId);
      setImagePromptDialog(null);
      if (!message || !block) { setToast('找不到要重画的图片块。', 'error'); return; }
      retryChatImage(message, { ...block, title: item.title, prompt: item.prompt, width: item.width, height: item.height }, true, item);
      if (skipNext) setState((old) => ({ ...old, settings: { ...old.settings, imagePromptConfirm: false } }));
      return;
    }
    const itemMap = new Map(finalItems.map((item) => [item.blockId, item]));
    const validTasks = (dialog.tasks || []).filter((task) => itemMap.has(task.chat?.blockId)).map((task) => {
      const item = itemMap.get(task.chat.blockId);
      return { ...task, title: item.title, prompt: item.prompt, width: item.width, height: item.height };
    });
    setState((old) => ({
      ...old,
      settings: skipNext ? { ...old.settings, imagePromptConfirm: false } : old.settings,
      imageTasks: trimImageTasks([...old.imageTasks, ...validTasks]),
      sessions: old.sessions.map((s) => {
        if (s.id !== dialog.sessionId) return s;
        return {
          ...s,
          messages: s.messages.map((m) => {
            if (m.id !== dialog.messageId) return m;
            const versions = (m.versions || []).map((v, index) => {
              if (index !== dialog.versionIndex) return v;
              return {
                ...v,
                images: (v.images || []).map((b) => {
                  const item = itemMap.get(b.id);
                  if (!item) return b;
                  const task = validTasks.find((entry) => entry.chat?.blockId === b.id);
                  return { ...b, title: item.title, prompt: item.prompt, width: item.width, height: item.height, status: 'queued', taskId: task?.id || b.taskId, error: undefined };
                }),
              };
            });
            return { ...m, versions };
          }),
        };
      }),
    }));
    setImagePromptDialog(null);
    setToast(`已确认 ${validTasks.length} 张配图，开始生成（会消耗生图额度/算力）。`, 'info');
  }

  function cancelImagePromptDialog() {
    const dialog = imagePromptDialog;
    if (!dialog) return;
    setImagePromptDialog(null);
    if (dialog.kind !== 'pending') return;
    const pendingIds = new Set((dialog.items || []).map((item) => item.blockId));
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((s) => {
        if (s.id !== dialog.sessionId) return s;
        return {
          ...s,
          messages: s.messages.map((m) => {
            if (m.id !== dialog.messageId) return m;
            return {
              ...m,
              versions: (m.versions || []).map((v, index) => (
                index !== dialog.versionIndex ? v : { ...v, images: (v.images || []).map((b) => (pendingIds.has(b.id) ? { ...b, status: 'cancelled', taskId: undefined, error: undefined } : b)) }
              )),
            };
          }),
        };
      }),
    }));
    setToast('已取消本轮配图，未消耗生图额度。', 'info');
  }

  function startSelectionRewrite(action) {
    const tool = selectionTool;
    if (!tool) return;
    selectionMenuOpenRef.current = true;
    const actionLabels = { expand: '扩写得更详细', shorten: '精简压缩', polish: '润色文笔', tone: '改得更口语自然', rewrite: '重新改写这一段' };
    setRewriteDialog({
      messageId: tool.messageId,
      original: tool.text,
      action,
      instruction: actionLabels[action] || '',
      result: '',
      busy: false,
      error: '',
    });
    setSelectionTool(null);
  }

  async function runRewriteDialog() {
    const dialog = rewriteDialog;
    if (!dialog || dialog.busy) return;
    const st = stateRef.current;
    const session = currentRef.current;
    const provider = resolveChatProvider(st, session) || (st.providers || []).find((p) => p.type === 'chat');
    if (!provider) { setToast('请先配置一个对话模型接口，才能做局部改写。', 'error'); return; }
    const actionLabels = { expand: '扩写得更详细', shorten: '精简压缩', polish: '润色文笔', tone: '改得更口语自然', rewrite: '重新改写这一段' };
    setRewriteDialog({ ...dialog, busy: true, error: '' });
    try {
      const res = await window.mingle.completeChat(provider, [
        { role: 'system', content: '你是中文小说润色编辑。只输出修改后的这一段文字，保持人称、时态和剧情事实不变；不要解释，不要加引号，不要重复上下文，不要输出标题。' },
        { role: 'user', content: `修改要求：${actionLabels[dialog.action] || '润色'}${dialog.instruction && dialog.instruction !== actionLabels[dialog.action] ? `；补充要求：${dialog.instruction}` : ''}\n\n原文：\n${dialog.original}` },
      ], { model: session?.model || provider.model, temperature: 0.8, maxTokens: Math.min(1400, Math.max(320, Math.ceil(dialog.original.length * 1.6))) });
      if (!res?.ok || !String(res.content || '').trim()) throw new Error(res?.error || 'AI 没有返回改写结果。');
      const result = String(res.content).trim().replace(/^```[a-z]*\n?|\n?```$/gi, '').trim();
      setRewriteDialog((cur) => (cur ? { ...cur, busy: false, result } : cur));
    } catch (error) {
      setRewriteDialog((cur) => (cur ? { ...cur, busy: false, error: error?.message || String(error) } : cur));
    }
  }

  function applyRewriteResult() {
    const dialog = rewriteDialog;
    if (!dialog?.result) return;
    const session = currentRef.current;
    if (!session) return;
    const message = session.messages.find((m) => m.id === dialog.messageId);
    if (!message) { setToast('找不到要改写的消息。', 'error'); return; }
    const versionIndex = message.versionIndex ?? 0;
    const versions = message.versions?.length ? message.versions : [{ content: message.content || '', createdAt: message.createdAt, model: message.model }];
    const raw = String(versions[versionIndex]?.content || message.content || '');
    let target = dialog.original;
    let pos = raw.indexOf(target);
    if (pos < 0) { target = target.trim(); pos = raw.indexOf(target); }
    if (pos < 0) {
      setRewriteDialog((cur) => (cur ? { ...cur, error: '无法在原文中精确定位这段选中文字（可能选中了 Markdown 渲染后的文本）。可以重新选择更短的一段，或直接把改写结果复制过去。' } : cur));
      return;
    }
    const nextContent = raw.slice(0, pos) + dialog.result + raw.slice(pos + target.length);
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((s) => (s.id !== session.id ? s : {
        ...s,
        messages: s.messages.map((m) => {
          if (m.id !== dialog.messageId) return m;
          const nextVersions = (m.versions?.length ? m.versions : [{ content: m.content || '', createdAt: m.createdAt, model: m.model }]).map((v, index) => (index === versionIndex ? { ...v, content: nextContent } : v));
          return { ...m, content: nextContent, versions: nextVersions, versionIndex };
        }),
        updatedAt: stamp(),
      })),
    }));
    setRewriteDialog(null);
    setToast('已用 AI 改写结果替换选中文字。');
  }

  function saveQuickPrompts(list) {
    const clean = (Array.isArray(list) ? list : []).map((item) => String(item || '').trim()).filter(Boolean).slice(0, 20);
    setState((old) => ({ ...old, settings: { ...old.settings, quickPrompts: clean } }));
    setQuickPromptEditorOpen(false);
    setToast(clean.length ? `已保存 ${clean.length} 条快捷指令。` : '已清空快捷指令。');
  }

  function cancelAllImageTasks() {
    const tasks = stateRef.current.imageTasks || [];
    const active = tasks.filter((task) => task.status === 'queued' || task.status === 'running');
    if (!active.length) { setToast('没有进行中的生图任务。', 'info'); return; }
    let running = 0;
    for (const task of active) {
      if (task.status === 'queued') {
        updateTask(task.id, { status: 'cancelled', progress: '已取消' });
        patchChatBlock(task, { status: 'cancelled' });
      } else { running += 1; window.mingle.cancelImage(task.id); }
    }
    setToast(`已取消 ${active.length} 个生图任务${running ? `（${running} 个正在停止）` : ''}。`, 'info');
  }

  function retryFailedImageTasks() {
    // 只重排真正失败的任务，不把用户已主动取消的任务重新拉起来
    const failed = (stateRef.current.imageTasks || []).filter((task) => task.status === 'error');
    if (!failed.length) { setToast('没有失败的生图任务。', 'info'); return; }
    for (const task of failed) {
      updateTask(task.id, {
        status: 'queued', error: '', progress: '排队中', finishedAt: undefined, startedAt: undefined,
        startedAtMs: undefined, durationMs: undefined,
      });
      patchChatBlock(task, { status: 'queued', error: undefined, taskId: task.id });
    }
    setToast(`已重新排队 ${failed.length} 个生图任务。`);
  }

  function branchFromMessage(message) {
    const session = currentRef.current;
    if (!session) return;
    const index = session.messages.findIndex((item) => item.id === message.id);
    if (index < 0) return;
    const copied = session.messages.slice(0, index + 1).map((item) => ({ ...structuredClone(item), id: id(), streaming: undefined }));
    const next = {
      ...session,
      id: id(),
      title: `${session.title || '新对话'} · 分支`,
      messages: copied,
      pinned: false,
      favorite: false,
      memory: { summary: '', summarizedUntilId: '', summarizedAt: '', enabled: session.memory?.enabled !== false },
      createdAt: stamp(),
      updatedAt: stamp(),
    };
    setState((old) => ({ ...old, sessions: [next, ...old.sessions] }));
    setSessionId(next.id); setPersonaId(next.personaId); goView('chat'); setToast('已从该消息创建新分支。');
  }

  async function exportConversation(format) {
    const session = (exportTargetId && stateRef.current.sessions.find((item) => item.id === exportTargetId)) || currentRef.current;
    if (!session) return;
    setExportOpen(false);
    setExportTargetId('');
    const p = resolvePersona(stateRef.current, session);
    const userName = stateRef.current.settings.userName || '你';
    const safeTitle = (session.title || 'conversation').replace(/[\\/:*?"<>|]/g, '_').slice(0, 50) || 'conversation';
    const visible = session.messages.filter((m) => m.role !== 'error' && !m.hidden && (m.content || '').trim());
    const exportText = (m) => {
      const blocks = parseImageBlocks(m.content || '');
      if (!blocks.length) return m.content;
      return [stripImageBlocks(m.content || ''), ...blocks.map((b) => `[图片：${b.title || '生成图片'}] ${b.prompt}`)].filter(Boolean).join('\n\n');
    };
    let content; let ext;
    if (format === 'json') {
      ext = 'json';
      content = JSON.stringify({ title: session.title, persona: { id: p?.id, name: p?.name }, model: session.model || '', exportedAt: stamp(), messages: session.messages.map((m) => ({ role: m.role, content: m.content, createdAt: m.createdAt, versions: m.versions, versionIndex: m.versionIndex, attachments: m.attachments })) }, null, 2);
    } else if (format === 'txt') {
      ext = 'txt';
      content = `${session.title}\n角色：${p?.name || ''}\n导出时间：${new Date().toLocaleString('zh-CN')}\n\n` + visible.map((m) => `${m.role === 'user' ? userName : (m.personaName || p?.name || 'AI 助手')}：\n${exportText(m)}`).join('\n\n');
    } else {
      ext = 'md';
      content = `# ${session.title}\n\n- 角色：${p?.name || ''}\n- 导出时间：${new Date().toLocaleString('zh-CN')}\n\n` + visible.map((m) => `## ${m.role === 'user' ? userName : (m.personaName || p?.name || 'AI 助手')}\n\n${exportText(m)}`).join('\n\n---\n\n');
    }
    try { const saved = await window.mingle.exportConversation({ filename: `${safeTitle}.${ext}`, content }); if (saved) setToast('对话已导出。'); }
    catch (error) { setToast(`导出失败：${error.message}`, 'error'); }
  }

  async function attachmentFromImported(file) {
    if (!file) return null;
    if (typeof file.content === 'string') return { name: file.name, content: file.content };
    const processor = pluginHost.findFileProcessor(file.name, file.mime);
    if (!processor) throw new Error(`暂不支持该文件类型：${file.name}（可在设置 → 插件里安装文件解析插件）`);
    const result = await pluginHost.processFileWithProcessor(processor, { name: file.name, mime: file.mime, base64: file.base64, size: file.size });
    const text = String(result?.text || result?.content || '').trim();
    if (!text) throw new Error(`没有从「${file.name}」中解析出文本。`);
    return { name: file.name, content: text };
  }

  async function attachFile() {
    try {
      const file = await window.mingle.importFile({ extensions: pluginHost.getFileProcessorExtensions() });
      const attachment = await attachmentFromImported(file);
      if (attachment) setAttachments((cur) => [...cur, attachment]);
    } catch (error) { setToast(`导入失败：${error.message}`, 'error'); }
  }

  async function handleDrop(event) {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    for (const file of files) {
      try {
        const isText = /\.(txt|md|markdown|json|csv|log|ya?ml)$/i.test(file.name) || file.type.startsWith('text/');
        if (isText) {
          if (file.size > 512 * 1024) { setToast(`「${file.name}」超过 512KB，已跳过。`, 'error'); continue; }
          const content = await file.text();
          setAttachments((cur) => [...cur, { name: file.name, content }]);
          continue;
        }
        const processor = pluginHost.findFileProcessor(file.name, file.type);
        if (!processor) { setToast(`暂不支持该文件类型：${file.name}（可在设置 → 插件里安装文件解析插件）`, 'error'); continue; }
        if (file.size > 64 * 1024 * 1024) { setToast(`「${file.name}」超过 64MB，已跳过。`, 'error'); continue; }
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const result = await pluginHost.processFileWithProcessor(processor, { name: file.name, mime: file.type, base64: btoa(binary), size: file.size });
        const content = String(result?.text || result?.content || '').trim();
        if (!content) throw new Error('没有解析出文本');
        setAttachments((cur) => [...cur, { name: file.name, content }]);
      } catch (error) {
        setToast(`读取「${file.name}」失败：${error.message}`, 'error');
      }
    }
  }

  function copyText(value, message = '已复制。') {
    const run = window.mingle.copyText ? window.mingle.copyText(value) : Promise.reject(new Error('剪贴板不可用'));
    run.then(() => setToast(message)).catch((error) => setToast(`复制失败：${error.message}`, 'error'));
  }

  function speakText(rawText, key) {
    if (!('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(stripMarkdown(stripImageBlocks(rawText)));
    utterance.lang = 'zh-CN';
    utterance.rate = Number(stateRef.current.settings.ttsRate) || 1;
    utterance.onend = () => setSpeakingId((cur) => (cur === key ? '' : cur));
    utterance.onerror = () => setSpeakingId((cur) => (cur === key ? '' : cur));
    setSpeakingId(key);
    synth.speak(utterance);
  }

  function speak(message) {
    if (!('speechSynthesis' in window)) { setToast('当前系统不支持语音朗读。', 'error'); return; }
    if (speakingId === message.id) { window.speechSynthesis.cancel(); setSpeakingId(''); return; }
    speakText(message.content, message.id);
  }

  function buildFeedbackPayload() {
    const st = stateRef.current;
    const session = currentRef.current;
    const trim = (value, max = 20000) => String(value ?? '').slice(0, max);
    const currentSession = session ? {
      id: session.id,
      title: session.title,
      personaId: session.personaId,
      presetId: session.presetId,
      providerId: session.providerId,
      model: session.model,
      temperature: session.temperature,
      maxTokens: session.maxTokens,
      messages: (session.messages || []).map((m) => ({
        id: m.id,
        role: m.role,
        content: trim(m.content, 30000),
        hidden: Boolean(m.hidden),
        streaming: Boolean(m.streaming),
        stopped: Boolean(m.stopped),
        truncated: Boolean(m.truncated),
        filtered: Boolean(m.filtered),
        error: trim(m.error, 2000),
        model: m.model || '',
        createdAt: m.createdAt,
        imageExpected: m.imageExpected || 0,
        imageShortfall: m.imageShortfall || null,
        attachments: (m.attachments || []).map((file) => ({ name: file.name, size: file.size || 0 })),
        versions: (m.versions || []).map((v) => ({
          content: trim(v.content, 30000),
          model: v.model || '',
          reasoning: trim(v.reasoning, 8000),
          images: (v.images || []).map((b) => ({
            title: b.title || '', prompt: trim(b.prompt, 4000), status: b.status || '', error: trim(b.error, 1000),
            providerId: b.providerId || '', workflowId: b.workflowId || '', taskId: b.taskId || '', imageId: b.imageId || '',
          })),
        })),
      })),
    } : null;
    const sessionErrors = [];
    for (const item of st.sessions || []) {
      for (const m of item.messages || []) {
        if (m.role === 'error' || m.error || m.stopped || m.truncated || m.filtered || m.imageShortfall) {
          sessionErrors.push({
            sessionId: item.id, sessionTitle: item.title, messageId: m.id, role: m.role, createdAt: m.createdAt,
            error: trim(m.error, 2000), stopped: Boolean(m.stopped), truncated: Boolean(m.truncated),
            filtered: Boolean(m.filtered), imageShortfall: m.imageShortfall || null, excerpt: trim(m.content, 800),
          });
        }
      }
    }
    const imageTaskErrors = (st.imageTasks || [])
      .filter((task) => task.status === 'error' || task.status === 'cancelled')
      .slice(-80)
      .map((task) => ({
        id: task.id, prompt: trim(task.prompt, 4000), providerName: task.providerName || '', workflowName: task.workflowName || '',
        status: task.status, error: trim(task.error, 1000), createdAt: task.createdAt, finishedAt: task.finishedAt || '',
      }));
    const providers = (st.providers || []).map((provider) => ({
      id: provider.id, type: provider.type, kind: provider.kind, name: provider.name,
      baseUrl: provider.baseUrl || '', model: provider.model || '', generatePath: provider.generatePath || '',
      chatPath: provider.chatPath || '', historyPath: provider.historyPath || '', viewPath: provider.viewPath || '',
      hasApiKey: Boolean(provider.apiKey), headerNames: Object.keys(provider.headers || {}), requestBodyKeys: Object.keys(provider.requestBody || {}),
    }));
    return {
      category: feedbackCategory,
      description: feedbackText,
      includeSession: feedbackIncludeSession,
      includeScreenshot: feedbackIncludeScreenshot,
      report: {
        userDescription: feedbackText,
        category: feedbackCategory,
        currentView: settingsTarget.open ? `settings:${settingsTarget.section}` : 'chat',
        settings: { ...(st.settings || {}) },
        providers,
        counts: {
          sessions: (st.sessions || []).length, personas: (st.personas || []).length, presets: (st.presets || []).length,
          worldBooks: (st.worldBooks || []).length, regexRules: (st.regexRules || []).length, memories: (st.memories || []).length,
          workflows: (st.workflows || []).length, images: (st.images || []).length, imageTasks: (st.imageTasks || []).length, plugins: plugins.length,
        },
        pluginErrors: pluginHost.getPluginErrors(),
        pluginStates: typeof pluginHost.getPluginStates === 'function' ? pluginHost.getPluginStates() : [],
        clientErrors: getDiagnostics(),
        sessionErrors: sessionErrors.slice(-120),
        imageTaskErrors,
        currentSession: feedbackIncludeSession ? currentSession : null,
      },
    };
  }

  async function exportFeedbackZip() {
    if (feedbackExporting) return;
    setFeedbackExporting(true);
    try {
      const result = await window.mingle.exportFeedback?.(buildFeedbackPayload());
      if (!result || result.cancelled) return;
      if (!result.ok) throw new Error(result.error || '导出失败。');
      setFeedbackOpen(false);
      setToast(`反馈包已导出：${result.path}`, 'info');
    } catch (error) {
      setToast(`导出反馈包失败：${error?.message || error}`, 'error');
    } finally {
      setFeedbackExporting(false);
    }
  }

  /* ---------- 接口 ---------- */
  function addProvider(providerInput) {
    const provider = { ...providerInput, baseUrl: normalizeProviderBaseUrl(providerInput.baseUrl, providerInput.kind) || providerInput.baseUrl || '' };
    setState((old) => {
      const existed = old.providers.some((item) => item.id === provider.id);
      const providers = [...old.providers.filter((item) => item.id !== provider.id), provider];
      const key = provider.type === 'image' ? 'activeImageProviderId' : 'activeProviderId';
      const settings = { ...old.settings };
      // 只有新增接口时才设为当前；编辑已有接口不改变默认选择
      if (!existed) settings[key] = provider.id;
      return { ...old, providers, settings };
    });
  }
  function removeProvider(providerIdValue) {
    setState((old) => {
      const remaining = old.providers.filter((item) => item.id !== providerIdValue);
      const fallback = (type) => remaining.find((item) => item.type === type)?.id || '';
      const settings = { ...old.settings };
      if (settings.activeProviderId === providerIdValue) settings.activeProviderId = fallback('chat');
      if (settings.activeImageProviderId === providerIdValue) settings.activeImageProviderId = fallback('image');
      if (settings.memoryProviderId === providerIdValue) settings.memoryProviderId = '';
      return {
        ...old,
        providers: remaining,
        settings,
        sessions: old.sessions.map((session) => (session.providerId === providerIdValue ? { ...session, providerId: '' } : session)),
        personas: old.personas.map((persona) => {
          if (persona.imageStyle?.providerId === providerIdValue) return { ...persona, imageStyle: { ...persona.imageStyle, providerId: '' } };
          return persona;
        }),
      };
    });
  }

  /* ---------- T37 首次启动：三步开始聊天向导 ---------- */
  /** 第 1 步测试通过后保存当前聊天接口；不改动用户已有其他接口。 */
  function handleFirstRunSaveProvider(provider) {
    if (!provider || !String(provider.baseUrl || '').trim()) throw new Error('请先填写接口地址。');
    addProvider(provider);
  }

  /**
   * 第 2 步选定角色（示例 / 已有 / 快速新建 / 导入）后：
   * 保存角色与卡片自带的世界书/正则，直接进入带开场白或预填示例的新会话（第 3 步）。
   */
  function handleFirstRunStartChat(payload = {}) {
    const st = stateRef.current;
    const rawPersona = payload?.persona;
    if (!rawPersona || typeof rawPersona !== 'object') return false;
    const source = payload?.source || '';
    let personas = Array.isArray(st.personas) ? st.personas.slice() : [];
    let targetPersona = rawPersona;
    if (source === 'existing') {
      const found = personas.find((item) => item.id === rawPersona.id);
      if (!found) return false;
      targetPersona = found;
    } else {
      const existingIndex = personas.findIndex((item) => item.id === rawPersona.id || (rawPersona.sampleKey && item.sampleKey === rawPersona.sampleKey));
      if (existingIndex >= 0) {
        targetPersona = personas[existingIndex];
      } else {
        targetPersona = normalizePersona({
          ...rawPersona,
          id: source === 'import' ? id() : (rawPersona.id || id()),
          builtin: false,
          createdAt: rawPersona.createdAt || stamp(),
          updatedAt: stamp(),
        });
        personas = [...personas, targetPersona];
      }
    }
    let worldBooks = Array.isArray(st.worldBooks) ? st.worldBooks.slice() : [];
    let regexRules = Array.isArray(st.regexRules) ? st.regexRules.slice() : [];
    if (payload?.worldBook && typeof payload.worldBook === 'object') {
      const wb = simplifyWorldBook(normalizeWorldBook({ ...payload.worldBook, personaId: targetPersona.id, enabled: true, id: id(), builtin: false, createdAt: stamp(), updatedAt: stamp() }));
      worldBooks = [...worldBooks, wb];
    }
    if (payload?.card && typeof payload.card === 'object') {
      const rules = (simplifyRegexRules(normalizeRegexImport(payload.card) || [])).map((rule) => ({ ...inferPromptOnlyRule(rule), personaId: targetPersona.id }));
      if (rules.length) {
        const keys = new Set(regexRules.map((rule) => `${rule.personaId || ''}\u0000${rule.pattern}\u0000${rule.flags}\u0000${rule.replacement}`));
        const fresh = rules.filter((rule) => {
          const key = `${rule.personaId || ''}\u0000${rule.pattern}\u0000${rule.flags}\u0000${rule.replacement}`;
          if (keys.has(key)) return false;
          keys.add(key);
          return true;
        });
        regexRules = [...regexRules, ...fresh];
      }
    }
    const userName = st.settings?.userName || '你';
    const defaultPresetId = resolveSessionPreset(st.presets, st.settings?.defaultPresetId)?.id || DEFAULT_PRESET_ID;
    const session = buildSession(personas, targetPersona.id, 0, userName, defaultPresetId);
    const next = {
      ...st,
      personas,
      ...(worldBooks.length !== (st.worldBooks || []).length ? { worldBooks } : {}),
      ...(regexRules.length !== (st.regexRules || []).length ? { regexRules } : {}),
      sessions: [session, ...(st.sessions || [])],
      lastSessionId: session.id,
    };
    stateRef.current = next;
    setState(next);
    firstRunSessionIdRef.current = session.id;
    firstRunChatActiveRef.current = true;
    setFirstRunOpen(false);
    setFirstRunChatActive(true);
    setFirstRunSuccess(false);
    setSessionId(session.id);
    setPersonaId(targetPersona.id);
    closeSettings();
    setGroupView(false);
    setText(session.messages?.length ? '' : suggestedFirstLine(targetPersona));
    try { window.setTimeout(() => composerTextareaRef.current?.focus(), 80); } catch { /* ignore */ }
    return true;
  }

  /** 关闭首启向导（跳过 / 打开完整设置 / 跳过第 3 步引导）时一律写入 firstRunDone，之后不再自动弹出或遮挡输入区。 */
  function finishFirstRun(reason = '') {
    firstRunChatActiveRef.current = false;
    firstRunSessionIdRef.current = '';
    setFirstRunOpen(false);
    setFirstRunChatActive(false);
    setState((old) => ({ ...old, settings: { ...old.settings, firstRunDone: true } }));
    if (reason === 'later') setToast('已跳过开始向导：可随时在「设置 → 模型与服务」配置聊天接口，或在起始页使用示例角色。', 'info');
    else if (reason === 'chat-skip') setToast('已收起新手引导，可以继续聊天。', 'info');
  }

  function openFirstRunFullSettings(section = 'models', panel = 'chat-api') {
    finishFirstRun('settings');
    openSettings(section, panel);
  }

  /** 第 3 步：用户在首启会话里发出第一条消息后结束流程，并显示「图片创作 / 群聊 / 导入角色」可选卡片。 */
  function completeFirstRunChat() {
    if (!firstRunChatActiveRef.current) return;
    firstRunChatActiveRef.current = false;
    firstRunSessionIdRef.current = '';
    setFirstRunChatActive(false);
    setFirstRunSuccess(true);
    setState((old) => ({ ...old, settings: { ...old.settings, firstRunDone: true } }));
  }

  function dismissFirstRunSuccess() { setFirstRunSuccess(false); }

  function acceptDisclaimer() {
    const next = {
      ...stateRef.current,
      settings: { ...(stateRef.current.settings || {}), disclaimerAccepted: true },
    };
    stateRef.current = next;
    setState(next);
    // 点完立即保存一次，避免用户刚确认就关闭窗口导致下次又弹。
    persistSnapshot(next);
  }

  /* ---------- 生图任务队列 ---------- */
  function updateTask(taskId, patch) {
    setState((old) => ({ ...old, imageTasks: old.imageTasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task)) }));
  }

  /** 把生图任务的结果写回聊天消息里的图片块。 */
  function patchChatBlock(task, patch) {
    const chat = task?.chat;
    if (!chat) return;
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((s) => (s.id !== chat.sessionId ? s : {
        ...s,
        messages: s.messages.map((m) => {
          if (m.id !== chat.messageId) return m;
          const versions = (m.versions || []).map((v, i) => (i !== chat.versionIndex ? v : { ...v, images: (v.images || []).map((b) => (b.id === chat.blockId ? { ...b, ...patch } : b)) }));
          return { ...m, versions };
        }),
      })),
    }));
  }

  async function runImageTask(task) {
    const st = stateRef.current;
    // 任务可能在排队/生成期间被 done 阶段用完整回复更新过 storyStage；完成时取最新值写回图片与聊天块。
    const latestStoryStageOf = () => stateRef.current.imageTasks.find((item) => item.id === task.id)?.storyStage || task.storyStage || null;
    const provider = st.providers.find((item) => item.id === task.providerId && item.type === 'image');
    const workflow = provider?.kind === 'comfyui' ? st.workflows.find((item) => item.id === task.workflowId) : null;
    if (!provider) {
      const reason = '生图接口已被删除，无法继续。';
      updateTask(task.id, { status: 'error', error: reason, progress: '' });
      patchChatBlock(task, { status: 'error', error: reason });
      applyGroupImageTaskFailure(task, reason);
      applyGroupAvatarFailure(task, reason);
      return;
    }
    const promptProblem = provider.kind === 'comfyui' ? workflowPromptProblem(workflow) : '';
    if (promptProblem) {
      updateTask(task.id, { status: 'error', error: promptProblem, progress: '' });
      patchChatBlock(task, { status: 'error', error: promptProblem });
      applyGroupImageTaskFailure(task, promptProblem);
      applyGroupAvatarFailure(task, promptProblem);
      setToast(promptProblem, 'warning');
      return;
    }
    const wfDefaults = workflow?.defaults || {};
    const resolvedSteps = task.steps !== null && task.steps !== undefined && task.steps !== ''
      ? Number(task.steps) : (wfDefaults.steps ?? null);
    const resolvedCfg = task.cfg !== null && task.cfg !== undefined && task.cfg !== ''
      ? Number(task.cfg) : (wfDefaults.cfg ?? null);
    const resolvedSampler = String(task.sampler ?? '').trim() || String(wfDefaults.sampler || '').trim();
    const resolvedScheduler = String(task.scheduler ?? '').trim() || String(wfDefaults.scheduler || '').trim();
    const resolvedDenoise = normalizeDenoiseValue(task.denoise);
    const wfNegative = String(wfDefaults.negativePrompt || '').trim();
    const rawNegative = task.negativePrompt !== undefined && task.negativePrompt !== null
      ? String(task.negativePrompt) : (wfNegative || null);
    const realismLocked = applyRealismLock(task.prompt, rawNegative, isRealisticWorkflow(workflow));
    const resolvedPrompt = realismLocked.prompt;
    const resolvedNegative = realismLocked.negativePrompt;
    const resolvedLoras = normalizeImageLoras(Array.isArray(task.loras) ? task.loras : (workflow ? defaultWorkflowLoras(workflow) : []));
    const resolvedUpscale = task.upscaleEnabled !== undefined ? task.upscaleEnabled !== false : st.settings.imageUpscaleEnabled !== false;
    const resolvedSeed = normalizeSeedValue(task.seed) ?? seedForMode('random', null, st.settings.lastImageSeed);
    const resolvedSizeText = normalizeImageSizeForProvider(provider, `${task.width || 1024}x${task.height || 1024}`);
    const [resolvedWidth, resolvedHeight] = resolvedSizeText.split('x').map(Number);
    const cachedTask = {
      ...task, prompt: resolvedPrompt, width: resolvedWidth, height: resolvedHeight,
      steps: resolvedSteps, cfg: resolvedCfg, sampler: resolvedSampler, scheduler: resolvedScheduler,
      seed: resolvedSeed, denoise: resolvedDenoise, negativePrompt: resolvedNegative, loras: resolvedLoras,
      upscaleEnabled: resolvedUpscale,
      usedReference: Boolean(task.referenceImage), referenceName: task.referenceName || '',
    };
    // 缓存命中：相同提示词 / 尺寸 / 接口与工作流 / 参数 / 种子才复用；参考图任务不缓存
    if (!task.force && !task.referenceImage) {
      const cached = findCachedImage(cachedTask, st.images);
      if (cached) {
        const cachedWidth = Number(cached.width) || resolvedWidth;
        const cachedHeight = Number(cached.height) || resolvedHeight;
        const cachedRequestWidth = Number(cached.requestWidth) || resolvedWidth;
        const cachedRequestHeight = Number(cached.requestHeight) || resolvedHeight;
        const cachedStoryStage = latestStoryStageOf();
        updateTask(task.id, {
          status: 'done', progress: '已完成（使用缓存）', imageId: cached.id, finishedAt: stamp(), durationMs: 0,
          width: cachedWidth, height: cachedHeight, requestWidth: cachedRequestWidth, requestHeight: cachedRequestHeight,
          seed: resolvedSeed, steps: resolvedSteps, cfg: resolvedCfg,
          sampler: resolvedSampler, scheduler: resolvedScheduler, denoise: resolvedDenoise,
          negativePrompt: resolvedNegative, loras: resolvedLoras, upscaleEnabled: resolvedUpscale,
        });
        patchChatBlock(task, {
          status: 'done', imageId: cached.id, error: undefined, width: cachedWidth, height: cachedHeight,
          requestWidth: cachedRequestWidth, requestHeight: cachedRequestHeight,
          steps: resolvedSteps, cfg: resolvedCfg, sampler: resolvedSampler, scheduler: resolvedScheduler,
          seed: resolvedSeed, denoise: resolvedDenoise, negativePrompt: resolvedNegative, loras: resolvedLoras,
          upscaleEnabled: resolvedUpscale,
          qualityMode: task.qualityMode || '', presetId: task.presetId || '', presetName: task.presetName || '',
          ...(cachedStoryStage ? { storyStage: cachedStoryStage } : {}),
          ...(Array.isArray(task.appearanceNames) && task.appearanceNames.length ? { appearanceNames: task.appearanceNames } : {}),
        });
        setState((old) => ({ ...old, settings: { ...old.settings, lastImageSeed: resolvedSeed } }));
        // 群成员图片命中缓存；群成员头像用缓存图更新头像（缓存图可能只有文件，由 applyGroupAvatarSuccess 读回 dataUrl）
        applyGroupImageTaskDone(task, cached);
        if (task.groupAvatar) void applyGroupAvatarSuccess(task, cached);
        return;
      }
    }
    if (runningImageRef.current.has(task.id)) return;
    runningImageRef.current.set(task.id, 'running');
    const startedAtMs = Date.now();
    const usedReference = Boolean(task.referenceImage);
    updateTask(task.id, {
      status: 'running', progress: '准备中…', error: '', startedAt: stamp(), startedAtMs,
      prompt: resolvedPrompt, width: resolvedWidth, height: resolvedHeight,
      steps: resolvedSteps, cfg: resolvedCfg, sampler: resolvedSampler, scheduler: resolvedScheduler,
      seed: resolvedSeed, denoise: resolvedDenoise, negativePrompt: resolvedNegative, loras: resolvedLoras,
      upscaleEnabled: resolvedUpscale,
      usedReference,
    });
    patchChatBlock(task, { status: 'running', error: undefined, taskId: task.id, prompt: resolvedPrompt });
    try {
      const input = {
        prompt: resolvedPrompt, width: resolvedWidth, height: resolvedHeight,
        upscaleEnabled: resolvedUpscale,
        model: task.model || provider.model, seed: resolvedSeed,
        ...(resolvedNegative !== null ? { negativePrompt: resolvedNegative } : {}),
      };
      if (resolvedSteps !== null && resolvedSteps !== undefined && Number.isFinite(Number(resolvedSteps))) input.steps = resolvedSteps;
      if (resolvedCfg !== null && resolvedCfg !== undefined && Number.isFinite(Number(resolvedCfg))) input.cfg = resolvedCfg;
      if (resolvedSampler) input.sampler = resolvedSampler;
      if (resolvedScheduler) input.scheduler = resolvedScheduler;
      // 只有携带参考图（图生图）时才覆盖工作流 denoise，避免普通 txt2img 被残留/默认 denoise 改坏
      if (task.referenceImage && resolvedDenoise !== null && Number.isFinite(Number(resolvedDenoise))) input.denoise = resolvedDenoise;
      if (task.referenceImage) input.referenceImage = task.referenceImage;
      if (provider.kind === 'comfyui') {
        if (workflow) {
          input.workflow = workflow.json;
          input.mapping = workflow.mapping || {};
          input.loras = resolvedLoras;
        } else if (provider.workflow) {
          input.workflow = provider.workflow;
          input.mapping = { positive: provider.positiveNodeId || '', negative: provider.negativeNodeId || '' };
          input.loras = resolvedLoras;
        } else {
          throw new Error('还没有可用的 ComfyUI 工作流，请先在「工作流中心」导入并设为当前工作流。');
        }
      }
      const res = await window.mingle.startImage(task.id, provider, input);
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const actualSeed = res?.result?.seed !== undefined && res?.result?.seed !== null ? Number(res.result.seed) : resolvedSeed;
      if (res?.ok && res.result?.dataUrl) {
        const measured = await measureImageDataUrl(res.result.dataUrl);
        const outputWidth = measured?.width || resolvedWidth;
        const outputHeight = measured?.height || resolvedHeight;
        const doneStoryStage = latestStoryStageOf();
        const image = {
          id: id(), dataUrl: res.result.dataUrl, title: task.title || '', prompt: resolvedPrompt, negativePrompt: resolvedNegative ?? '',
          width: outputWidth, height: outputHeight,
          requestWidth: resolvedWidth, requestHeight: resolvedHeight,
          providerId: provider.id, providerName: provider.name,
          workflowId: workflow?.id || '', workflowName: workflow?.name || '', workflowStamp: task.workflowStamp || workflow?.updatedAt || '',
          model: task.model || provider.model || '', steps: resolvedSteps ?? '', cfg: resolvedCfg ?? '', sampler: resolvedSampler,
          scheduler: resolvedScheduler, seed: actualSeed, denoise: resolvedDenoise ?? '', usedReference,
          referenceName: task.referenceName || '', qualityMode: task.qualityMode || '', presetId: task.presetId || '', presetName: task.presetName || '',
          promptSuffix: task.promptSuffix || '', cacheScope: task.cacheScope || '',
          upscaleEnabled: resolvedUpscale,
          characters: Array.isArray(task.characters) ? task.characters : [], promptMode: task.promptMode || '',
          ...(doneStoryStage ? { storyStage: doneStoryStage } : {}),
          ...(Array.isArray(task.appearanceNames) && task.appearanceNames.length ? { appearanceNames: task.appearanceNames } : {}),
          loras: resolvedLoras, durationMs, createdAt: stamp(),
        };
        setState((old) => ({
          ...old,
          images: [image, ...old.images],
          imageTasks: old.imageTasks.map((item) => (item.id === task.id ? {
            ...item, status: 'done', progress: '已完成', imageId: image.id, finishedAt: stamp(), durationMs,
            width: outputWidth, height: outputHeight, requestWidth: resolvedWidth, requestHeight: resolvedHeight, usedReference,
            seed: actualSeed, steps: resolvedSteps, cfg: resolvedCfg, sampler: resolvedSampler, scheduler: resolvedScheduler,
            denoise: resolvedDenoise, negativePrompt: resolvedNegative, loras: resolvedLoras, referenceImage: '',
          } : item)),
          settings: { ...old.settings, lastImageSeed: actualSeed },
        }));
        patchChatBlock(task, {
          status: 'done', imageId: image.id, error: undefined, width: outputWidth, height: outputHeight,
          requestWidth: resolvedWidth, requestHeight: resolvedHeight,
          steps: resolvedSteps, cfg: resolvedCfg, sampler: resolvedSampler, scheduler: resolvedScheduler,
          seed: actualSeed, denoise: resolvedDenoise, negativePrompt: resolvedNegative, loras: resolvedLoras,
          qualityMode: task.qualityMode || '', presetId: task.presetId || '', presetName: task.presetName || '',
          usedReference, referenceName: task.referenceName || '', promptSuffix: task.promptSuffix || '',
          upscaleEnabled: resolvedUpscale,
          characters: Array.isArray(task.characters) ? task.characters : [], promptMode: task.promptMode || '',
          ...(doneStoryStage ? { storyStage: doneStoryStage } : {}),
          ...(Array.isArray(task.appearanceNames) && task.appearanceNames.length ? { appearanceNames: task.appearanceNames } : {}),
          cacheScope: task.cacheScope || '',
        });
        applyGroupImageTaskDone(task, image);
        if (task.groupAvatar) void applyGroupAvatarSuccess(task, image);
        // 图片落盘后尽快保存状态，避免刚生成完就关闭软件导致记录丢失
        setTimeout(() => { persistSnapshot(); }, 120);
      } else if (res?.cancelled) {
        updateTask(task.id, { status: 'cancelled', progress: '已取消', finishedAt: stamp(), durationMs });
        patchChatBlock(task, { status: 'cancelled' });
        applyGroupImageTaskFailure(task, '已取消生成');
        applyGroupAvatarFailure(task, '已取消生成', { cancelled: true });
      } else {
        const reason = res?.error || '生成失败。';
        updateTask(task.id, { status: 'error', error: reason, progress: '', finishedAt: stamp(), durationMs });
        patchChatBlock(task, { status: 'error', error: reason });
        applyGroupImageTaskFailure(task, reason);
        applyGroupAvatarFailure(task, reason);
      }
    } catch (error) {
      const reason = error.message || String(error);
      updateTask(task.id, { status: 'error', error: reason, progress: '', finishedAt: stamp(), durationMs: Math.max(0, Date.now() - startedAtMs) });
      patchChatBlock(task, { status: 'error', error: reason });
      applyGroupImageTaskFailure(task, reason);
      applyGroupAvatarFailure(task, reason);
    } finally {
      runningImageRef.current.delete(task.id);
    }
  }

  useEffect(() => {
    if (!ready) return;
    // 所有排队的生图任务一次性全部发出去：本地 ComfyUI 会自己排队，云端接口也直接并发请求
    for (const task of state.imageTasks) {
      if (task.status !== 'queued') continue;
      if (runningImageRef.current.has(task.id)) continue;
      runImageTask(task);
    }
  }, [state.imageTasks, ready]);

  function currentStudioParams() {
    return {
      width: snapImageDimension(studioWidth),
      height: snapImageDimension(studioHeight),
      qualityMode: studioQuality,
      steps: Number.isFinite(Number(studioSteps)) && studioSteps !== '' ? Math.round(Number(studioSteps)) : null,
      cfg: Number.isFinite(Number(studioCfg)) && studioCfg !== '' ? Number(studioCfg) : null,
      sampler: String(studioSampler || '').trim(),
      scheduler: String(studioScheduler || '').trim(),
      seedMode: ['random', 'fixed', 'last'].includes(studioSeedMode) ? studioSeedMode : 'random',
      seed: normalizeSeedValue(studioSeed),
      denoise: normalizeDenoiseValue(studioDenoise),
      negativePrompt: String(negative || ''),
      loras: normalizeImageLoras(studioLoras),
      promptSuffix: studioPromptSuffix,
    };
  }

  function applyPromptSuffix(nextSuffix) {
    const normalized = String(nextSuffix || '').trim();
    const previous = String(studioPromptSuffix || '').trim();
    setPrompt((cur) => {
      let base = previous ? removePromptFragment(cur, previous) : cur;
      if (normalized) base = insertPromptFragment(base, normalized);
      return base;
    });
    setStudioPromptSuffix(normalized);
  }

  function persistWorkflowLastUsed(workflowIdValue, params = null) {
    if (!workflowIdValue) return;
    const snapshot = params || currentStudioParams();
    setState((old) => ({
      ...old,
      settings: {
        ...old.settings,
        workflowLastUsed: {
          ...(old.settings.workflowLastUsed || {}),
          [workflowIdValue]: { ...snapshot, updatedAt: stamp() },
        },
      },
    }));
  }

  function setStudioDimensions(width, height, options = {}) {
    const w = snapImageDimension(width);
    const h = snapImageDimension(height);
    setStudioWidth(w);
    setStudioHeight(h);
    setStudioWidthInput(String(w));
    setStudioHeightInput(String(h));
    setDimensions(`${w}x${h}`);
    if (options.updateRatio) setSizeLockRatio(w / h);
    if (options.persist !== false) {
      setState((old) => ({ ...old, settings: { ...old.settings, imageStudioSize: `${w}x${h}` } }));
    }
  }

  function applyStudioParams(source, options = {}) {
    if (!source || typeof source !== 'object') return;
    if (!options.keepSize && Number(source.width) > 0 && Number(source.height) > 0) {
      setStudioDimensions(Number(source.width), Number(source.height), { updateRatio: false, persist: true });
    }
    setStudioQuality(QUALITY_PRESETS.some((item) => item.id === source.qualityMode) ? source.qualityMode : 'standard');
    setStudioSteps(source.steps === null || source.steps === undefined || source.steps === '' ? '' : String(source.steps));
    setStudioCfg(source.cfg === null || source.cfg === undefined || source.cfg === '' ? '' : String(source.cfg));
    setStudioSampler(String(source.sampler || ''));
    setStudioScheduler(String(source.scheduler || ''));
    setStudioSeedMode(['random', 'fixed', 'last'].includes(source.seedMode) ? source.seedMode : 'random');
    setStudioSeed(source.seed === null || source.seed === undefined || source.seed === '' ? '' : String(source.seed));
    setStudioDenoise(source.denoise === null || source.denoise === undefined || source.denoise === '' ? '' : String(source.denoise));
    setStudioLoras(normalizeImageLoras(source.loras || []));
    if (source.negativePrompt !== null && source.negativePrompt !== undefined) setNegative(String(source.negativePrompt));
    if (options.appendPromptSuffix) applyPromptSuffix(source.promptSuffix || '');
  }

  function applyWorkflowDefaults(workflow, options = {}) {
    if (!workflow) return;
    const st = stateRef.current;
    const lastUsed = options.ignoreLastUsed ? null : (st.settings?.workflowLastUsed?.[workflow.id] || null);
    const source = studioParamsFromWorkflow(workflow, lastUsed, { ignoreLastUsed: options.ignoreLastUsed === true });
    const hasSize = Number(source.width) > 0 && Number(source.height) > 0;
    const keepSize = options.keepSize === true || !hasSize;
    if (options.initialSize && !hasSize) {
      setStudioDimensions(options.initialSize.width, options.initialSize.height, { updateRatio: false, persist: false });
    }
    applyStudioParams(source, { keepSize, appendPromptSuffix: false });
    applyPromptSuffix('');
    setStudioPresetId('');
  }

  function selectStudioWorkflow(nextId) {
    const st = stateRef.current;
    const prevId = st.settings?.activeWorkflowId || '';
    if (prevId === nextId) return;
    if (prevId) {
      const prevWorkflow = st.workflows.find((item) => item.id === prevId);
      if (prevWorkflow) persistWorkflowLastUsed(prevId, currentStudioParams());
    }
    const nextWorkflow = st.workflows.find((item) => item.id === nextId) || null;
    lastAppliedWorkflowRef.current = nextId;
    setState((old) => ({ ...old, settings: { ...old.settings, activeWorkflowId: nextId } }));
    if (nextWorkflow) {
      const keep = st.settings.imageStudioKeepSize === true;
      applyWorkflowDefaults(nextWorkflow, { keepSize: keep });
      setToast(`已切换到工作流「${nextWorkflow.name}」${keep ? '（保留当前尺寸）' : '，已应用默认/上次参数'}。`, 'info');
    } else {
      setStudioPresetId('');
    }
  }

  function currentStudioPresetValues() {
    const st = stateRef.current;
    return {
      ...currentStudioParams(),
      providerId: activeImageProvider?.id || st.settings.activeImageProviderId || '',
      workflowId: activeImageProvider?.kind === 'comfyui' ? (activeWorkflow?.id || st.settings.activeWorkflowId || '') : '',
      promptSuffix: studioPromptSuffix,
      providerOptions: (st.providers || []).filter((item) => item.type === 'image').map((item) => ({ id: item.id, name: item.name || item.id })),
      workflowOptions: (st.workflows || []).map((item) => ({ id: item.id, name: item.name || item.id })),
    };
  }

  function applyImagePresetToStudio(preset) {
    if (!preset) return;
    const st = stateRef.current;
    const values = applyImagePreset(preset);
    const boundProvider = values.providerId ? st.providers.find((item) => item.type === 'image' && item.id === values.providerId) || null : null;
    const providerMissing = Boolean(values.providerId && !boundProvider);
    const targetProvider = boundProvider || activeImageProvider || resolveImageProvider(st);
    let nextWorkflowId = st.settings.activeWorkflowId || '';
    let boundWorkflowMissing = false;
    if (targetProvider?.kind === 'comfyui' && !providerMissing) {
      if (values.workflowId) {
        const boundWorkflow = st.workflows.find((item) => item.id === values.workflowId) || null;
        if (boundWorkflow) nextWorkflowId = boundWorkflow.id;
        else { nextWorkflowId = ''; boundWorkflowMissing = true; }
      }
      // 方案未绑定工作流时表示“跟随当前工作室”，保留当前选择，不应清空
    }
    const finalComfy = targetProvider?.kind === 'comfyui' && !providerMissing;
    // 离开当前 ComfyUI 工作流或切换工作流前，先把切换前的参数写回旧工作流，避免把方案参数写进旧工作流记忆
    if (activeImageProvider?.kind === 'comfyui' && activeWorkflow?.id) {
      const leavingWorkflow = !finalComfy || nextWorkflowId !== activeWorkflow.id;
      if (leavingWorkflow) persistWorkflowLastUsed(activeWorkflow.id, currentStudioParams());
    }
    if (targetProvider) {
      lastAppliedWorkflowRef.current = finalComfy ? nextWorkflowId : '';
      setState((old) => ({
        ...old,
        settings: {
          ...old.settings,
          activeImageProviderId: providerMissing ? old.settings.activeImageProviderId : targetProvider.id,
          ...(finalComfy ? { activeWorkflowId: nextWorkflowId } : {}),
        },
      }));
    }
    applyStudioParams(values, { keepSize: false, appendPromptSuffix: true });
    setStudioPresetId(preset.id);
    setState((old) => ({
      ...old,
      settings: {
        ...old.settings,
        recentImagePresets: [preset.id, ...(old.settings.recentImagePresets || []).filter((item) => item !== preset.id)].slice(0, 8),
      },
    }));
    if (providerMissing) setToast(`方案绑定的生图接口已不存在，已应用其余参数（接口仍为当前接口）；请重新选择接口/工作流。`, 'warning');
    else if (boundWorkflowMissing) setToast(`方案绑定的工作流已不存在，已应用参数；请重新选择工作流。`, 'warning');
    else setToast(`已应用生图方案「${preset.name || '未命名方案'}」。`, 'info');
  }

  function saveImagePresetFromDialog(preset) {
    const normalized = normalizeImagePreset(preset);
    const st = stateRef.current;
    const exists = (st.imagePresets || []).some((item) => item.id === normalized.id);
    const wasCurrent = studioPresetId === normalized.id;
    setState((old) => {
      const imagePresets = (old.imagePresets || []).some((item) => item.id === normalized.id)
        ? old.imagePresets.map((item) => (item.id === normalized.id ? normalized : item))
        : [...(old.imagePresets || []), normalized];
      return { ...old, imagePresets };
    });
    // 仅当保存的是当前正在使用的方案时，才把修改同步回工作室；新建或编辑其他方案不改变当前选择
    if (wasCurrent) applyImagePresetToStudio(normalized);
    setPresetDialogOpen(false);
    setPresetDialogEditingId('');
    setToast(exists ? `已更新生图方案「${normalized.name}」。` : `已保存生图方案「${normalized.name}」，可在方案下拉中选择。`);
  }

  function deleteImagePresetFromDialog(presetIdValue) {
    setState((old) => ({
      ...old,
      imagePresets: (old.imagePresets || []).filter((item) => item.id !== presetIdValue),
      settings: { ...old.settings, recentImagePresets: (old.settings.recentImagePresets || []).filter((item) => item !== presetIdValue) },
    }));
    if (studioPresetId === presetIdValue) setStudioPresetId('');
    setToast('生图方案已删除。', 'info');
  }

  function togglePinImagePreset(presetIdValue) {
    setState((old) => ({
      ...old,
      imagePresets: (old.imagePresets || []).map((item) => (item.id === presetIdValue ? { ...item, pinned: !item.pinned } : item)),
    }));
  }

  function setChatDefaultFromStudio() {
    const st = stateRef.current;
    const provider = activeImageProvider;
    if (!provider) { setToast('先选择生图接口。', 'warning'); return; }
    const sizeText = `${snapImageDimension(studioWidth)}x${snapImageDimension(studioHeight)}`;
    const isComfy = provider.kind === 'comfyui';
    if (!isComfy && !IMAGE_SIZE_LABELS[sizeText]) {
      setToast(`当前云端接口不支持自定义画布 ${sizeText} 作为聊天默认，请选择标准比例；工作流默认参数仍可保存。`, 'warning');
      return;
    }
    const update = { defaultImageSize: sizeText, imageStudioSize: sizeText };
    if (isComfy && activeWorkflow?.id) update.activeWorkflowId = activeWorkflow.id;
    setState((old) => ({ ...old, settings: { ...old.settings, ...update } }));
    setToast(`已设为聊天配图默认：${isComfy && activeWorkflow ? `工作流「${activeWorkflow.name}」 · ` : ''}${sizeText}。`);
  }

  function selectStudioSizePreset(value) {
    if (!value || value === 'custom') return;
    if (/^\d+x\d+$/i.test(String(value))) {
      const parsed = parseStudioSizeValue(value);
      setStudioDimensions(parsed.width, parsed.height, { updateRatio: true });
      setStudioPresetId('');
      return;
    }
    if (value === 'workflow-default') {
      const wf = activeWorkflow;
      const w = Number(wf?.defaults?.width);
      const h = Number(wf?.defaults?.height);
      if (w > 0 && h > 0) {
        setStudioDimensions(w, h, { updateRatio: true });
        setToast(`已应用工作流默认尺寸 ${snapImageDimension(w)}×${snapImageDimension(h)}。`, 'info');
      } else {
        setToast('当前工作流没有默认尺寸，将使用当前尺寸。', 'info');
      }
      return;
    }
    const preset = IMAGE_SIZE_PRESETS.find((item) => item.id === value);
    if (preset) { setStudioDimensions(preset.width, preset.height, { updateRatio: true }); setStudioPresetId(''); }
  }

  function changeStudioWidth(value) {
    setStudioWidthInput(String(value));
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return;
    const nextW = snapImageDimension(numeric);
    if (sizeLock && sizeLockRatio > 0) {
      const nextH = snapImageDimension(Math.round(nextW / sizeLockRatio));
      setStudioWidth(nextW);
      setStudioHeight(nextH);
      setStudioHeightInput(String(nextH));
      setDimensions(`${nextW}x${nextH}`);
      setState((old) => ({ ...old, settings: { ...old.settings, imageStudioSize: `${nextW}x${nextH}` } }));
    } else {
      setStudioWidth(nextW);
      setDimensions(`${nextW}x${studioHeight}`);
      setState((old) => ({ ...old, settings: { ...old.settings, imageStudioSize: `${nextW}x${studioHeight}` } }));
    }
  }

  function changeStudioHeight(value) {
    setStudioHeightInput(String(value));
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return;
    const nextH = snapImageDimension(numeric);
    if (sizeLock && sizeLockRatio > 0) {
      const nextW = snapImageDimension(Math.round(nextH * sizeLockRatio));
      setStudioWidth(nextW);
      setStudioHeight(nextH);
      setStudioWidthInput(String(nextW));
      setDimensions(`${nextW}x${nextH}`);
      setState((old) => ({ ...old, settings: { ...old.settings, imageStudioSize: `${nextW}x${nextH}` } }));
    } else {
      setStudioHeight(nextH);
      setDimensions(`${studioWidth}x${nextH}`);
      setState((old) => ({ ...old, settings: { ...old.settings, imageStudioSize: `${studioWidth}x${nextH}` } }));
    }
  }

  function syncStudioSizeInputs() {
    setStudioWidthInput(String(studioWidth));
    setStudioHeightInput(String(studioHeight));
  }

  function toggleSizeLock() {
    setSizeLock((locked) => {
      const next = !locked;
      if (next) setSizeLockRatio(studioWidth / Math.max(1, studioHeight));
      return next;
    });
  }

  function selectStudioQuality(qualityId) {
    const preset = QUALITY_PRESETS.find((item) => item.id === qualityId) || QUALITY_PRESETS[1];
    setStudioQuality(preset.id);
    const workflowForSteps = activeImageProvider?.kind === 'comfyui' ? activeWorkflow : null;
    const defaultSteps = Number(workflowForSteps?.defaults?.steps);
    // 基准固定使用工作流默认步数（无工作流时用 24），避免高质量→标准/快速时在已放大步数上叠加
    const baseSteps = defaultSteps > 0 ? defaultSteps : 24;
    setStudioSteps(String(qualityStepsFor(preset.id, baseSteps)));
  }

  async function readStudioReferenceFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) { setToast('参考图仅支持 PNG / JPEG / WebP。', 'warning'); return; }
    if (file.size > 12 * 1024 * 1024) { setToast('参考图不能超过 12MB。', 'warning'); return; }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取参考图失败。'));
        reader.readAsDataURL(file);
      });
      setStudioReferenceImage(dataUrl);
      setStudioReferenceName(file.name);
      const currentDenoise = Number(studioDenoise);
      if (!String(studioDenoise || '').trim() || !Number.isFinite(currentDenoise) || currentDenoise >= 1) {
        if (referencePrevDenoiseRef.current === null) referencePrevDenoiseRef.current = String(studioDenoise || '');
        setStudioDenoise('0.65');
      }
      if (activeImageProvider?.kind === 'comfyui' && activeWorkflow && !workflowSupportsReference(activeWorkflow)) {
        setToast('当前工作流未识别到参考图节点（LoadImage），上传后可能无法使用；请到工作流中心映射参考图节点。', 'warning');
      } else {
        setToast('已添加参考图，将使用图生图模式。', 'info');
      }
    } catch (error) {
      setToast(`读取参考图失败：${error?.message || error}`, 'error');
    }
  }

  function clearStudioReference() {
    setStudioReferenceImage('');
    setStudioReferenceName('');
    // 移除参考图时恢复上传前的降噪值（通常为空/工作流默认），避免残留 0.65 改坏 txt2img 的 KSampler
    if (referencePrevDenoiseRef.current !== null) {
      setStudioDenoise(referencePrevDenoiseRef.current);
      referencePrevDenoiseRef.current = null;
    } else if (String(studioDenoise || '').trim() === '0.65') {
      setStudioDenoise('');
    }
  }

  async function imageToDataUrl(image) {
    if (!image) return '';
    if (typeof image.dataUrl === 'string' && image.dataUrl.startsWith('data:image/')) return image.dataUrl;
    if (image.file && typeof window.mingle.readImageData === 'function') {
      try {
        const data = await window.mingle.readImageData(image.file);
        if (typeof data === 'string' && data.startsWith('data:image/')) return data;
      } catch { /* 回退到 fetch */ }
    }
    const src = imageSrc(image);
    if (!src) return '';
    const response = await fetch(src);
    if (!response.ok) throw new Error(`读取图片失败：${response.status}`);
    const blob = await response.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片失败。'));
      reader.readAsDataURL(blob);
    });
  }

  function buildImageTaskRecord(params) {
    const now = stamp();
    const steps = params.steps !== null && params.steps !== undefined && params.steps !== '' ? Number(params.steps) : (Number(params.workflow?.defaults?.steps) || null);
    const cfg = params.cfg !== null && params.cfg !== undefined && params.cfg !== '' ? Number(params.cfg) : (Number(params.workflow?.defaults?.cfg) || null);
    const sampler = String(params.sampler ?? params.workflow?.defaults?.sampler ?? '').trim();
    const scheduler = String(params.scheduler ?? params.workflow?.defaults?.scheduler ?? '').trim();
    const denoise = normalizeDenoiseValue(params.denoise);
    const resolvedNegativePrompt = params.negativePrompt === null
      ? null
      : (params.negativePrompt !== undefined
        ? String(params.negativePrompt).trim()
        : String(params.workflow?.defaults?.negativePrompt ?? '').trim());
    const realismLocked = applyRealismLock(params.prompt, resolvedNegativePrompt, isRealisticWorkflow(params.workflow));
    return {
      id: id(),
      title: String(params.title || params.prompt || '').trim().slice(0, 48) || '生成图片',
      prompt: realismLocked.prompt,
      negativePrompt: realismLocked.negativePrompt,
      width: snapImageDimension(params.width), height: snapImageDimension(params.height),
      providerId: params.provider?.id || '', providerName: params.provider?.name || '',
      workflowId: params.workflow?.id || '', workflowName: params.workflow?.name || '', workflowStamp: params.workflow?.updatedAt || '',
      model: params.model || params.provider?.model || '',
      loras: normalizeImageLoras(params.loras !== undefined ? params.loras : defaultWorkflowLoras(params.workflow)),
      steps, cfg, sampler, scheduler,
      seed: normalizeSeedValue(params.seed),
      seedMode: params.seedMode || 'random',
      denoise,
      qualityMode: params.qualityMode || '',
      presetId: params.presetId || '', presetName: params.presetName || '',
      promptSuffix: params.promptSuffix || '',
      upscaleEnabled: params.upscaleEnabled !== false,
      characters: Array.isArray(params.characters) ? params.characters : [], promptMode: params.promptMode || '',
      ...(params.storyStage ? { storyStage: params.storyStage } : {}),
      ...(Array.isArray(params.appearanceNames) && params.appearanceNames.length ? { appearanceNames: params.appearanceNames } : {}),
      referenceImage: params.referenceImage || '', referenceName: params.referenceName || '',
      force: Boolean(params.force),
      status: 'queued', progress: params.progress || (params.force ? '排队中（重画）' : '排队中'), error: '', createdAt: now,
      ...(params.chat ? { chat: params.chat } : {}),
    };
  }

  async function enqueueImage(force = false) {
    const st = stateRef.current;
    const promptMode = normalizeImagePromptMode(st.settings.imagePromptMode);
    // T34：旧固定外观前缀停用；工作室手动提示词不再自动拼接 appearanceTags/Moss。
    // 若提示词提到档案里的角色且该角色当前无衣物，按档案做一次无衣物清理；未提到角色时不干预。
    const studioArchivePersona = resolvePersona(st, currentRef.current);
    const studioArchive = archiveWithSessionPresent(studioArchivePersona?.id ? (st.appearanceArchives?.[studioArchivePersona.id] || null) : null, currentRef.current?.id || '');
    const rawStudioPrompt = String(prompt || '').trim();
    const mentionedStudioNames = [];
    for (const entry of Object.values(studioArchive?.characters || {})) {
      if (!entry) continue;
      const tokens = [entry.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])].filter(Boolean);
      if (tokens.some((token) => rawStudioPrompt.includes(token)) && !mentionedStudioNames.includes(entry.name)) mentionedStudioNames.push(entry.name);
    }
    const studioNudity = mentionedStudioNames.length
      ? enforceNudityInPrompt(rawStudioPrompt, mentionedStudioNames, studioArchive)
      : { prompt: rawStudioPrompt, changed: false, nudeNames: [] };
    const p = studioNudity.prompt;
    const studioAppearanceNames = resolveAppearanceNames(studioArchive, mentionedStudioNames, { fallbackPresent: false });
    if (!p) { setToast('请先填写画面描述。', 'error'); return; }
    const provider = resolveImageProvider(st);
    if (!provider) { openSettings('image'); setToast('先添加一个生图接口，再开始生成。', 'error'); return; }
    const workflow = provider.kind === 'comfyui'
      ? (st.workflows.find((item) => item.id === st.settings.activeWorkflowId) || null)
      : null;
    if (provider.kind === 'comfyui' && !workflow && !provider.workflow) { goView('workflows'); setToast('先在「工作流中心」导入并选择一个 ComfyUI 工作流。', 'error'); return; }
    const promptProblem = workflowPromptProblem(workflow);
    if (promptProblem) { setToast(promptProblem, 'warning'); return; }
    const sizeCheck = validateImageSize(studioWidth, studioHeight);
    if (!sizeCheck.ok && !force) { setToast(sizeCheck.warnings?.join('；') || '当前尺寸无效。', 'error'); return; }
    const count = force ? 1 : Math.max(1, Math.min(50, Math.round(Number(studioCount) || 1)));
    const activeCount = (st.imageTasks || []).filter((task) => task.status === 'queued' || task.status === 'running').length;
    if (!force && (count > 8 || activeCount + count > 8)) {
      const isCloud = provider.kind !== 'comfyui' && provider.kind !== 'sd-webui';
      const ok = await confirmDialog({
        title: '批量生图确认',
        message: `本次将加入 ${count} 个生图任务${activeCount ? `（当前还有 ${activeCount} 个进行中）` : ''}。\n\n${isCloud ? '云端接口会按次数消耗额度，并可能触发限流。' : '本地工作流会占用显存/算力，生成时间可能较长。'}\n\n确定继续吗？`,
        confirmLabel: '继续生成',
        danger: false,
      });
      if (!ok) return;
    }
    const params = currentStudioParams();
    const defaults = workflow?.defaults || {};
    const steps = params.steps ?? defaults.steps ?? null;
    const cfg = params.cfg ?? defaults.cfg ?? null;
    const sampler = params.sampler || defaults.sampler || '';
    const scheduler = params.scheduler || defaults.scheduler || '';
    const trimmedNeg = negative.trim();
    const workflowNeg = String(defaults.negativePrompt || '').trim();
    // 只有用户明确输入或工作流有默认负向时才覆盖；都为空的 ComfyUI 工作流保留 JSON 内置负向词
    const negativePrompt = trimmedNeg ? trimmedNeg : (workflowNeg ? '' : null);
    const baseSeed = params.seedMode === 'fixed'
      ? (normalizeSeedValue(params.seed) ?? normalizeSeedValue(defaults.seed))
      : (params.seedMode === 'last' ? normalizeSeedValue(st.settings.lastImageSeed) : null);
    const referenceImage = ['comfyui', 'sd-webui'].includes(provider.kind) ? studioReferenceImage : '';
    const denoise = referenceImage ? normalizeDenoiseValue(params.denoise ?? 0.65) : params.denoise;
    const normalizedSizeText = normalizeImageSizeForProvider(provider, `${studioWidth}x${studioHeight}`);
    const [taskWidth, taskHeight] = normalizedSizeText.split('x').map(Number);
    const preset = (st.imagePresets || []).find((item) => item.id === studioPresetId);
    const tasks = [];
    let lastSeed = Number.isFinite(Number(baseSeed)) ? Number(baseSeed) : 0;
    for (let i = 0; i < count; i += 1) {
      // 固定 seed 批量生成时自动递增后续 seed，避免一次提交多个完全相同的任务；
      // 单张仍严格使用用户指定的 seed，保证可复现。
      const seed = (params.seedMode === 'fixed' || params.seedMode === 'last')
        ? seedForMode('fixed', Number.isFinite(Number(baseSeed)) ? Number(baseSeed) + i : baseSeed, baseSeed)
        : seedForMode('random', null, lastSeed);
      lastSeed = seed;
      tasks.push(buildImageTaskRecord({
        title: p.slice(0, 40), prompt: p, negativePrompt, width: taskWidth, height: taskHeight,
        upscaleEnabled: st.settings.imageUpscaleEnabled !== false,
        characters: studioAppearanceNames, promptMode,
        ...(studioAppearanceNames.length ? { appearanceNames: studioAppearanceNames } : {}),
        provider, workflow, model: provider.model || '', loras: params.loras,
        steps, cfg, sampler, scheduler, seed, seedMode: params.seedMode, denoise,
        qualityMode: studioQuality, presetId: preset?.id || '', presetName: preset?.name || '',
        promptSuffix: studioPromptSuffix,
        referenceImage, referenceName: studioReferenceName,
        force: Boolean(force), progress: force ? '排队中（重画）' : (count > 1 ? `排队中（${i + 1}/${count}）` : '排队中'),
      }));
    }
    const activeKeys = new Set((st.imageTasks || [])
      .filter((task) => task && (task.status === 'queued' || task.status === 'running'))
      .map(imageCacheKeyOf)
      .filter(Boolean));
    const uniqueTasks = [];
    let skippedDuplicates = 0;
    for (const task of tasks) {
      const key = imageCacheKeyOf(task);
      if (key && activeKeys.has(key)) {
        skippedDuplicates += 1;
        continue;
      }
      if (key) activeKeys.add(key);
      uniqueTasks.push(task);
    }
    if (!uniqueTasks.length) {
      setToast('相同参数的任务已在队列中，本次未重复提交。', 'info');
      return;
    }
    const recentPrompts = [p, ...(st.settings.recentPrompts || []).filter((item) => item !== p)].slice(0, 10);
    const lastUsed = workflow ? { ...params, steps, cfg, sampler, scheduler, negativePrompt, updatedAt: stamp() } : null;
    setState((old) => ({
      ...old,
      imageTasks: trimImageTasks([...old.imageTasks, ...uniqueTasks]),
      settings: {
        ...old.settings,
        lastImageSeed: lastSeed,
        recentPrompts,
        ...(studioPresetId ? { recentImagePresets: [studioPresetId, ...(old.settings.recentImagePresets || []).filter((item) => item !== studioPresetId)].slice(0, 8) } : {}),
        ...(workflow ? { workflowLastUsed: { ...(old.settings.workflowLastUsed || {}), [workflow.id]: lastUsed } } : {}),
      },
    }));
    if (workflow) setStudioPresetId(studioPresetId);
    setToast(force
      ? '已加入重画队列（忽略缓存）。'
      : `已加入生成队列${uniqueTasks.length > 1 ? `（${uniqueTasks.length} 张）` : ''}${skippedDuplicates ? `，跳过 ${skippedDuplicates} 个重复任务` : ''}。`, 'info');
  }

  function cancelTask(task) {
    if (task.status === 'queued') {
      updateTask(task.id, { status: 'cancelled', progress: '已取消' });
      patchChatBlock(task, { status: 'cancelled' });
      applyGroupImageTaskFailure(task, '已取消生成');
      applyGroupAvatarFailure(task, '已取消生成', { cancelled: true });
    } else if (task.status === 'running') window.mingle.cancelImage(task.id);
  }
  function retryTask(task) {
    updateTask(task.id, {
      status: 'queued', error: '', progress: '排队中', finishedAt: undefined, startedAt: undefined,
      startedAtMs: undefined, durationMs: undefined,
    });
    if (task.chat) patchChatBlock(task, { status: 'queued', error: undefined, taskId: task.id });
    if (task.groupImage) {
      patchGroupMessageEntry(task, { status: 'queued', error: '', imageId: '', file: '' });
    }
    if (task.groupAvatar) avatarMemberUpdater(task, { avatarStatus: 'generating', avatarError: '' });
  }
  function clearFinishedTasks() { setState((old) => ({ ...old, imageTasks: old.imageTasks.filter((task) => task.status === 'queued' || task.status === 'running') })); }
  function pushRecentPrompt(text) {
    const value = String(text || '').trim();
    if (!value) return;
    setState((old) => {
      const prev = Array.isArray(old.settings.recentPrompts) ? old.settings.recentPrompts : [];
      return { ...old, settings: { ...old.settings, recentPrompts: [value, ...prev.filter((item) => item !== value)].slice(0, 10) } };
    });
  }
  function beginTaskEdit(task) {
    if (!task || task.status === 'running') { setToast('任务正在运行，先取消再修改提示词。', 'warning'); return; }
    setTaskEditId(task.id);
    setTaskEditPrompt(task.prompt || '');
  }
  function cancelTaskEdit() { setTaskEditId(''); setTaskEditPrompt(''); }
  async function saveTaskEdit(task) {
    let nextPrompt = String(taskEditPrompt || '').trim();
    if (!nextPrompt) { setToast('提示词不能为空。', 'warning'); return; }
    if (task.status === 'running') { setToast('任务正在运行，先取消再修改提示词。', 'warning'); return; }
    const st = stateRef.current;
    // T34：改词重跑时按档案做无衣物清理（仅当任务带有角色信息；无角色信息的任务不干预）。
    const editPersona = resolvePersona(st, (task.chat?.sessionId ? st.sessions.find((s) => s.id === task.chat.sessionId) : null) || currentRef.current);
    const editArchive = archiveWithSessionPresent(editPersona?.id ? (st.appearanceArchives?.[editPersona.id] || null) : null, task.chat?.sessionId || currentRef.current?.id || '');
    const editChars = Array.isArray(task.characters) && task.characters.length
      ? task.characters
      : (Array.isArray(task.appearanceNames) ? task.appearanceNames : []);
    if (editChars.length) nextPrompt = enforceNudityInPrompt(nextPrompt, editChars, editArchive).prompt;
    const nextSeed = task.seedMode === 'fixed' && normalizeSeedValue(task.seed) !== null
      ? normalizeSeedValue(task.seed)
      : seedForMode('random', null, st.settings.lastImageSeed);
    updateTask(task.id, {
      prompt: nextPrompt, title: nextPrompt.slice(0, 48), status: 'queued', error: '', progress: '排队中（改词重跑）',
      force: true, seed: nextSeed, finishedAt: undefined, startedAt: undefined, startedAtMs: undefined,
      durationMs: undefined, imageId: undefined,
    });
    if (task.chat) patchChatBlock(task, { status: 'queued', error: undefined, taskId: task.id, prompt: nextPrompt, title: nextPrompt.slice(0, 48) });
    setState((old) => ({ ...old, settings: { ...old.settings, lastImageSeed: nextSeed, recentPrompts: [nextPrompt, ...(old.settings.recentPrompts || []).filter((item) => item !== nextPrompt)].slice(0, 10) } }));
    setTaskEditId('');
    setTaskEditPrompt('');
    setToast('已按新提示词重新加入队列。', 'info');
  }
  function duplicateTask(task) {
    const st = stateRef.current;
    const provider = st.providers.find((item) => item.id === task.providerId && item.type === 'image');
    if (!provider) { setToast('生图接口已被删除，无法复制任务。', 'error'); return; }
    const workflow = provider.kind === 'comfyui' ? st.workflows.find((item) => item.id === task.workflowId) : null;
    const nextSeed = task.seedMode === 'fixed' && normalizeSeedValue(task.seed) !== null
      ? normalizeSeedValue(task.seed)
      : seedForMode('random', null, st.settings.lastImageSeed);
    const copy = buildImageTaskRecord({
      title: `${task.title || task.prompt.slice(0, 36)} · 副本`, prompt: task.prompt, negativePrompt: task.negativePrompt,
      width: task.width, height: task.height, provider, workflow, model: task.model || provider.model,
      loras: Array.isArray(task.loras) ? task.loras : undefined,
      steps: task.steps, cfg: task.cfg, sampler: task.sampler, scheduler: task.scheduler,
      seed: nextSeed, seedMode: 'fixed',
      denoise: task.denoise,
      qualityMode: task.qualityMode,
      presetId: task.presetId, presetName: task.presetName, referenceImage: task.referenceImage, referenceName: task.referenceName,
      storyStage: task.storyStage,
      characters: task.characters, promptMode: task.promptMode, appearanceNames: task.appearanceNames,
      force: true, progress: '排队中（复制任务）',
    });
    setState((old) => ({ ...old, imageTasks: trimImageTasks([...old.imageTasks, copy]), settings: { ...old.settings, lastImageSeed: nextSeed } }));
    setToast('已复制为新任务并加入队列。', 'info');
  }
  function loadTaskIntoStudio(task) {
    if (!task) return;
    const st = stateRef.current;
    const provider = st.providers.find((item) => item.id === task.providerId && item.type === 'image') || resolveImageProvider(st);
    if (!provider) { setToast('生图接口不存在，无法载入参数。', 'error'); return; }
    const workflow = provider.kind === 'comfyui' ? (st.workflows.find((item) => item.id === task.workflowId) || null) : null;
    const workflowMissing = provider.kind === 'comfyui' && !workflow;
    lastAppliedWorkflowRef.current = workflow?.id || '';
    setState((old) => ({
      ...old,
      settings: {
        ...old.settings,
        activeImageProviderId: provider.id,
        ...(workflow ? { activeWorkflowId: workflow.id } : (workflowMissing ? { activeWorkflowId: '' } : {})),
      },
    }));
    const seedValue = normalizeSeedValue(task.seed);
    const validSeedMode = ['random', 'fixed', 'last'].includes(task.seedMode)
      ? task.seedMode : (seedValue !== null ? 'fixed' : 'random');
    const hasRef = Boolean(task.referenceImage);
    setPrompt(task.prompt || '');
    setNegative(task.negativePrompt ?? workflow?.defaults?.negativePrompt ?? '');
    setStudioDimensions(task.width || workflow?.defaults?.width || 1024, task.height || workflow?.defaults?.height || 1024, { persist: true });
    setStudioQuality(QUALITY_PRESETS.some((item) => item.id === task.qualityMode) ? task.qualityMode : 'standard');
    setStudioSteps(task.steps !== null && task.steps !== undefined && task.steps !== '' ? String(task.steps) : '');
    setStudioCfg(task.cfg !== null && task.cfg !== undefined && task.cfg !== '' ? String(task.cfg) : '');
    setStudioSampler(String(task.sampler || ''));
    setStudioScheduler(String(task.scheduler || ''));
    setStudioSeedMode(validSeedMode);
    setStudioSeed(seedValue !== null ? String(seedValue) : '');
    setStudioDenoise(hasRef
      ? (normalizeDenoiseValue(task.denoise) ?? '')
      : (task.usedReference ? '' : (normalizeDenoiseValue(task.denoise) ?? '')));
    setStudioLoras(normalizeImageLoras(Array.isArray(task.loras) ? task.loras : activeWorkflowLoras(workflow)));
    setStudioPresetId((st.imagePresets || []).some((item) => item.id === task.presetId) ? task.presetId : '');
    setStudioPromptSuffix(String(task.promptSuffix || ''));
    referencePrevDenoiseRef.current = null;
    setStudioReferenceImage(task.referenceImage || '');
    setStudioReferenceName(task.referenceName || '');
    setTaskEditId('');
    setTaskEditPrompt('');
    openSettings('images');
    setToast(workflowMissing ? '原工作流已删除，已载入任务其余参数；请重新选择工作流。' : '已把任务参数载入工作室。', workflowMissing ? 'warning' : 'info');
  }

  async function enqueueImageRedraw(image, options = {}) {
    if (!image || !String(image.prompt || '').trim()) { setToast('这张图片没有保存提示词，无法重画。', 'warning'); return; }
    const st = stateRef.current;
    const provider = st.providers.find((item) => item.id === image.providerId && item.type === 'image') || resolveImageProvider(st);
    if (!provider) { setToast('生图接口已被删除，无法重画。', 'error'); return; }
    const workflow = provider.kind === 'comfyui'
      ? (st.workflows.find((item) => item.id === image.workflowId) || null)
      : null;
    if (provider.kind === 'comfyui' && !workflow && !provider.workflow) { setToast('原工作流已被删除，无法沿用原参数重画；请重新选择工作流或载入参数后生成。', 'error'); return; }
    const newSeed = Boolean(options.newSeed);
    const seed = newSeed
      ? seedForMode('random')
      : (normalizeSeedValue(image.seed) ?? seedForMode('random', null, st.settings.lastImageSeed));
    // T34：重画沿用档案；图片带角色信息且全为 nude 时做无衣物清理（无角色信息的手动图不干预）。
    const redrawPersona = resolvePersona(st, currentRef.current);
    const redrawArchive = archiveWithSessionPresent(redrawPersona?.id ? (st.appearanceArchives?.[redrawPersona.id] || null) : null, currentRef.current?.id || '');
    const redrawChars = Array.isArray(image.characters) && image.characters.length
      ? image.characters
      : (Array.isArray(image.appearanceNames) ? image.appearanceNames : []);
    const redrawNudity = redrawChars.length
      ? enforceNudityInPrompt(image.prompt, redrawChars, redrawArchive)
      : { prompt: image.prompt, changed: false };
    const redrawPrompt = redrawNudity.prompt;
    const redrawAppearanceNames = resolveAppearanceNames(redrawArchive, redrawChars, { fallbackPresent: false });
    const task = buildImageTaskRecord({
      title: image.title || image.prompt.slice(0, 40), prompt: redrawPrompt,
      negativePrompt: image.negativePrompt ?? workflow?.defaults?.negativePrompt ?? '',
      width: image.requestWidth || image.width || workflow?.defaults?.width || 1024,
      height: image.requestHeight || image.height || workflow?.defaults?.height || 1024,
      provider, workflow, model: image.model || provider.model,
      loras: Array.isArray(image.loras) ? image.loras : activeWorkflowLoras(workflow),
      steps: image.steps !== null && image.steps !== undefined && image.steps !== '' ? image.steps : (workflow?.defaults?.steps ?? null),
      cfg: image.cfg !== null && image.cfg !== undefined && image.cfg !== '' ? image.cfg : (workflow?.defaults?.cfg ?? null),
      sampler: image.sampler || workflow?.defaults?.sampler || '',
      scheduler: image.scheduler || workflow?.defaults?.scheduler || '',
      seed, seedMode: 'fixed',
      denoise: image.referenceImage ? (image.denoise ?? null) : (image.usedReference ? null : (image.denoise ?? null)),
      referenceImage: image.referenceImage || '', referenceName: image.referenceName || '',
      qualityMode: image.qualityMode || '', presetId: image.presetId || '', presetName: image.presetName || '',
      promptSuffix: image.promptSuffix || '',
      characters: redrawChars, promptMode: image.promptMode || 'tags',
      ...(redrawAppearanceNames.length ? { appearanceNames: redrawAppearanceNames } : {}),
      force: true, progress: newSeed ? '排队中（换种子重画）' : '排队中（同参数重画）',
    });
    setState((old) => ({ ...old, imageTasks: trimImageTasks([...old.imageTasks, task]), settings: { ...old.settings, lastImageSeed: seed } }));
    setImageDetail(null);
    goView('images');
    setToast(image.usedReference
      ? '已加入重画队列（原图参考图未保存，本次按文生图参数重画；需要图生图请重新上传参考图）。'
      : (newSeed ? '已加入换种子重画队列。' : '已加入同参数重画队列。'), 'info');
  }

  function loadImageParamsToStudio(image) {
    if (!image) return;
    const st = stateRef.current;
    const provider = st.providers.find((item) => item.id === image.providerId && item.type === 'image') || resolveImageProvider(st);
    if (!provider) { setToast('生图接口已被删除，无法载入参数。', 'error'); return; }
    const workflow = provider.kind === 'comfyui' ? (st.workflows.find((item) => item.id === image.workflowId) || null) : null;
    const workflowMissing = provider.kind === 'comfyui' && !workflow;
    lastAppliedWorkflowRef.current = workflow?.id || '';
    setState((old) => ({
      ...old,
      settings: {
        ...old.settings,
        activeImageProviderId: provider.id,
        ...(workflow ? { activeWorkflowId: workflow.id } : (workflowMissing ? { activeWorkflowId: '' } : {})),
      },
    }));
    const seedValue = normalizeSeedValue(image.seed);
    const hasStoredReference = Boolean(image.referenceImage);
    setPrompt(image.prompt || '');
    setNegative(image.negativePrompt ?? workflow?.defaults?.negativePrompt ?? '');
    setStudioDimensions(image.width || workflow?.defaults?.width || 1024, image.height || workflow?.defaults?.height || 1024, { persist: true });
    setStudioQuality(QUALITY_PRESETS.some((item) => item.id === image.qualityMode) ? image.qualityMode : 'standard');
    setStudioSteps(image.steps !== null && image.steps !== undefined && image.steps !== '' ? String(image.steps) : '');
    setStudioCfg(image.cfg !== null && image.cfg !== undefined && image.cfg !== '' ? String(image.cfg) : '');
    setStudioSampler(String(image.sampler || ''));
    setStudioScheduler(String(image.scheduler || ''));
    setStudioSeedMode(seedValue !== null ? 'fixed' : 'random');
    setStudioSeed(seedValue !== null ? String(seedValue) : '');
    // 图片记录不保存参考图 base64：没有参考图时不要把图生图遗留的 denoise 带入 txt2img
    setStudioDenoise(image.usedReference && !hasStoredReference
      ? ''
      : (normalizeDenoiseValue(image.denoise) ?? ''));
    setStudioLoras(normalizeImageLoras(Array.isArray(image.loras) ? image.loras : activeWorkflowLoras(workflow)));
    setStudioPresetId((st.imagePresets || []).some((item) => item.id === image.presetId) ? image.presetId : '');
    setStudioPromptSuffix(String(image.promptSuffix || ''));
    referencePrevDenoiseRef.current = null;
    setStudioReferenceImage(image.referenceImage || '');
    setStudioReferenceName(image.referenceName || '');
    setImageDetail(null);
    goView('images');
    setToast(
      workflowMissing ? '原工作流已删除，已载入图片其余参数；请重新选择工作流。'
        : (image.usedReference ? '已载入图片参数到工作室；原图使用的参考图未保存，如需图生图请重新上传参考图。' : '已载入图片参数到工作室。'),
      (workflowMissing || image.usedReference) ? 'warning' : 'info',
    );
  }

  async function useImageAsStudioReference(image) {
    if (!image) return;
    try {
      const dataUrl = await imageToDataUrl(image);
      if (!dataUrl) throw new Error('图片没有可用的数据。');
      setStudioReferenceImage(dataUrl);
      setStudioReferenceName(image.title || '参考图');
      const currentDenoise = Number(studioDenoise);
      if (!String(studioDenoise || '').trim() || !Number.isFinite(currentDenoise) || currentDenoise >= 1) {
        if (referencePrevDenoiseRef.current === null) referencePrevDenoiseRef.current = String(studioDenoise || '');
        setStudioDenoise('0.65');
      }
      if (!String(prompt || '').trim() && image.prompt) setPrompt(image.prompt);
      setImageDetail(null);
      goView('images');
      if (activeImageProvider?.kind === 'comfyui' && activeWorkflow && !workflowSupportsReference(activeWorkflow)) {
        setToast('已设为参考图；当前工作流未识别到 LoadImage 节点，请到工作流中心映射后使用。', 'warning');
      } else if (!['comfyui', 'sd-webui'].includes(activeImageProvider?.kind || '')) {
        setToast('已设为参考图；当前生图接口暂不支持图生图，请切换 ComfyUI / SD WebUI 接口。', 'warning');
      } else {
        setToast('已设为参考图，可调整降噪强度后生成。', 'info');
      }
    } catch (error) {
      setToast(`设为参考图失败：${error?.message || error}`, 'error');
    }
  }

  async function setImageAsPersonaAvatar(image) {
    const target = persona || stateRef.current.personas?.[0];
    if (!target) { setToast('还没有角色卡，无法设置头像。', 'warning'); return; }
    try {
      const dataUrl = await imageToDataUrl(image);
      setState((old) => ({
        ...old,
        personas: (old.personas || []).map((item) => (item.id !== target.id ? item : normalizePersona({ ...item, avatar: dataUrl, avatarFile: undefined }))),
      }));
      setImageDetail(null);
      setToast(`已设为角色「${target.name}」的头像。`);
    } catch (error) {
      setToast(`设置头像失败：${error?.message || error}`, 'error');
    }
  }

  async function setImageAsPersonaEmotion(image) {
    const target = persona || stateRef.current.personas?.[0];
    if (!target) { setToast('还没有角色卡，无法添加表情。', 'warning'); return; }
    const emotions = Array.isArray(target.emotions) ? target.emotions : [];
    if (emotions.length >= 30) { setToast('每个角色最多 30 张表情。', 'warning'); return; }
    try {
      let dataUrl = await imageToDataUrl(image);
      try {
        const { shrinkEmotionImage } = await import('./cardimport.js');
        dataUrl = await shrinkEmotionImage(dataUrl, { maxEdge: 768 });
      } catch { /* 保留原图 */ }
      const base = (String(image.title || image.prompt || 'emotion').trim().split(/[，,。\n]/)[0] || 'emotion').slice(0, 20) || 'emotion';
      let label = base;
      let seq = 2;
      while (emotions.some((item) => String(item.label || '').toLowerCase() === label.toLowerCase())) { label = `${base}-${seq}`; seq += 1; }
      const nextEmotions = [...emotions, { id: id(), label, image: dataUrl }];
      setState((old) => ({
        ...old,
        personas: (old.personas || []).map((item) => (item.id !== target.id ? item : normalizePersona({
          ...item, emotions: nextEmotions, defaultEmotion: item.defaultEmotion || label,
        }))),
      }));
      setImageDetail(null);
      setToast(`已添加角色表情「${label}」。`);
    } catch (error) {
      setToast(`添加表情失败：${error?.message || error}`, 'error');
    }
  }

  function sendImageToCurrentChat(image) {
    const session = currentRef.current;
    if (!session) { setToast('先打开一个聊天会话，再把图片发送到聊天。', 'warning'); return; }
    const st = stateRef.current;
    const sessionPersona = resolvePersona(st, session) || persona;
    const messageId = id();
    const block = {
      id: id(), messageId, versionIndex: 0, blockIndex: 0,
      title: image.title || '生成的图片', prompt: image.prompt || '', taskId: '', status: 'done',
      imageId: image.id, width: image.width || 1024, height: image.height || 1024,
      providerId: image.providerId || '', providerName: image.providerName || '',
      workflowId: image.workflowId || '', workflowName: image.workflowName || '', model: image.model || '',
      negativePrompt: image.negativePrompt ?? '', loras: Array.isArray(image.loras) ? image.loras : [],
      steps: image.steps ?? '', cfg: image.cfg ?? '', sampler: image.sampler || '', scheduler: image.scheduler || '',
      seed: image.seed ?? '', denoise: image.denoise ?? '', qualityMode: image.qualityMode || '',
      presetId: image.presetId || '', presetName: image.presetName || '', promptSuffix: image.promptSuffix || '', createdAt: stamp(),
    };
    const content = `\`\`\`img\n${JSON.stringify({ title: block.title, prompt: block.prompt })}\n\`\`\``;
    const message = {
      id: messageId, role: 'assistant', content, createdAt: stamp(), updatedAt: stamp(), model: image.model || '',
      personaId: sessionPersona?.id || '', personaName: sessionPersona?.name || '', personaColor: sessionPersona?.color || '',
      ...(sessionPersona?.avatar && (!sessionPersona.avatar.startsWith('data:') || sessionPersona.avatar.length <= 50000) ? { personaAvatar: sessionPersona.avatar } : {}),
      versions: [{ content, createdAt: stamp(), model: image.model || '', images: [block] }], versionIndex: 0,
    };
    setState((old) => ({
      ...old,
      sessions: old.sessions.map((item) => (item.id !== session.id ? item : {
        ...item,
        title: (!item.title || item.title === '新对话') ? String(block.title || '生成的图片').slice(0, 24) : item.title,
        messages: [...item.messages, message],
        updatedAt: stamp(),
      })),
    }));
    setImageDetail(null);
    closeSettings();
    setToast('已发送到当前聊天。', 'info');
  }

  async function setImageAsChatBackground(image) {
    const sid = sessionIdRef.current;
    if (!sid) { setToast('先打开一个会话，再设置聊天背景。', 'warning'); return; }
    try {
      if (!image?.id) throw new Error('图片记录无效。');
      // 只保存图片引用，避免把整张 base64 写进 state / 自动备份
      setState((old) => ({
        ...old,
        sessions: old.sessions.map((item) => (item.id !== sid ? item : {
          ...item, background: { imageId: image.id, opacity: 0.35 }, updatedAt: stamp(),
        })),
      }));
      setImageDetail(null);
      setToast('已设为当前聊天背景。');
    } catch (error) {
      setToast(`设置聊天背景失败：${error?.message || error}`, 'error');
    }
  }

  function updateStudioLora(index, patch) {
    setStudioLoras((cur) => cur.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }
  function resetStudioToWorkflowDefaults() {
    if (activeImageProvider?.kind === 'comfyui' && activeWorkflow) {
      applyWorkflowDefaults(activeWorkflow, { keepSize: false, ignoreLastUsed: true });
      setStudioPresetId('');
      setToast(`已恢复工作流「${activeWorkflow.name}」的默认参数。`, 'info');
    } else {
      const saved = parseStudioSizeValue(stateRef.current.settings.defaultImageSize || '1024x1024');
      setStudioDimensions(saved.width, saved.height, { updateRatio: true });
      setStudioQuality('standard'); setStudioSteps(''); setStudioCfg(''); setStudioSampler(''); setStudioScheduler('');
      setStudioSeedMode('random'); setStudioSeed(''); setStudioDenoise(''); setStudioLoras([]);
      setNegative(''); applyPromptSuffix('');
      setStudioReferenceImage(''); setStudioReferenceName(''); referencePrevDenoiseRef.current = null;
      setStudioPresetId('');
      setToast('已恢复默认画布与参数（参考图/后缀已清空）。', 'info');
    }
  }
  async function deleteImage(image) {
    if (!image) return;
    const ok = await confirmDialog({
      title: '删除图片',
      message: '删除这张图片？聊天里引用它的图片卡会变成可重试状态，磁盘上的图片文件也会删除。',
      confirmLabel: '删除图片',
      danger: true,
    });
    if (!ok) return;
    setState((old) => ({
      ...old,
      images: old.images.filter((item) => item.id !== image.id),
      sessions: old.sessions.map((session) => ({
        ...session,
        ...(session.background?.imageId === image.id ? { background: null } : {}),
        messages: session.messages.map((message) => ({
          ...message,
          versions: (message.versions || []).map((version) => ({
            ...version,
            ...(Array.isArray(version.images) ? {
              images: version.images.map((block) => (
                block.imageId === image.id ? { ...block, imageId: undefined, status: 'error', error: '图片已删除，可点击重画。' } : block
              )),
            } : {}),
          })),
        })),
      })),
      imageTasks: old.imageTasks.map((task) => (
        task.imageId === image.id ? { ...task, imageId: undefined, status: 'cancelled', progress: '图片已删除', finishedAt: stamp() } : task
      )),
    }));
    if (image.file) { try { await window.mingle.deleteImageFile?.(image.file); } catch { /* ignore */ } }
    setImageDetail((current) => (current?.id === image.id ? null : current));
    setToast('图片已删除。', 'info');
  }

  async function clearImageHistory() {
    const ok = await confirmDialog({
      title: '清空图片历史',
      message: '清空本地图片历史？聊天里引用到的图片会变成可重试状态，磁盘上的图片文件也会删除。',
      confirmLabel: '清空历史',
      danger: true,
    });
    if (!ok) return;
    const removedIds = new Set((stateRef.current.images || []).map((image) => image.id));
    setState((old) => ({
      ...old,
      images: [],
      imageTasks: old.imageTasks.filter((task) => task.status === 'queued' || task.status === 'running'),
      sessions: old.sessions.map((session) => ({
        ...session,
        ...(session.background?.imageId && removedIds.has(session.background.imageId) ? { background: null } : {}),
        messages: session.messages.map((message) => ({
          ...message,
          versions: (message.versions || []).map((version) => ({
            ...version,
            images: (version.images || []).map((block) => (block?.imageId && removedIds.has(block.imageId)
              ? { ...block, imageId: undefined, status: 'error', error: '图片历史已清空，可点击重试。' }
              : block)),
          })),
        })),
      })),
    }));
    setImageDetail(null);
    Promise.resolve(window.mingle.cleanupImages?.([])).catch(() => {});
    setToast('图片历史已清空。');
  }

  async function saveImageFile(image) {
    try { const saved = await window.mingle.saveImage(image, `mingle-${image.id}.${image.file?.split('.').pop() || 'png'}`); if (saved) setToast('图片已保存。'); }
    catch (error) { setToast(`保存失败：${error.message}`, 'error'); }
  }

  /* ---------- 聊天内嵌图片 ---------- */
  function retryChatImage(message, block, force = false, overrides = null) {
    const st = stateRef.current;
    const session = currentRef.current;
    if (!session || !block?.id) return;
    // D02：提示词测试模式不创建生图任务；重试/改词重画入口与补图入口一样拦截。
    if (Boolean(window.mingle?.devTools) && st.settings.imageDryRun === true) {
      setToast('提示词测试模式（imageDryRun）下不出图；要真出图请先关掉 dryRun。', 'info');
      return;
    }
    if (block.status === 'queued' || block.status === 'running') return;
    const hasOriginalProvider = Boolean(block.providerId);
    let provider = hasOriginalProvider
      ? st.providers.find((item) => item.id === block.providerId && item.type === 'image') || null
      : resolveImageProvider(st);
    if (hasOriginalProvider && !provider) { setToast('原先生成这张图片的接口已被删除，无法沿用原参数重试。', 'error'); return; }
    if (!provider) { openSettings('image'); setToast('先添加一个生图接口，再生成图片。', 'error'); return; }
    let workflow = null;
    if (provider.kind === 'comfyui') {
      if (block.workflowId) {
        workflow = st.workflows.find((item) => item.id === block.workflowId) || null;
        if (!workflow && !provider.workflow) { setToast('原先生成这张图片的工作流已被删除，无法沿用原参数重试。', 'error'); return; }
      } else {
        workflow = st.workflows.find((item) => item.id === st.settings.activeWorkflowId) || null;
      }
      if (!workflow && !provider.workflow) { goView('workflows'); setToast('先在「工作流中心」选择一个 ComfyUI 工作流。', 'error'); return; }
    }
    const [fallbackWidth, fallbackHeight] = normalizeImageSizeForProvider(provider, st.settings.defaultImageSize || '1024x1024').split('x').map(Number);
    // T34：重试 / 改词重画沿用当前 persona 的外观档案；全 nude 的图做一次无衣物清理。
    const retryPersona = resolvePersona(st, session);
    const retryArchive = archiveWithSessionPresent(retryPersona?.id ? (st.appearanceArchives?.[retryPersona.id] || null) : null, session?.id || '');
    const nudity = enforceNudityInPrompt(String(overrides?.prompt ?? block.prompt ?? '').trim(), block.characters, retryArchive);
    const nextPrompt = nudity.prompt;
    if (!nextPrompt) { setToast('提示词不能为空。', 'warning'); return; }
    const nextTitle = String(overrides?.title ?? block.title ?? '生成的图片').trim() || '生成的图片';
    const retryAppearanceNames = resolveAppearanceNames(retryArchive, block.characters, { fallbackPresent: true });
    // 重试/重画沿用“请求尺寸”而不是超分后的输出尺寸，避免 2× 工作流越重试越大。
    const rawWidth = Number(overrides?.width) || Number(block.requestWidth) || Number(block.width) || fallbackWidth || 1024;
    const rawHeight = Number(overrides?.height) || Number(block.requestHeight) || Number(block.height) || fallbackHeight || 1024;
    const [width, height] = normalizeImageSizeForProvider(provider, `${rawWidth}x${rawHeight}`).split('x').map(Number);
    const taskId = id();
    const versionIndex = message.versionIndex ?? 0;
    const cacheScope = block.cacheScope || `${session.id}:${message.id}:${block.id}`;
    const promptChanged = overrides?.prompt !== undefined && String(overrides.prompt || '').trim() !== String(block.prompt || '').trim();
    const requestedSeed = normalizeSeedValue(block.seed);
    const retrySeed = (force && !promptChanged) ? seedForMode('random', null, st.settings.lastImageSeed) : requestedSeed;
    const task = {
      id: taskId, title: nextTitle, prompt: nextPrompt,
      negativePrompt: overrides?.negativePrompt !== undefined ? overrides.negativePrompt : (block.negativePrompt ?? undefined),
      width, height,
      providerId: provider.id, providerName: block.providerName || provider.name,
      workflowId: provider.kind === 'comfyui' ? (workflow?.id || block.workflowId || '') : '',
      workflowName: provider.kind === 'comfyui' ? (workflow?.name || block.workflowName || '') : '',
      workflowStamp: provider.kind === 'comfyui' ? (workflow?.updatedAt || block.workflowStamp || '') : '',
      model: block.model || provider.model || '',
      loras: provider.kind === 'comfyui'
        ? (Array.isArray(block.loras) ? normalizeImageLoras(block.loras) : (workflow ? activeWorkflowLoras(workflow) : []))
        : [],
      steps: block.steps !== undefined && block.steps !== null && block.steps !== '' ? block.steps : '',
      cfg: block.cfg !== undefined && block.cfg !== null && block.cfg !== '' ? block.cfg : '',
      sampler: block.sampler || '',
      scheduler: block.scheduler || '',
      seed: retrySeed,
      seedMode: retrySeed !== null ? 'fixed' : 'random',
      promptSuffix: block.promptSuffix || '',
      cacheScope,
      denoise: normalizeDenoiseValue(block.denoise),
      qualityMode: block.qualityMode || '',
      presetId: block.presetId || '', presetName: block.presetName || '',
      characters: Array.isArray(block.characters) ? block.characters : [],
      promptMode: block.promptMode || 'tags',
      ...(block.storyStage ? { storyStage: block.storyStage } : {}),
      ...(retryAppearanceNames.length ? { appearanceNames: retryAppearanceNames } : (block.appearanceNames ? { appearanceNames: block.appearanceNames } : {})),
      force: Boolean(force),
      status: 'queued', progress: force ? '排队中（重画）' : '排队中', error: '', createdAt: stamp(),
      chat: { sessionId: session.id, messageId: message.id, versionIndex, blockId: block.id },
    };
    setState((old) => ({
      ...old,
      imageTasks: trimImageTasks([...old.imageTasks, task]),
      sessions: old.sessions.map((s) => (s.id !== session.id ? s : {
        ...s,
        messages: s.messages.map((m) => (m.id !== message.id ? m : {
          ...m,
          versions: (m.versions || []).map((v, i) => (i !== versionIndex ? v : { ...v, images: (v.images || []).map((b) => (b.id === block.id ? { ...b, ...(overrides ? { title: nextTitle, prompt: nextPrompt, width, height } : {}), ...(retryAppearanceNames.length ? { appearanceNames: retryAppearanceNames } : {}), ...(provider.kind !== 'comfyui' ? { workflowId: '', workflowName: '', workflowStamp: '', loras: [] } : {}), cacheScope, taskId, status: 'queued', error: undefined } : b)) })),
        })),
      })),
    }));
    setToast(force ? '已重新加入生成队列（重画），新图完成前会保留原图。' : '已重新加入生成队列。');
  }

  function renderChatImageBlock(message, keyIndex, block, stateBlock) {
    const key = `${message.id}-img-${keyIndex}`;
    const title = stateBlock?.title || block?.title || '生成的图片';
    const task = stateBlock?.taskId ? state.imageTasks.find((item) => item.id === stateBlock.taskId) : null;
    const redrawing = Boolean(stateBlock?.imageId) && (task?.status === 'queued' || task?.status === 'running' || stateBlock?.status === 'queued' || stateBlock?.status === 'running');
    if (stateBlock?.imageId) {
      const image = state.images.find((item) => item.id === stateBlock.imageId);
      if (image) {
        const imageProviderKind = (state.providers.find((item) => item.id === image.providerId)?.kind) || '';
        return <figure className="chat-image-card" key={key}>
          <button type="button" className="chat-image-frame" onClick={() => setImageDetail(image)} title="查看大图"><SmoothImage src={imageSrc(image)} alt={title} onLoad={() => { if (stickRef.current) { const el = chatBodyRef.current; if (el) el.scrollTop = el.scrollHeight; } }} /></button>
          <figcaption className="chat-image-caption">
            <div className="chat-image-head"><b>{title}</b>{image.workflowName && imageProviderKind === 'comfyui' ? <em>{image.workflowName}</em> : null}</div>
            {stateBlock.think && <p className="chat-image-think">{stateBlock.think}</p>}
            {redrawing && <p className="chat-image-think">正在重新生成，新图完成前会保留当前图片。</p>}
            {stateBlock.status === 'error' && stateBlock.error && <p className="chat-image-think">重画失败：{stateBlock.error}（仍保留上一次的图片）</p>}
            <div className="chat-image-actions">
              <button type="button" onClick={() => setImageDetail(image)}><ImageIcon size={13} />查看</button>
              <button type="button" onClick={() => saveImageFile(image)}><Download size={13} />保存</button>
              <button type="button" disabled={redrawing} onClick={() => retryChatImage(message, stateBlock, true)}><WandSparkles size={13} />{redrawing ? '重画中…' : '重画'}</button>
              <button type="button" disabled={redrawing} onClick={() => openBlockImageEdit(message, stateBlock)} title="修改提示词或让 AI 重写后再重画"><Pencil size={13} />改词重画</button>
              <button type="button" disabled={redrawing} onClick={() => deleteImage(image)} className="danger" title="删除这张图片"><Trash2 size={13} />删除</button>
            </div>
          </figcaption>
        </figure>;
      }
    }
    if (stateBlock?.status === 'error' || task?.status === 'error') {
      const reason = stateBlock?.error || task?.error || '生成失败。';
      return <div className="chat-image-card pending error" key={key}>
        <div className="chat-image-state"><CircleHelp size={16} /><div><b>{title}</b><span>图片生成失败：{reason}</span></div></div>
        {stateBlock && <div className="chat-image-actions"><button type="button" onClick={() => retryChatImage(message, stateBlock)}><WandSparkles size={13} />重试</button><button type="button" onClick={() => openBlockImageEdit(message, stateBlock)}><Pencil size={13} />改词重画</button></div>}
      </div>;
    }
    if (stateBlock?.status === 'cancelled' || task?.status === 'cancelled') {
      return <div className="chat-image-card pending error" key={key}>
        <div className="chat-image-state"><CircleHelp size={16} /><div><b>{title}</b><span>图片生成已取消。</span></div></div>
        {stateBlock && <div className="chat-image-actions"><button type="button" onClick={() => retryChatImage(message, stateBlock)}><WandSparkles size={13} />重新生成</button><button type="button" onClick={() => openBlockImageEdit(message, stateBlock)}><Pencil size={13} />改词重画</button></div>}
      </div>;
    }
    if (stateBlock?.status === 'dry-run') {
      // D02 提示词测试模式：只保留 img 块/提示词，不生成图片。
      return <div className="chat-image-card pending" key={key}>
        <div className="chat-image-state"><CircleHelp size={16} /><div><b>{title}</b><span>提示词测试模式：只保留提示词，未生成图片。</span></div></div>
        {stateBlock && <div className="chat-image-actions"><button type="button" onClick={() => openBlockImageEdit(message, stateBlock)}><Pencil size={13} />改词重画</button></div>}
      </div>;
    }
    if (stateBlock?.status === 'awaiting') {
      return <div className="chat-image-card pending" key={key}>
        <div className="chat-image-state"><LoaderCircle className="spin" size={16} /><div><b>{title}</b><span>等待确认或修改提示词后开始生成…</span></div></div>
      </div>;
    }
    if (!stateBlock && !message.streaming) {
      return <div className="chat-image-card pending error" key={key}>
        <div className="chat-image-state"><CircleHelp size={16} /><div><b>{title}</b><span>未生成图片：未配置生图接口，或聊天配图已关闭。</span></div></div>
      </div>;
    }
    const pendingText = !stateBlock && message.streaming
      ? '正在构思画面，准备生成图片…'
      : task?.status === 'running'
        ? (task.progress || '正在生成图片…')
        : '正在排队生成图片…';
    return <div className="chat-image-card pending" key={key}>
      <div className="chat-image-state"><LoaderCircle className="spin" size={16} /><div><b>{title}</b><span>{pendingText}</span></div></div>
    </div>;
  }

  function resolveCurrentStatusData() {
    if (!current) return null;
    if (!usesStatusPlaceholder(current.messages || [])) return null;
    const messages = current.messages || [];
    if (messages.some((item) => item && item.streaming)) {
      return statusVarsCacheRef.current.sessionId === current.id ? statusVarsCacheRef.current.data : null;
    }
    const last = messages[messages.length - 1];
    const scopedBooks = scopedWorldBooksForPersona(state.worldBooks || [], persona, state.personas || []);
    const booksKey = scopedBooks.map((book) => `${book.id}:${book.enabled !== false ? 1 : 0}:${book.updatedAt || ''}`).join(',');
    const key = `${current.id}:${persona?.id || ''}:${messages.length}:${last?.id || ''}:${String(last?.content || '').length}:${last?.versionIndex ?? 0}:${booksKey}`;
    if (statusVarsCacheRef.current.key !== key) {
      const data = buildStatusVariables({ messages, worldBooks: scopedBooks, messageId: last?.id || '', userName: state.settings.userName || '你', charName: persona?.name || '' });
      statusVarsCacheRef.current = { sessionId: current.id, key, data };
    }
    return statusVarsCacheRef.current.data;
  }

  function renderAssistantBody(message) {
    const rawContent = message.content || (message.streaming && !message.reasoning ? '…' : '');
    const statusVars = resolveCurrentStatusData();
    const statusMessages = (current?.messages || []).filter((item) => item && item.role === 'assistant' && !item.hidden);
    const latestAssistantId = statusMessages.length ? statusMessages[statusMessages.length - 1].id : '';
    // 只对自带 <StatusPlaceHolderImpl/> 格式的卡（如狐狸美母）给最新 AI 回复补状态栏；其它角色卡保持各自格式，不套用。
    const needsStatusPlaceholder = Boolean(statusVars)
      && message.role === 'assistant'
      && message.id === latestAssistantId
      && !message.streaming
      && !/<StatusPlaceHolderImpl\s*\/?>/i.test(rawContent);
    const displayRaw = needsStatusPlaceholder ? `${rawContent}

<StatusPlaceHolderImpl/>` : rawContent;
    // T34：<appearance> 数据块不显示；流式时未闭合块从 <appearance 到结尾隐藏。
    const { text: content, panels } = extractPresetPanels(stripEmotionTagsForDisplay(stripAppearanceBlock(displayRaw)));
    const { text: bodyContent, options: chatOptions, consumeOptionsPanel } = extractChatOptions(content, panels);
    const segments = splitImageContent(bodyContent, message.streaming);
    const version = message.versions?.[message.versionIndex ?? 0];
    const blocks = version?.images || [];
    const consumedImageIndexes = new Set(segments.filter((segment) => segment.type === 'image').map((segment) => segment.index));
    const expectedImages = Math.max(0, Number(message.imageExpected || message.imageShortfall?.expected || 0));
    const missingImages = Math.max(0, expectedImages - blocks.length);
    const showInlineContinue = message.role === 'assistant' && !message.streaming && (message.stopped || message.truncated) && regenerableId === message.id;
    const auxBreak = showInlineContinue ? unclosedAuxTag(rawContent) : null;
    const visiblePanels = consumeOptionsPanel ? panels.filter((panel) => panel.tag !== 'options') : panels;
    const showLatestPanels = visiblePanels.length > 0 && (regenerableId === message.id || message.streaming);
    const showChatOptions = message.role === 'assistant' && !message.streaming && regenerableId === message.id && chatOptions.length > 0;
    return <>
      {message.reasoning ? <details className="msg-reasoning" open={Boolean(message.streaming)}>
        <summary>{message.streaming ? '思考中…' : '思考过程'}</summary>
        <div className="msg-reasoning-body">{message.reasoning}</div>
      </details> : null}
      {segments.map((segment, i) => {
        if (segment.type === 'text') {
          if (!segment.text.trim()) return null;
          return <Markdown key={`${message.id}-t-${i}`} content={applyRegexRules(segment.text, personaRegexRules)} renderHtml={state.settings.renderHtmlBlocks !== false && !message.streaming} htmlContext={{ messageId: message.id, message: rawContent, stat_data: statusVars?.stat_data || null, worldbooks: htmlWorldBookContext }} />;
        }
        return renderChatImageBlock(message, i, segment.block, blocks[segment.index]);
      })}
      {blocks.map((block, index) => {
        if (!block || consumedImageIndexes.has(index)) return null;
        return renderChatImageBlock(message, `extra-${index}`, { title: block.title || '生成的图片', prompt: block.prompt || '' }, block);
      })}
      {showChatOptions && <div className="chat-options" role="group" aria-label="剧情选项">
        {chatOptions.map((option) => <button
          type="button"
          key={option.id}
          className={`chat-option-btn ${option.custom ? 'custom' : ''}`}
          disabled={busy}
          onClick={() => chooseChatOption(option)}
          title={option.custom ? '点击后在输入框填写自己的行动' : `发送这个选项：${option.text}`}
        >
          <span className="chat-option-label">{option.custom ? '✎' : option.label}</span>
          <span className="chat-option-text">{option.custom ? '自定义行动…' : option.text}</span>
        </button>)}
      </div>}
      {showLatestPanels && <div className="msg-preset-panels">
        {visiblePanels.map((panel, index) => <details className="msg-preset-panel" key={`${message.id}-panel-${index}`}>
          <summary>{panel.title}{panel.partial ? '（未完成）' : ''}</summary>
          <div className="msg-preset-panel-body">{applyRegexRules(panel.body, personaRegexRules)}</div>
        </details>)}
      </div>}
      {showInlineContinue && <div className="inline-continue-row">
        {auxBreak ? <>
          <button type="button" className="inline-continue-btn" onClick={() => continueGeneration(message)} disabled={busy} title="继续写完当前未闭合的辅助标签">
            <Play size={12} />{busy ? '生成中…' : '补完这个标签'}
          </button>
          <button type="button" className="inline-continue-btn subtle" onClick={() => continueGeneration(message, { skipAux: true })} disabled={busy} title="移除未完成的辅助标签，从正文继续写">
            <Play size={12} />跳过旧标签，从正文继续
          </button>
          <span className="inline-continue-hint">断点在 &lt;{auxBreak}&gt; 内，可自己选怎么续写</span>
        </> : <>
          <button type="button" className="inline-continue-btn" onClick={() => continueGeneration(message)} disabled={busy} title="从断掉的地方接着写，不新建气泡">
            <Play size={12} />{busy ? '生成中…' : '从这里继续写'}
          </button>
          <span className="inline-continue-hint">从断点续写，不会新开一条回复</span>
        </>}
      </div>}
      {missingImages > 0 && !message.streaming && message.role === 'assistant' && <div className="image-shortfall">
        <CircleHelp size={14} />
        <span>本轮要求 {expectedImages} 张图，模型只返回了 {blocks.length} 张</span>
        <button type="button" onClick={() => fillMissingImages(message)} disabled={imageFillBusyId === message.id || busy}>
          <WandSparkles size={13} />{imageFillBusyId === message.id ? '补图中…' : `补足剩余 ${missingImages} 张`}
        </button>
      </div>}
    </>;
  }

  useEffect(() => {
    if (!rewriteDialog) selectionMenuOpenRef.current = false;
  }, [rewriteDialog]);

  useEffect(() => {
    function handleSelection() {
      if (selectionMenuOpenRef.current) return;
      if (document.querySelector('.modal-backdrop')) { setSelectionTool(null); return; }
      const sel = window.getSelection?.();
      const selected = String(sel?.toString?.() || '').trim();
      if (!selected || selected.length < 2) { setSelectionTool(null); return; }
      const anchor = sel.anchorNode;
      const el = anchor?.nodeType === 3 ? anchor.parentElement : anchor;
      if (!el || el.closest?.('textarea,input,select,.composer,.selection-toolbar,.modal-backdrop,.rewrite-dialog')) { setSelectionTool(null); return; }
      const msgEl = el.closest?.('.message.assistant');
      const messageId = msgEl?.getAttribute?.('data-message-key') || '';
      if (!msgEl || !messageId) { setSelectionTool(null); return; }
      let rect;
      try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch { rect = null; }
      if (!rect || (rect.width === 0 && rect.height === 0)) { setSelectionTool(null); return; }
      const x = Math.min(Math.max(8, rect.left + rect.width / 2 - 135), Math.max(8, window.innerWidth - 290));
      const y = Math.max(8, rect.top - 48);
      setSelectionTool({ messageId, text: selected.slice(0, 4000), x, y });
    }
    document.addEventListener('mouseup', handleSelection);
    document.addEventListener('keyup', handleSelection);
    return () => { document.removeEventListener('mouseup', handleSelection); document.removeEventListener('keyup', handleSelection); };
  }, []);

  useEffect(() => {
    if (!chapterMenuOpen) return undefined;
    function close(event) {
      if (event.type === 'keydown' && event.key !== 'Escape') return;
      if (event.type === 'mousedown' && event.target?.closest?.('.chapter-nav-wrap')) return;
      setChapterMenuOpen(false);
    }
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [chapterMenuOpen]);

  if (!ready) {
    return <div className="loading-screen"><span className="brand-mark"><Sparkles size={18} /></span><LoaderCircle className="spin" size={18} />正在打开本地工作区</div>;
  }

  function renderWorldbookDefaults() {
    const toNumber = (value, min, max, fallback) => {
      const numeric = Math.round(Number(value));
      if (!Number.isFinite(numeric)) return fallback;
      return Math.min(max, Math.max(min, numeric));
    };
    return <div className="st-form wb-global-settings">
      <div className="st-field">
        <b style={{ fontSize: 12 }}>世界书全局触发默认</b>
        <span className="field-hint">这里是所有世界书的默认行为；在下方世界书编辑器里可以按每本书单独覆盖。修改立即生效。</span>
      </div>
      <div className="st-row2">
        <label className="st-field">扫描最近消息条数（1–50）
          <input
            type="number"
            min="1"
            max="50"
            value={state.settings.worldbookScanDepth ?? 6}
            onChange={(event) => setState((old) => ({ ...old, settings: { ...old.settings, worldbookScanDepth: toNumber(event.target.value, 1, 50, 6) } }))}
          />
        </label>
        <label className="st-field">Token 预算（0 = 不限制）
          <input
            type="number"
            min="0"
            step="100"
            value={state.settings.worldbookTokenBudget ?? 0}
            onChange={(event) => setState((old) => ({ ...old, settings: { ...old.settings, worldbookTokenBudget: toNumber(event.target.value, 0, 200000, 0) } }))}
          />
        </label>
      </div>
      <label className="st-check">
        <input
          type="checkbox"
          checked={state.settings.worldbookRecursive === true}
          onChange={(event) => setState((old) => ({ ...old, settings: { ...old.settings, worldbookRecursive: event.target.checked } }))}
        />
        默认开启递归触发（已命中条目的正文可继续触发其他条目）
      </label>
      <span className="field-hint">Token 预算按统一估算（中文约 1.6 字/token、英文约 4 字符/token；估算，不是账单）；超出预算的条目会在“本轮发送了什么”里标出。</span>
    </div>;
  }

  function renderImageStudio() {
    return <ImageStudio
      state={state}
      setState={setState}
      activeImageProvider={activeImageProvider}
      activeWorkflow={activeWorkflow}
      persona={persona}
      prompt={prompt}
      setPrompt={setPrompt}
      negative={negative}
      setNegative={setNegative}
      studioWidth={studioWidth}
      studioHeight={studioHeight}
      studioWidthInput={studioWidthInput}
      studioHeightInput={studioHeightInput}
      sizeLock={sizeLock}
      selectStudioSizePreset={selectStudioSizePreset}
      changeStudioWidth={changeStudioWidth}
      changeStudioHeight={changeStudioHeight}
      syncStudioSizeInputs={syncStudioSizeInputs}
      toggleSizeLock={toggleSizeLock}
      studioQuality={studioQuality}
      selectStudioQuality={selectStudioQuality}
      studioSteps={studioSteps}
      setStudioSteps={setStudioSteps}
      studioCfg={studioCfg}
      setStudioCfg={setStudioCfg}
      studioSampler={studioSampler}
      setStudioSampler={setStudioSampler}
      studioScheduler={studioScheduler}
      setStudioScheduler={setStudioScheduler}
      studioSeedMode={studioSeedMode}
      setStudioSeedMode={setStudioSeedMode}
      studioSeed={studioSeed}
      setStudioSeed={setStudioSeed}
      studioDenoise={studioDenoise}
      setStudioDenoise={setStudioDenoise}
      studioLoras={studioLoras}
      updateStudioLora={updateStudioLora}
      studioCount={studioCount}
      setStudioCount={setStudioCount}
      studioPresetId={studioPresetId}
      setStudioPresetId={setStudioPresetId}
      applyImagePresetToStudio={applyImagePresetToStudio}
      setPresetDialogOpen={setPresetDialogOpen}
      setPresetDialogEditingId={setPresetDialogEditingId}
      studioAdvancedOpen={studioAdvancedOpen}
      handleStudioAdvancedToggle={handleStudioAdvancedToggle}
      studioReferenceImage={studioReferenceImage}
      studioReferenceName={studioReferenceName}
      readStudioReferenceFile={readStudioReferenceFile}
      clearStudioReference={clearStudioReference}
      studioPromptRewriting={studioPromptRewriting}
      transformStudioPrompt={transformStudioPrompt}
      enqueueImage={enqueueImage}
      openSettings={openSettings}
      goView={goView}
      selectStudioWorkflow={selectStudioWorkflow}
      resetStudioToWorkflowDefaults={resetStudioToWorkflowDefaults}
      setChatDefaultFromStudio={setChatDefaultFromStudio}
      taskEditId={taskEditId}
      taskEditPrompt={taskEditPrompt}
      setTaskEditPrompt={setTaskEditPrompt}
      cancelAllImageTasks={cancelAllImageTasks}
      retryFailedImageTasks={retryFailedImageTasks}
      clearFinishedTasks={clearFinishedTasks}
      retryTask={retryTask}
      cancelTask={cancelTask}
      beginTaskEdit={beginTaskEdit}
      saveTaskEdit={saveTaskEdit}
      cancelTaskEdit={cancelTaskEdit}
      duplicateTask={duplicateTask}
      loadTaskIntoStudio={loadTaskIntoStudio}
      clearImageHistory={clearImageHistory}
      setImageDetail={setImageDetail}
      saveImageFile={saveImageFile}
      deleteImage={deleteImage}
    />;
  }

  const chatImagePolicy = chatImagePolicyOption(state.settings?.chatImageCount);
  const chatImagePolicyOptions = [
    ['off', '关闭配图'],
    ['story', '仅剧情'],
    ['auto', '自动配图'],
    ['soft:4', '最多 4 张'],
    ['4', '固定 4 张'],
  ];
  if (!chatImagePolicyOptions.some(([value]) => value === chatImagePolicy.value)) {
    chatImagePolicyOptions.push([chatImagePolicy.value, chatImagePolicy.label]);
  }
  const currentSessionPresetId = current
    ? (resolveSessionPreset(state.presets, current.presetId)?.id || state.settings.defaultPresetId)
    : state.settings.defaultPresetId;

  const detailImageIndex = imageDetail ? state.images.findIndex((item) => item.id === imageDetail.id) : -1;
  const detailPrevImage = detailImageIndex > 0 ? state.images[detailImageIndex - 1] : null;
  const detailNextImage = detailImageIndex >= 0 && detailImageIndex < state.images.length - 1 ? state.images[detailImageIndex + 1] : null;
  // 时间顺序：最旧为第 1 张、最新为最后一张；← 上一张（更旧），→ 下一张（更新）
  const detailPositionText = detailImageIndex >= 0 ? `${state.images.length - detailImageIndex} / ${state.images.length}` : '';

  const activeAppTab = settingsTarget.open
    ? (settingsTarget.section === 'images' ? 'images' : settingsTarget.section === 'characters' ? 'characters' : 'settings')
    : (groupView ? 'group' : 'chat');
  const appTabs = [
    ['chat', '单聊'],
    ['group', '群聊'],
    ['images', '图片创作'],
    ['characters', '角色中心'],
    ['settings', '设置'],
  ];

  return <div className="app-frame">
    <nav className="app-tabs" aria-label="主导航">
      {appTabs.map(([key, label]) => <button key={key} type="button" className={`app-tab ${activeAppTab === key ? 'active' : ''}`} aria-current={activeAppTab === key ? 'page' : undefined} onClick={() => { void switchAppTab(key); }}>{label}</button>)}
    </nav>
    <div className={`app-shell tavo-shell ${settingsTarget.open ? 'settings-open' : ''}`}>
    {settingsTarget.open ? <div className="tavo-settings-page">
      <Suspense fallback={<div className="lazy-page-loading">正在加载设置…</div>}>
      <SettingsPage
        key={settingsTarget.key}
        state={state}
        initialSection={settingsTarget.section}
        initialPanel={settingsTarget.panel}
        onBack={closeSettings}
        onRegisterLeaveGuard={(fn) => { settingsLeaveGuardRef.current = fn; }}
        onUpdateSettings={(change) => setState((old) => ({ ...old, settings: { ...old.settings, ...change } }))}
        onSaveProvider={addProvider}
        onRemoveProvider={removeProvider}
        onSaveWorkflow={saveWorkflow}
        onSetMemories={(memories) => setState((old) => ({ ...old, memories }))}
        onSetRegexRules={(regexRules) => setState((old) => ({ ...old, regexRules }))}
        onToast={setToast}
        plugins={plugins}
        onPluginsChange={setPlugins}
        onOpenFeedback={() => setFeedbackOpen(true)}
        embedded={{
          images: renderImageStudio(),
          workflows: <Suspense fallback={<div className="lazy-page-loading">正在加载工作流中心…</div>}><WorkflowCenter workflows={state.workflows} activeWorkflowId={state.settings.activeWorkflowId} imageProvider={activeImageProvider} onSave={saveWorkflow} onDelete={deleteWorkflow} onSetActive={(workflowIdValue) => setState((old) => ({ ...old, settings: { ...old.settings, activeWorkflowId: workflowIdValue } }))} onImport={importWorkflow} onExport={exportWorkflow} onToast={setToast} /></Suspense>,
          characters: <Suspense fallback={<div className="lazy-page-loading">正在加载角色…</div>}><CharacterCenter personas={state.personas} providers={state.providers} currentPersonaId={persona?.id} userName={state.settings.userName || '你'} autoImport={pendingCharacterImport} onAutoImportDone={() => setPendingCharacterImport(false)} autoCreate={pendingCharacterCreate} onAutoCreateDone={() => setPendingCharacterCreate(false)} onStartChat={startNewSessionForPersona} onSave={savePersona} onDelete={removePersona} onExport={exportPersona} onImport={importPersona} onImportWorldBook={importWorldBook} onImportRegex={importRegexRulesFromCard} onToast={setToast} /></Suspense>,
          presets: <Suspense fallback={<div className="lazy-page-loading">正在加载预设…</div>}><LibraryCenter key="embed-presets" embedded initialTab="presets" sessions={state.sessions} presets={state.presets} worldBooks={state.worldBooks} activePresetId={resolveSessionPreset(state.presets, current?.presetId)?.id || resolveSessionPreset(state.presets, state.settings.defaultPresetId)?.id || DEFAULT_PRESET_ID} onSetActivePreset={setActivePreset} onSavePreset={savePreset} onDeletePreset={deletePreset} onImportPreset={importPreset} onSaveWorldBook={saveWorldBook} onDeleteWorldBook={deleteWorldBook} onImportWorldBook={importWorldBook} onExportPreset={(preset) => exportJson(`${String(preset.name || 'preset').replace(/[\\/:*?"<>|]/g, '_')}.preset.json`, presetCard(preset))} onExportWorldBook={(book) => exportJson(`${String(book.name || 'worldbook').replace(/[\\/:*?"<>|]/g, '_')}.worldbook.json`, worldBookCard(book))} onToast={setToast} /></Suspense>,
          worldbooks: <>{renderWorldbookDefaults()}<Suspense fallback={<div className="lazy-page-loading">正在加载世界书…</div>}><LibraryCenter key="embed-worldbooks" embedded initialTab="worldbooks" sessions={state.sessions} presets={state.presets} worldBooks={state.worldBooks} activePresetId={resolveSessionPreset(state.presets, current?.presetId)?.id || resolveSessionPreset(state.presets, state.settings.defaultPresetId)?.id || DEFAULT_PRESET_ID} onSetActivePreset={setActivePreset} onSavePreset={savePreset} onDeletePreset={deletePreset} onImportPreset={importPreset} onSaveWorldBook={saveWorldBook} onDeleteWorldBook={deleteWorldBook} onImportWorldBook={importWorldBook} onExportPreset={(preset) => exportJson(`${String(preset.name || 'preset').replace(/[\\/:*?"<>|]/g, '_')}.preset.json`, presetCard(preset))} onExportWorldBook={(book) => exportJson(`${String(book.name || 'worldbook').replace(/[\\/:*?"<>|]/g, '_')}.worldbook.json`, worldBookCard(book))} onToast={setToast} /></Suspense></>,
        }}
      />
      </Suspense>
    </div> : <>
    <aside className="sidebar tavo-sidebar" style={{ width: sidebarWidth, flexBasis: sidebarWidth }}>
      <div className="tavo-side-head">
        <div className="tavo-brand">
          <span className="brand-mark" title="Mingle AI"><Sparkles size={18} /></span>
          <div><b>Mingle AI</b><small>v0.1.0</small></div>
        </div>
        <div className="tavo-side-actions">
          <button className={`icon-button ${searchOpen ? 'on' : ''}`} title="搜索对话" onClick={() => {
            setFilterMenuOpen(false);
            if (searchOpen) { setSearchOpen(false); setQuery(''); }
            else { setSearchOpen(true); setTimeout(() => searchRef.current?.focus(), 60); }
          }}><Search size={16} /></button>
          <button className={`icon-button ${batchMode ? 'on' : ''}`} title={batchMode ? '退出批量管理' : '批量管理'} onClick={() => { setBatchMode(!batchMode); setSelectedIds([]); }}><ListChecks size={16} /></button>
          <button className="icon-button" title="新建对话" onClick={openNewChatPicker}><Plus size={18} /></button>
        </div>
      </div>
      {persona && <button type="button" className="tavo-new-current" title={`用「${persona.name || '当前角色'}」新建对话`} onClick={() => startNewSessionForPersona(persona)}>
        <MessageSquarePlus size={15} />
        <span>用当前角色新建对话</span>
        <em>{persona.name || '当前角色'}</em>
      </button>}
      {searchOpen && <label className="search-field tavo-search"><Search size={14} /><input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、消息、标签" /></label>}
      <div className="tavo-list-head">
        <button type="button" className="tavo-list-title" title={sessionFilterTitle} onClick={() => setFilterMenuOpen((open) => !open)}>
          <span>{sessionFilterTitle}</span><em>{orderedSessions.length}</em><ChevronDown size={13} />
        </button>
        {filterMenuOpen && <div className="tavo-filter-pop">
          <button type="button" className={filterMode === 'all' ? 'active' : ''} onClick={() => { setFilterMode('all'); setFilterMenuOpen(false); }}>全部聊天</button>
          <button type="button" className={filterMode === 'favorite' ? 'active' : ''} onClick={() => { setFilterMode('favorite'); setFilterMenuOpen(false); }}><Star size={12} />收藏</button>
          {state.personas.length > 1 && <select value={personaFilter} onChange={(event) => { setPersonaFilter(event.target.value); setFilterMenuOpen(false); }}>
            <option value="">所有角色</option>
            {state.personas.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名角色'}</option>)}
          </select>}
          {folders.length > 0 && <select value={folderFilter} onChange={(event) => { setFolderFilter(event.target.value); setFilterMenuOpen(false); }}>
            <option value="">所有文件夹</option>
            <option value="__none">未分类</option>
            {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
          </select>}
          {tags.length > 0 && <select value={tagFilter} onChange={(event) => { setTagFilter(event.target.value); setFilterMenuOpen(false); }} aria-label="按标签筛选">
            <option value="">所有标签</option>
            {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>}
          {hasActiveSessionFilters && <button type="button" className="tavo-filter-reset" onClick={clearSessionFilters}><X size={12} />清除全部筛选</button>}
        </div>}
      </div>
      {activeSessionFilters.length > 0 && <div className="tavo-active-filters" aria-label="当前生效的筛选">
        {activeSessionFilters.map((chip) => <span className="tavo-filter-tag" key={chip.key}>
          {chip.key === 'favorite' && <Star size={11} />}
          <span>{chip.label}</span>
          <button type="button" title={`移除筛选：${chip.label}`} aria-label={`移除筛选：${chip.label}`} onClick={() => removeSessionFilter(chip.key)}><X size={11} /></button>
        </span>)}
        <button type="button" className="tavo-filter-clear" onClick={clearSessionFilters}>清除筛选</button>
      </div>}
      {batchMode && <div className="batch-bar"><span>已选 {selectedIds.length} 项</span><button onClick={() => setSelectedIds(selectedIds.length === orderedSessions.length && orderedSessions.length ? [] : orderedSessions.map((item) => item.id))}>{selectedIds.length === orderedSessions.length && orderedSessions.length ? '取消全选' : '全选'}</button><button disabled={!selectedIds.length} onClick={deleteSelectedSessions}>删除所选</button></div>}
      <div className="session-list">
        {(state.personas.length > 0 || !state.sessions.length) && orderedSessions.map((item) => <div key={item.id} className="session-row-wrap">
          {editingSessionId === item.id ? <div className="session-edit">
            <label>标题<input value={sessionDraft.title} onChange={(event) => setSessionDraft({ ...sessionDraft, title: event.target.value })} /></label>
            <label>文件夹<input value={sessionDraft.folder} onChange={(event) => setSessionDraft({ ...sessionDraft, folder: event.target.value })} placeholder="例如：工作" /></label>
            <label>标签<input value={sessionDraft.tags} onChange={(event) => setSessionDraft({ ...sessionDraft, tags: event.target.value })} placeholder="用逗号分隔" /></label>
            <div className="session-edit-actions"><button onClick={() => setEditingSessionId('')}>取消</button><button className="primary" onClick={() => saveSessionMeta(item)}>保存</button></div>
          </div> : <div className={`session-row ${item.id === current?.id ? 'active' : ''}`} onContextMenu={(event) => { event.preventDefault(); setSessionMenu({ sessionId: item.id, x: Math.min(event.clientX, window.innerWidth - 190), y: Math.min(event.clientY, window.innerHeight - 300) }); }}>
            {batchMode && <input type="checkbox" className="session-check" checked={selectedIds.includes(item.id)} onChange={() => toggleSelected(item.id)} />}
            <button className="session-select" onClick={() => { if (batchMode) { toggleSelected(item.id); return; } setSessionId(item.id); setPersonaId(item.personaId); setGroupView(false); }}>
              {(() => { const itemPersona = resolvePersona(state, item); return itemPersona?.avatar ? <span className="tavo-session-avatar"><img src={itemPersona.avatar} alt="" /></span> : <span className="tavo-session-avatar" style={{ background: itemPersona?.color || '#337f74' }}>{String(itemPersona?.name || item.title || '?').trim().slice(0, 1) || '?'}</span>; })()}
              <span className="session-copy">
                {(() => { const itemPersona = resolvePersona(state, item); const displayName = itemPersona?.name || item.title; return <b title={item.title && item.title !== displayName ? `会话标题：${item.title}` : undefined}>{displayName}</b>; })()}
                <small>{(() => { const preview = sessionPreviewOf(item, query); return preview.hit ? <>{preview.before}<mark>{preview.match}</mark>{preview.after}</> : preview.text; })()}</small>
                {(item.folder || item.tags?.length > 0) && <span className="session-badges">{item.folder && <em className="s-folder">{item.folder}</em>}{item.tags.map((tag) => <em key={tag} className="s-tag">{tag}</em>)}</span>}
              </span>
              <time>{timeLabel(item.updatedAt)}</time>
            </button>
            {!batchMode && <div className="session-actions">
              <button className={item.pinned ? 'on' : ''} title={item.pinned ? '取消置顶' : '置顶'} onClick={() => toggleSessionFlag(item, 'pinned')}><Pin size={13} /></button>
              <button className={item.favorite ? 'on star' : ''} title={item.favorite ? '取消收藏' : '收藏'} onClick={() => toggleSessionFlag(item, 'favorite')}><Star size={13} /></button>
              <button title="更多操作" onClick={(event) => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); setSessionMenu({ sessionId: item.id, x: Math.min(rect.left, window.innerWidth - 190), y: Math.min(rect.bottom + 4, window.innerHeight - 300) }); }}><MoreHorizontal size={14} /></button>
              <button className="session-delete" title="删除对话" onClick={async () => { if (await confirmDialog({ title: '删除对话', message: `删除对话「${item.title}」？删除后可在提示条中撤销。`, confirmLabel: '删除', danger: true })) deleteSessions([item.id]); }}><Trash2 size={14} /></button>
            </div>}
          </div>}
        </div>)}
        {!state.personas.length && state.sessions.length > 0 && <div className="session-empty">先导入或新建角色卡，再查看已有对话</div>}
        {!orderedSessions.length && <div className="session-empty">{state.sessions.length ? '没有匹配的对话' : '还没有对话，先选择角色卡开始'}</div>}
      </div>
      <GroupSidebarSection
        groups={groupChats}
        personas={state.personas}
        readMap={groupReadMap}
        activeGroupId={activeGroupId}
        groupView={groupView}
        onOpenGroupList={openGroupList}
        onSelectGroup={openGroupView}
        onNewGroup={openCreateGroup}
      />
      <div className="sidebar-bottom tavo-side-bottom">
        <div className="local-status"><span className="status-dot" />本地数据已启用</div>
        <button type="button" className="feedback-side-btn" title="遇到报错或使用不便时，一键导出 ZIP 反馈包" onClick={() => setFeedbackOpen(true)}><CircleHelp size={13} />反馈 / 报错导出</button>
      </div>
      <div className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整侧边栏宽度" title="拖动调整侧边栏宽度，双击恢复默认" onPointerDown={startSidebarResize} onDoubleClick={() => setSidebarWidth(200)} />
    </aside>
      {groupView ? (
        <GroupChat
          state={state}
          groups={groupChats}
          activeGroupId={activeGroupId}
          createSignal={groupCreateSignal}
          onSelectGroup={(groupIdValue) => { setActiveGroupId(groupIdValue || ''); if (groupIdValue) setGroupView(true); }}
          onBackToChat={() => setGroupView(false)}
          onBack={() => setGroupView(false)}
          onChangeGroups={handleChangeGroups}
          onOpenSettings={openSettings}
          onToast={setToast}
          onCreateSignalHandled={() => setGroupCreateSignal(0)}
          runBurst={runGroupBurstWithMedia}
          cancelBurst={cancelGroupBurst}
          privateThreads={Array.isArray(state.groupPrivateChats) ? state.groupPrivateChats : []}
          privateBusyThreadId={groupPrivateBusyThreadId}
          onSendPrivateMessage={sendGroupPrivateMessage}
          onStopPrivateMessage={stopGroupPrivateMessage}
          onMarkPrivateRead={markGroupPrivateRead}
          onClearPrivateMessage={clearGroupPrivateMessages}
          onPublishPrivateMessage={publishGroupPrivateMessage}
          onChangePrivateThreads={changeGroupPrivateThreads}
          onGenerateAvatar={generateGroupAvatar}
          onGenerateAvatars={generateGroupAvatars}
          onOpenImage={openGroupImage}
          onRetryGroupImage={retryGroupImage}
          onSaveMemberNote={handleSaveGroupMemberNote}
        />
      ) : <>
      <main className="main-panel chat-panel tavo-chat" onDragOver={(event) => { if (event.dataTransfer?.types?.includes('Files')) event.preventDefault(); }} onDrop={handleDrop}>
        <button type="button" className={`chat-settings-toggle ${rightPanelOpen ? 'active' : ''}`} onClick={toggleConversationPanel} title={rightPanelOpen ? '收起对话设置' : '打开对话设置'} aria-label="对话设置"><SlidersHorizontal size={14} /><span>对话设置</span></button>
        {chatBackgroundSrc && <div className="plugin-chat-background" style={{ backgroundImage: `url("${chatBackgroundSrc}")`, opacity: Number(current.background.opacity) || 0.35 }} />}
        {current?.background && <button type="button" className="chat-bg-clear" title="移除聊天背景" onClick={() => { updateSession(current.id, { background: null }); setToast('已移除聊天背景。', 'info'); }}><X size={12} />移除背景</button>}
        <PluginFragmentMount mount="/chat/head/start" />
        <PluginFragmentMount mount="/chat/head/end" />
        <EmotionPortrait persona={persona} content={latestAssistantText} />
        {current && persona && !activeProvider && <div className="chat-api-banner" role="status">
          <MessageSquareText size={17} />
          <div className="chat-api-banner-copy"><b>还没有可用的聊天接口</b><span>配置一个聊天模型后，就可以给「{persona.name || '角色'}」发送消息；也可以先连接本地 Ollama。</span></div>
          <button type="button" className="save-button" onClick={openChatApiSettings}><Settings2 size={14} />配置聊天接口</button>
        </div>}
        {firstRunChatActive && current && persona && current.id === firstRunSessionIdRef.current && <div className="first-run-coach" role="status">
          <span className="first-run-coach-step">第 3 步 / 3 · 第一句话</span>
          <div className="first-run-coach-copy">
            <b>发出第一句话，就完成新手向导</b>
            <span>{current.messages?.length ? `开场白已准备好；回复「${persona.name || '角色'}」或直接输入你想说的第一句话。` : '已为你预填一句示例，也可以改成你自己的想法后发送。'}</span>
          </div>
          <button type="button" className="test-button" onClick={() => finishFirstRun('chat-skip')}>跳过引导</button>
        </div>}

        <div className={`chat-body${chatBackgroundSrc ? ' has-chat-background' : ''}`} ref={chatBodyRef} onScroll={handleChatScroll}>
          <PluginFragmentMount mount="/chat/body/start" />
          <div className="message-column">
          {current && latestChapter && <div className="chapter-nav-wrap">
            <button type="button" className="chapter-current-btn" onClick={() => setChapterMenuOpen((open) => !open)} title="章节 / 场景导航">
              <ScrollText size={13} />
              <span>{latestChapter.label || latestChapter.title}</span>
              <ChevronDown size={12} />
            </button>
            {chapterMenuOpen && <div className="chapter-popover">
              <div className="chapter-popover-head"><b>章节 / 场景导航</b><button type="button" className="icon-button" title="关闭" onClick={() => setChapterMenuOpen(false)}><X size={14} /></button></div>
              <div className="chapter-list">
                {chapterEntries.map((entry) => <button
                  type="button"
                  key={`${entry.messageId}-${entry.label}`}
                  className={`chapter-item ${entry.messageId === latestChapter.messageId ? 'active' : ''}`}
                  onClick={() => {
                    setChapterMenuOpen(false);
                    const el = document.getElementById(`msg-${entry.messageId}`);
                    if (el) { stickRef.current = false; el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
                  }}
                >
                  <b>{entry.label || entry.title}</b>
                  {(entry.time || entry.location) && <small>{[entry.time, entry.location].filter(Boolean).join(' · ')}</small>}
                </button>)}
              </div>
            </div>}
          </div>}
          {!current || !persona ? <CharacterStartScreen
            personas={state.personas}
            onPick={startNewSessionForPersona}
            onCreate={openCharacterCreate}
            onImport={() => { setPendingCharacterCreate(false); setPendingCharacterImport(true); openSettings('characters'); }}
            onManage={() => openSettings('characters')}
            hasChatProvider={Boolean(activeProvider)}
            onConfigureApi={openChatApiSettings}
          /> : current.messages.length ? <>{hiddenMessageCount > 0 && <div className="load-earlier-wrap"><button type="button" className="load-earlier-btn" onClick={loadEarlierMessages}>显示更早的 {Math.min(DEFAULT_MESSAGE_WINDOW, hiddenMessageCount)} 条消息（还有 {hiddenMessageCount} 条）</button></div>}<div className="messages">{displayedMessages.map((message, messageIndex) => <article className={`message ${message.role} tav-message ${message.role === 'user' ? 'tav-msg-user tav-user-message' : message.role === 'assistant' ? 'tav-msg-character' : ''} ${messageIndex === displayedMessages.length - 1 ? 'tav-message-last' : ''}`} key={message.id} id={`msg-${message.id}`} data-role={message.role} data-message-key={message.id} data-message-id={tavoMessageId(message.id)}>
            <PluginFragmentMount mount="/messages/start" message={message} isFirst={displayedStartIndex + messageIndex === 0} isLast={messageIndex === displayedMessages.length - 1} />
            {message.role === 'assistant' ? (() => {
              const avatarForMessage = message.personaAvatar || persona?.avatar || '';
              return <div className="message-avatar">{avatarForMessage ? <img src={avatarForMessage} alt={message.personaName || persona?.name || ''} /> : <Sparkles size={15} />}</div>;
            })() : message.role === 'error' ? <div className="message-avatar error-avatar"><CircleHelp size={15} /></div> : null}
            <div className="message-content">
              <div className="message-meta"><b>{message.role === 'user' ? (state.settings.userName || '你') : message.role === 'error' ? '请求未完成' : message.personaName || persona?.name || 'AI 助手'}</b><time>{timeLabel(message.createdAt)}</time>{message.role === 'assistant' && message.model && <em className="msg-model">{message.model}</em>}{message.role === 'assistant' && message.imageExpected ? <em className="msg-model">配图 {(message.versions?.[message.versionIndex ?? 0]?.images || []).length}/{message.imageExpected}</em> : null}{message.streaming && <em className="msg-streaming"><LoaderCircle className="spin" size={11} />生成中</em>}{message.stopped && !message.streaming && <em className="msg-stopped">已停止</em>}{message.truncated && !message.streaming && <em className="msg-stopped">长度已截断</em>}{message.filtered && !message.streaming && <em className="msg-stopped">内容被安全策略拦截</em>}</div>
              {editingMessageId === message.id ? <div className="edit-box">
                <textarea value={editingMessageText} onChange={(event) => setEditingMessageText(event.target.value)} rows={Math.min(10, Math.max(2, editingMessageText.split('\n').length))} />
                <div className="edit-actions"><button className="cancel-button" onClick={() => { setEditingMessageId(''); setEditingMessageText(''); }}>取消</button><button className="save-button" onClick={() => saveEditedMessage(message)}>保存并重发</button></div>
              </div> : message.role === 'assistant' ? <div className="assistant-body tav-bubble-content-body">{renderAssistantBody(message)}</div> : <div className={`message-text tav-bubble-content-body ${message.role === 'user' ? 'tav-user-bubble' : ''}`}>{message.role === 'error' ? chatErrorText(message.content) : message.content}</div>}
              {message.attachments?.length ? <div className="msg-attachments">{message.attachments.map((file, index) => <span key={index}><Paperclip size={12} />{file.name}</span>)}</div> : null}
              {message.error && <div className="msg-error">生成中断：{chatErrorText(message.error)}</div>}
              {message.role === 'error' && <div className="error-retry-row"><button type="button" onClick={() => regenerate(message)} disabled={busy}><RefreshCw size={13} />重试这条请求</button></div>}
              {message.role === 'assistant' && (message.versions?.length || 0) > 1 && <div className="version-bar">
                <button title="上一个版本" disabled={message.streaming || (message.versionIndex ?? 0) <= 0} onClick={() => switchVersion(message, (message.versionIndex ?? 0) - 1)}><ChevronLeft size={13} /></button>
                <span>版本 {(message.versionIndex ?? 0) + 1} / {message.versions.length}</span>
                <button title="下一个版本" disabled={message.streaming || (message.versionIndex ?? 0) >= message.versions.length - 1} onClick={() => switchVersion(message, (message.versionIndex ?? 0) + 1)}><ChevronRight size={13} /></button>
              </div>}
              {!message.streaming && <div className="message-tools">
                {message.role !== 'error' && <button title="复制" onClick={() => copyText(message.content)}><Copy size={14} /></button>}
                {message.role === 'assistant' && (() => {
                  const versionIndexValue = message.versionIndex ?? 0;
                  const snapshot = requestPreviewsRef.current.get(`${message.id}:${versionIndexValue}`) || message.versions?.[versionIndexValue]?.requestSnapshot || message.requestSnapshot;
                  return snapshot ? <button title="查看本轮发送给模型的内容" onClick={() => setRequestPreview(snapshot)}><FileText size={14} /></button> : null;
                })()}
                {(message.role === 'assistant' || message.role === 'error') && !message.greeting && regenerableId === message.id && <button title="重新生成" onClick={() => regenerate(message)}><WandSparkles size={14} /></button>}
                {message.role === 'assistant' && !message.greeting && regenerableId === message.id && (message.stopped || message.truncated) && <button title="继续生成" onClick={() => continueGeneration(message)}><Play size={14} /></button>}
                {message.role === 'assistant' && <button title={speakingId === message.id ? '停止朗读' : '朗读'} onClick={() => speak(message)}>{speakingId === message.id ? <VolumeX size={14} /> : <Volume2 size={14} />}</button>}
                {message.role === 'user' && <button title="编辑并重发" onClick={() => beginEditMessage(message)}><Pencil size={14} /></button>}
                {message.role !== 'error' && !message.greeting && <button title="从此消息分支新对话" onClick={() => branchFromMessage(message)}><GitBranch size={14} /></button>}
                {!message.greeting && <button title="删除这条消息" onClick={() => deleteMessage(message)}><Trash2 size={14} /></button>}
                {messageIndex === displayedMessages.length - 1 && pluginLastMessageActions.filter((action) => {
                  const shownRole = message.role === 'user' ? 'user' : 'character';
                  return !action.role || action.role === 'any' || action.role === shownRole;
                }).map((action) => <button key={`${action.pluginId}:${action.id}`} title={action.label} onClick={() => pluginHost.dispatchAction('lastMessageActions', action.id, {
                  chatId: current ? tavoChatId(current.id) : 0,
                  messageId: tavoMessageId(message.id),
                  index: current?.messages?.length ? current.messages.length - 1 : 0,
                  message: tavoMessageSummary(message, current, current?.messages?.length ? current.messages.length - 1 : 0),
                })}>{action.icon ? <img src={action.icon} alt="" /> : <WandSparkles size={14} />}</button>)}
              </div>}
            </div>
            <PluginFragmentMount mount="/messages/end" message={message} isFirst={displayedStartIndex + messageIndex === 0} isLast={messageIndex === displayedMessages.length - 1} />
          </article>)}</div></> : <div className="welcome">
            <div className="welcome-icon"><Sparkles size={21} /></div>
            <span className="eyebrow">A QUIETER KIND OF INTELLIGENCE</span>
            <h2>想从哪里开始？</h2>
            <p>选择一个模型接口，写下问题或灵感；也可以把文本文件直接拖进来。</p>
            <div className="quick-prompts">
              <button onClick={() => setText('帮我把一个复杂想法整理成清晰的计划。')}><span className="prompt-icon mint"><WandSparkles size={16} /></span><span><b>整理想法</b><small>把灵感变成可执行的计划</small></span><ArrowUpRight size={15} /></button>
              <button onClick={() => { goView('images'); setPrompt('雨后安静的城市街道，柔和的晨光，电影摄影'); }}><span className="prompt-icon coral"><ImageIcon size={16} /></span><span><b>创作一张图片</b><small>用文字开启一幅新画面</small></span><ArrowUpRight size={15} /></button>
            </div>
          </div>}
          {busy && !streamingMessageId && <div className="thinking"><span className="message-avatar"><Sparkles size={15} /></span><div><span className="eyebrow">正在生成</span><span className="thinking-dots"><i /><i /><i /></span></div></div>}
          <div ref={endRef} />
        </div></div>
        {firstRunSuccess && current && persona && <section className="first-run-success" aria-label="下一步建议">
          <div className="first-run-success-copy"><b>第一句话已经发出，开始聊天了！</b><span>还可以试试这些可选功能（也可以关掉这张卡片继续聊）：</span></div>
          <div className="first-run-success-actions">
            <button type="button" onClick={() => { setFirstRunSuccess(false); goView('images'); }}><ImageIcon size={14} />试试图片创作</button>
            <button type="button" onClick={() => { setFirstRunSuccess(false); closeSettings(); openGroupList(); }}><MessageSquarePlus size={14} />试试群聊</button>
            <button type="button" onClick={() => { setFirstRunSuccess(false); setPendingCharacterCreate(false); setPendingCharacterImport(true); openSettings('characters'); }}><UserRound size={14} />导入自己的角色</button>
          </div>
          <button type="button" className="icon-button first-run-success-close" title="关闭建议" aria-label="关闭建议" onClick={dismissFirstRunSuccess}><X size={14} /></button>
        </section>}
        {current && persona && <>
        {!atBottom && <button className="chat-jump" onClick={scrollChatToBottom} title="回到底部"><ChevronDown size={17} /></button>}
        <form className="composer-wrap" onSubmit={sendMessage}>
          {composerPanel === 'appearance' && appearanceEntries.length > 0 && <section className={`appearance-bar composer-pop ${appearanceBarOpen ? 'open' : ''}`} aria-label="角色外观档案">
            <button
              type="button"
              className="appearance-bar-head"
              aria-expanded={appearanceBarOpen}
              aria-controls="appearance-bar-body"
              title={appearanceBarOpen ? '收起角色外观' : '展开角色外观'}
              onClick={() => setAppearanceBarOpen((open) => !open)}
            >
              <span className="appearance-bar-title">
                <UserRound size={13} aria-hidden="true" />
                <b>角色外观</b>
                <span className="appearance-bar-names">{appearanceEntries.map((entry) => entry.name).join('、')}</span>
                {currentAppearanceStale && <em className="appearance-stale">本轮外观未更新</em>}
              </span>
              <span className="appearance-bar-toggle">{appearanceBarOpen ? '收起' : '展开'}<ChevronDown size={12} aria-hidden="true" /></span>
            </button>
            {appearanceBarOpen && <div className="appearance-bar-body" id="appearance-bar-body">
              {appearanceEntries.map((entry) => <div className={`appearance-card ${entry.nude ? 'nude' : ''}`} key={entry.name}>
                <div className="appearance-card-head">
                  <b>{entry.name}</b>
                  {entry.isUser && <em>主角</em>}
                  {entry.nude && <em className="nude">无衣物 · 禁止加衣物</em>}
                </div>
                <dl className="appearance-fields">
                  {entry.fields.map((field) => <div className={`appearance-field ${field.value ? '' : 'empty'}`} key={field.key}>
                    <dt>{field.label}</dt>
                    <dd>{field.value || '—'}</dd>
                  </div>)}
                </dl>
              </div>)}
            </div>}
          </section>}
          {composerPanel === 'quick' && <div className="quick-prompt-bar composer-pop" aria-label="快捷指令">
            {quickPrompts.map((item, index) => <button
              key={`${item}-${index}`}
              type="button"
              className="quick-prompt-chip"
              title="点击填入输入框，可修改后发送；按住 Alt 点击直接发送"
              onClick={(event) => {
                if (event.altKey && !busyRef.current) { submitMessage(item); setComposerPanel(''); return; }
                setText(item);
                setComposerPanel('');
                requestAnimationFrame(() => document.querySelector('.composer textarea')?.focus());
              }}
            >{item}</button>)}
            <button type="button" className="quick-prompt-chip manage" title="管理快捷指令" onClick={() => { setComposerPanel(''); setQuickPromptEditorOpen(true); }}><Settings2 size={12} />{quickPrompts.length ? '' : '快捷指令'}</button>
          </div>}
          {tokenPanelVisible && tokenReport && <section className={`token-precheck ${tokenPanelOpen ? 'is-open' : 'is-collapsed'} ${tokenReport.blocked ? 'is-blocked' : `is-${tokenReport.status}`}`} aria-label="发送前 Token 预检">
            <button
              type="button"
              className="token-precheck-head"
              aria-expanded={tokenPanelOpen}
              title={tokenAlertActive ? '超出预算：请先处理或选择仍然发送' : (tokenPanelOpen ? '点击收起 Token 预检' : '点击展开 Token 预检详情')}
              onClick={() => { if (!tokenAlertActive) setComposerPanel(composerPanel === 'token' ? '' : 'token'); }}
            >
              <span className="token-precheck-title">
                <Activity size={13} aria-hidden="true" />
                <b>Token 预检</b>
                <em>{TOKEN_ESTIMATE_NOTE}</em>
                {tokenReport.blocked
                  ? <strong className="token-precheck-alert">超出预算</strong>
                  : tokenReport.status === 'trimmed'
                    ? <strong className="token-precheck-warn">将自动裁剪历史</strong>
                    : tokenReport.status === 'near'
                      ? <strong className="token-precheck-warn">接近预算</strong>
                      : null}
              </span>
              <span className="token-precheck-summary">
                固定 {formatTokenCount(tokenReport.fixedBlockTokens)} · 历史 {formatTokenCount(tokenReport.keptHistoryTokens)} · 总 ≈{formatTokenCount(tokenReport.estimatedInputTokens)} tokens
                {tokenReport.enabled ? ` · 预算 ${formatTokenCount(tokenReport.inputBudgetTokens)} 输入` : ' · 预算未设置（不限制）'}
                <ChevronDown size={12} aria-hidden="true" />
              </span>
            </button>
            {tokenPanelOpen && <div className="token-precheck-body">
              <div className="token-precheck-grid">
                <div className="token-stat">
                  <span>固定块（系统/角色/预设/世界书/后置）</span>
                  <b>≈ {formatTokenCount(tokenReport.fixedBlockTokens)} tokens</b>
                  <em>系统/预设/世界书/角色 ≈ {formatTokenCount(tokenReport.fixedTokens)} · 后置/平台锁 ≈ {formatTokenCount(tokenReport.tailTokens)}</em>
                </div>
                <div className="token-stat">
                  <span>历史消息</span>
                  <b>≈ {formatTokenCount(tokenReport.keptHistoryTokens)} tokens</b>
                  <em>保留 {tokenReport.keptHistoryCount}/{tokenReport.historyCount} 条{tokenReport.droppedHistoryCount ? `；发送时将自动裁剪最旧 ${tokenReport.droppedHistoryCount} 条` : ''}</em>
                </div>
                <div className="token-stat">
                  <span>总估算输入</span>
                  <b>≈ {formatTokenCount(tokenReport.estimatedInputTokens)} tokens</b>
                  <em>已预留输出 {formatTokenCount(tokenReport.outputReserveTokens)} tokens</em>
                </div>
                <div className="token-stat">
                  <span>上下文预算</span>
                  <b>{tokenReport.enabled ? `${formatTokenCount(tokenReport.inputBudgetTokens)} 输入 / ${formatTokenCount(tokenReport.budgetTokens)} 总` : '未设置（不限制）'}</b>
                  <em>{TOKEN_ESTIMATE_NOTE}</em>
                </div>
              </div>
              <p className="token-precheck-line">
                当前生效预设：<b>{tokenPrecheck?.preset?.name || '未选择'}</b>
                {tokenPresetSize ? ` · 启用 ${tokenPresetSize.enabledEntries}/${tokenPresetSize.totalEntries} 条 · ${tokenPresetSize.enabledChars} 字 · 约 ${formatTokenCount(tokenPresetSize.estimatedTokens)} tokens（${tokenPresetSize.statusLabel}）` : ''}
              </p>
              <p className="token-precheck-line">
                世界书命中：{tokenWorldHits.length
                  ? `${tokenWorldHits.length} 条（约 ${formatTokenCount(tokenPrecheck?.worldbookDetail?.usedTokens || 0)} tokens）· ${tokenWorldHits.slice(0, 6).map((hit) => hit.entryName).join('、')}${tokenWorldHits.length > 6 ? '…' : ''}`
                  : '本轮无命中（常驻条目会始终生效）'}
                {tokenWorldSkippedBudget ? ` · 超出 Token 预算被跳过 ${tokenWorldSkippedBudget} 条` : ''}
                {tokenPrecheck?.worldbookDetail?.totalChars ? ` · 共 ${tokenPrecheck.worldbookDetail.totalChars} 字` : ''}
              </p>
              <p className={`token-precheck-msg is-${tokenReport.status}`}>{tokenReport.message}</p>
              {tokenReport.fixedOverBudget ? <p className="token-precheck-warnline">固定块本身已超出预算：裁剪历史无法降低固定块；请换轻量预设、精简世界书/角色卡，或调大上下文预算。</p> : null}
              {tokenReport.blocked ? (
                <div className="token-precheck-actions" role="group" aria-label="超预算处理">
                  <button type="button" className="token-action" onClick={openLighterPreset}>换轻量预设</button>
                  {tokenReport.canTrimHistory && !tokenReport.fixedOverBudget ? <button type="button" className="token-action" disabled={!tokenHasDraft} onClick={sendWithTokenOverride}>裁剪历史并发送</button> : null}
                  <button type="button" className="token-action primary" disabled={!tokenHasDraft} onClick={sendWithTokenOverride}>仍然发送</button>
                  {!tokenHasDraft ? <span className="token-action-hint">输入内容后可选择「仍然发送」</span> : null}
                </div>
              ) : null}
              {!tokenReport.blocked && tokenReport.status === 'trimmed' ? <p className="token-precheck-hint">发送时会自动裁剪较早历史以适配预算；如不想丢失历史可先调大上下文预算或换轻量预设。</p> : null}
            </div>}
          </section>}
          <div className="composer">
            {attachments.length > 0 && <div className="attach-list">{attachments.map((file, index) => <span key={index} className="attach-chip"><Paperclip size={12} />{file.name}<button type="button" onClick={() => setAttachments((cur) => cur.filter((_, i) => i !== index))}><X size={12} /></button></span>)}</div>}
            <textarea ref={composerTextareaRef} value={text} onChange={(event) => { const el = event.target; setText(el.value); el.style.height = 'auto'; el.style.height = `${Math.min(160, Math.max(38, el.scrollHeight))}px`; }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) { event.preventDefault(); sendMessage(); } }} placeholder={activeProvider ? `给${persona?.name || 'AI 助手'}发送消息...` : '先配置一个模型接口，然后开始对话'} rows={1} />
            <div className="composer-footer">
              <div className="composer-hints">
                <button type="button" title="切换角色" onClick={() => setSwitchPersonaOpen(true)}><Bot size={15} /><span>{persona?.name || '角色'}</span><ChevronDown size={12} /></button>
                {appearanceEntries.length > 0 && <button type="button" className={composerPanel === 'appearance' ? 'on' : ''} title="角色外观档案" aria-expanded={composerPanel === 'appearance'} onClick={() => { if (composerPanel === 'appearance') { setComposerPanel(''); return; } setComposerPanel('appearance'); setAppearanceBarOpen(true); }}><UserRound size={15} /></button>}
                <button type="button" className="model-hint model-picker-trigger" title={`接口：${activeProvider?.name || '未配置'} · 点击选择模型`} onClick={() => { if (!state.providers.some((item) => item.type === 'chat')) { openSettings('models', 'chat-api'); setToast('先添加一个聊天模型接口，再选择模型。', 'error'); return; } setModelPickerOpen(true); }}><span>{current?.model || activeProvider?.model || '未连接模型'}</span><ChevronDown size={12} /></button>
                <button type="button" className="composer-policy composer-policy-link" title={`生图设置 · 当前配图：${chatImagePolicy.label}`} aria-label="打开生图设置" onClick={() => openSettings('image')}>
                  <ImageIcon size={14} />
                </button>
                {tokenReport && <button
                  type="button"
                  className={`composer-token-btn ${composerPanel === 'token' || tokenAlertActive ? 'on' : ''} ${tokenReport.blocked ? 'is-alert' : (tokenReport.status === 'near' || tokenReport.status === 'trimmed') ? 'is-warn' : ''}`}
                  title={`Token 预检（${TOKEN_ESTIMATE_NOTE}）：固定块 / 历史 / 总估算与上下文预算`}
                  aria-label="Token 预检"
                  aria-expanded={composerPanel === 'token' || tokenAlertActive}
                  onClick={() => { if (tokenAlertActive) { setComposerPanel('token'); return; } setComposerPanel(composerPanel === 'token' ? '' : 'token'); }}
                >
                  <Activity size={15} aria-hidden="true" />
                  <span>≈{formatTokenCount(tokenReport.estimatedInputTokens)} tokens</span>
                </button>}
                {activeImageProvider?.kind === 'comfyui' && <span className="composer-workflow-note" title={`当前聊天配图工作流：${activeWorkflow?.name || '未选择工作流'}`}>{activeWorkflow?.name || '未选工作流'}</span>}
                {pluginInputActions.length > 0 && <div className="plugin-action-menu-wrap">
                  <button type="button" title="插件动作" onClick={() => setPluginMenuOpen((open) => !open)}><Plus size={15} /></button>
                  {pluginMenuOpen && <div className="plugin-action-menu">
                    {pluginInputActions.map((action) => <button key={`${action.pluginId}:${action.id}`} type="button" title={action.label} onClick={() => { setPluginMenuOpen(false); pluginHost.dispatchAction('inputActions', action.id, { chatId: current ? tavoChatId(current.id) : 0 }); }}>{action.icon ? <img src={action.icon} alt="" /> : null}<span>{action.label}</span></button>)}
                  </div>}
                </div>}
              </div>
              <div className="composer-right">
                <span>{busy ? '正在生成…' : 'Enter 发送 · Shift + Enter 换行'}</span>
                {busy ? <button type="button" className="send-button stop stop-labeled" onClick={stopGeneration} title="停止生成"><Square size={13} /><span>停止</span></button> : <button type="submit" className="send-button" disabled={(!text.trim() && !attachments.length) || busy || (tokenReport?.blocked && tokenHasDraft)} title={tokenReport?.blocked && tokenHasDraft ? '超出 Token 预算：请先换轻量预设、裁剪历史，或在预检里选择「仍然发送」' : '发送消息'}><Send size={16} /></button>}
              </div>
            </div>
          </div>
        </form>
        <button type="button" className={`memory-fab ${memoryOpen ? 'active' : ''}`} title="会话记忆" onClick={() => setMemoryOpen((v) => !v)}>
          {memoryBusyId === current?.id ? <LoaderCircle className="spin" size={17} /> : <Brain size={17} />}
          {memoryPending > 0 && state.settings.memoryEnabled !== false && memoryBusyId !== current?.id && <span className="memory-badge">{memoryPending > 99 ? '99+' : memoryPending}</span>}
        </button>
        {memoryOpen && <aside className="memory-drawer" aria-label="会话记忆">
          <header className="memory-drawer-head">
            <div><span className="eyebrow">SESSION MEMORY</span><h2>会话记忆</h2></div>
            <button className="icon-button" title="关闭" onClick={() => setMemoryOpen(false)}><X size={16} /></button>
          </header>
          <div className="memory-drawer-body">
            <div className="memory-row">
              <div><b>长期记忆</b><span>把早期对话总结成前情提要，每轮随系统提示词发给模型</span></div>
              <button type="button" className={`toggle-switch ${sessionMemoryEnabled ? 'on' : ''}`} title={sessionMemoryEnabled ? '已启用（点击停用）' : '已停用（点击启用）'} onClick={toggleSessionMemory}><span /></button>
            </div>
            <div className="memory-stat-grid">
              <div><b>{memoryStats?.total || 0}</b><span>消息总数</span></div>
              <div><b>{memoryStats?.shortCount || 50}</b><span>短记忆（原文条数）</span></div>
              <div><b>{memoryPending}</b><span>待总结</span></div>
            </div>
            <p className="memory-hint">{Number(state.settings.memoryInterval) > 0 ? `自动总结：每新增 ${state.settings.memoryInterval} 条可总结消息时自动调用 AI 总结。` : '自动总结已关闭（间隔为 0），只能手动总结。'}{current?.memory?.summarizedAt ? ` 上次总结：${timeLabel(current.memory.summarizedAt)}` : ''}</p>
            {memoryBusyId === current?.id && <div className="memory-busy"><LoaderCircle className="spin" size={14} />正在调用 AI 总结记忆…</div>}
            {memoryError && <div className="form-error">{memoryError}</div>}
            <label className="memory-field">重要事实（固定保留，每行一条，不参与滚动摘要覆盖）
              <textarea rows={4} value={memoryFactsDraft} onChange={(event) => setMemoryFactsDraft(event.target.value)} placeholder="例如：角色关系中已经公开的秘密；某件重要物品当前在谁手里；不能忘记的时间线事实……" />
            </label>
            <label className="memory-field">最近摘要（可手动修改；AI 总结会更新这里）
              <textarea rows={10} value={memoryDraft} onChange={(event) => setMemoryDraft(event.target.value)} placeholder="还没有长期记忆。点击下方「AI 总结」把早期对话整理成前情提要，或直接手动填写……" />
            </label>
            <div className="memory-actions">
              <button type="button" className="save-button" disabled={memoryBusyId === current?.id} onClick={() => current && summarizeMemory(current.id, { manual: true })}><Sparkles size={14} />AI 总结</button>
              <button type="button" className="test-button" onClick={saveMemoryDraft}><Save size={14} />保存修改</button>
              <button type="button" className="test-button danger" title="清空当前会话的长期记忆摘要与重要事实" onClick={clearSessionMemory}><Trash2 size={14} />清空记忆</button>
            </div>
            <p className="memory-tip">重要事实固定保留并优先注入；摘要作为「长期记忆 · 前情提要」拼进系统提示词；只发送最近 {memoryStats?.shortCount || 50} 条原文对话，更早的内容由摘要提供。全部注入内容还受「上下文预算」与记忆预算设置约束。</p>
          </div>
          <footer className="memory-drawer-foot">
            <button type="button" className="text-action" onClick={() => { setMemoryOpen(false); openSettings('memory'); }}>记忆设置（短记忆长度 / 间隔 / 长记忆 API）→</button>
          </footer>
        </aside>}
        </>}
        <PluginFragmentMount mount="/chat/body/end" />
      </main>
    {rightPanelOpen && <>
      <button type="button" className="right-panel-backdrop" aria-label="收起对话设置" onClick={closeConversationPanel} />
      <aside className="tavo-right-panel conversation-settings-panel" aria-label="对话设置">
        <header className="conversation-settings-head">
          <div><span className="eyebrow">CONVERSATION</span><h2>对话设置</h2></div>
          <button type="button" className="icon-button" title="收起对话设置" aria-label="收起对话设置" onClick={closeConversationPanel}><X size={16} /></button>
        </header>
        <div className="conversation-settings-body">
          <section className="conversation-setting-section">
            <div className="conversation-setting-label"><Bot size={14} /><span>当前角色</span></div>
            <button type="button" className="conversation-role-card" onClick={() => setSwitchPersonaOpen(true)} title="切换当前会话角色">
              {persona?.avatar ? <span className="tavo-user-avatar"><img src={persona.avatar} alt="" /></span> : <span className="tavo-user-avatar" style={{ background: persona?.color || '#337f74' }}>{String(persona?.name || current?.personaName || 'M').trim().slice(0, 1) || 'M'}</span>}
              <span className="tavo-right-user-copy"><b>{persona?.name || current?.personaName || '还没有角色卡'}</b><small>{current?.title || (state.personas.length ? '切换角色或开始新对话' : '先导入或新建角色卡')}</small></span>
              <ChevronRight size={15} />
            </button>
            <button type="button" className="conversation-setting-link" onClick={() => { closeConversationPanel(); openSettings('characters'); }}>角色中心</button>
          </section>
          <section className="conversation-setting-section">
            <label className="conversation-setting-label" htmlFor="conversation-preset-select"><ScrollText size={14} /><span>预设</span></label>
            <select id="conversation-preset-select" className="conversation-setting-select" value={currentSessionPresetId} disabled={!current}
              onChange={(event) => { if (current) { updateSession(current.id, { presetId: event.target.value }); setToast('当前会话预设已切换。', 'info'); } }}>
              {state.presets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <button type="button" className="conversation-setting-link" onClick={() => { closeConversationPanel(); openSettings('presets'); }}>管理预设</button>
          </section>
          <section className="conversation-setting-section">
            <div className="conversation-setting-label"><BookOpen size={14} /><span>世界书</span><em>按角色卡自动切换</em></div>
            {conversationWorldBooks.length ? <div className="conversation-worldbook-list">
              {conversationWorldBooks.map((book) => <label key={book.id} className="conversation-worldbook-row" title={book.name}>
                <input type="checkbox" checked={book.enabled !== false} onChange={(event) => toggleWorldBookEnabled(book.id, event.target.checked)} />
                <span>{book.name}</span>
                <small>{book.personaId ? '本卡绑定' : '共享'} · {book.entries?.length || 0} 条</small>
              </label>)}
            </div> : <p className="conversation-empty">当前角色卡没有绑定世界书，可在「管理世界书」里导入或启用共享世界书。</p>}
            <button type="button" className="conversation-setting-link" onClick={() => { closeConversationPanel(); openSettings('worldbooks'); }}>管理世界书</button>
          </section>
          <section className="conversation-setting-section">
            <div className="conversation-setting-label"><Brain size={14} /><span>会话记忆</span></div>
            <p className="conversation-memory-summary">{current ? `消息 ${memoryStats?.total || 0} 条 · 待总结 ${memoryPending} 条` : '选择或创建对话后可用'}</p>
            <button type="button" className="conversation-setting-link" disabled={!current} onClick={() => setMemoryOpen(true)}>打开会话记忆</button>
          </section>
          {pluginSidebarActions.length > 0 && <section className="conversation-setting-section">
            <div className="conversation-setting-label"><Puzzle size={14} /><span>插件</span>{pluginErrors.length > 0 && <span className="tavo-error-dot" title={`有 ${pluginErrors.length} 个插件启动或运行异常`} />}</div>
            {pluginSidebarActions.map((action) => <button type="button" key={`${action.pluginId}:${action.id}`} className="tavo-right-row plugin-right-row" onClick={() => pluginHost.dispatchAction('sidebar', action.id, { chatId: current ? tavoChatId(current.id) : 0 })}>
              <span className="tavo-right-main"><Puzzle size={15} /><b>{action.label}</b></span>
              <ChevronRight size={14} className="tavo-right-arrow" />
            </button>)}
          </section>}
        </div>
        <footer className="conversation-settings-foot">
          <button type="button" className="text-action" onClick={() => { closeConversationPanel(); openSettings('general'); }}><Settings2 size={13} />更多设置</button>
        </footer>
      </aside>
    </>}
      </>}
    </>}
    {sessionMenu && menuSession && <div className="session-menu" style={{ left: sessionMenu.x, top: sessionMenu.y }} onContextMenu={(event) => event.preventDefault()}>
      <button onClick={() => { toggleSessionFlag(menuSession, 'pinned'); setSessionMenu(null); }}><Pin size={14} />{menuSession.pinned ? '取消置顶' : '置顶'}</button>
      <button onClick={() => { setSessionMenu(null); beginEditSession(menuSession); }}><Pencil size={14} />编辑会话信息</button>
      <button onClick={() => { setSessionMenu(null); newSessionFrom(menuSession); }}><MessageSquarePlus size={14} />开始新聊天</button>
      <button onClick={() => { setSessionMenu(null); duplicateSession(menuSession); }}><Copy size={14} />复制聊天</button>
      <button onClick={() => { setSessionMenu(null); setExportTargetId(menuSession.id); setExportOpen(true); }}><Download size={14} />导出</button>
      <div className="session-menu-sep" />
      <button className="danger" onClick={async () => { const target = menuSession; setSessionMenu(null); if (await confirmDialog({ title: '删除对话', message: `删除对话「${target.title}」？删除后可在提示条中撤销。`, confirmLabel: '删除', danger: true })) deleteSessions([target.id]); }}><Trash2 size={14} />删除</button>
    </div>}
    {sessionSettingsOpen && current && <SessionSettingsModal session={current} providers={state.providers} presets={state.presets} settings={state.settings} onClose={() => setSessionSettingsOpen(false)} onSave={(change) => updateSession(current.id, change)} onSettings={(settingsChange) => setState((old) => ({ ...old, settings: { ...old.settings, ...settingsChange } }))} />}
    {modelPickerOpen && <ModelPicker providers={state.providers.filter((item) => item.type === 'chat')} defaultProviderId={state.settings.activeProviderId} currentProviderId={current?.providerId || ''} currentModel={current?.model || ''} onClose={() => setModelPickerOpen(false)} onSelect={({ providerId, model }) => { if (current) updateSession(current.id, { providerId, model }); setModelPickerOpen(false); setToast(model ? `已切换模型：${model}` : '已恢复跟随默认接口与模型'); }} />}
    {imageDetail && <ImageDetailModal
      image={imageDetail}
      onClose={() => setImageDetail(null)}
      onSave={(image) => saveImageFile(image)}
      onDelete={(image) => deleteImage(image)}
      onRedrawSame={(image) => enqueueImageRedraw(image, { newSeed: false })}
      onRedrawNewSeed={(image) => enqueueImageRedraw(image, { newSeed: true })}
      onUseAsReference={useImageAsStudioReference}
      onLoadParams={loadImageParamsToStudio}
      onSetAsAvatar={setImageAsPersonaAvatar}
      onSetAsEmotion={setImageAsPersonaEmotion}
      onSetAsBackground={setImageAsChatBackground}
      onSendToChat={sendImageToCurrentChat}
      onPrev={detailNextImage ? () => setImageDetail(detailNextImage) : null}
      onNext={detailPrevImage ? () => setImageDetail(detailPrevImage) : null}
      positionText={detailPositionText}
    />}
    {presetDialogOpen && <Suspense fallback={<div className="modal-backdrop"><div className="lazy-page-loading">正在加载生图方案…</div></div>}>
    <ImagePresetDialog
      open={presetDialogOpen}
      presets={state.imagePresets || []}
      currentValues={currentStudioPresetValues()}
      editingId={presetDialogEditingId}
      recentIds={state.settings.recentImagePresets || []}
      onClose={() => { setPresetDialogOpen(false); setPresetDialogEditingId(''); }}
      onApply={(preset) => { applyImagePresetToStudio(preset); setPresetDialogOpen(false); setPresetDialogEditingId(''); }}
      onSave={saveImagePresetFromDialog}
      onDelete={deleteImagePresetFromDialog}
      onTogglePin={togglePinImagePreset}
    />
    </Suspense>}
    {exportOpen && <ExportDialog
      targetTitle={(state.sessions.find((item) => item.id === exportTargetId) || current)?.title || ''}
      onClose={() => { setExportOpen(false); setExportTargetId(''); }}
      onExport={exportConversation}
    />}
    {switchPersonaOpen && <PersonaPicker
      personas={state.personas}
      currentPersonaId={persona?.id || ''}
      onClose={() => setSwitchPersonaOpen(false)}
      onManage={() => { setSwitchPersonaOpen(false); openSettings('characters'); }}
      onSelect={(nextPersona) => {
        if (!nextPersona?.id) return;
        const targetSession = currentRef.current;
        if (targetSession) {
          // 切换角色前给历史助手消息补上当时的角色快照，避免旧消息的署名/头像跟着新角色变化
          const previousPersona = resolvePersona(stateRef.current, targetSession);
          const snapshot = personaAuthorFields(previousPersona);
          const messages = targetSession.messages.map((message) => (
            message.role === 'assistant' && message.personaName === undefined ? { ...message, ...snapshot } : message
          ));
          updateSession(targetSession.id, { personaId: nextPersona.id, messages });
        }
        setPersonaId(nextPersona.id);
        setSwitchPersonaOpen(false);
        setToast(`当前对话已切换为「${nextPersona.name || '未命名角色'}」，历史消息保留各自角色署名；后续回复使用新角色。`);
      }}
    />}
    {personaPickerOpen && <CharacterPickerDialog
      personas={state.personas}
      hasChatProvider={Boolean(activeProvider)}
      onClose={() => setPersonaPickerOpen(false)}
      onPick={startNewSessionForPersona}
      onCreate={openCharacterCreate}
      onImport={() => { setPersonaPickerOpen(false); setPendingCharacterCreate(false); setPendingCharacterImport(true); openSettings('characters'); }}
      onManage={() => { setPersonaPickerOpen(false); openSettings('characters'); }}
      onConfigureApi={openChatApiSettings}
    />}
    {greetingPicker && <GreetingDialog
      persona={greetingPicker}
      userName={state.settings.userName || '你'}
      onClose={() => setGreetingPicker(null)}
      onPick={(personaId, greetingIndex) => { setGreetingPicker(null); newSession(personaId, greetingIndex); }}
    />}
    {selectionTool && <SelectionToolbar x={selectionTool.x} y={selectionTool.y} onAction={startSelectionRewrite} />}
    {rewriteDialog && <RewriteDialog
      dialog={rewriteDialog}
      onClose={() => setRewriteDialog(null)}
      onUpdate={(patch) => setRewriteDialog((cur) => (cur ? { ...cur, ...patch } : cur))}
      onRun={runRewriteDialog}
      onApply={applyRewriteResult}
    />}
    {requestPreview && <Suspense fallback={<div className="modal-backdrop"><div className="lazy-page-loading">正在加载请求预览…</div></div>}><RequestPreviewDialog preview={requestPreview} onClose={() => setRequestPreview(null)} /></Suspense>}
    {imagePromptDialog && <Suspense fallback={<div className="modal-backdrop"><div className="lazy-page-loading">正在加载配图确认…</div></div>}><ImagePromptDialog
      key={`${imagePromptDialog.kind}-${imagePromptDialog.messageId}-${imagePromptDialog.kind === 'block' ? imagePromptDialog.blockId : 'batch'}`}
      items={imagePromptDialog.items}
      onClose={cancelImagePromptDialog}
      onConfirm={confirmImagePromptDialog}
      onRewrite={rewriteImagePrompt}
      includeOption={imagePromptDialog.kind === 'pending'}
      defaultSkipNext={state.settings.imagePromptConfirm === false}
    /></Suspense>}
    {quickPromptEditorOpen && <Suspense fallback={<div className="modal-backdrop"><div className="lazy-page-loading">正在加载快捷指令…</div></div>}><QuickPromptEditor prompts={quickPrompts} onClose={() => setQuickPromptEditorOpen(false)} onSave={saveQuickPrompts} /></Suspense>}
    {feedbackOpen && <FeedbackDialog
      category={feedbackCategory}
      text={feedbackText}
      includeSession={feedbackIncludeSession}
      includeScreenshot={feedbackIncludeScreenshot}
      exporting={feedbackExporting}
      onCategoryChange={setFeedbackCategory}
      onTextChange={setFeedbackText}
      onIncludeSessionChange={setFeedbackIncludeSession}
      onIncludeScreenshotChange={setFeedbackIncludeScreenshot}
      onClose={() => setFeedbackOpen(false)}
      onExport={exportFeedbackZip}
    />}
    {firstRunOpen && state.settings?.disclaimerAccepted === true && !settingsTarget.open && !firstRunChatActive && <FirstRunSetup
      personas={state.personas}
      onSaveProvider={handleFirstRunSaveProvider}
      onStartChat={handleFirstRunStartChat}
      onSkip={() => finishFirstRun('later')}
      onOpenSettings={openFirstRunFullSettings}
    />}
    {ready && state.settings?.disclaimerAccepted !== true && <DisclaimerDialog onAccept={acceptDisclaimer} />}
    {toast && <div className={`toast toast-${toast.type || 'success'}`} role={toast.type === 'error' || toast.type === 'warning' ? 'alert' : 'status'}>
      {toast.type === 'error' || toast.type === 'warning' ? <CircleAlert size={15} /> : toast.type === 'info' ? <Info size={15} /> : <Check size={15} />}
      <span className="toast-msg">{toast.message}</span>
      {toast.actionLabel && <button className="toast-action" onClick={() => { const action = toast.onAction; setToast(''); action?.(); }}>{toast.actionLabel}</button>}
      <button className="toast-close" onClick={() => setToast('')} title="关闭"><X size={14} /></button>
    </div>}
    </div>
  </div>;
}
