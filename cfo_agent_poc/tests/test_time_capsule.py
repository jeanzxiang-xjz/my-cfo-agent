"""一体式联动时间舱与跨年金融卡片契约测试。

锁住本次跨年时间选择器升级的几条核心规则：
1. 顶栏主粒度收敛为「周 · 月 · 年 · 全」，不再在顶栏展示凌晨易归零的「日」按钮，初始默认落点为「本周」。
2. 自然周期步进偏移 periodOffset 右界严格锁死 <= 0，禁止翻入没有账单的未来。
3. 下钻浮层包含按年与 12 月宫格的一键直达区（#rangeQuickJump），保留单次点击直达自然月/年的通路。
4. 聊天结构化金融卡片在「年」维度下按 月预算 × 12 自动折算年度预算参考，并支持跨年对比卡片生成。
"""

from __future__ import annotations

import re
import sys
import unittest
import unittest.mock
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WEB_APP_DIR = ROOT / "web_app"
if str(WEB_APP_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_APP_DIR))

import chat_cards
import server

APP = WEB_APP_DIR / "src" / "App.jsx"
CONTROLLER = WEB_APP_DIR / "src" / "legacy-controller.js"
STYLES = WEB_APP_DIR / "styles.css"


class TimeCapsuleStaticContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = APP.read_text(encoding="utf-8")
        self.controller = CONTROLLER.read_text(encoding="utf-8")

    def test_top_rail_units_start_from_week_and_default_to_week(self) -> None:
        units_block = self.app[self.app.index('className="period-units"') :][:900]
        periods = re.findall(r'data-period="([^"]+)"', units_block)
        self.assertEqual(periods, ["week", "month", "year", "all"])
        self.assertNotIn('data-period="today"', self.app)
        self.assertIn('period: "week"', self.controller)
        self.assertIn('lastPresetPeriod: "week"', self.controller)

    def test_period_offset_cannot_step_into_future(self) -> None:
        can_step = self.controller[self.controller.index("function canStepPeriod(") :][:450]
        self.assertIn("if (step > 0) return nextOffset <= 0;", can_step)
        jump = self.controller[self.controller.index("function jumpToNaturalPeriod(") :][:350]
        self.assertIn("Math.min(0,", jump)

    def test_unified_capsule_and_flat_single_stage_picker_exist(self) -> None:
        for dom_id in (
            "periodControl",
            "periodStepper",
            "periodStepPrev",
            "periodStepNext",
            "periodCustomMark",
            "rangeTabs",
            "rangePaneYm",
            "rangePaneCustom",
            "rangePrevYear",
            "rangeNextYear",
            "rangePickFullYear",
            "rangeMonthMatrix",
            "rangeResetCurrent",
        ):
            with self.subTest(dom_id=dom_id):
                self.assertIn(f'id="{dom_id}"', self.app)
        self.assertIn("function renderRangeQuickJump(", self.controller)
        self.assertIn("function setRangeModalTab(", self.controller)
        self.assertIn("function updatePeriodSlotLabel(", self.controller)

    def test_current_week_month_year_stepper_use_short_labels(self) -> None:
        fn_start = self.controller.index("function naturalPeriodText(")
        fn_body = self.controller[fn_start : fn_start + 3500]
        week_block = fn_body[fn_body.index('if (period === "week")') : fn_body.index('if (period === "month")')]
        month_block = fn_body[fn_body.index('if (period === "month")') : fn_body.index('if (period === "year")')]
        year_block = fn_body[fn_body.index('if (period === "year")') : fn_body.index('label: "全部"')]

        week_current = week_block[week_block.index("if (offset === 0)") : week_block.index("if (offset === -1)")]
        self.assertIn('stepperMain: "本周"', week_current)
        self.assertIn('stepperShort: "本周"', week_current)
        week_prev = week_block[week_block.index("if (offset === -1)") :]
        self.assertIn("stepperMain: spanShort", week_prev)
        self.assertIn("stepperShort: spanCompact", week_prev)

        month_current = month_block[month_block.index("if (offset === 0)") : month_block.index("label: ymFull")]
        self.assertIn('stepperMain: "本月"', month_current)
        self.assertIn('stepperShort: "本月"', month_current)
        month_prev = month_block[month_block.index("label: ymFull") :]
        self.assertIn("stepperMain: ymFull", month_prev)
        self.assertIn("stepperShort: ymShort", month_prev)

        year_current = year_block[year_block.index("if (offset === 0)") : year_block.index("label: yFull")]
        self.assertIn('stepperMain: "本年"', year_current)
        self.assertIn('stepperShort: "本年"', year_current)
        year_prev = year_block[year_block.index("label: yFull") :]
        self.assertIn("stepperMain: yFull", year_prev)
        self.assertIn("stepperShort: yFull", year_prev)

    def test_frontend_has_no_dead_today_period_branches(self) -> None:
        self.assertNotIn('period === "today"', self.controller)
        self.assertNotIn("function inSameMonth(", self.controller)
        self.assertNotIn("function inSameWeek(", self.controller)
        # 自定义单日区间（只应用这一天）自动切为笔均支出
        metrics = self.controller[self.controller.index("function renderMetrics(") :][:1200]
        self.assertIn("sameDay(state.customRange.start, state.customRange.end)", metrics)

    def test_mobile_category_stack_folds_after_ten_items(self) -> None:
        styles = STYLES.read_text(encoding="utf-8")
        self.assertIn("const CATEGORY_STACK_MOBILE_LIMIT = 10;", self.controller)
        self.assertIn("categoryStackExpanded: false", self.controller)
        self.assertIn("function syncCategoryStackOverflowState()", self.controller)
        self.assertIn("category-stack-overflow", self.controller)
        self.assertIn("data-category-stack-toggle", self.controller)
        self.assertIn("id=\"categoryStackOverflow\"", self.controller)
        self.assertIn(".category-stack-overflow", styles)
        self.assertIn(".category-stack-drawer", styles)
        self.assertIn(".category-stack-toggle", styles)

    def test_top_rail_moves_capture_tutorial_to_nav_and_labels_actions(self) -> None:
        nav_block = self.app[self.app.index('className="rail-nav"') :][:900]
        self.assertIn('id="openCaptureModal"', nav_block)
        self.assertIn("教程", nav_block)

        actions_block = self.app[self.app.index('className="rail-actions"') :][:900]
        self.assertNotIn('id="openCaptureModal"', actions_block)
        for label in ("趋势", "预算", "账户"):
            with self.subTest(label=label):
                self.assertIn(f'<span className="rail-action-text">{label}</span>', actions_block)


class CrossYearChatCardsTests(unittest.TestCase):
    def test_year_period_derives_annual_budget_from_monthly_budget(self) -> None:
        card = chat_cards.build_budget_pace_card(
            period="year",
            period_label="今年",
            period_range={"start": "2026-01-01T00:00:00", "end": "2027-01-01T00:00:00"},
            spent_cny=36000.0,
            tx_count=420,
            max_single=3200.0,
            rows=[{"group": "food_delivery", "group_name": "餐饮外卖", "outflow_cny": 12000.0, "outflow_count": 200}],
            budgets={"month": 5000.0},
            message="今年预算使用率是多少？",
            now_dt=datetime(2026, 12, 25, 17, 0, 0),
        )
        self.assertTrue(card["configured"])
        self.assertEqual(card["title"], "年预算参考进度")
        self.assertAlmostEqual(card["limit_cny"], 60000.0, places=2)
        self.assertAlmostEqual(card["usage_pct"], 60.0, places=1)

    def test_year_period_synthesizes_comparison_card_against_last_year(self) -> None:
        orientation = {
            "current_period_label": "今年",
            "current_period_date_range": {"start": "2026-01-01T00:00:00", "end": "2027-01-01T00:00:00"},
            "current_period_summary": {
                "total_outflow_cny": 48000.0,
                "outflow_transaction_count": 380,
                "max_single_outflow_cny": 4500.0,
                "top_categories": [
                    {"group": "shopping", "group_name": "购物", "outflow_cny": 18000.0, "outflow_count": 90}
                ],
            },
            "enabled_category_catalog": [{"id": "shopping", "name": "购物"}],
        }

        def fake_query_summary(args: dict) -> dict:
            self.assertEqual(args["start_date"], "2025-01-01T00:00:00")
            self.assertEqual(args["end_date"], "2026-01-01T00:00:00")
            return {
                "total": {"total_outflow_cny": 42000.0, "outflow_transaction_count": 350},
                "rows": [{"group": "shopping", "group_name": "购物", "outflow_cny": 15000.0, "outflow_count": 80}],
            }

        cards = chat_cards.synthesize_chat_cards(
            message="今年和去年比消费变化怎么样？",
            period="year",
            orientation=orientation,
            budgets={"month": 5000.0},
            tool_trace=[],
            drafts=[],
            now_dt=datetime(2026, 12, 25, 17, 0, 0),
            query_spending_summary=fake_query_summary,
            search_transactions=lambda _: {"transactions": []},
            query_lifestyle_health_signals=lambda _: {"features": {}},
        )
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["type"], "period_comparison")
        self.assertEqual(cards[0]["previous"]["label"], "去年")

    def test_server_scoped_transactions_supports_year(self) -> None:
        txs = [
            {"paid_at": "2026-12-20T12:00:00", "amount": 50, "merchant": "今年商户", "analysis_eligible": True},
            {"paid_at": "2025-12-20T12:00:00", "amount": 80, "merchant": "去年商户", "analysis_eligible": True},
        ]
        with unittest.mock.patch.object(server, "ledger_now", return_value=datetime(2026, 12, 25, 18, 0)):
            scoped = server.scoped_transactions(txs, "year")
        self.assertEqual([tx["merchant"] for tx in scoped], ["今年商户"])


if __name__ == "__main__":
    unittest.main()
