import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { applyTheme, loadTheme } from './theme';
import './styles.css';

// 在第一次 render 前就套用，避免看到預設色閃一下
applyTheme(loadTheme());

const el = document.getElementById('root');
if (!el) throw new Error('找不到 #root');

createRoot(el).render(
  <StrictMode>
    {/* 沒有這一層的話，任何渲染例外都會變成一片空白，什麼線索都沒有 */}
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
