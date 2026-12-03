"""雲端固定收入 adapter；不修改 portfolio.version。"""

from __future__ import annotations

import sys
from datetime import datetime

import income_logic

from ._recurring_store import RecurringSpec, RecurringStore
from .models import IncomeOccurrence, RecurringIncome


class IncomeNotFound(LookupError):
    pass


_store = RecurringStore(
    RecurringSpec(
        owner_module=sys.modules[__name__],
        rule_model=RecurringIncome,
        occ_model=IncomeOccurrence,
        logic=income_logic,
        error_cls=income_logic.IncomeError,
        not_found_cls=IncomeNotFound,
        rule_prefix="rin",
        occ_prefix="inc",
        rule_id_key="recurringIncomeId",
        rule_id_col="recurring_income_id",
        date_key="receivedDate",
        date_col="received_date",
        name_key="sourceName",
        name_col="source_name",
        done_status="received",
        has_merchant=False,
        has_summary=True,
        rule_not_found_msg="找不到這筆固定收入",
        occ_not_found_msg="找不到這筆收入紀錄",
        incomplete_msg="固定收入處理紀錄不完整",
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
