const { contextBridge, ipcRenderer } = require('electron');

const chatListeners = new WeakMap();
const imageListeners = new WeakMap();

// D02：仅开发工具启动（MINGLE_DEV_TOOLS=1）时为 true；正式运行始终 false。
// 沙盒 preload 不能直接读 process.env，主进程通过 webPreferences.additionalArguments 传进来。
const devToolsEnabled = Array.isArray(process.argv) && process.argv.includes('--mingle-dev-tools=1');

contextBridge.exposeInMainWorld('mingle', Object.freeze({
  devTools: devToolsEnabled,
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (state) => ipcRenderer.invoke('state:save', state),
  testProvider: (provider, mode) => ipcRenderer.invoke('provider:test', provider, mode),
  listModels: (provider) => ipcRenderer.invoke('provider:models', provider),
  startChat: (requestId, provider, messages, options) => ipcRenderer.invoke('chat:start', requestId, provider, messages, options),
  completeChat: (provider, messages, options) => ipcRenderer.invoke('chat:complete', provider, messages, options),
  cancelChat: (requestId) => ipcRenderer.send('chat:cancel', requestId),
  onChatEvent: (handler) => {
    const listener = (_event, payload) => handler(payload);
    chatListeners.set(handler, listener);
    ipcRenderer.on('chat:event', listener);
  },
  offChatEvent: (handler) => {
    const listener = chatListeners.get(handler);
    if (listener) { ipcRenderer.removeListener('chat:event', listener); chatListeners.delete(handler); }
  },
  startImage: (requestId, provider, input) => ipcRenderer.invoke('image:start', requestId, provider, input),
  cancelImage: (requestId) => ipcRenderer.send('image:cancel', requestId),
  onImageEvent: (handler) => {
    const listener = (_event, payload) => handler(payload);
    imageListeners.set(handler, listener);
    ipcRenderer.on('image:event', listener);
  },
  offImageEvent: (handler) => {
    const listener = imageListeners.get(handler);
    if (listener) { ipcRenderer.removeListener('image:event', listener); imageListeners.delete(handler); }
  },
  saveImage: (dataUrl, suggestedName) => ipcRenderer.invoke('image:save', dataUrl, suggestedName),
  exportConversation: (payload) => ipcRenderer.invoke('conversation:export', payload),
  importFile: () => ipcRenderer.invoke('file:import'),
  pluginDirectory: () => ipcRenderer.invoke('plugin:directory'),
  openPluginDirectory: () => ipcRenderer.invoke('plugin:open'),
  pluginList: () => ipcRenderer.invoke('plugin:list'),
  pluginInstall: () => ipcRenderer.invoke('plugin:install'),
  pluginUninstall: (pluginId) => ipcRenderer.invoke('plugin:uninstall', pluginId),
  pluginSetEnabled: (pluginId, enabled) => ipcRenderer.invoke('plugin:set-enabled', pluginId, enabled),
  pluginSetConfig: (pluginId, config) => ipcRenderer.invoke('plugin:set-config', pluginId, config),
  pluginResetConfig: (pluginId) => ipcRenderer.invoke('plugin:reset-config', pluginId),
  pluginRead: (pluginId, relPath, encoding) => ipcRenderer.invoke('plugin:read', pluginId, relPath, encoding),
  pluginFile: (pluginId, payload) => ipcRenderer.invoke('plugin:file', pluginId, payload),
  pluginVarsLoad: () => ipcRenderer.invoke('plugin:vars-load'),
  pluginVarsSave: (vars) => ipcRenderer.invoke('plugin:vars-save', vars),
  backupExport: (state) => ipcRenderer.invoke('backup:export', state),
  backupImport: () => ipcRenderer.invoke('backup:import'),
  backupAutoList: () => ipcRenderer.invoke('backup:auto-list'),
  backupAutoCreate: () => ipcRenderer.invoke('backup:auto-create'),
  backupAutoRestore: (id) => ipcRenderer.invoke('backup:auto-restore', id),
  backupAutoDelete: (id) => ipcRenderer.invoke('backup:auto-delete', id),
  exportFeedback: (payload) => ipcRenderer.invoke('feedback:export', payload),
  cleanupImages: (keepFiles) => ipcRenderer.invoke('image:cleanup', keepFiles),
  deleteImageFile: (name) => ipcRenderer.invoke('image:delete-file', name),
  readImageData: (image) => ipcRenderer.invoke('image:read-data', image),
  dataDirectory: () => ipcRenderer.invoke('app:data-dir'),
  dataDirectoryInfo: () => ipcRenderer.invoke('app:data-root-info'),
  openDataDirectory: () => ipcRenderer.invoke('app:open-data-dir'),
  detectComfyUI: () => ipcRenderer.invoke('app:comfy-detect'),
  migrateLegacyData: () => ipcRenderer.invoke('app:migrate-legacy-data'),
  setZoom: (zoom) => ipcRenderer.invoke('window:set-zoom', zoom),
  setFullscreen: (flag) => ipcRenderer.invoke('window:set-fullscreen', Boolean(flag)),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  setGenerating: (active) => ipcRenderer.send('app:generating', Boolean(active)),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  exportCharacter: (persona) => ipcRenderer.invoke('character:export', persona),
  importCharacter: () => ipcRenderer.invoke('character:import'),
  pickCharacterCard: () => ipcRenderer.invoke('character:pick-file'),
}));
