import React, { useEffect, useRef, useState } from 'react';

/**
 * 平滑图片：加载/解码完成前保持透明，避免 Chromium 加载大图时把“只画了上半截”的中间态露出来；
 * 切换 dataUrl → mingle-image:// 本地文件时也不会闪现半张图。本地协议失败会自动重试一次。
 */
export function SmoothImage({ src, alt = '', className = '', style, onLoad, onError, ...rest }) {
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const imgRef = useRef(null);

  useEffect(() => {
    setLoaded(false);
    setAttempt(0);
    // 图片可能已在内存缓存中完成加载，onLoad 不会再次触发；主动检查避免一直透明（重启后空白）
    const check = () => {
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
    };
    check();
    const raf = requestAnimationFrame(check);
    const timer = setTimeout(check, 180);
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); };
  }, [src]);

  const retryable = typeof src === 'string' && /^(mingle-image:|https?:|blob:)/i.test(src);
  const currentSrc = attempt > 0 && retryable ? `${src}${src.includes('?') ? '&' : '?'}retry=${attempt}` : src;

  return <img
    {...rest}
    ref={imgRef}
    src={currentSrc}
    alt={alt}
    className={`smooth-image ${loaded ? 'is-loaded' : ''} ${className}`.trim()}
    style={{ ...style, opacity: loaded ? 1 : 0 }}
    onLoad={(event) => { setLoaded(true); onLoad?.(event); }}
    onError={(event) => {
      if (attempt < 1 && retryable) { setAttempt((value) => value + 1); return; }
      setLoaded(true);
      onError?.(event);
    }}
  />;
}

export default SmoothImage;
