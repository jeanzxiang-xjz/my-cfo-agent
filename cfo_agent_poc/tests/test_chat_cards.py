from __future__ import annotations

import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path


WEB_APP_DIR = Path(__file__).resolve().parents[1] / "web_app"
if str(WEB_APP_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_APP_DIR))

import chat_cards
import server


class ChatCardsSynthesisTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "chat-cards.sqlite"
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            """
            create table transactions (
                transaction_uid text,
                paid_at text,
                status text,
                direction text,
                amount real,
                category text,
                merchant text,
                product text,
                thing text,
                platform text
            )
            """
        )
        conn.executemany(
            "insert into transactions values (?, ?, 'success', 'outflow', ?, ?, ?, ?, ?, 'wechat')",
            [
                ("tx-1", "2026-10-18T08:30:00", 24.0, "coffee_tea", "瑞幸咖啡", "生椰拿铁", "咖啡"),
                ("tx-2", "2026-10-18T12:20:00", 68.0, "food_delivery", "肯德基", "工作餐", "午饭"),
                ("tx-3", "2026-10-18T19:15:00", 48.0, "transport", "滴滴出行", "快车", "打车"),
                ("tx-4", "2026-10-18T23:10:00", 46.0, "food_delivery", "炭火烧烤", "烧烤夜宵", "夜宵"),
                ("tx-5", "2026-09-12T13:00:00", 120.0, "food_delivery", "海底捞", "火锅", "聚餐"),
                ("tx-6", "2026-09-15T09:00:00", 30.0, "transport", "地铁出行", "地铁", "通勤"),
            ],
        )
        conn.commit()
        conn.close()
        self.ledger = server.Ledger(self.db_path.parent, db_file=self.db_path)
        self.now_dt = datetime(2026, 10, 18, 23, 30, 0)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def _orientation(self, period: str = "all", budgets: dict | None = None) -> dict:
        return server.get_orientation_context(period, budgets or {})

    def _synthesize(
        self,
        message: str,
        *,
        period: str = "all",
        budgets: dict | None = None,
        tool_trace: list[dict] | None = None,
        drafts: list[dict] | None = None,
    ) -> list[dict]:
        with server.use_ledger(self.ledger):
            orientation = self._orientation(period, budgets)
            return chat_cards.synthesize_chat_cards(
                message=message,
                period=period,
                orientation=orientation,
                budgets=budgets,
                tool_trace=tool_trace or [],
                drafts=drafts or [],
                now_dt=self.now_dt,
                query_spending_summary=server._tool_query_spending_summary,
                search_transactions=server._tool_search_transactions,
                query_lifestyle_health_signals=server._tool_query_lifestyle_health_signals,
            )

    def test_spending_overview_card_includes_kpi_budget_and_bars(self) -> None:
        with server.use_ledger(self.ledger):
            orientation = server.get_orientation_context(
                "custom",
                {"day": 200},
                {"start": "2026-10-18", "end": "2026-10-18"},
            )
            cards = chat_cards.synthesize_chat_cards(
                message="我今天花了多少钱？",
                period="today",
                orientation={**orientation, "current_period_label": "今日"},
                budgets={"day": 200},
                tool_trace=[],
                drafts=[],
                now_dt=self.now_dt,
                query_spending_summary=server._tool_query_spending_summary,
                search_transactions=server._tool_search_transactions,
                query_lifestyle_health_signals=server._tool_query_lifestyle_health_signals,
            )
        self.assertEqual(len(cards), 1)
        card = cards[0]
        self.assertEqual(card["type"], "spending_overview")
        self.assertEqual(card["metrics"][0]["value"], 186.0)
        self.assertEqual(card["metrics"][1]["value"], 4)
        self.assertEqual(card["budget"]["usage_pct"], 93.0)
        self.assertEqual(card["budget"]["status"], "warning")
        self.assertEqual(card["bars"][0]["id"], "food_delivery")
        self.assertEqual(card["bars"][0]["amount_cny"], 114.0)

    def test_budget_pace_unconfigured_provides_modal_action(self) -> None:
        cards = self._synthesize("今日预算使用率是多少？", period="all", budgets={})
        self.assertEqual(len(cards), 1)
        card = cards[0]
        self.assertEqual(card["type"], "budget_pace")
        self.assertFalse(card["configured"])
        self.assertEqual(card["action"]["target"], "budgetModal")

    def test_transaction_spotlight_exposes_transaction_uid_for_evidence(self) -> None:
        cards = self._synthesize("今天最大的支出是什么？", period="all")
        self.assertEqual(len(cards), 1)
        card = cards[0]
        self.assertEqual(card["type"], "transaction_spotlight")
        self.assertEqual(card["transactions"][0]["transaction_uid"], "tx-5")
        self.assertEqual(card["transactions"][0]["amount_cny"], 120.0)
        self.assertTrue(card["transactions"][0]["is_top"])

    def test_period_comparison_from_two_tool_calls(self) -> None:
        with server.use_ledger(self.ledger):
            sep = server._tool_query_spending_summary({
                "start_date": "2026-09-01T00:00:00",
                "end_date": "2026-10-01T00:00:00",
                "group_by": "category",
            })
            oct_res = server._tool_query_spending_summary({
                "start_date": "2026-10-01T00:00:00",
                "end_date": "2026-11-01T00:00:00",
                "group_by": "category",
            })
            trace = [
                {
                    "name": "query_spending_summary",
                    "args": {"start_date": "2026-09-01T00:00:00", "end_date": "2026-10-01T00:00:00", "group_by": "category"},
                    "result": sep,
                },
                {
                    "name": "query_spending_summary",
                    "args": {"start_date": "2026-10-01T00:00:00", "end_date": "2026-11-01T00:00:00", "group_by": "category"},
                    "result": oct_res,
                },
            ]
            cards = self._synthesize("对比一下10月和9月的支出", period="all", tool_trace=trace)
        self.assertEqual(len(cards), 1)
        card = cards[0]
        self.assertEqual(card["type"], "period_comparison")
        self.assertEqual(card["current"]["total_cny"], 186.0)
        self.assertEqual(card["previous"]["total_cny"], 150.0)
        self.assertEqual(card["trend"], "up")
        self.assertEqual(card["delta_cny"], 36.0)
        self.assertEqual(card["delta_pct"], 24.0)
        self.assertTrue(len(card["movers"]) >= 2)

    def test_rhythm_signals_card_from_lifestyle_question(self) -> None:
        cards = self._synthesize("我夜间消费多吗？看看作息规律", period="all")
        self.assertEqual(len(cards), 1)
        card = cards[0]
        self.assertEqual(card["type"], "rhythm_signals")
        self.assertEqual(card["late_night"]["count"], 1)
        self.assertTrue(any(slot["is_late"] and slot["count"] == 1 for slot in card["slots"]))

    def test_restraint_rules_suppress_cards_for_small_talk_text_only_and_pure_draft(self) -> None:
        self.assertEqual(self._synthesize("你好，在吗"), [])
        self.assertEqual(self._synthesize("我今天花了多少钱，只要文字不用卡片"), [])
        self.assertEqual(
            self._synthesize("午饭花了 32", drafts=[{"amount": 32, "merchant": "午饭"}]),
            [],
        )


if __name__ == "__main__":
    unittest.main()
