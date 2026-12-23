/** 客户端诊断日志：记录报错/未处理异常，随“反馈 ZIP”一起导出，便于分析问题。 */
const records = [];
const MAX_RECORDS = 300;

export function recordDiagnostic(kind, message, detail) {
  try {
    let safeDetail = '';
    if (detail !== undefined) {
      if (typeof detail === 'string') safeDetail = detail.slice(0, 2000);
      else {
        try { safeDetail = JSON.stringify(detail).slice(0, 2000); } catch { safeDetail = String(detail).slice(0, 2000); }
      }
    }
    records.push({
      time: new Date().toISOString(),
      kind: String(kind || 'info'),
      message: String(message ?? '').slice(0, 2000),
      ...(safeDetail ? { detail: safeDetail } : {}),
    });
    if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS);
  } catch { /* ignore */ }
}

export function getDiagnostics() {
  return records.slice();
}

export function installDiagnostics() {
  if (typeof window === 'undefined' || window.__mingleDiagnosticsInstalled) return;
  window.__mingleDiagnosticsInstalled = true;
  window.addEventListener('error', (event) => {
    recordDiagnostic('window.error', event.message || '未知脚本错误', {
      filename: event.filename || '',
      line: event.lineno || 0,
      column: event.colno || 0,
      stack: event.error?.stack || '',
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    recordDiagnostic('unhandledrejection', reason?.message || String(reason || '未处理的 Promise 异常'), {
      stack: reason?.stack || '',
    });
  });
}
