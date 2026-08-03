import { Component, type ErrorInfo, type ReactNode } from 'react';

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

    return (
      <div className="login-screen">
        <div className="glass panel login-card">
          <h1>畫面出錯了</h1>
          <p className="sub">資料沒有受影響，重新載入通常就好。</p>

          <pre className="crash-detail">{error.message || String(error)}</pre>

          <button className="btn primary login-btn" onClick={() => window.location.reload()}>
            重新載入
          </button>

          <p className="login-note">
            重載後還是一樣的話，把上面那行訊息記下來 —— 主控台（F12）裡有完整堆疊。
          </p>
        </div>
      </div>
    );
  }
}
