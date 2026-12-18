import { BigAmount, Figures, Hero, Screen } from '../../components/mx/Kit';

/** 展開動畫 340ms（見 Collapse）跑完再量：早一點量到的是還沒長完的高度 */
const OPENED_MS = 360;
/** 底部分頁列上緣再多留一點，展開的動作鈕才不會貼著分頁列 */
const FOOT = 28;

/**
 * 就地展開之後，把新出現的內容捲到看得見的地方。只捲剛好露出底部的量，而且不會把
 * 剛點的那一列捲出畫面上緣。展開期間使用者自己捲了就不插手。
 */
export function revealOpened(button: HTMLElement, box: HTMLElement | null): void {
  const main = button.closest('main');
  if (!main || !box) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const from = main.scrollTop;
  window.setTimeout(() => {
    if (button.getAttribute('aria-expanded') !== 'true' || Math.abs(main.scrollTop - from) > 2) return;
    const edge = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    const foot = (edge('.mx-tabbar')?.top ?? window.innerHeight) - FOOT;
    const head = main.getBoundingClientRect().top + 8;
    const at = box.getBoundingClientRect();
    const by = Math.min(at.bottom - foot, at.top - head);
    if (by > 1) main.scrollBy?.({ top: by, behavior: reduce ? 'auto' : 'smooth' });
  }, reduce ? 0 : OPENED_MS);
}

/** 一次可以展開好幾筆：點哪筆只動哪筆，上面那筆不會收起來把手指底下的抽走 */
export function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** 第一次讀取中：主數字與次要數字先寫「—」，底下的空面跟真的內容同位置，資料回來不會跳 */
export function FundsWait({ label, figures, className }: { label: string; figures: readonly string[]; className: string }) {
  return (
    <Screen className={className}>
      <Hero label={label} big={<BigAmount value={null} />}>
        <Figures items={figures.map((f) => ({ key: f, label: f, value: '—' }))} />
      </Hero>
      <div className="mx-wait" role="status">
        <span>讀取中…</span>
        <b />
      </div>
    </Screen>
  );
}
