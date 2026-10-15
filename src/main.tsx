import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { applyAppearance, applyTheme, applyTrendPalette, loadAppearance, loadTheme, loadTrendPalette } from './theme';
import { applyDensity, loadDensity } from './density';
import { springPop } from './motion';
import './styles.css';

// 在第一次 render 前就套用，避免看到預設色／預設列高閃一下
applyTheme(loadTheme());
applyAppearance(loadAppearance());
applyTrendPalette(loadTrendPalette());
applyDensity(loadDensity());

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
