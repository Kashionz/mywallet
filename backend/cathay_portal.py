"""國泰世華網銀（https://www.cathaybk.com.tw/MyBank/）的瀏覽器驅動。本機專用。

移植自 all-set-tw 的國泰連接器（MIT）：用這台電腦的 Edge（`bank_browser`），在網銀頁面上
輸入、按登入，之後在同一個頁面裡讀畫面、打網銀自己的 API。帳密的 RSA 加密由頁面自己的
JS 做，這裡不重做。

流程與跟上游刻意不同的地方：

1. 開登入頁，確認三個欄位（`#CustID`／`#UserIdKeyin`／`#PasswordKeyin`）都在；缺一個就
   `SITE_CHANGED`，**一個字都不輸入**。有「系統公告」視窗就關掉；有「未完成正常的登出程序」
   就按「回登入頁」（那是上一次沒登出的提示，這時還沒送出任何帳密）。
2. 逐字輸入、呼叫頁面的 `NormalDataCheck()`（找不到才點 `.js-login`），等：
   已登入網址／OTP 畫面／錯誤訊息。**登入後又出現「未完成正常的登出程序」不自動重送**
   （上游會重送最多 3 次）—— 回報給使用者，等一下再試。
3. OTP：使用者選 Email 或簡訊 → 按寄送 → 使用者輸入驗證碼 → 送出。
   **信任裝置只在使用者勾了才加**（上游一律自動加入、自動命名）；沒勾而國泰又跳出
   「加入信任裝置」的畫面時，找「略過／下次再說」之類的按鈕，找不到就回報，不替人按確定。
   OTP 成功的判斷跟登入成功用同一個函式（上游 #179：兩處判斷不一致，新版首頁網址被誤判成失敗）。
4. 讀完資料一律登出（`/OnlineBanking/Logout/Index`）再關瀏覽器，下次才不會卡在
   「未完成正常的登出程序」。
5. 只有使用者勾了信任裝置，才記下國泰給的 `CUB.eBank.DeviceId` cookie（`secret_store`），
   下次登入前放回去，跳過 OTP。其他 cookie 一律不留。
"""

from __future__ import annotations

import re
import time
from typing import Any
from urllib.parse import urlsplit

import bank_browser
from bank_browser import PlaywrightError, PlaywrightTimeout, available, edge_path, mask, sync_playwright

# 協定版本：改版（網址、欄位、選擇器變了）就 +1，狀態檔的 broken 會因此解除
# 2：登入頁載入逾時／維護中不再算「改版」，舊版誤判留下的暫停一併解除
# 3：寄驗證碼後改成「任一個輸入欄可見」就算數（Playwright 預設只看第一個符合的元素，
#    國泰的簡訊／Email 兩組輸入欄同在頁面上，排前面的那組是隱藏的 → 一定逾時）
PROTOCOL_REV = 3

ORIGIN = "https://www.cathaybk.com.tw"
LOGIN_URL = ORIGIN + "/MyBank/"
DEPOSIT_URL = ORIGIN + "/OnlineBanking/AcctInq/B0101_DepInq"
CARD_OVERVIEW_URL = ORIGIN + "/OnlineBanking/CQuery/C0101_BillOverview"
CARD_BILL_URL = ORIGIN + "/OnlineBanking/CQuery/C0102_BillInq"
LOGOUT_URL = ORIGIN + "/OnlineBanking/Logout/Index"

SEL_ID = "#CustID"
SEL_USER = "#UserIdKeyin"
SEL_PASSWORD = "#PasswordKeyin"
SEL_SYSTEM_MSG = "#divSystemLoginMsgList.show button.btn-fill"
SEL_OTP = ".js-otp-view, #js-otp-send, #js-otp-email-send"

# 只讀的 API：信用卡帳單列表與各期明細。GetJWT 是拿這兩支要用的權杖
CARD_API = frozenset({"C_BILL_Q_HistoryBillList", "C_BILL_Q_RecentBillDetail"})
# 各期明細最多抓幾期（國泰給 12 期）
BILL_MONTHS = 12

DEVICE_COOKIE = "CUB.eBank.DeviceId"
TRUSTED_DEVICE_NAME = "mywallet 資產配置"

NAV_TIMEOUT = 45_000
# 網銀首頁掛著分析／客服的長連線，networkidle 常常等不到；只當作「多等一下」，等不到不算錯
SETTLE_TIMEOUT = 10_000
STEP_LOGIN_PAGE = "開啟登入頁"
LOGIN_TIMEOUT = 45_000
OTP_TIMEOUT = 45_000


class PortalError(Exception):
    diag: dict[str, Any] | None = None

    """`code`：SITE_CHANGED／TIMEOUT／MAINTENANCE／BROWSER／NO_DEPOSITS／DIRTY_SESSION…

    只有「頁面確實載入了、但長得跟預期不同」才是 SITE_CHANGED；載入逾時、維護公告
    是暫時的，不能讓 connector 因此暫停。"""

    def __init__(self, code: str, detail: str = "", step: str = "", diag: dict[str, Any] | None = None) -> None:
        super().__init__(f"[{code}] {mask(detail)}" if detail else code)
        self.code = code
        self.detail = mask(detail)
        self.step = step
        # 除錯用的頁面形狀（只有標籤、id、class、可見與否、遮過的短字），不含任何輸入值
        self.diag = diag


class LoginRejected(PortalError):
    """國泰拒絕登入（帳密錯、鎖定…）。**不可以自動重送。**"""


class OtpRequired(PortalError):
    """國泰要 Email／簡訊驗證碼。瀏覽器保持開著，等使用者選寄送方式。"""


class OtpInvalid(PortalError):
    """驗證碼錯誤或逾時。瀏覽器還開著，可以再輸入一次。"""


class VerificationRequired(PortalError):
    """驗證後還有這裡做不到的步驟（例如一定要設定信任裝置）。"""


def is_authenticated_url(url: str) -> bool:
    """登入成功的網址。登入與 OTP 都用這一個判斷（上游兩處不一致，造成 #179）。"""
    try:
        path = urlsplit(url).path.rstrip("/").lower()
    except ValueError:
        return False
    return path == "/onlinebanking" or path.startswith("/onlinebanking/") or path == "/mybank/quicklinks/home"


def desktop_user_agent(edge_version: str) -> str:
    """一般桌面版 Edge 的 UA。無頭模式預設的 UA 帶「HeadlessEdg」，網銀可能據此擋掉或走不同的頁面。"""
    version = (edge_version or "").strip() or "140.0.0.0"
    major = version.split(".")[0]
    return (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
        f"Chrome/{major}.0.0.0 Safari/537.36 Edg/{version}"
    )


def normalize_otp(code: str) -> str | None:
    """「ABCD-123456」或「123456」→「123456」；格式不對回 None。"""
    m = re.match(r"^(?:[A-Z]{2,8}-)?(\d{4,8})$", (code or "").strip().upper())
    return m.group(1) if m else None


# 頁面上的判斷（在瀏覽器裡跑）
_LOGIN_STATE = """() => {
  const path = location.pathname.replace(/\\/+$/, '').toLowerCase();
  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, '');
  if (path === '/onlinebanking' || path.startsWith('/onlinebanking/') || path === '/mybank/quicklinks/home') return 'ok';
  if (document.querySelector('.js-otp-view, #js-otp-send, #js-otp-email-send') || (text.includes('Email驗證') && text.includes('簡訊驗證'))) return 'otp';
  if (text.includes('未完成正常的登出程序')) return 'dirty';
  const vis = e => { if (!e) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
  // 「登入安全再升級：請啟用登入兩步驟驗證」—— 只有「立即啟用」一顆鈕，是改帳戶的安全設定，不替人按
  if (vis(document.getElementById('Open_Device_Verify'))) return 'upgrade';
  // 國泰把登入錯誤畫成一整頁「結果頁」（例：您尚未申請網路銀行），不是對話框
  if ([...document.querySelectorAll('.result-page-title')].some(vis)) return 'result';
  if (/登入失敗|密碼錯誤|代號錯誤|身分證.{0,6}錯誤|已被鎖定|暫停使用|錯誤次數/.test(text)) return 'rejected';
  return '';
}"""

_VISIBLE_MESSAGE = """() => {
  const title = [...document.querySelectorAll('.result-page-title')].find(e => e.getBoundingClientRect().height > 0);
  if (title) {
    const next = title.parentElement ? [...title.parentElement.querySelectorAll('p')].map(p => p.innerText.trim()).filter(Boolean)[0] : '';
    return (title.innerText.trim() + (next ? '：' + next : '')).replace(/\\s+/g, ' ').slice(0, 160);
  }
  const sel = '.alert, .modal.show, [role="alert"], [role="dialog"], .error, .error-msg, .validation-summary-errors, .field-validation-error';
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const found = [...document.querySelectorAll(sel)].filter(vis).map(e => e.innerText.trim()).filter(Boolean);
  return (found[0] || '').replace(/\\s+/g, ' ').slice(0, 160);
}"""

# 登入逾時時的現場（照上游 logCathayLoginTimeout）：不含任何輸入值，只有「有沒有」
_LOGIN_DIAG = """() => {
  const v = s => (document.querySelector(s) || {}).value || '';
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const texts = sel => [...document.querySelectorAll(sel)].filter(vis).map(e => (e.innerText || '').trim()).filter(Boolean);
  return {
    path: location.pathname,
    title: document.title,
    fieldsCleared: !v('#CustID') && !v('#UserIdKeyin') && !v('#PasswordKeyin'),
    encryptedReady: !!v('#UserId') && !!v('#Password'),
    submitting: window.blnSubmit === true,
    validation: texts('.error-msg, .field-validation-error, .invalid-feedback, .text-danger').slice(0, 3),
    dialogs: texts('[role="dialog"], .modal.show, .alert').map(t => t.replace(/\\s+/g, ' ').slice(0, 80)).slice(0, 2),
    headings: texts('h1, h2, h3, .title').map(t => t.slice(0, 40)).slice(0, 3),
  };
}"""

_SUBMIT_LOGIN = """() => {
  if (typeof window.NormalDataCheck === 'function') { window.NormalDataCheck(); return 'handler'; }
  const b = document.querySelector('.js-login');
  if (b) { b.click(); return 'button'; }
  return '';
}"""

# 登入頁等不到欄位時，判斷是不是維護／忙碌公告（暫時的），而不是改版
_PAGE_NOTICE = """() => {
  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, '');
  if (/系統維護|維護時間|暫停服務|暫停使用網路銀行|系統忙碌|請稍後再試|服務暫停/.test(text)) return 'maintenance';
  return text.length < 40 ? 'blank' : '';
}"""

_DISMISS_DIRTY = """() => {
  const b = [...document.querySelectorAll('a, button')].find(e => (e.textContent || '').includes('回登入頁'));
  if (b) b.click();
  return !!b;
}"""

_OTP_OPEN_CHANNEL = """(channel) => {
  const sel = channel === 'email' ? '#js-otp-email-send' : '#js-otp-send';
  const target = document.querySelector(sel);
  if (target) { const r = target.getBoundingClientRect(); if (r.width > 0 && r.height > 0) return true; }
  const want = channel === 'email' ? /Email|電子信箱/i : /簡訊|手機/;
  const toggles = [...document.querySelectorAll('.js-otp-change-view')];
  const t = toggles.find(e => want.test(e.innerText)) || toggles[0];
  if (t) t.click();
  return !!t;
}"""

# 寄驗證碼後：符合的元素裡**任一個**可見就算數（`wait_for_selector` 只看第一個）
_ANY_VISIBLE = """(sel) => [...document.querySelectorAll(sel)].some(e => {
  const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
  return !e.hidden && r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && !e.disabled && !e.readOnly;
})"""

# 驗證碼頁的形狀（壞掉時記下來好修）：沒有任何輸入值；字裡的數字與 Email 都遮掉
_OTP_DIAG = """() => {
  const hide = t => (t || '').replace(/[\\w.+-]+@[\\w.-]+/g, 'x@x').replace(/\\d/g, '9').replace(/\\s+/g, ' ').trim().slice(0, 40);
  const vis = e => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return !e.hidden && r.width > 0 && r.height > 0 && st.visibility !== 'hidden'; };
  const brief = e => ({tag: e.tagName.toLowerCase(), id: e.id || undefined, cls: (e.className && e.className.baseVal === undefined ? String(e.className) : '').slice(0, 60) || undefined,
    type: e.getAttribute('type') || undefined, name: e.getAttribute('name') || undefined, inputmode: e.getAttribute('inputmode') || undefined,
    maxlength: e.getAttribute('maxlength') || undefined, placeholder: hide(e.getAttribute('placeholder')) || undefined, vis: vis(e),
    readonly: e.readOnly || undefined, disabled: e.disabled || undefined,
    text: e.tagName === 'INPUT' ? undefined : hide(e.innerText || e.getAttribute('value'))});
  const otp = [...document.querySelectorAll('[id*="otp" i], [class*="otp" i]')].slice(0, 25).map(brief);
  const inputs = [...document.querySelectorAll('input:not([type="hidden"])')].slice(0, 20).map(brief);
  const buttons = [...document.querySelectorAll('button, a.btn, input[type="button"], input[type="submit"], [role="button"]')].filter(vis).slice(0, 20).map(brief);
  return {path: location.pathname, otp, inputs, buttons};
}"""

# 驗證碼的「前四碼英文」：國泰只顯示在網銀畫面上（給你核對信裡那組是不是同一封），
# 背景瀏覽器的畫面使用者看不到，所以讀出來交給 UI 顯示。依序找：「前置碼／前四碼：ABCD」
# 這種標籤、輸入欄旁邊只有 4 個大寫英文的元素、輸入欄附近的「ABCD -」。找不到回 null。
_OTP_PREFIX = """({inputSel, channel}) => {
  const vis = e => { if (!e || e.hidden) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const skip = /^(CUBE|OTP|SMS|EMAIL|VISA|JCB|ATM|APP)$/;
  const ok = t => t && !skip.test(t) ? t : null;
  const body = (document.body ? document.body.innerText : '');
  const labelled = /前[置四]碼\\s*[:：]?\\s*([A-Z]{4})(?![A-Z])/.exec(body);
  if (labelled && ok(labelled[1])) return labelled[1];
  const send = document.querySelector(channel === 'sms' ? '#js-otp-send' : '#js-otp-email-send');
  const inputs = [...document.querySelectorAll(inputSel)].filter(i => vis(i) && !i.readOnly && !i.disabled);
  let input = null;
  for (let el = send && send.parentElement, n = 0; el && !input && n < 8; el = el.parentElement, n++) input = inputs.find(x => el.contains(x)) || null;
  input = input || inputs[0] || null;
  for (let el = input && input.parentElement, n = 0; el && n < 4; el = el.parentElement, n++) {
    const exact = [...el.querySelectorAll('*')].find(e => vis(e) && e.children.length === 0 && /^[A-Z]{4}$/.test((e.innerText || '').trim()) && ok((e.innerText || '').trim()));
    if (exact) return exact.innerText.trim();
    const dash = /(?:^|[^A-Z])([A-Z]{4})\\s*[-–－]/.exec(el.innerText || '');
    if (dash && ok(dash[1])) return dash[1];
  }
  return null;
}"""

_OTP_INPUT_SEL = (
    '.js-otp-view input:not([type="hidden"]), .login-otp input:not([type="hidden"]), '
    'input[autocomplete="one-time-code"], input[inputmode="numeric"], input[name*="otp" i], '
    'input[id*="otp" i], input[placeholder*="後6位數字"]'
)

# 標出 OTP 輸入欄、送出鈕；照使用者的選擇設定「加入信任裝置」勾選框（有的話）
# 標出 OTP 輸入欄、送出鈕；照使用者的選擇設定「加入信任裝置」勾選框（有的話）。
# 簡訊與 Email 兩組欄位同在頁面上：只挑「真的看得到、可以輸入」的（另一組常是
# visibility:hidden 或唯讀，Playwright 填不進去會等到逾時），先在剛按下的寄送鈕附近找。
# 送出鈕從輸入欄往外找，排除「寄送／重新寄送」那顆（它的字也有「驗證碼」）。
_OTP_MARK = """({trust, inputSel, channel}) => {
  const vis = e => {
    if (!e || e.hidden) return false;
    const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    if (typeof e.checkVisibility === 'function' && !e.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false;
    const st = getComputedStyle(e);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const editable = i => !i.disabled && !i.readOnly && i.getAttribute('aria-disabled') !== 'true';
  const usable = i => vis(i) && editable(i);
  const score = i => (/後\\s*6\\s*位數字/.test(i.placeholder || '') ? 2 : 0) + (i.maxLength >= 4 && i.maxLength <= 8 ? 1 : 0);
  const best = list => list.filter(usable).sort((a, b) => score(b) - score(a))[0] || null;
  const all = [...document.querySelectorAll(inputSel)];
  document.querySelectorAll('[data-mw-otp], [data-mw-otp-submit]').forEach(e => { delete e.dataset.mwOtp; delete e.dataset.mwOtpSubmit; });
  const send = document.querySelector(channel === 'sms' ? '#js-otp-send' : '#js-otp-email-send');
  let input = null;
  for (let el = send && send.parentElement, n = 0; el && !input && n < 8; el = el.parentElement, n++) input = best(all.filter(x => el.contains(x)));
  input = input || best(all);
  if (input) input.dataset.mwOtp = '1';
  const label = c => ((c.textContent || '') + ' ' + (c.getAttribute('value') || '')).replace(/\\s+/g, '');
  const isSubmit = c => vis(c) && !c.disabled && !/^js-otp(-email)?-send$/.test(c.id || '')
    && !/寄送|發送|重新|重寄|取得|再次|秒/.test(label(c)) && /驗證|確認|確定|送出|登入|下一步/.test(label(c));
  const controls = root => [...root.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"], a.btn')];
  let submit = null;
  for (let el = input && input.parentElement, n = 0; el && !submit && n < 10; el = el.parentElement, n++) submit = controls(el).find(isSubmit) || null;
  submit = submit || controls(document).find(isSubmit) || null;
  if (submit) submit.dataset.mwOtpSubmit = '1';
  const box = [...document.querySelectorAll('input[type="checkbox"]')].find(c => {
    const lab = c.id ? (document.querySelector('label[for="' + CSS.escape(c.id) + '"]') || {}).innerText : '';
    const ctx = (lab || '') + ' ' + ((c.parentElement && c.parentElement.innerText) || '');
    return /加入.*信任|信任.*裝置|常用.*裝置|記住.*裝置/.test(ctx) && !/不要|取消|移除/.test(ctx);
  });
  if (box && box.checked !== trust) box.click();
  return {input: !!input, submit: !!submit, trustBox: !!box, candidates: all.length, usable: all.filter(usable).length};
}"""

_OTP_RESULT = """() => {
  const path = location.pathname.replace(/\\/+$/, '').toLowerCase();
  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, '');
  const stillInput = !!document.querySelector('[data-mw-otp="1"]');
  if ((path === '/onlinebanking' || path.startsWith('/onlinebanking/') || path === '/mybank/quicklinks/home') && !stillInput) return 'ok';
  if (/登入安全再升級|立即啟用|信任裝置|設定裝置名稱|確定加入|啟用成功/.test(text)) return 'trust';
  if (/驗證碼.{0,8}(錯誤|失敗|逾時|過期)/.test(text)) return 'invalid';
  return '';
}"""

# 信任裝置畫面：標出「下一步／名稱欄／確定」或「略過」
_TRUST_MARK = """({want}) => {
  const vis = e => { const r = e.getBoundingClientRect(); return !e.hidden && r.width > 0 && r.height > 0; };
  const ctxRe = /登入安全再升級|立即啟用|信任裝置|設定裝置名稱|裝置名稱|裝置暱稱|確定加入/;
  const dialog = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal.show')]
    .find(d => vis(d) && ctxRe.test((d.innerText || '').replace(/\\s+/g, '')));
  const root = dialog || (ctxRe.test((document.body.innerText || '').replace(/\\s+/g, '')) ? document.body : null);
  if (!root) return {present: false};
  const text = e => ((e.textContent || '') + ' ' + (e.getAttribute('value') || '')).replace(/\\s+/g, '');
  const controls = [...root.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"]')].filter(vis);
  const mark = (el, name) => { if (el) el.dataset[name] = '1'; return !!el; };
  if (!want) {
    return {present: true, skip: mark(controls.find(c => /略過|跳過|稍後|下次|暫不|以後再說|不加入|取消/.test(text(c))), 'mwTrustSkip')};
  }
  const next = mark(controls.find(c => /立即啟用|啟用信任裝置|加入信任裝置|設定信任裝置/.test(text(c))), 'mwTrustNext');
  const name = [...root.querySelectorAll('input:not([type="hidden"]):not([type="password"])')].find(i => {
    const lab = i.id ? (document.querySelector('label[for="' + CSS.escape(i.id) + '"]') || {}).innerText : '';
    return vis(i) && /裝置名稱|裝置暱稱|方便記憶的裝置名稱/.test([i.name, i.placeholder, i.getAttribute('aria-label'), lab, i.parentElement && i.parentElement.innerText].filter(Boolean).join(' '));
  });
  mark(name, 'mwTrustName');
  const confirm = mark(controls.find(c => /確定加入|確認加入|完成設定|^確定$|^確認$|^完成$/.test(text(c))), 'mwTrustConfirm');
  return {present: true, next, name: !!name, confirm};
}"""

_DEPOSIT_ROWS = """() => {
  const out = [];
  for (const btn of document.querySelectorAll('button')) {
    const acct = (btn.textContent || '').trim();
    if (!/^\\d{10,}$/.test(acct)) continue;
    let el = btn;
    for (let i = 0; i < 10 && el; i++) {
      el = el.parentElement;
      if (!el) break;
      const row = (el.innerText || '').trim();
      if (row.includes('$') && row.length < 200) {
        out.push({acctNo: acct, typeName: (row.split(acct)[0] || '').trim(), amounts: row.match(/\\$\\s*[\\d,]+(?:\\.\\d+)?/g) || []});
        break;
      }
    }
  }
  return out;
}"""

_CARD_API = """async ({months, paths}) => {
  const post = (url, body, headers) => fetch(url, {method: 'POST', credentials: 'include',
      headers: Object.assign({'Content-Type': 'application/json'}, headers || {}), body: body === undefined ? undefined : JSON.stringify(body)})
    .then(r => r.json().catch(() => ({status: 'HTTP_' + r.status}))).catch(() => null);
  const jwtRes = await post('/MyBank/Customized/GetJWT');
  const d = (jwtRes && jwtRes.Data) || {};
  if (!d.JwtToken) return {error: 'NO_JWT'};
  const auth = {Authorization: 'Bearer ' + d.JwtToken};
  const p = n => String(n).padStart(2, '0');
  const now = new Date();
  const seq = () => `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}${crypto.randomUUID()}`;
  const api = (name, extra) => paths.includes(name)
    ? post('/OnlineBankingApi/ClientCard/Api/ClientCard/' + name, {functionSeqNo: seq(), content: Object.assign({customerId: d.CustomerId}, extra || {})}, auth)
    : Promise.resolve(null);
  const hist = await api('C_BILL_Q_HistoryBillList');
  if (!hist || !hist.content || !Array.isArray(hist.content.historyBillInfoList)) return {error: 'NO_BILLS'};
  const bills = hist.content.historyBillInfoList.slice(0, months);
  const details = [];
  let detailErrors = 0;
  for (const b of bills) {
    const r = await api('C_BILL_Q_RecentBillDetail', {billDate: b.billDate});
    if (!r || !r.content) { detailErrors++; continue; }
    details.push({billDate: b.billDate, sections: r.content.twdBillDetailInfo || []});
  }
  return {bills, details, detailErrors};
}"""


class PortalSession:
    """一次登入的瀏覽器。**方法都要透過 bank_browser.WORKER 呼叫**（cathay.py 負責）。"""

    def __init__(self) -> None:
        self._pw: Any = None
        self._browser: Any = None
        self._context: Any = None
        self.page: Any = None
        self.logged_in = False
        # 上一次按的是哪個寄送鈕：送出驗證碼時在它附近找輸入欄
        self.otp_channel: str | None = None
        # 國泰畫面上這組驗證碼的前四碼英文（讀不到是 None）
        self.otp_prefix: str | None = None

    # ---- 生命週期 ----

    def open(self, device_cookie: dict[str, Any] | None = None) -> dict[str, Any]:
        """開登入頁並檢查欄位。不輸入任何東西。`device_cookie` 是上次加入信任裝置時記下的。"""
        if not available():
            raise PortalError("NO_PLAYWRIGHT", "需要安裝 playwright 套件")
        if not edge_path():
            raise PortalError("NO_EDGE", "找不到 Microsoft Edge")
        try:
            self._pw = sync_playwright().start()
            self._browser = self._pw.chromium.launch(channel="msedge", headless=True)
            self._context = self._browser.new_context(
                viewport={"width": 1280, "height": 800},
                locale="zh-TW",
                timezone_id="Asia/Taipei",
                user_agent=desktop_user_agent(self._browser.version),
            )
            if device_cookie and device_cookie.get("value"):
                cookie = {
                    "name": DEVICE_COOKIE,
                    "value": str(device_cookie["value"]),
                    "domain": str(device_cookie.get("domain") or ".cathaybk.com.tw"),
                    "path": str(device_cookie.get("path") or "/"),
                    "secure": True,
                    "httpOnly": bool(device_cookie.get("httpOnly", True)),
                }
                if isinstance(device_cookie.get("expires"), (int, float)) and device_cookie["expires"] > 0:
                    cookie["expires"] = float(device_cookie["expires"])
                self._context.add_cookies([cookie])
            self.page = self._context.new_page()
            self.page.goto(LOGIN_URL, wait_until="domcontentloaded", timeout=NAV_TIMEOUT)
        except PlaywrightTimeout as exc:
            self.close()
            raise PortalError("TIMEOUT", "國泰網銀登入頁載入逾時，請稍後再試", STEP_LOGIN_PAGE) from exc
        except PlaywrightError as exc:
            self.close()
            raise PortalError("BROWSER", f"無法開啟 Edge：{str(exc)[:120]}", STEP_LOGIN_PAGE) from exc
        try:
            try:
                self.page.wait_for_load_state("networkidle", timeout=SETTLE_TIMEOUT)
            except PlaywrightTimeout:
                pass
            self._dismiss_notices()
            self.page.wait_for_selector(SEL_ID, timeout=NAV_TIMEOUT)
        except PlaywrightTimeout as exc:
            notice = self._page_notice()
            self.close()
            if notice == "maintenance":
                raise PortalError("MAINTENANCE", "國泰網銀目前在維護或忙碌中，請稍後再試", STEP_LOGIN_PAGE) from exc
            if notice == "blank":
                raise PortalError("TIMEOUT", "國泰網銀登入頁沒有載入完成，請稍後再試", STEP_LOGIN_PAGE) from exc
            raise PortalError("SITE_CHANGED", "國泰網銀登入頁沒有出現預期的欄位", STEP_LOGIN_PAGE) from exc
        except PlaywrightError as exc:
            self.close()
            raise PortalError("BROWSER", f"Edge 在國泰登入頁出錯：{str(exc)[:120]}", STEP_LOGIN_PAGE) from exc
        missing = [s for s in (SEL_ID, SEL_USER, SEL_PASSWORD) if self.page.locator(s).count() == 0]
        handler = self.page.evaluate("typeof window.NormalDataCheck === 'function' || !!document.querySelector('.js-login')")
        if missing or not handler:
            self.close()
            raise PortalError("SITE_CHANGED", f"國泰網銀登入頁跟預期不同（缺 {', '.join(missing) or '登入鈕'}）", STEP_LOGIN_PAGE)
        return {"finalUrl": self.page.url, "missing": missing}

    def _page_notice(self) -> str:
        try:
            return str(self.page.evaluate(_PAGE_NOTICE) or "")
        except Exception:  # noqa: BLE001
            return ""

    def _dismiss_notices(self) -> None:
        """登入前的公告視窗、上一次沒登出的提示。這時還沒輸入任何東西，按掉無妨。"""
        page = self.page
        if page.evaluate("() => (document.body.innerText || '').includes('未完成正常的登出程序')"):
            page.evaluate(_DISMISS_DIRTY)
            page.wait_for_selector(SEL_ID, timeout=15_000)
        btn = page.locator(SEL_SYSTEM_MSG)
        if btn.count():
            try:
                btn.first.click(timeout=5_000)
                page.wait_for_selector("#divSystemLoginMsgList.show", state="hidden", timeout=5_000)
            except PlaywrightTimeout:
                pass

    def close(self) -> None:
        for obj, meth in ((self._context, "close"), (self._browser, "close"), (self._pw, "stop")):
            if obj is not None:
                try:
                    getattr(obj, meth)()
                except Exception:  # noqa: BLE001
                    pass
        self._pw = self._browser = self._context = self.page = None
        self.logged_in = False

    def logout(self) -> None:
        """讀完資料登出，下次才不會卡在「未完成正常的登出程序」。失敗不影響結果。"""
        if self.page is None or not self.logged_in:
            return
        try:
            self.page.goto(LOGOUT_URL, wait_until="domcontentloaded", timeout=30_000)
        except Exception:  # noqa: BLE001
            pass
        self.logged_in = False

    def _visible_message(self) -> str:
        try:
            return mask(str(self.page.evaluate(_VISIBLE_MESSAGE) or ""))
        except Exception:  # noqa: BLE001
            return ""

    # ---- 登入 ----

    def login(self, user_id: str, account: str, password: str) -> str:
        """回 'ok'；要 OTP 丟 OtpRequired；被拒丟 LoginRejected（不重送）。"""
        page = self.page
        self._dismiss_notices()
        for sel, value in ((SEL_ID, user_id.upper()), (SEL_USER, account), (SEL_PASSWORD, password)):
            page.fill(sel, "")
            page.locator(sel).press_sequentially(value, delay=25)
        if not page.evaluate(_SUBMIT_LOGIN):
            raise PortalError("SITE_CHANGED", "找不到登入按鈕", "登入")
        deadline = time.monotonic() + LOGIN_TIMEOUT / 1000
        state = ""
        while time.monotonic() < deadline:
            try:
                state = page.evaluate(_LOGIN_STATE)
            except PlaywrightError:
                state = ""  # 換頁中
            if state:
                break
            page.wait_for_timeout(300)
        if state == "ok":
            self.logged_in = True
            return "ok"
        if state == "otp":
            raise OtpRequired("OTP", "國泰要求 Email 或簡訊驗證碼", "登入")
        if state == "dirty":
            raise LoginRejected(
                "DIRTY_SESSION", "國泰說上一次登入沒有正常登出，請等幾分鐘再試（不會自動重送）", "登入"
            )
        if state in ("rejected", "result"):
            raise LoginRejected("REJECTED", self._visible_message() or "國泰拒絕登入", "登入")
        if state == "upgrade":
            raise VerificationRequired(
                "TWO_STEP",
                "國泰要求先啟用「登入兩步驟驗證」（畫面上只有「立即啟用」，那是改你帳戶的安全設定，程式不會替你按）。"
                "請先用國泰官方網銀或 CUBE App 登入一次完成設定，再回來查詢；之後新電腦登入會改用簡訊或 Email 驗證碼",
                "登入",
            )
        message = self._visible_message()
        if message:
            raise LoginRejected("REJECTED", message, "登入")
        raise PortalError("TIMEOUT", f"送出登入後國泰網銀沒有回應（{self.login_diagnostics()}）", "登入")

    def login_diagnostics(self) -> str:
        """逾時的現場，一行字。只有網址路徑、布林值與畫面上的提示文字；身分證字號遮掉。"""
        try:
            d = self.page.evaluate(_LOGIN_DIAG) or {}
        except Exception as exc:  # noqa: BLE001
            return f"讀不到頁面：{type(exc).__name__}"
        parts = [
            f"停在 {d.get('path') or '?'}",
            "欄位已清空" if d.get("fieldsCleared") else "欄位還有值",
            "已加密" if d.get("encryptedReady") else "未加密",
        ]
        if d.get("submitting"):
            parts.append("送出中")
        for key, label in (("validation", "提示"), ("dialogs", "對話框"), ("headings", "標題")):
            if d.get(key):
                parts.append(f"{label}：{' / '.join(d[key])}")
        if d.get("title"):
            parts.append(f"頁名：{d['title'][:40]}")
        return mask("；".join(parts))

    # ---- OTP ----

    def otp_diag(self) -> dict[str, Any] | None:
        try:
            return dict(self.page.evaluate(_OTP_DIAG) or {})
        except Exception:  # noqa: BLE001
            return None

    def send_otp(self, channel: str) -> dict[str, Any]:
        """按「寄到 Email／簡訊」。回 `{inputSeen}`：寄出後有沒有看到輸入欄。

        按下去之後就不再報錯：驗證碼多半已經寄出，關掉瀏覽器只會讓那封信作廢。
        沒看到輸入欄時照樣等使用者輸入，送出時再找一次（`submit_otp`）。
        """
        if channel not in ("email", "sms"):
            raise PortalError("BAD_CHANNEL", "驗證碼只能寄 Email 或簡訊")
        page = self.page
        sel = "#js-otp-email-send" if channel == "email" else "#js-otp-send"
        label = "Email" if channel == "email" else "手機簡訊"
        self.otp_channel = channel
        try:
            page.evaluate(_OTP_OPEN_CHANNEL, channel)
            page.wait_for_selector(sel, state="visible", timeout=15_000)
        except PlaywrightTimeout as exc:
            raise PortalError("SITE_CHANGED", f"找不到「寄到{label}」的按鈕", "寄驗證碼", self.otp_diag()) from exc
        page.click(sel)
        self.otp_prefix = None
        try:
            page.wait_for_function(_ANY_VISIBLE, arg=_OTP_INPUT_SEL, timeout=15_000)
            seen, diag = True, None
        except PlaywrightTimeout:
            # 上游（Puppeteer）只要求輸入欄存在；存在就當作看到了
            seen = page.locator(_OTP_INPUT_SEL).count() > 0
            diag = None if seen else self.otp_diag()
        self.otp_prefix = self.read_otp_prefix(channel)
        return {"inputSeen": seen, "diag": diag, "prefix": self.otp_prefix}

    def read_otp_prefix(self, channel: str) -> str | None:
        try:
            value = self.page.evaluate(_OTP_PREFIX, {"inputSel": _OTP_INPUT_SEL, "channel": channel})
        except Exception:  # noqa: BLE001
            return None
        return value if isinstance(value, str) and re.fullmatch(r"[A-Z]{4}", value) else None

    def submit_otp(self, code: str, trust: bool) -> dict[str, Any]:
        """送出驗證碼。`trust`：使用者有沒有勾「加入信任裝置」。回 `{deviceCookie}`（有加入才有）。"""
        otp = normalize_otp(code)
        if otp is None:
            raise OtpInvalid("FORMAT", "請輸入驗證碼的 4 到 8 位數字（英文前綴可以省略）", "驗證碼")
        page = self.page
        marks = page.evaluate(_OTP_MARK, {"trust": trust, "inputSel": _OTP_INPUT_SEL, "channel": self.otp_channel or "email"})
        if not marks.get("input") or not marks.get("submit"):
            missing = "可以輸入的驗證碼欄位" if not marks.get("input") else "確定鈕"
            raise PortalError("SITE_CHANGED", f"驗證碼頁找不到{missing}", "驗證碼", self.otp_diag())
        box = page.locator('[data-mw-otp="1"]')
        try:
            box.fill("", timeout=5_000)
            box.press_sequentially(otp, delay=40, timeout=10_000)
            page.click('[data-mw-otp-submit="1"]', timeout=5_000)
        except PlaywrightError as exc:
            raise PortalError("SITE_CHANGED", "驗證碼頁的欄位沒辦法輸入或按下", "驗證碼", self.otp_diag()) from exc
        deadline = time.monotonic() + OTP_TIMEOUT / 1000
        result = ""
        while time.monotonic() < deadline:
            try:
                result = page.evaluate(_OTP_RESULT)
            except PlaywrightError:
                result = ""
            if result:
                break
            page.wait_for_timeout(300)
        if result == "invalid":
            raise OtpInvalid("INVALID", self._visible_message() or "驗證碼錯誤或已逾時", "驗證碼")
        if result == "trust":
            self._handle_trust(trust)
        elif result != "ok":
            raise PortalError("TIMEOUT", "送出驗證碼後國泰網銀沒有回應", "驗證碼")
        if not is_authenticated_url(page.url):
            try:
                page.wait_for_url(lambda u: is_authenticated_url(u), timeout=15_000)
            except PlaywrightTimeout as exc:
                raise VerificationRequired("AFTER_OTP", "驗證碼通過了，但沒有進到網銀首頁", "驗證碼") from exc
        self.logged_in = True
        return {"deviceCookie": self.device_cookie() if trust else None}

    def _handle_trust(self, want: bool) -> None:
        page = self.page
        step = page.evaluate(_TRUST_MARK, {"want": want})
        if not step.get("present"):
            return
        if not want:
            if not step.get("skip"):
                raise VerificationRequired(
                    "TRUST_REQUIRED", "國泰要求把這台電腦加入信任裝置；要繼續的話請勾「加入信任裝置」再查一次", "信任裝置"
                )
            page.click('[data-mw-trust-skip="1"]')
            return
        if step.get("next") and not step.get("name"):
            page.click('[data-mw-trust-next="1"]')
            page.wait_for_timeout(1_000)
            step = page.evaluate(_TRUST_MARK, {"want": True})
        if step.get("name") and step.get("confirm"):
            page.fill('[data-mw-trust-name="1"]', "")
            page.locator('[data-mw-trust-name="1"]').press_sequentially(TRUSTED_DEVICE_NAME, delay=25)
            page.click('[data-mw-trust-confirm="1"]')
        elif step.get("confirm"):
            page.click('[data-mw-trust-confirm="1"]')
        else:
            raise VerificationRequired("TRUST_CHANGED", "國泰的信任裝置畫面跟預期不同，請改用官方 App 設定", "信任裝置")
        try:
            page.wait_for_function(
                f"() => document.cookie.includes('{DEVICE_COOKIE}=') || /啟用成功|已加入信任裝置/.test(document.body.innerText.replace(/\\s+/g, ''))",
                timeout=15_000,
            )
        except PlaywrightTimeout:
            pass  # cookie 可能是 HttpOnly，document.cookie 看不到；下面用 context 的 cookie 判斷

    def device_cookie(self) -> dict[str, Any] | None:
        for c in self._context.cookies(ORIGIN):
            domain = str(c.get("domain") or "").lstrip(".").lower()
            if c.get("name") == DEVICE_COOKIE and (domain == "cathaybk.com.tw" or domain.endswith(".cathaybk.com.tw")):
                return {k: c.get(k) for k in ("value", "domain", "path", "expires", "httpOnly")}
        return None

    # ---- 資料 ----

    def _goto(self, url: str, step: str) -> None:
        try:
            self.page.goto(url, wait_until="networkidle", timeout=NAV_TIMEOUT)
        except PlaywrightTimeout as exc:
            raise PortalError("TIMEOUT", "國泰網銀頁面沒有載入完成", step) from exc
        if "/logout" in self.page.url.lower() or not is_authenticated_url(self.page.url):
            raise PortalError("LOGGED_OUT", "國泰網銀把這次登入登出了", step)

    def deposits(self) -> list[dict[str, Any]]:
        """臺幣存款總覽的每一列：`{acctNo, typeName, amounts}`。一個帳號都沒有就報錯。"""
        self._goto(DEPOSIT_URL, "查存款")
        try:
            self.page.wait_for_function(
                "() => [...document.querySelectorAll('button')].some(b => /^\\d{10,}$/.test((b.textContent || '').trim()))",
                timeout=15_000,
            )
        except PlaywrightTimeout as exc:
            raise PortalError("NO_DEPOSITS", "存款總覽頁找不到任何帳號", "查存款") from exc
        rows = self.page.evaluate(_DEPOSIT_ROWS)
        if not rows:
            raise PortalError("NO_DEPOSITS", "存款總覽頁找不到任何帳號", "查存款")
        return list(rows)

    def cards(self) -> dict[str, Any]:
        """信用卡：總覽頁文字 ＋ 帳單 API。沒有卡時 `overviewText` 裡沒有「卡片末四碼」。"""
        self._goto(CARD_OVERVIEW_URL, "查信用卡")
        try:
            self.page.wait_for_function(
                "() => /卡片末四碼|無需繳費|繳款截止日|查無|沒有信用卡/.test(document.body.innerText)", timeout=15_000
            )
        except PlaywrightTimeout:
            pass  # 沒卡的人可能什麼都沒有；交給解析層判斷
        text = str(self.page.evaluate("() => document.body.innerText") or "")
        if "卡片末四碼" not in text:
            return {"overviewText": text, "bills": None, "details": None, "detailErrors": 0}
        self._goto(CARD_BILL_URL, "查信用卡帳單")
        res = self.page.evaluate(_CARD_API, {"months": BILL_MONTHS, "paths": sorted(CARD_API)})
        res = res if isinstance(res, dict) else {}
        if res.get("error"):
            raise PortalError(str(res["error"]), "國泰的信用卡帳單 API 沒有回應資料", "查信用卡帳單")
        return {
            "overviewText": text,
            "bills": res.get("bills") or [],
            "details": res.get("details") or [],
            "detailErrors": int(res.get("detailErrors") or 0),
        }


def probe() -> dict[str, Any]:
    """只開登入頁、檢查欄位，不輸入任何東西。"""

    def run() -> dict[str, Any]:
        session = PortalSession()
        try:
            return session.open()
        finally:
            session.close()

    return bank_browser.WORKER.run(run, 120, lambda: PortalError("TIMEOUT", "國泰網銀沒有回應"))
