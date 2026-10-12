"""簽發／列出／撤銷 bot token 的 CLI。

    python -m app.bot_tokens issue --label grok --scopes ledger:read,ledger:write
    python -m app.bot_tokens list
    python -m app.bot_tokens revoke bot-xxxxxxxx

在服務主機的容器裡執行（`docker compose exec app …`），用的是容器自己的
`DATABASE_URL` 與 `ALLOWED_EMAIL`。**明文只在簽發當下印一次**，資料庫只存
sha256；弄丟了就撤銷重簽，沒有找回明文的方法。

沒有對應的 HTTP 端點是刻意的：能簽 token 的人必須已經進得了那台主機。
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from typing import Sequence, TextIO

from . import auth, bot_store, db
from .config import get_settings


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m app.bot_tokens", description="管理 bot token")
    # 使用者一律是 ALLOWED_EMAIL 那一個；這個參數只用來在動手前再確認一次。
    parser.add_argument("--email", help="預設用 ALLOWED_EMAIL；給了就必須與它相同")
    commands = parser.add_subparsers(dest="command", required=True)
    issue = commands.add_parser("issue", help="簽發一把新 token（明文只印這一次）")
    issue.add_argument("--label", required=True, help="這把 token 給誰用，例如 grok")
    issue.add_argument(
        "--scopes", required=True, help="逗號分隔：" + "、".join(bot_store.SCOPES)
    )
    issue.add_argument("--email", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    listing = commands.add_parser("list", help="列出所有 token（不含明文與雜湊）")
    listing.add_argument("--email", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    revoke = commands.add_parser("revoke", help="撤銷一把 token，立刻失效")
    revoke.add_argument("token_id", help="list 顯示的 id，例如 bot-xxxxxxxx")
    revoke.add_argument("--email", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    return parser


async def execute(argv: Sequence[str], out: TextIO | None = None) -> int:
    """跑一個子指令，回傳結束碼。測試直接呼叫這個。"""
    out = out or sys.stdout
    args = _parser().parse_args(list(argv))
    cfg = get_settings()

    allowed = cfg.allowed_email
    if not allowed:
        print("ALLOWED_EMAIL 未設定", file=out)
        return 1
    # 白名單是硬性的：不能用這個工具替別的 email 建帳號。
    if args.email and args.email.strip().lower() != allowed:
        print("--email 與 ALLOWED_EMAIL 不符", file=out)
        return 1

    await db.create_all()
    async with db.session_factory()() as session:
        # 比照 agent 認證：使用者第一次用瀏覽器登入之前也能簽發。
        user = await auth.get_or_create_user(session, allowed)

        if args.command == "issue":
            try:
                raw, row = await bot_store.issue_token(
                    session, user.id, args.label, args.scopes.split(",")
                )
            except bot_store.TokenError as exc:
                print(str(exc), file=out)
                return 1
            await session.commit()
            print(f"id：{row.id}", file=out)
            print(f"標籤：{row.label}", file=out)
            print(f"權限：{', '.join(row.scopes)}", file=out)
            print(f"token：{raw}", file=out)
            print("這是唯一一次顯示明文，請直接貼進 bot 的設定，不要存進檔案或對話。", file=out)
            return 0

        if args.command == "list":
            await session.commit()
            rows = await bot_store.list_tokens(session, user.id)
            if not rows:
                print("還沒有簽發任何 token", file=out)
            for row in rows:
                state = f"已撤銷 {row['revokedAt']}" if row["revokedAt"] else "有效"
                print(
                    f"{row['id']}  {row['label']}  [{', '.join(row['scopes'])}]  {state}"
                    f"  建立 {row['createdAt']}  最後使用 {row['lastUsedAt'] or '—'}",
                    file=out,
                )
            return 0

        if not await bot_store.revoke_token(session, user.id, args.token_id):
            print("找不到這把 token，或它已經撤銷", file=out)
            return 1
        await session.commit()
        print(f"已撤銷 {args.token_id}", file=out)
        return 0


async def _main(argv: Sequence[str]) -> int:
    try:
        return await execute(argv)
    finally:
        await db.dispose()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main(sys.argv[1:])))
