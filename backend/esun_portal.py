"""玉山新版網銀（https://ebank.esunbank.com.tw/esb/）的瀏覽器驅動。本機專用。

2026-09 起舊版行動網銀已關閉，新版是單頁式網銀，登入與取資料都要在瀏覽器裡跑：
用這台電腦裝好的 Microsoft Edge（Playwright `channel="msedge"`，不另外下載瀏覽器），
無頭模式、手機版面（移植自 all-set-tw，MIT；他們 2026-09-23 改接新版）。

流程：
1. 開登入頁，確認三個欄位與「登入」鈕都在（`probe()` 只做到這裡，**不輸入任何東西**）。
2. 逐字輸入身分證字號／使用者名稱／密碼，按登入，等網銀自己送出的登入請求
   （`…/cpo08/cpo08001/home/doAction`）回 `resultCode`：
   - `0000` 成功；接著等首頁的「刷卡明細」出現，沒出現就是被導到驗證／公告頁。
   - `9005` 重複登入：**不自動按「確定登入」**，回給使用者問；使用者同意後
     `confirm()` 在**同一個頁面**按下去（不必再輸入密碼）。
   - 其他：原樣回報代碼與畫面上的說明，**絕不重送**（可能是密碼錯，連續錯誤會被鎖）。
3. 取資料一律在網銀自己的頁面裡用 fetch 打它的 API，路徑先過白名單：
   - 網銀 API：`POST /esb/<path>`，header 帶 `uniqueKey`（`window.mibApiService.uuid`），
     body `{header:{txnTime, txnFlowToken}, requestBody}`；回應的 txnFlowToken 寫回去。
   - 信用卡網站（iesc）：從首頁按「刷卡明細」開出的新分頁；`POST /GW/<path>`，帶
     `Authorization: Bearer <sessionStorage.accessToken>`。
4. 結束一律關掉瀏覽器（不登出、也不留任何 session／cookie）。

安全：
- 不錄影、不截圖、不存 HAR、不開 Playwright 的 debug log（它會把輸入的字印出來）。
- 例外訊息裡的身分證字號一律遮掉。
- Playwright 的物件只能在建立它的執行緒用，FastAPI 的同步端點卻會換執行緒 ——
  所有瀏覽器操作都丟給一條專屬執行緒（`_Worker`）。
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import bank_browser
from bank_browser import PlaywrightError, PlaywrightTimeout, available, edge_path, mask, sync_playwright

_PW_OK = bank_browser.PW_OK

# 協定版本：改版（端點、欄位、選擇器變了）就 +1，狀態檔的 broken 會因此解除
PROTOCOL_REV = 2

ORIGIN = "https://ebank.esunbank.com.tw"
PORTAL_URL = ORIGIN + "/esb/"
IESC_ORIGIN = "https://iesc.esunbank.com"
LOGIN_ACTION = "/cpo08/cpo08001/home/doAction"

USER_AGENT = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) CriOS/147.0.0.0 Mobile/15E148 Safari/604.1"
)

SEL_ID = 'input[name="id"]'
SEL_USER = 'input[name="userName"]'
SEL_PASSWORD = 'input[name="pxssword"]'
SEL_SUBMIT = "button.btn-main-fill"
SEL_FORM_ERROR = ".input-error-message"

# 只讀的端點。登入（doAction）是網銀頁面自己送的，不在這裡
PORTAL_PATHS = frozenset(
    {
        "mib-ctw-portal/ctw01/ctw01002/home/init",
        "mib-ctw-portal/ctw01/ctw01002/home/preQueryTWTransactionDetail",
        "mib-ctw-portal/ctw01/ctw01002/home/preQueryFRTransactionDetail",
        "mib-ccm-portal/ccmB1/ccmB1001/home/init",
        "mib-ccm-portal/ccmB1/ccmB1001/home/getCardOverview",
    }
)
IESC_PATHS = frozenset({"cardBill/getLastBillYearMonth", "creditBill/getSummaryResult", "creditLastYear/getFilterResult"})
# 近一年明細分頁的上限（上游也是 8 頁）
HISTORY_MAX_PAGES = 8

OK = "0000"
DUPLICATE_LOGIN = "9005"

NAV_TIMEOUT = 30_000
LOGIN_TIMEOUT = 30_000
HOME_TIMEOUT = 15_000
IESC_TIMEOUT = 20_000

class PortalError(Exception):
    """`code`：SITE_CHANGED／TIMEOUT／BROWSER／HTTP_xxx／網銀回的 resultCode…"""

    def __init__(self, code: str, detail: str = "", step: str = "") -> None:
        super().__init__(f"[{code}] {mask(detail)}" if detail else code)
        self.code = code
        self.detail = mask(detail)
        self.step = step


class LoginRejected(PortalError):
    """網銀拒絕登入（帳密錯、鎖定、表單驗證…）。**不可以自動重送。**"""


class VerificationRequired(PortalError):
    """登入回 0000 但沒到首頁：要簡訊驗證、改密碼、看公告… 這裡做不到。"""


class ConfirmRequired(PortalError):
    """9005 重複登入：等使用者同意再按「確定登入」。瀏覽器保持開著。"""


# ---------------------------------------------------------------------------
# 專屬執行緒
# ---------------------------------------------------------------------------


class _EsunWorker:
    """共用的瀏覽器執行緒（`bank_browser.WORKER`），逾時換成玉山的錯誤。"""

    def run(self, fn: Any, timeout: float = 180.0) -> Any:
        return bank_browser.WORKER.run(fn, timeout, lambda: PortalError("TIMEOUT", "玉山網銀沒有回應"))


WORKER = _EsunWorker()


# ---------------------------------------------------------------------------
# 一次瀏覽器 session
# ---------------------------------------------------------------------------


def _taipei_now() -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=8)).strftime("%Y-%m-%d %H:%M:%S")


_PORTAL_FETCH = """async ({path, body, reset, txnTime}) => {
  const api = window.mibApiService;
  if (!api || !api.uuid) return {resultCode: 'NO_API'};
  const res = await fetch('/esb/' + path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'uniqueKey': api.uuid},
    body: JSON.stringify({header: {txnTime, txnFlowToken: reset ? '' : (api.txnFlowToken || '')}, requestBody: body}),
    credentials: 'include',
  });
  let data;
  try { data = await res.json(); } catch (e) { return {resultCode: 'HTTP_' + res.status}; }
  if (data && data.txnFlowToken) api.txnFlowToken = data.txnFlowToken;
  return data;
}"""

# 上游 clickVisibleControl：文字完全相符、而且有大小（看得見）的控制項。
# 不限 button／a：登入成功的判斷（get_by_text exact）接受任何元素，這裡只認 button／a 的話，
# 首頁把「刷卡明細」改成 div／span 時會登入成功、卻在開信用卡網站這步逾時。
# 同名的取最內層（子元素最少）那個，點它最近的可點祖先（沒有就點它自己）。
_FIND_CONTROL = """(label) => {
  const norm = s => (s || '').replace(/\\s+/g, ' ').trim();
  const shown = e => {
    const b = e.getBoundingClientRect();
    if (!(b.width > 0 && b.height > 0)) return false;
    const st = getComputedStyle(e);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const hits = [...document.querySelectorAll('body *')]
    .filter(e => norm(e.textContent) === label && shown(e))
    .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
  const el = hits[0];
  if (!el) return null;
  return el.closest('button, a, [role=button], [role=link], [role=tab], [onclick], li') || el;
}"""

_VISIBLE_CONTROL = "(label) => !!(" + _FIND_CONTROL + ")(label)"

_CLICK_CONTROL = """(label) => {
  const e = (""" + _FIND_CONTROL + """)(label);
  if (e) e.click();
  return !!e;
}"""

# 找不到控制項時的線索：頁面路徑（SPA 的 hash）、同名元素有幾個（含看不見的）。
# 不回任何畫面內容 —— 首頁上有帳號與金額
_CONTROL_HINT = """(label) => {
  const norm = s => (s || '').replace(/\\s+/g, ' ').trim();
  const same = [...document.querySelectorAll('body *')].filter(e => norm(e.textContent) === label).length;
  const contains = (document.body && document.body.innerText || '').includes(label);
  return {path: location.pathname + location.hash.split('?')[0], same, contains};
}"""

# 信用卡網站畫面出來了（上游等的是「未入帳」那個選單）
_IESC_READY = """() => !!document.querySelector('input[placeholder*="未入帳"]') ||
  (document.body && document.body.innerText.includes('未入帳'))"""


# 未入帳消費（照上游 readIescRealtime）：先點「未入帳」選單，再點「即時消費紀錄」
_OPEN_UNPOSTED = """() => {
  const input = document.querySelector('input[placeholder*="未入帳"]');
  if (input) { input.click(); return true; }
  const el = [...document.querySelectorAll('*')]
    .filter(e => /^未入帳/.test((e.textContent || '').trim()) && (e.textContent || '').length < 15)
    .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
  if (el) el.click();
  return !!el;
}"""

_REALTIME_ITEM_VISIBLE = """() => [...document.querySelectorAll('li')].some(e => (e.textContent || '').trim() === '即時消費紀錄')"""

_CLICK_REALTIME_ITEM = """() => {
  const e = [...document.querySelectorAll('li')].find(e => (e.textContent || '').trim() === '即時消費紀錄');
  if (e) e.click();
  return !!e;
}"""


_IESC_FETCH = """async ({path, body}) => {
  const token = sessionStorage.getItem('accessToken');
  if (!token) return {status: 'NO_TOKEN'};
  const res = await fetch('/GW/' + path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token},
    body: JSON.stringify(body),
    credentials: 'include',
  });
  const next = res.headers.get('authorization');
  if (next) sessionStorage.setItem('accessToken', next.replace(/^Bearer\\s+/i, ''));
  let data;
  try { data = await res.json(); } catch (e) { return {status: 'HTTP_' + res.status}; }
  return data;
}"""


class PortalSession:
    """一次登入的瀏覽器。**方法都要透過 WORKER.run 呼叫**（esun.py 負責）。"""

    def __init__(self) -> None:
        self._pw: Any = None
        self._browser: Any = None
        self._context: Any = None
        self.page: Any = None
        self._login_responses: list[dict[str, Any]] = []
        self.logged_in = False

    # ---- 生命週期 ----

    def open(self) -> dict[str, Any]:
        """開登入頁並檢查欄位。不輸入任何東西。回傳給 probe 看的摘要。"""
        if not _PW_OK:
            raise PortalError("NO_PLAYWRIGHT", "需要安裝 playwright 套件")
        exe = edge_path()
        if not exe:
            raise PortalError("NO_EDGE", "找不到 Microsoft Edge")
        try:
            self._pw = sync_playwright().start()
            self._browser = self._pw.chromium.launch(channel="msedge", headless=True)
            self._context = self._browser.new_context(
                viewport={"width": 390, "height": 844},
                is_mobile=True,
                user_agent=USER_AGENT,
                locale="zh-TW",
                timezone_id="Asia/Taipei",
            )
            self.page = self._context.new_page()
            self.page.on("response", self._on_response)
            self.page.goto(PORTAL_URL, wait_until="networkidle", timeout=NAV_TIMEOUT)
            self.page.wait_for_selector(SEL_ID, timeout=NAV_TIMEOUT)
        except PlaywrightTimeout as exc:
            self.close()
            raise PortalError("SITE_CHANGED", "玉山網銀登入頁沒有出現預期的欄位", "開啟登入頁") from exc
        except PlaywrightError as exc:
            self.close()
            raise PortalError("BROWSER", f"無法開啟 Edge：{str(exc)[:120]}", "開啟登入頁") from exc
        final = self.page.url
        missing = [s for s in (SEL_ID, SEL_USER, SEL_PASSWORD, SEL_SUBMIT) if self.page.locator(s).count() == 0]
        info = {
            "finalUrl": final,
            "onPortal": final.startswith(PORTAL_URL),
            "missing": missing,
            "api": self.page.evaluate("typeof window.mibApiService") == "object",
        }
        if not info["onPortal"] or missing:
            self.close()
            raise PortalError("SITE_CHANGED", f"玉山網銀登入頁跟預期不同（缺 {', '.join(missing) or '頁面位置'}）", "開啟登入頁")
        return info

    def close(self) -> None:
        for obj, meth in ((self._context, "close"), (self._browser, "close"), (self._pw, "stop")):
            if obj is not None:
                try:
                    getattr(obj, meth)()
                except Exception:  # noqa: BLE001
                    pass
        self._pw = self._browser = self._context = self.page = None
        self.logged_in = False

    # ---- 登入 ----

    def _on_response(self, response: Any) -> None:
        if LOGIN_ACTION in response.url:
            try:
                data = response.json()
            except Exception:  # noqa: BLE001
                data = {"resultCode": f"HTTP_{response.status}"}
            self._login_responses.append(data if isinstance(data, dict) else {})

    def _await_login_response(self) -> dict[str, Any]:
        """等網銀送出的登入請求回來；表單驗證錯（沒送出請求）就回報那段文字。"""
        waited = 0
        while waited < LOGIN_TIMEOUT:
            if self._login_responses:
                return self._login_responses.pop(0)
            errors = self.page.locator(SEL_FORM_ERROR)
            if errors.count():
                texts = [t.strip() for t in errors.all_inner_texts() if t.strip()]
                if texts:
                    raise LoginRejected("FORM", "；".join(texts), "登入")
            self.page.wait_for_timeout(200)
            waited += 200
        raise PortalError("TIMEOUT", "玉山網銀登入沒有回應", "登入")

    def _visible_message(self) -> str:
        """畫面上的對話框／提示文字（錯誤說明）。只取一小段，身分證字號遮掉。"""
        try:
            text = self.page.evaluate(
                """() => {
                  const pick = [...document.querySelectorAll('[role=dialog], .modal, .dialog, .popup, .alert, .input-error-message')]
                    .filter(e => e.offsetParent !== null).map(e => e.innerText.trim()).filter(Boolean);
                  return pick.join(' ').slice(0, 200);
                }"""
            )
        except Exception:  # noqa: BLE001
            text = ""
        return mask(re.sub(r"\s+", " ", text or "")).strip()

    def _after_login_result(self, data: dict[str, Any]) -> str:
        code = str(data.get("resultCode") or "")
        if code == OK:
            try:
                self.page.get_by_role("button", name="刷卡明細").or_(self.page.get_by_text("刷卡明細", exact=True)).first.wait_for(
                    state="visible", timeout=HOME_TIMEOUT
                )
            except PlaywrightTimeout as exc:
                raise VerificationRequired(
                    "VERIFY", self._visible_message() or "登入後沒有進到網銀首頁（可能要簡訊驗證、變更密碼或確認公告）", "登入"
                ) from exc
            self.logged_in = True
            return "ok"
        if code == DUPLICATE_LOGIN:
            try:
                self.page.get_by_role("button", name="確定登入", exact=True).wait_for(state="visible", timeout=5_000)
            except PlaywrightTimeout as exc:
                raise LoginRejected(code, "玉山回報重複登入，但畫面上沒有「確定登入」", "登入") from exc
            raise ConfirmRequired(code, "玉山偵測到另一處已登入", "登入")
        raise LoginRejected(code or "FAILED", self._visible_message(), "登入")

    def login(self, user_id: str, account: str, password: str) -> str:
        """回 'ok'；重複登入 raise ConfirmRequired（瀏覽器保持開著，等 confirm()）。"""
        page = self.page
        self._login_responses.clear()
        # 逐字輸入（網銀的欄位可能綁了按鍵事件；上游也是逐字）
        page.locator(SEL_ID).press_sequentially(user_id.upper(), delay=20)
        page.locator(SEL_USER).press_sequentially(account, delay=20)
        page.locator(SEL_PASSWORD).press_sequentially(password, delay=20)
        page.locator(SEL_SUBMIT).first.click()
        return self._after_login_result(self._await_login_response())

    def confirm(self) -> str:
        """使用者同意後按「確定登入」。只按一次，結果跟 login 同一套判斷。"""
        self._login_responses.clear()
        button = self.page.get_by_role("button", name="確定登入", exact=True)
        if button.count() == 0:
            raise PortalError("CONFIRM_GONE", "「確定登入」已經不在畫面上，請重新查詢", "登入")
        button.first.click()
        return self._after_login_result(self._await_login_response())

    # ---- 取資料 ----

    def portal(self, path: str, body: dict[str, Any], *, reset: bool = False) -> dict[str, Any]:
        if path not in PORTAL_PATHS:
            raise PortalError("FORBIDDEN_PATH", f"{path} 不在白名單")
        data = self.page.evaluate(_PORTAL_FETCH, {"path": path, "body": body, "reset": reset, "txnTime": _taipei_now()})
        return data if isinstance(data, dict) else {}

    def _portal_ok(self, path: str, body: dict[str, Any], step: str, *, reset: bool = False) -> dict[str, Any]:
        data = self.portal(path, body, reset=reset)
        code = str(data.get("resultCode") or "")
        if code != OK:
            raise PortalError(code or "FAILED", str(data.get("resultMessage") or data.get("message") or ""), step)
        body_out = data.get("resultBody")
        return body_out if isinstance(body_out, dict) else {}

    def deposits(self) -> dict[str, Any]:
        """台幣必須查到；外幣查不到（沒有外幣帳戶時可能這樣）就空著，由上層講。"""
        out: dict[str, Any] = {"tw": [], "fr": [], "frError": None}
        init = "mib-ctw-portal/ctw01/ctw01002/home/init"
        for kind, path, list_key in (
            ("tw", "mib-ctw-portal/ctw01/ctw01002/home/preQueryTWTransactionDetail", "twAccountList"),
            ("fr", "mib-ctw-portal/ctw01/ctw01002/home/preQueryFRTransactionDetail", "frAccountList"),
        ):
            step = "查台幣存款" if kind == "tw" else "查外幣存款"
            try:
                self._portal_ok(init, {}, step, reset=True)
                first = self._portal_ok(path, {"account": None}, step)
            except PortalError as exc:
                if kind == "tw":
                    raise
                out["frError"] = exc.code
                continue
            bodies = [first]
            done = {str(first.get("demandDeptAcc") or "").strip()}
            for row in first.get(list_key) or []:
                acc = str((row or {}).get("accountNo") or "").strip() if isinstance(row, dict) else ""
                if not acc or acc in done:
                    continue
                self._portal_ok(init, {}, step, reset=True)
                bodies.append(self._portal_ok(path, {"account": acc}, step))
                done.add(acc)
            out[kind] = bodies
        return out

    def _find_iesc(self) -> Any:
        for candidate in self._context.pages:
            if candidate.url.startswith(IESC_ORIGIN + "/"):
                return candidate
        return None

    def _open_iesc(self) -> Any:
        """點網銀首頁的「刷卡明細」，找到信用卡網站那個分頁，等它登入完成。

        照上游：在頁面裡點**看得見的**那一顆（手機版常有隱藏的同名按鈕），然後掃所有
        分頁找 iesc —— 它可能開新分頁，也可能在同一個分頁換頁。每一步逾時各自回報，
        失敗時才看得出卡在哪。"""
        page = self.page
        try:
            page.wait_for_function(_VISIBLE_CONTROL, arg="刷卡明細", timeout=IESC_TIMEOUT, polling=250)
        except PlaywrightTimeout as exc:
            raise PortalError("TIMEOUT", "網銀首頁找不到「刷卡明細」" + self._control_hint("刷卡明細"), "開信用卡網站") from exc
        page.evaluate(_CLICK_CONTROL, "刷卡明細")
        deadline = time.monotonic() + IESC_TIMEOUT / 1000
        iesc = None
        while time.monotonic() < deadline:
            iesc = self._find_iesc()
            if iesc is not None:
                break
            page.wait_for_timeout(250)
        if iesc is None:
            raise PortalError("TIMEOUT", "點了「刷卡明細」，信用卡網站沒有打開", "開信用卡網站")
        try:
            iesc.wait_for_function(_IESC_READY, timeout=IESC_TIMEOUT)
        except PlaywrightTimeout as exc:
            raise PortalError("TIMEOUT", "信用卡網站打開了，但一直沒有載入完成", "開信用卡網站") from exc
        try:
            iesc.wait_for_function("() => !!sessionStorage.getItem('accessToken')", timeout=IESC_TIMEOUT)
        except PlaywrightTimeout as exc:
            raise PortalError("TIMEOUT", "信用卡網站沒有完成登入（拿不到存取憑證）", "開信用卡網站") from exc
        return iesc

    def _control_hint(self, label: str) -> str:
        """「找不到某顆按鈕」時附在訊息後面的線索：在哪一頁、同名元素幾個、有沒有對話框擋著。"""
        parts: list[str] = []
        try:
            hint = self.page.evaluate(_CONTROL_HINT, label) or {}
            parts.append(f"頁面 {hint.get('path') or '?'}")
            same = int(hint.get("same") or 0)
            if same:
                parts.append(f"同名元素 {same} 個都看不見")
            elif hint.get("contains"):
                parts.append("頁面上有這幾個字但不是單獨一顆按鈕")
            else:
                parts.append("頁面上沒有這幾個字")
        except Exception:  # noqa: BLE001
            pass
        message = self._visible_message()
        if message:
            parts.append(f"畫面訊息：{message[:80]}")
        return f"（{'；'.join(parts)}）" if parts else ""

    def cards(self) -> dict[str, Any]:
        """信用卡：網銀總覽（盡力而為）＋ 信用卡網站的帳單摘要。"""
        # 總覽是盡力而為，但失敗要留下原因：下期未入帳只有它有（沒有它就只能用明細估計）
        overview, overview_error = self._card_overview()

        iesc = self._open_iesc()

        def gw(path: str, body: dict[str, Any]) -> dict[str, Any]:
            if path not in IESC_PATHS:
                raise PortalError("FORBIDDEN_PATH", f"{path} 不在白名單")
            data = iesc.evaluate(_IESC_FETCH, {"path": path, "body": body})
            data = data if isinstance(data, dict) else {}
            inner = data.get("body") if isinstance(data.get("body"), dict) else {}
            if inner.get("rtnCode") != "S":
                raise PortalError(str(inner.get("rtnCode") or data.get("status") or "FAILED"), str(inner.get("rtnMsg") or ""), "查信用卡帳單")
            return inner

        last = gw("cardBill/getLastBillYearMonth", {"cardType": "C"})
        period = str(last.get("lastBillYearMonth") or "").strip() or None
        bill = gw("creditBill/getSummaryResult", {"billPeriod": period}).get("billInfo") if period else None
        card_nos = [str(c.get("cardNo")) for c in (last.get("cardInfoList") or []) if isinstance(c, dict) and c.get("cardNo")]

        # 刷卡明細：盡力而為。抓不到不影響帳單金額，只在 txErrors 講一句
        tx_errors: list[str] = []
        history: list[dict[str, Any]] | None = []
        try:
            seen: set[int] = set()
            cursor = 1
            while len(history) < HISTORY_MAX_PAGES and cursor not in seen:
                seen.add(cursor)
                body = gw("creditLastYear/getFilterResult", {"cursor": cursor})
                history.append(body)
                nxt = body.get("cursor")
                if not isinstance(nxt, int) or isinstance(nxt, bool) or nxt <= 0 or nxt == cursor:
                    break
                cursor = nxt
        except (PortalError, PlaywrightError) as exc:
            history = None
            tx_errors.append(f"近一年明細（{getattr(exc, 'code', 'BROWSER')}）")
        realtime: dict[str, Any] | None = None
        try:
            realtime = self._read_realtime(iesc)
        except PortalError as exc:
            tx_errors.append(f"未入帳消費（{exc.code}{'：' + exc.detail if exc.detail else ''}）")
        # 「未入帳刷卡明細」：玉山 App 的「下期未入帳」應該就是它（即時消費紀錄是授權，會多算）。
        # 還不知道它打哪支 API：點一次，讀頁面自己送出的回應，只讀不送
        unbilled: dict[str, Any] | None = None
        try:
            unbilled = self._read_menu_list(iesc, "未入帳刷卡明細")
        except PortalError as exc:
            unbilled = {"error": f"{exc.code}{'：' + exc.detail if exc.detail else ''}"}
        if overview is None:
            # 實測：一開始就叫會回 0999。上游是先開了信用卡網站、抓完帳單才叫總覽 ——
            # 開信用卡網站那一步可能才在伺服器端建好卡片相關的狀態。照那個順序再試一次
            overview, overview_error = self._card_overview()
        return {
            "overview": overview,
            "overviewError": overview_error,
            "period": period,
            "bill": bill if isinstance(bill, dict) else None,
            "cardNos": card_nos,
            "history": history,
            "realtime": realtime,
            "txErrors": tx_errors,
            "realtimeMenu": getattr(self, "realtime_menu", None),
            "unbilled": unbilled,
        }

    def _read_menu_list(self, iesc: Any, label: str) -> dict[str, Any]:
        """在信用卡網站點「未入帳」選單裡的 `label`，回傳頁面自己送出的第一個 `/GW/` 回應：
        `{path, body}`。只讀回應，不自己送任何請求。"""
        try:
            if not iesc.evaluate(_OPEN_UNPOSTED):
                raise PortalError("SITE_CHANGED", "找不到「未入帳」選單", label)
            iesc.wait_for_function(
                "(label) => [...document.querySelectorAll('li')].some(e => (e.innerText || '').trim() === label)", arg=label, timeout=IESC_TIMEOUT
            )
            with iesc.expect_response(lambda r: "/GW/" in r.url and "realTime/getDetailResult" not in r.url, timeout=IESC_TIMEOUT) as info:
                iesc.evaluate(
                    "(label) => { const e = [...document.querySelectorAll('li')].find(e => (e.innerText || '').trim() === label); if (e) e.click(); return !!e; }",
                    label,
                )
            response = info.value
            data = response.json()
        except PlaywrightTimeout as exc:
            raise PortalError("TIMEOUT", f"「{label}」沒有回應", label) from exc
        except PlaywrightError as exc:
            raise PortalError("BROWSER", type(exc).__name__, label) from exc
        path = response.url.split("/GW/", 1)[-1].split("?", 1)[0]
        data = data if isinstance(data, dict) else {}
        body = data.get("body") if isinstance(data.get("body"), dict) else {}
        return {"path": path, "body": body}

    def _card_overview(self) -> tuple[dict[str, Any] | None, str | None]:
        try:
            self._portal_ok("mib-ccm-portal/ccmB1/ccmB1001/home/init", {}, "查信用卡", reset=True)
            return self._portal_ok("mib-ccm-portal/ccmB1/ccmB1001/home/getCardOverview", {}, "查信用卡"), None
        except PortalError as exc:
            return None, f"{exc.code}{'：' + exc.detail if exc.detail else ''}"
        except PlaywrightError as exc:
            return None, f"BROWSER：{type(exc).__name__}"

    def _read_realtime(self, iesc: Any) -> dict[str, Any]:
        """未入帳（即時）消費：信用卡網站沒有給這個的直接呼叫法，照上游在畫面上點
        「未入帳」→「即時消費紀錄」，讀頁面自己送出的 `realTime/getDetailResult` 回應。
        只讀回應，不自己送任何請求。"""
        try:
            opened = iesc.evaluate(_OPEN_UNPOSTED)
            if not opened:
                raise PortalError("SITE_CHANGED", "找不到「未入帳」選單", "查未入帳消費")
            iesc.wait_for_function(_REALTIME_ITEM_VISIBLE, timeout=IESC_TIMEOUT)
            # 除錯用：「未入帳」選單有哪些選項（只有選單文字）
            self.realtime_menu = iesc.evaluate(
                "() => [...document.querySelectorAll('li')].map(e => (e.innerText || '').trim()).filter(t => t && t.length <= 16).slice(0, 20)"
            )
            with iesc.expect_response(lambda r: "/GW/realTime/getDetailResult" in r.url, timeout=IESC_TIMEOUT) as info:
                iesc.evaluate(_CLICK_REALTIME_ITEM)
            data = info.value.json()
        except PlaywrightTimeout as exc:
            raise PortalError("TIMEOUT", "即時消費紀錄沒有回應", "查未入帳消費") from exc
        except PlaywrightError as exc:
            raise PortalError("BROWSER", type(exc).__name__, "查未入帳消費") from exc
        data = data if isinstance(data, dict) else {}
        inner = data.get("body") if isinstance(data.get("body"), dict) else {}
        if inner.get("rtnCode") != "S":
            raise PortalError(str(inner.get("rtnCode") or "FAILED"), str(inner.get("rtnMsg") or ""), "查未入帳消費")
        return inner


def probe() -> dict[str, Any]:
    """只開登入頁、檢查欄位，不輸入任何東西。給設定頁的「檢查連線」與登入前的自檢用。"""

    def run() -> dict[str, Any]:
        session = PortalSession()
        try:
            return session.open()
        finally:
            session.close()

    return WORKER.run(run)


def dumps_for_debug(value: Any) -> str:
    """只給測試／除錯看形狀用：值換成型別名，不印任何內容。"""

    def shape(v: Any) -> Any:
        if isinstance(v, dict):
            return {k: shape(x) for k, x in v.items()}
        if isinstance(v, list):
            return [shape(v[0])] if v else []
        return type(v).__name__

    return json.dumps(shape(value), ensure_ascii=False)
