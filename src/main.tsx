import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import TitleBar from './components/shell/TitleBar';
import { detectWindowChrome, revealMainWindow } from './tauri';
import { applyAppearance, applyTheme, applyTrendPalette, loadAppearance, loadTheme, loadTrendPalette } from './theme';
import { applyDensity, loadDensity } from './density';
import { trackInputModality } from './inputModality';
import { springPop } from './motion';
import './styles.css';

// 在第一次 render 前就套用，避免看到預設色／預設列高閃一下
trackInputModality();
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

// 標題列：Windows／macOS 拿掉了原生標題列，補一條拖曳帶（＋Windows 的三顆鈕）。
// 掛在自己的 root：App 整個掛掉時視窗仍然拖得動、關得掉。
// 主視窗是隱藏開窗的 —— 外觀套好、畫完第一格才顯示，不會先閃白底。
void detectWindowChrome().then((chrome) => {
  if (chrome !== 'native') {
    document.documentElement.dataset.chrome = chrome;
    const bar = document.createElement('div');
    document.body.appendChild(bar);
    createRoot(bar).render(<TitleBar chrome={chrome} />);
  }
  requestAnimationFrame(() => requestAnimationFrame(() => void revealMainWindow()));
});
