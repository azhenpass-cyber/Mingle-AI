import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import './dialogs.css';
import './characters.css';
import './chat.css';
import './settings.css';
import './themes.css';
import './plugins.css';
import './plugins-page.css';
import './tavo.css';
import './confirm.css';
import './interactions.css';
import './tick.css';
import './appearance.css';
import './groupChat.css';
import './paper.css';
import { installButtonFeedback } from './buttonFeedback.js';
import { installDiagnostics } from './diagnostics.js';

document.documentElement.dataset.theme = 'paper';

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('[Mingle AI] render error', error, info); }
  render() {
    if (this.state.error) {
      return <div className="loading-screen" style={{ flexDirection: 'column', gap: 10 }}>
        <b>界面遇到错误</b>
        <span style={{ maxWidth: 520, textAlign: 'center', fontSize: 12 }}>{String(this.state.error?.message || this.state.error)}</span>
        <button type="button" className="save-button" onClick={() => window.location.reload()}>重新加载</button>
      </div>;
    }
    return this.props.children;
  }
}

installButtonFeedback();
installDiagnostics();
createRoot(document.getElementById('root')).render(<React.StrictMode><ErrorBoundary><App /></ErrorBoundary></React.StrictMode>);
