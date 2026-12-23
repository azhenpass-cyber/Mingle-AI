import React, { useState } from 'react';

/** 首次打开时的免责声明。必须勾选后才能继续，不接受点击背景或 Esc 关闭。 */
export function DisclaimerDialog({ onAccept }) {
  const [checked, setChecked] = useState(false);

  return (
    <div className="modal-backdrop disclaimer-backdrop">
      <section
        className="disclaimer-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="disclaimer-title"
        aria-describedby="disclaimer-desc"
      >
        <h2 id="disclaimer-title">免责声明</h2>
        <div id="disclaimer-desc" className="disclaimer-body">
          <p>本软件不提供任何 AI 服务，不内置、不代售、不包含任何 AI 账号、模型或额度，仅供学习与交流使用。</p>
          <p>你在软件中自行填写的接口、模型、账号及产生的费用，均由你自行选择和承担。</p>
          <p>本项目完全开源，源码地址：<span className="disclaimer-url">https://github.com/azhenpass-cyber/Mingle-AI</span></p>
          <p>本项目免费开源，不应被售卖。如果你是花钱购买的本软件，就是被骗了，请立即停止使用并向收款方维权。</p>
        </div>
        <label className="disclaimer-check">
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} autoFocus />
          <span>我已阅读并知悉以上内容</span>
        </label>
        <div className="disclaimer-actions">
          <button type="button" className="save-button" disabled={!checked} onClick={() => { if (checked) onAccept?.(); }}>
            同意并继续
          </button>
        </div>
      </section>
    </div>
  );
}
