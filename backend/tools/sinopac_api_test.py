"""永豐 Shioaji API 測試腳本（模擬模式）。

用途：完成永豐要求的「API 測試報告」，通過後帳號的 signed 會變 True，
帳務類 API（庫存、餘額、損益）才會解鎖 —— 目前它們會回 406 Account Not Acceptable。

只需要完成「簽署」與「python 測試」，**T4 測試不用做**（官方文件明載，
若只使用 shioaji 則 T4 測試非必要）。

用法（在 backend 目錄下執行）：

    python tools/sinopac_api_test.py            # 步驟 1：登入測試 + 環境檢查
    python tools/sinopac_api_test.py --order    # 步驟 2：加做證券下單測試
    python tools/sinopac_api_test.py --check    # 步驟 3：正式模式查 signed 狀態

金鑰直接讀 config.ini，不用打在指令上。

永豐的限制（來自官方文件）：
- 可測試時間：週一至五 08:00–20:00；18:00–20:00 僅限台灣 IP
- shioaji 版本需 >= 1.2
- 簽署時間必須早於測試時間，否則審核不會過
- API Key 必須已開通「交易」權限
- 連續下單需間隔 1 秒以上
- 送出後約 5 分鐘完成審核
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime
from pathlib import Path

# 讓腳本可以直接 import backend 的模組
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import settings  # noqa: E402

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass


def safe_logout(api) -> None:
    """下單失敗時 session 可能已經半死，logout 會再丟一個無關的例外，這裡吞掉。"""
    try:
        api.logout()
    except Exception:
        pass


def hr(title: str = "") -> None:
    print("\n" + "─" * 62)
    if title:
        print(title)
        print("─" * 62)


def check_window() -> bool:
    """檢查現在是否在永豐允許的測試時段內。"""
    now = datetime.now()
    weekday_ok = now.weekday() < 5  # 0=一 … 4=五
    hour_ok = 8 <= now.hour < 20

    print(f"現在時間　　：{now:%Y-%m-%d %H:%M} （{'一二三四五六日'[now.weekday()]}）")
    print(f"平日　　　　：{'✓' if weekday_ok else '✗ 週末不提供測試報告服務'}")
    print(f"08:00–20:00 ：{'✓' if hour_ok else '✗ 不在可測試時段'}")
    if weekday_ok and hour_ok and now.hour >= 18:
        print("提醒　　　　：18:00–20:00 僅允許台灣 IP，請確認沒有連 VPN")

    return weekday_ok and hour_ok


def login(simulation: bool):
    import shioaji as sj

    cfg = settings.load()
    if not cfg.has_sinopac_credentials:
        print("✗ config.ini 的 [sinopac] 沒有 api_key / secret_key")
        return None, None

    mode = "模擬" if simulation else "正式"
    print(f"shioaji 版本：{sj.__version__}（需 >= 1.2）")
    print(f"登入模式　　：{mode}模式 simulation={simulation}")

    api = sj.Shioaji(simulation=simulation)
    try:
        accounts = api.login(api_key=cfg.sinopac_api_key, secret_key=cfg.sinopac_secret_key)
    except Exception as exc:
        print(f"✗ 登入失敗：{type(exc).__name__}: {exc}")
        return None, None

    print(f"✓ {mode}模式登入成功")
    for a in accounts or []:
        signed = getattr(a, "signed", None)
        mark = "✓ 已簽署" if signed else ("✗ 未簽署" if signed is False else "（無 signed 欄位）")
        print(
            f"   {type(a).__name__:15} {getattr(a, 'broker_id', '')}-"
            f"{getattr(a, 'account_id', '')}  {mark}"
        )
    return api, accounts


def place_stock_order(api) -> bool:
    """證券下單測試。只在模擬模式執行，不會有真實成交。"""
    import shioaji as sj

    if api.stock_account is None:
        print("✗ 找不到證券帳戶，無法進行證券下單測試")
        return False

    # 用永豐金自己（2890）當測試標的，限價 28 元、1 張
    #
    # 1.7 起 api.Contracts 會噴 DeprecationWarning，但新的 api.contracts.get()
    # 只回 BaseContract（沒有 name / exchange），place_order 不吃。
    # 官方測試文件用的也是 api.Contracts.Stocks，所以維持舊路徑、只把警告靜音。
    import warnings

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        contract = api.Contracts.Stocks["2890"]

    if contract is None:
        print("✗ 找不到 2890 的商品檔，商品檔可能還沒下載完")
        return False
    order = sj.StockOrder(
        action=sj.Action.Buy,
        price=28,
        quantity=1,
        price_type=sj.StockPriceType.LMT,
        order_type=sj.OrderType.ROD,
        order_lot=sj.StockOrderLot.Common,
        order_cond=sj.StockOrderCond.Cash,
        account=api.stock_account,
    )

    print(f"標的　　　　：{contract.code} {contract.name}")
    print("委託　　　　：買進 1 張，限價 28，ROD，現股")

    try:
        trade = api.place_order(contract, order)
    except Exception as exc:
        print(f"✗ 下單失敗：{type(exc).__name__}: {exc}")
        if "permission" in str(exc).lower() or "401" in str(exc):
            print()
            print("   這是 API Key 權限不足，不是程式問題。")
            print("   到 API 管理頁面確認這把 Key 有勾「交易」：")
            print("   https://www.sinotrade.com.tw/newweb/PythonAPIKey/")
            print()
            print("   四個權限建議全勾：行情/資料、帳務、交易、正式環境。")
            print("   若不能改權限就重新建一把 —— Secret Key 只在建立時顯示一次，")
            print("   拿到後要填回 backend/config.ini 的 [sinopac]。")
        return False

    status = getattr(trade.status, "status", None)
    print(f"委託單號　　：{getattr(trade.status, 'id', '?')}")
    print(f"狀態　　　　：{status}")

    ok = str(status) in ("OrderStatus.PendingSubmit", "OrderStatus.Submitted") or str(
        status
    ) in ("PendingSubmit", "Submitted")

    if ok:
        print("✓ 下單測試成功（PendingSubmit / Submitted 都算通過）")
    else:
        print(f"✗ 狀態不是 PendingSubmit 或 Submitted：{status}")
        print(f"   訊息：{getattr(trade.status, 'msg', '')}")
    return ok


def main() -> int:
    parser = argparse.ArgumentParser(description="永豐 Shioaji API 測試")
    parser.add_argument("--order", action="store_true", help="加做證券下單測試（模擬模式）")
    parser.add_argument("--check", action="store_true", help="以正式模式查 signed 狀態")
    args = parser.parse_args()

    if args.check:
        hr("正式模式：查詢 signed 狀態")
        api, accounts = login(simulation=False)
        if api is None:
            return 1
        signed = [a for a in accounts or [] if getattr(a, "signed", False)]
        print()
        if signed:
            print("✓ 已通過測試，帳務 API 應該可以使用了")
        else:
            print("✗ 還沒通過。可能原因：")
            print("   · 還沒做下單測試（跑 --order）")
            print("   · 審核還沒完成（約 5 分鐘）")
            print("   · 簽署時間晚於測試時間 → 需重做一次測試")
        safe_logout(api)
        return 0

    hr("步驟 0：環境與時段檢查")
    in_window = check_window()

    hr("步驟 1：模擬模式登入測試")
    api, _ = login(simulation=True)
    if api is None:
        return 1

    if not args.order:
        hr("下一步")
        if not in_window:
            print("現在不在可測試時段，等到平日 08:00–20:00 再執行下單測試。")
        print("登入測試已完成。接著執行下單測試：")
        print()
        print("    python tools/sinopac_api_test.py --order")
        print()
        print("注意：下單測試會在「模擬模式」送出一筆委託，不是真實交易、")
        print("      不會成交也不會動到你的錢，但這是永豐要求的測試項目。")
        safe_logout(api)
        return 0

    hr("步驟 2：證券下單測試（模擬模式）")
    ok = place_stock_order(api)

    # 官方要求連續下單間隔 1 秒以上，這裡留一點餘裕
    time.sleep(1.5)

    hr("完成")
    if ok:
        print("測試已送出，等約 5 分鐘讓永豐完成審核，然後執行：")
        print()
        print("    python tools/sinopac_api_test.py --check")
        print()
        print("也可以到簽署中心查看：")
        print("    https://www.sinotrade.com.tw/newweb/signCenter/S_openAPI/")
    else:
        print("下單測試沒有通過，請依上面的錯誤訊息修正後重試。")
        print("最常見原因是 API Key 沒有開通「交易」權限。")

    safe_logout(api)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
