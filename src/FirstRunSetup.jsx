import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check, CircleAlert, Copy, FolderOpen, Link2, LoaderCircle, RefreshCw, Settings2, X,
} from 'lucide-react';
import './firstRun.css';

/** 校验并归一化用户填写的 ComfyUI 地址：允许远程 / 局域网 / 自定义端口。 */
function normalizeCustomUrl(raw) {
  let value = String(raw ?? '').trim();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${pathname}`;
  } catch {
    return '';
  }
}

/**
 * 首次启动轻量卡片：展示实际数据目录 + 检测本机 ComfyUI，可自定义地址或稍后设置。
 * 不拦截主界面（固定角落卡片），点「稍后设置」即可正常进入应用。
 */
export function FirstRunSetup({
  onDetected,
  onCustomUrl,
  onFinish,
  onFinishLater,
  onOpenWorkflows,
  onOpenImageSettings,
}) {
  const [dirInfo, setDirInfo] = useState(null);
  const [dirLoading, setDirLoading] = useState(true);
  const [dirError, setDirError] = useState('');
  const [copied, setCopied] = useState(false);
  const [detectState, setDetectState] = useState('checking');
  const [detectResult, setDetectResult] = useState(null);
  const [detectError, setDetectError] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [customUrl, setCustomUrl] = useState('http://127.0.0.1:8188');
  const [customError, setCustomError] = useState('');
  const [customBusy, setCustomBusy] = useState(false);
  const mountedRef = useRef(true);
  const detectSeqRef = useRef(0);
  const callbacksRef = useRef({ onDetected, onCustomUrl, onFinish, onFinishLater });
  callbacksRef.current = { onDetected, onCustomUrl, onFinish, onFinishLater };

  const refreshDir = useCallback(async () => {
    const api = window.mingle;
    setDirLoading(true);
    try {
      let info = null;
      if (typeof api?.dataDirectoryInfo === 'function') {
        info = await api.dataDirectoryInfo();
      } else if (typeof api?.dataDirectory === 'function') {
        const dir = await api.dataDirectory();
        info = dir ? { dir, mode: '', modeLabel: '' } : null;
      }
      if (!mountedRef.current) return;
      setDirInfo(info || null);
      setDirError('');
    } catch (error) {
      if (mountedRef.current) setDirError(error?.message || '读取数据目录失败');
    } finally {
      if (mountedRef.current) setDirLoading(false);
    }
  }, []);

  const runDetect = useCallback(async () => {
    const api = window.mingle;
    const seq = ++detectSeqRef.current;
    setDetectState('checking');
    setDetectError('');
    if (typeof api?.detectComfyUI !== 'function') {
      setDetectState('error');
      setDetectError('当前版本不支持自动检测，请使用自定义地址或稍后在设置中配置。');
      return;
    }
    try {
      const result = await api.detectComfyUI();
      if (!mountedRef.current || seq !== detectSeqRef.current) return;
      setDetectResult(result || null);
      if (result?.reachable) {
        setDetectState('found');
        callbacksRef.current.onDetected?.(result);
      } else {
        setDetectState('not-found');
        setDetectError(result?.error || '未检测到 ComfyUI，请先启动 ComfyUI 后重试，或填写自定义地址。');
      }
    } catch (error) {
      if (!mountedRef.current || seq !== detectSeqRef.current) return;
      setDetectState('error');
      setDetectError(error?.message || '检测 ComfyUI 失败，请稍后重试或填写自定义地址。');
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshDir();
    void runDetect();
    return () => {
      mountedRef.current = false;
      detectSeqRef.current += 1;
    };
  }, [refreshDir, runDetect]);

  async function copyDir() {
    const dir = dirInfo?.dir || '';
    if (!dir) return;
    try {
      await window.mingle.copyText?.(dir);
      setCopied(true);
      window.setTimeout(() => { if (mountedRef.current) setCopied(false); }, 1600);
    } catch { /* 复制失败不阻断 */ }
  }

  async function openDir() {
    try {
      await window.mingle.openDataDirectory?.();
    } catch (error) {
      setDirError(error?.message || '打开数据目录失败');
    }
  }

  async function submitCustom() {
    const value = normalizeCustomUrl(customUrl);
    if (!value) {
      setCustomError('请输入有效的地址，例如 http://127.0.0.1:8188 或 http://192.168.1.20:8188');
      return;
    }
    setCustomBusy(true);
    setCustomError('');
    try {
      const result = await callbacksRef.current.onCustomUrl?.(value);
      if (result === false) {
        setCustomError('保存自定义地址失败，请稍后重试。');
        return;
      }
      callbacksRef.current.onFinish?.('custom');
    } catch (error) {
      setCustomError(error?.message || '保存自定义地址失败，请稍后重试。');
    } finally {
      if (mountedRef.current) setCustomBusy(false);
    }
  }

  function finishLater() {
    callbacksRef.current.onFinishLater?.();
  }

  function finishNow() {
    callbacksRef.current.onFinish?.('start');
  }

  const dir = dirInfo?.dir || '';
  const modeLabel = dirInfo?.modeLabel || (dirInfo?.mode === 'portable' ? '便携目录（解压目录下）' : dirInfo?.mode === 'env' ? '环境变量目录（MINGLE_USER_DATA_DIR）' : '系统用户目录（AppData）');
  const comfyVersion = detectResult?.stats?.system?.comfyui_version || '';
  const found = detectState === 'found';

  return <section className="first-run-card" role="dialog" aria-label="首次启动设置" aria-live="polite">
    <header className="first-run-head">
      <div>
        <span className="first-run-eyebrow">首次启动</span>
        <h2>欢迎使用 Mingle AI</h2>
        <p>先确认数据保存位置，并检测本机 ComfyUI。也可以稍后在「设置」里处理。</p>
      </div>
      <button type="button" className="icon-button" title="稍后设置（关闭）" aria-label="稍后设置" onClick={finishLater}><X size={15} /></button>
    </header>

    <section className="first-run-section">
      <div className="first-run-section-title"><FolderOpen size={15} /><b>数据目录</b><em>{modeLabel}</em></div>
      <div className="first-run-path"><span>{dirLoading ? '读取中…' : (dir || '读取失败')}</span></div>
      {dirError && <div className="first-run-warning"><CircleAlert size={14} /><span>{dirError}</span></div>}
      {dirInfo?.fallbackReason && <div className="first-run-warning"><CircleAlert size={14} /><span>{dirInfo.fallbackReason}</span></div>}
      {dirInfo?.mode === 'appdata' && !dirInfo?.fallbackReason && <p className="first-run-hint">当前为系统用户目录；打包版解压到普通可写目录运行时会优先使用解压目录下的 data/。</p>}
      {dirInfo?.mode === 'env' && <p className="first-run-hint">当前目录由环境变量 MINGLE_USER_DATA_DIR 指定（测试/高级用途）。</p>}
      <div className="first-run-inline-actions">
        <button type="button" className="test-button" onClick={openDir} disabled={!dir}><FolderOpen size={14} />打开文件夹</button>
        <button type="button" className="test-button" onClick={copyDir} disabled={!dir}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? '已复制' : '复制路径'}</button>
      </div>
      <p className="first-run-hint">聊天记录、图片、插件与备份都会保存在这个目录；便携目录会随文件夹一起移动。</p>
    </section>

    <section className="first-run-section">
      <div className="first-run-section-title"><Link2 size={15} /><b>ComfyUI</b><em>仅探测本机 8188 / 8189 / 8190</em></div>
      {detectState === 'checking'
        ? <div className="first-run-status checking"><LoaderCircle className="spin" size={15} /><span>正在检测本机 ComfyUI…</span></div>
        : found
          ? <div className="first-run-status found"><Check size={15} /><span>已检测到 ComfyUI：{detectResult?.url}{comfyVersion ? `（v${comfyVersion}）` : ''}</span></div>
          : <div className="first-run-status missing"><CircleAlert size={15} /><span>{detectError || '未检测到 ComfyUI，请先启动 ComfyUI 后重试，或填写自定义地址。'}</span></div>}
      {found && <p className="first-run-hint">已自动创建「ComfyUI 本地」接口（/prompt、/history、/view）；如已有 ComfyUI 接口则不会覆盖。</p>}
      <div className="first-run-inline-actions">
        <button type="button" className="test-button" onClick={() => { setCustomOpen(false); void runDetect(); }} disabled={detectState === 'checking'}>
          <RefreshCw size={14} className={detectState === 'checking' ? 'spin' : ''} />重新检测
        </button>
        <button type="button" className="test-button" onClick={() => { setCustomOpen((open) => !open); setCustomError(''); }}>
          <Settings2 size={14} />使用自定义地址
        </button>
        {found && <button type="button" className="save-button" onClick={finishNow}>开始使用</button>}
      </div>

      {customOpen && <form className="first-run-custom" onSubmit={(event) => { event.preventDefault(); void submitCustom(); }}>
        <label>ComfyUI 地址
          <input
            value={customUrl}
            onChange={(event) => setCustomUrl(event.target.value)}
            placeholder="http://127.0.0.1:8188 或 http://192.168.1.20:8188"
            autoFocus
          />
        </label>
        <p className="first-run-hint">支持远程 / 局域网 / 自定义端口；只填写 http(s) 地址，不读取安装目录，也不会自动启动 ComfyUI。</p>
        {customError && <div className="first-run-warning"><CircleAlert size={14} /><span>{customError}</span></div>}
        <div className="first-run-custom-actions">
          <button type="submit" className="save-button" disabled={customBusy}>{customBusy ? <LoaderCircle className="spin" size={14} /> : <Link2 size={14} />}保存并使用</button>
          <button type="button" className="test-button" onClick={() => { setCustomOpen(false); setCustomError(''); }}>取消</button>
        </div>
      </form>}
    </section>

    <footer className="first-run-foot">
      <div className="first-run-links">
        {typeof onOpenWorkflows === 'function' && <button type="button" className="link-button" onClick={() => onOpenWorkflows()}>导入工作流（可选）</button>}
        {typeof onOpenImageSettings === 'function' && <button type="button" className="link-button" onClick={() => onOpenImageSettings()}>配置其他接口</button>}
      </div>
      <button type="button" className="test-button first-run-later" onClick={finishLater}>稍后设置</button>
    </footer>
  </section>;
}

export default FirstRunSetup;
