/** 還沒重做的子分頁 */
export function pendingScreen(label: string) {
  return (
    <div className="empty" role="status">
      {label}畫面重構中，下一個階段完成。
    </div>
  );
}
