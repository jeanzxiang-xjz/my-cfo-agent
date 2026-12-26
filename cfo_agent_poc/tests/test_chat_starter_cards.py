"""首页 CFO Agent 欢迎语下方快捷提问交互卡片契约测试。

覆盖两端约束：
1. 前端静态契约：三层自适应模型（有账 / 当期空窗 / 零账单新用户）、hasLoaded 防闪烁守卫、
   点击/清空/切换周期/忙碌态联动以及桌面 2x2 / 手机单列响应式样式。
2. 后端结构化卡片命中率：首屏 4 类核心快捷提问句式送入 chat_cards.synthesize_chat_cards，
   确保一点击即可返回对应的结构化金融卡片，而不是纯文字兜底。
"""

from __future__ import annotations

import sys
import unittest
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WEB_APP_DIR = ROOT / "web_app"
if str(WEB_APP_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_APP_DIR))

import chat_cards

CONTROLLER = WEB_APP_DIR / "src" / "legacy-controller.js"
STYLES = WEB_APP_DIR / "styles.css"


class ChatStarterCardsContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.controller = CONTROLLER.read_text(encoding="utf-8")
        self.styles = STYLES.read_text(encoding="utf-8")

    def test_three_tier_model_and_lifecycle_hooks_exist(self) -> None:
        for snippet in (
            "const STARTER_CARD_LIMIT = 3;",
            "starterBatchIndex: 0",
            "function buildChatStarterModel()",
            "function renderChatStarterCards(",
            'tier: "empty-ledger"',
            'tier: "empty-period"',
            'tier: "active"',
            'if (!container || !state.hasLoaded) return;',
            'data-starter-reroll',
            'data-starter-card',
            'data-starter-action',
            'data-starter-question',
        ):
            with self.subTest(snippet=snippet):
                self.assertIn(snippet, self.controller)

    def test_starter_cards_integrate_with_chat_and_period_lifecycle(self) -> None:
        render_all = self.controller[self.controller.index("function renderAll()") :][:500]
        self.assertIn("renderChatStarterCards();", render_all)

        clear_chat = self.controller[self.controller.index("function clearChatSession()") :][:650]
        self.assertIn("renderChatStarterCards({ animate: true });", clear_chat)

        submit_q = self.controller[self.controller.index("async function submitQuestion(") :][:300]
        self.assertNotIn("dismissChatStarterCards", submit_q)

        add_draft = self.controller[self.controller.index("function addBillDraftMessage(") :][:260]
        self.assertNotIn("dismissChatStarterCards", add_draft)

        render_starter = self.controller[self.controller.index("function renderChatStarterCards(") :][:500]
        self.assertNotIn("hasActiveChatConversation", render_starter)

        busy = self.controller[self.controller.index("function setChatBusy(") :][:900]
        self.assertIn('querySelectorAll("[data-starter-card], [data-starter-reroll]")', busy)

        jump = self.controller[self.controller.index("function jumpToNaturalPeriod(") :][:620]
        self.assertIn("state.starterBatchIndex = 0;", jump)

        custom = self.controller[self.controller.index("function applyCustomRange(") :][:450]
        self.assertIn("state.starterBatchIndex = 0;", custom)

    def test_starter_cards_zero_ledger_onboarding_actions(self) -> None:
        block = self.controller[self.controller.index('id: "onboard_voice"') :][:1500]
        self.assertIn('action: "voice"', block)
        self.assertIn('id: "onboard_budget"', block)
        self.assertIn('action: "budget"', block)
        self.assertIn('id: "onboard_capture_full"', block)
        self.assertIn('action: "capture-full"', block)
        self.assertNotIn("chat-starter-scope", self.controller)
        self.assertNotIn("chat-starter-scope", self.styles)

    def test_empty_period_includes_voice_budget_and_persona_guidance(self) -> None:
        block = self.controller[self.controller.index('id: "empty_period_voice"') :][:1500]
        self.assertIn('action: "voice"', block)
        self.assertIn('id: "empty_period_budget"', block)
        self.assertIn('action: "budget"', block)
        self.assertIn('id: "empty_period_persona"', block)
        self.assertIn("我是什么样的消费者？", block)

    def test_responsive_styles_cover_desktop_expanded_and_mobile(self) -> None:
        for selector in (
            ".message.agent.has-starter-guide .message-bubble",
            ".hero-chat.is-expanded .message.agent.has-starter-guide .message-bubble",
            ".chat-starter-dock",
            ".chat-starter-lead",
            ".chat-starter-bubbles",
            ".chat-starter-bubble",
            ".chat-starter-bubble.is-accent",
        ):
            with self.subTest(selector=selector):
                self.assertIn(selector, self.styles)


class ChatStarterBackendCardHitTests(unittest.TestCase):
    """验证首屏 4 张核心提问卡的句式都能精准命中后端对应的结构化金融卡片。"""

    def setUp(self) -> None:
        self.now_dt = datetime(2026, 12, 26, 13, 0, 0)
        self.orientation = {
            "current_period_label": "本月",
            "current_period_date_range": {
                "start": "2026-12-01T00:00:00",
                "end": "2027-01-01T00:00:00",
            },
            "current_period_summary": {
                "total_outflow_cny": 3200.0,
                "outflow_transaction_count": 42,
                "max_single_outflow_cny": 688.0,
                "top_categories": [
                    {"group": "food_delivery", "group_name": "外卖/餐饮", "outflow_cny": 1200.0, "outflow_count": 20},
                    {"group": "shopping", "group_name": "网购", "outflow_cny": 800.0, "outflow_count": 8},
                ],
                "time_distribution": [
                    {"group": "白天（8-18点）", "outflow_cny": 2400.0, "outflow_count": 32},
                    {"group": "深夜（22-24点）", "outflow_cny": 800.0, "outflow_count": 10},
                ],
                "lifestyle_health_features": {
                    "late_night_ratio": 0.24,
                    "takeout_ratio": 0.37,
                },
            },
            "enabled_category_catalog": [
                {"id": "food_delivery", "name": "外卖/餐饮"},
                {"id": "shopping", "name": "网购"},
            ],
        }

    def _run_synth(self, message: str, *, budgets: dict | None = None) -> list[dict]:
        return chat_cards.synthesize_chat_cards(
            message=message,
            period="month",
            orientation=self.orientation,
            budgets=budgets if budgets is not None else {"month": 5000.0},
            tool_trace=[],
            drafts=[],
            now_dt=self.now_dt,
            query_spending_summary=lambda _: {
                "total": {"total_outflow_cny": 2900.0, "outflow_transaction_count": 38},
                "rows": [
                    {"group": "food_delivery", "group_name": "外卖/餐饮", "outflow_cny": 950.0, "outflow_count": 16}
                ],
            },
            search_transactions=lambda _: {
                "transactions": [
                    {
                        "transaction_uid": "tx-1",
                        "merchant": "大麦演出",
                        "thing": "演唱会门票",
                        "amount": 688.0,
                        "category": "entertainment",
                        "paid_at": "2026-12-18T20:10:00",
                    }
                ]
            },
            query_lifestyle_health_signals=lambda _: {
                "features": {"late_night_ratio": 0.24, "takeout_ratio": 0.37}
            },
        )

    def test_starter_questions_hit_expected_structured_cards(self) -> None:
        cases = [
            ("这个月预算使用率是多少？按现在节奏月底会超吗，每天还能花多少？", "budget_pace"),
            ("我本月的消费情况怎么样？帮我拆解一下钱主要花在哪几类？", "spending_overview"),
            ("这个月和上月比消费变化怎么样？哪几类变多了？", "period_comparison"),
            ("我本月最大的几笔支出是什么？", "transaction_spotlight"),
            ("分析一下我这个月的消费习惯和作息时段，有没有熬夜或夜间消费偏多的情况？", "rhythm_signals"),
        ]
        for question, expected_type in cases:
            with self.subTest(question=question):
                cards = self._run_synth(question)
                self.assertTrue(cards, f"未命中卡片：{question}")
                self.assertEqual(cards[0]["type"], expected_type)


if __name__ == "__main__":
    unittest.main()
