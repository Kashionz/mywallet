"""雲端固定支出 adapter；不修改 portfolio.version。"""

from __future__ import annotations

import sys
from datetime import datetime

import recurring_expense_logic as logic

from ._recurring_store import RecurringSpec, RecurringStore
from .models import ExpenseOccurrence, RecurringExpense


class RecurringExpenseNotFound(LookupError):
    pass


_store = RecurringStore(
    RecurringSpec(
        owner_module=sys.modules[__name__],
        rule_model=RecurringExpense,
        occ_model=ExpenseOccurrence,
        logic=logic,
        error_cls=logic.RecurringExpenseError,
        not_found_cls=RecurringExpenseNotFound,
        rule_prefix="rex",
        occ_prefix="exo",
        rule_id_key="recurringExpenseId",
        rule_id_col="recurring_expense_id",
        date_key="paidDate",
        date_col="paid_date",
        name_key="itemName",
        name_col="item_name",
        done_status="paid",
        has_merchant=True,
        has_summary=False,
        rule_not_found_msg="找不到這筆固定支出",
        occ_not_found_msg="找不到這筆固定支出紀錄",
        incomplete_msg="固定支出處理紀錄不完整",
    )
)

rule_dict = _store.rule_dict
occurrence_dict = _store.occurrence_dict
load = _store.load
create_rule = _store.create_rule
update_rule = _store.update_rule
archive_rule = _store.archive_rule
resolve = _store.resolve
update_occurrence = _store.update_occurrence
delete_occurrence = _store.delete_occurrence
upsert_many = _store.upsert_many
