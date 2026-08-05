import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { applyTheme, applyTrendPalette, loadTheme, loadTrendPalette } from './theme';
import { springPop } from './motion';
import './styles.css';

// 在第一次 render 前就套用，避免看到預設色閃一下
applyTheme(loadTheme());
applyTrendPalette(loadTrendPalette());

const el = document.getElementById('root');
if (!el) throw new Error('找不到 #root');

createRoot(el).render(
  <StrictMode>
    {/* 沒有這一層的話，任何渲染例外都會變成一片空白，什麼線索都沒有 */}
    <ErrorBoundary>
      {/* reducedMotion=user：系統「減少動態效果」時自動關掉位移／縮放 */}
      <MotionConfig reducedMotion="user" transition={springPop}>
        <App />
      </MotionConfig>
    </ErrorBoundary>
  </StrictMode>,
);
