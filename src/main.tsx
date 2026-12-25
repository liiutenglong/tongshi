import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyWorkFont, loadWorkFont } from './lib/prefs';
import './styles.css';
import './bootsplash.css';
import './field.css';
import './topbar.css';

// 首帧之前就把上次选择的字号挂到 <html>，避免打开后闪一下再变大。
applyWorkFont(loadWorkFont());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
