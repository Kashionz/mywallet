import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './mx/icons';

/**
 * 攔住渲染時的例外，不要讓整頁變空白。
 *
 * React 在沒有錯誤邊界時，任何一個元件丟例外都會把整棵樹卸載 —— 使用者看到
 * 的是**全白的畫面**，沒有訊息、沒有堆疊、沒有任何線索。這是這個專案最不能
 * 接受的失敗形態：東西壞了卻不說。
 *
 * 實際踩過一次：雲端在 agent 還沒推過任何東西之前，`connection.providers` 是
 * 空物件，而 App 直接 `conn.providers.fubon.sdk_installed` —— 登入成功、首頁
 * 閃一下、然後整頁空白。從畫面上完全看不出那是一行 TypeError。
 *
 * 這裡不做「自動復原」，只把錯誤講出來並給一顆重新載入。復原了才更糟：
 * 畫面回來了，但顯示的可能是半殘的狀態。
 */

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 主控台留完整堆疊，畫面上只給一行人話
    console.error('[mywallet] 渲染時發生錯誤', error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const detail = error.message || String(error);

    // 手機自己一份版面：沒有主控台可以開，原始訊息收起來，需要回報時才展開。
    // 直接問 matchMedia、不用 hook —— 這裡是 class 元件，也不能再依賴可能壞掉的東西
    if (window.matchMedia?.('(max-width: 720px)').matches) {
      return (
        <main className="mx-crash">
          <div className="mx-set-hero">
            <span className="ic">
              <Icon name="receipt" />
              <i className="mx-set-mark is-err" aria-hidden="true"><Icon name="close" /></i>
            </span>
            <h1 className="t">畫面出錯了</h1>
            <p className="s">資料沒有受影響，重新載入通常就好。</p>
          </div>
          <details>
            <summary>錯誤訊息</summary>
            <pre>{detail}</pre>
          </details>
          <div className="end">
            <button type="button" className="mx-set-btn is-primary" onClick={() => window.location.reload()}>重新載入</button>
            <p>重新載入後還是一樣，請展開錯誤訊息截圖下來。</p>
          </div>
        </main>
      );
    }

    return (
      <div className="crash-screen">
        <div className="glass panel crash-card">
          <h1>畫面出錯了</h1>
          <p className="sub">資料沒有受影響，重新載入通常就好。</p>

          <pre className="crash-detail">{detail}</pre>

          <button className="btn primary crash-btn" onClick={() => window.location.reload()}>
            重新載入
          </button>

          <p className="crash-note">
            重載後還是一樣的話，把上面那行訊息記下來 —— 主控台（F12）裡有完整堆疊。
          </p>
        </div>
      </div>
    );
  }
}
