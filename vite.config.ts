import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri 需要固定的 dev port，且不要清掉 rust 的錯誤訊息
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: {
      ignored: ['**/src-tauri/**', '**/backend/**'],
    },
  },
  build: {
    target: 'chrome110',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
