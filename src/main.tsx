import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyTheme, loadTheme } from './theme';
import './styles.css';

// 在第一次 render 前就套用，避免看到預設色閃一下
applyTheme(loadTheme());

const el = document.getElementById('root');
if (!el) throw new Error('找不到 #root');

createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
