from __future__ import annotations

import unittest
from pathlib import Path

from cfo_agent_poc.bill_store import (
    CATEGORY_RULES,
    is_generic_merchant_label,
    normalize_order_id,
    parse_bill_text,
    store_from_platform_product,
)


FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


class ParseBillTextTests(unittest.TestCase):
    def test_exposes_restored_category_rules_for_legacy_importers(self) -> None:
        categories = {category for category, _, _ in CATEGORY_RULES}

        self.assertTrue({"coffee_tea", "parking", "telecom", "lottery", "personal_transfer"} <= categories)

    def test_parses_new_wechat_convenience_layout_without_generic_header(self) -> None:
        parsed = parse_bill_text(
            load_fixture("wechat_transaction_detail_convenience.txt"),
            source_hint="wechat",
        )

        self.assertEqual(parsed.merchant, "易友佳便利店")
        self.assertEqual(parsed.transaction_id, "4500000000000000000000000001")
        self.assertEqual(parsed.merchant_order_id, "104250000000000000000000000001")
        self.assertEqual(parsed.category, "groceries")
        self.assertEqual(parsed.thing, "超市便利")
        self.assertGreaterEqual(parsed.category_confidence, 0.9)

    def test_parses_new_wechat_lottery_layout_and_stops_at_transaction_service(self) -> None:
        parsed = parse_bill_text(
            load_fixture("wechat_transaction_detail_lottery.txt"),
            source_hint="wechat",
        )

        self.assertEqual(parsed.merchant, "A卓越中寰体彩")
        self.assertEqual(parsed.transaction_id, "4500000000000000000000000002")
        self.assertEqual(parsed.merchant_order_id, "104250000000000000000000000002")
        self.assertEqual(parsed.category, "lottery")
        self.assertEqual(parsed.thing, "彩票")

    def test_parses_legacy_wechat_and_keeps_only_merchant_order_identifier(self) -> None:
        parsed = parse_bill_text(load_fixture("wechat_legacy_grocery.txt"), source_hint="wechat")

        self.assertEqual(parsed.merchant, "长沙市雨花区示例便利店（个体工商户）")
        self.assertEqual(parsed.transaction_id, "4200000000000000000000000003")
        self.assertEqual(parsed.merchant_order_id, "7895216690230525")
        self.assertEqual(parsed.category, "groceries")

    def test_parses_alipay_and_keeps_parse_confidence_independent_of_category(self) -> None:
        parsed = parse_bill_text(load_fixture("alipay_meituan.txt"), source_hint="alipay")

        self.assertEqual(parsed.payment_app, "alipay")
        self.assertEqual(parsed.merchant, "示例餐饮店")
        self.assertEqual(parsed.transaction_id, "20260711000000000004")
        self.assertEqual(parsed.merchant_order_id, "MERCHANT-0004")
        self.assertEqual(parsed.category, "food_delivery")
        self.assertEqual(parsed.thing, "饭")
        self.assertGreaterEqual(parsed.category_confidence, 0.9)
        self.assertLess(parsed.category_confidence, parsed.confidence)

    def test_keeps_parse_confidence_separate_from_strong_local_category_match(self) -> None:
        parsed = parse_bill_text("微信支付\n易友佳便利店\n-8.00", source_hint="wechat")

        self.assertEqual(parsed.category, "groceries")
        self.assertEqual(parsed.confidence, 0.53)
        self.assertGreaterEqual(parsed.category_confidence, 0.9)

    def test_rejects_arbitrary_single_character_ocr_prefix_for_generic_page_labels(self) -> None:
        parsed = parse_bill_text("@交易详情\n-8.00\n当前状态\n支付成功", source_hint="wechat")

        self.assertTrue(is_generic_merchant_label("@交易详情"))
        self.assertFalse(is_generic_merchant_label("交易详情商店"))
        self.assertIsNone(parsed.merchant)
        self.assertIn("rejected_generic_merchant_candidate:@交易详情", parsed.parse_warnings)

    def test_reconstructs_ocr_wrapped_numeric_merchant_order_id(self) -> None:
        parsed = parse_bill_text(
            """示例便利店
-8.00
当前状态
支付成功
交易单号
4500000000000000000000000009
经营单号
104250000000000000000000000059
01
交易服务
对订单有疑惑""",
            source_hint="wechat",
        )

        self.assertEqual(parsed.merchant_order_id, "10425000000000000000000000005901")

    def test_retains_valid_all_letter_order_id(self) -> None:
        self.assertEqual(normalize_order_id("ORDER-ABC"), "ORDER-ABC")

    def test_repeated_merchant_beats_nearby_noisy_candidate(self) -> None:
        parsed = parse_bill_text(
            """示例便利店
购买提示
-8.00
随机备注
示例便利店
当前状态
支付成功""",
            source_hint="wechat",
        )

        self.assertEqual(parsed.merchant, "示例便利店")

    def test_adds_warnings_for_missing_critical_facts(self) -> None:
        parsed = parse_bill_text("@交易详情\n-8.00", source_hint="wechat")

        self.assertIn("missing_status", parsed.parse_warnings)
        self.assertIn("missing_paid_at", parsed.parse_warnings)
        self.assertIn("missing_transaction_id", parsed.parse_warnings)

    def test_adds_warnings_for_invalid_labeled_critical_facts(self) -> None:
        parsed = parse_bill_text(
            """示例商户
-8.00
当前状态
支付成功
支付时间
not-a-date
交易单号
???""",
            source_hint="wechat",
        )

        self.assertIn("invalid_paid_at", parsed.parse_warnings)
        self.assertIn("invalid_transaction_id", parsed.parse_warnings)


class MerchantAndItemExtractionTests(unittest.TestCase):
    """回溯历史人工校正时发现的几类商户 / 消费内容解析错误。"""

    def test_platform_entity_yields_to_store_named_in_product(self) -> None:
        parsed = parse_bill_text(load_fixture("alipay_meituan_platform_entity.txt"), source_hint="alipay")

        self.assertEqual(parsed.merchant, "示例粉店")
        self.assertEqual(parsed.merchant_legal, "北京三快在线科技有限公司")
        self.assertEqual(parsed.merchant_quality, "ok")
        # 收款方是平台时，支付宝的「文化休闲」类目不可信，不能拿来分类
        self.assertNotEqual(parsed.classification_source, "platform_category")

    def test_meituan_monthly_layout_reads_store_and_dishes(self) -> None:
        parsed = parse_bill_text(load_fixture("meituan_monthly_detail.txt"))

        self.assertEqual(parsed.merchant, "示例包子铺")
        self.assertEqual(parsed.items, "肉丝木耳保靖粗粉、煮蛋")
        self.assertEqual(parsed.thing, "肉丝木耳保靖粗粉、煮蛋")
        self.assertEqual(parsed.category, "food_delivery")

    def test_masked_taobao_seller_is_flagged_and_item_title_extracted(self) -> None:
        parsed = parse_bill_text(load_fixture("alipay_taobao_items_noise.txt"), source_hint="alipay")

        self.assertEqual(parsed.merchant, "qq**7")
        self.assertEqual(parsed.merchant_quality, "masked")
        self.assertEqual(parsed.items, "电影票代买淘票票猫眼优惠万达金")
        # 商品标题里的「电影票」本身就是强证据，比平台类目优先
        self.assertEqual(parsed.classification_source, "local_rule")
        self.assertEqual(parsed.category, "entertainment")

    def test_payee_field_stops_at_page_noise_and_joins_wrapped_name(self) -> None:
        parsed = parse_bill_text(load_fixture("alipay_payee_noise.txt"), source_hint="alipay")

        self.assertEqual(parsed.merchant, "示例超市")
        self.assertEqual(parsed.merchant_legal, "示例商业连锁股份有限公司")

    def test_wechat_qr_payee_is_a_merchant_not_a_personal_transfer(self) -> None:
        parsed = parse_bill_text(load_fixture("wechat_qr_payee_receipt.txt"), source_hint="wechat")

        self.assertEqual(parsed.merchant, "示例饼屋")
        self.assertEqual(parsed.items, "紫米芋泥肉松")
        self.assertNotEqual(parsed.category, "personal_transfer")

    def test_wechat_qr_payee_with_person_name_stays_personal_transfer(self) -> None:
        parsed = parse_bill_text(
            "交易详情\n-20.00\n扫二维码付款-给张小明\n当前状态\n支付成功\n收款方备注\n二维码收款",
            source_hint="wechat",
        )

        self.assertEqual(parsed.merchant, "张小明")
        self.assertEqual(parsed.category, "personal_transfer")

    def test_wechat_direct_transfer_extracts_payee_instead_of_status_value(self) -> None:
        bakery = parse_bill_text(
            "20:25\nX\n卷往面包\n转账-转给巷往面包\n-37.00\n当前状态\n对方已收钱\n"
            "转账说明\n微信转账\n转账时间\n2026年12月7日 20:15:48\n收款时间\n2026年12月7日 20:16:21\n"
            "支付方式\n兴业银行储蓄卡(8015)\n转账单号\n10000500012026120707349232949\n93\n账单服务",
        )
        self.assertEqual(bakery.merchant, "巷往面包")
        self.assertEqual(bakery.merchant_quality, "ok")
        self.assertEqual(bakery.status, "paid")
        self.assertEqual(bakery.category, "bakery")
        self.assertEqual(bakery.transaction_id, "1000050001202612070734923294993")

        person = parse_bill_text(
            "转账-转给袁鑫\n-800.00\n当前状态\n对方已收钱\n转账说明\n微信转账\n转账时间\n2026年10月1日 17:11:58",
        )
        self.assertEqual(person.merchant, "袁鑫")
        self.assertEqual(person.status, "paid")
        self.assertEqual(person.category, "personal_transfer")

    def test_jd_bill_detail_flags_platform_placeholder_and_extracts_active_item(self) -> None:
        parsed = parse_bill_text(
            "21:32\n<\n账单详情\n京东平台商户\n-122.99\n已退款(¥49.36)>\n"
            "支付方式\n汉口银行储蓄卡(8106)>\n本单使用小额免密\n创建时间\n2026-12-11 21:21:06\n"
            "总订单编号\n3709447009436300\n商户单号\n14084222612112121060290285711\n"
            "服务详情\n共2笔订单\n富光玻璃杯纯钛办公杯男士双层高硼硅...\n调研问卷—×\n"
            "共1件正在出库|订单编号:3709447009441193\n"
            "富光银离子抗菌高硼硅玻璃杯大容量带...\n共1件|已取消|订单编号:3709447009446133\n收起\n领1000京豆>"
        )
        self.assertEqual(parsed.merchant, "京东平台商户")
        self.assertEqual(parsed.merchant_quality, "platform")
        self.assertIsNone(parsed.payment_app)
        self.assertEqual(parsed.amount, 73.63)
        self.assertEqual(parsed.status, "partially_refunded")
        self.assertEqual(parsed.transaction_id, "3709447009436300")
        self.assertEqual(parsed.items, "富光玻璃杯纯钛办公杯男士双层高硼硅")
        self.assertEqual(parsed.thing, "富光玻璃杯纯钛办公杯男士双层高硼硅")

    def test_comma_amounts_and_unknown_layout_guesses_are_handled_safely(self) -> None:
        comma_bill = parse_bill_text(
            "账单详情\n芈恋曲线凯德壹店\n-3,359.00\n交易成功\n支付时间\n2026-10-18 15:00:00",
            source_hint="alipay",
        )
        self.assertEqual(comma_bill.amount, 3359.0)
        self.assertEqual(comma_bill.merchant, "芈恋曲线凯德壹店")

        unknown_page = parse_bill_text("东方某页面\n-100.00\n某未知摘要文本\n2026-11-01 10:00:00")
        self.assertEqual(unknown_page.merchant_quality, "heuristic")

    def test_wechat_qr_transfer_uses_transfer_number_as_transaction_id(self) -> None:
        """扫个人收款码的账单写的是「转账单号」：认出来才能按单号去重，
        同一笔截两次不会记成两笔；支付方式也不该把后面的转账时间、单号吞进去。"""
        parsed = parse_bill_text(
            "扫二维码付款-给示例便利店\n-21.00\n当前状态\n支付成功\n收款方备注\n二维码收款\n"
            "支付方式\n零钱\n转账时间\n2026年6月25日 12:58:58\n"
            "转账单号\n100010730120260625010662871315\n09\n账单服务",
            source_hint="wechat",
        )

        self.assertEqual(parsed.transaction_id, "10001073012026062501066287131509")
        self.assertEqual(parsed.transaction_uid, "wechat_txn_10001073012026062501066287131509")
        self.assertEqual(parsed.payment_method, "零钱")
        self.assertEqual(parsed.paid_at, "2026-06-25T12:58:58")
        self.assertEqual(parsed.amount, 21.0)

    def test_amount_labels_are_never_chosen_as_merchant(self) -> None:
        parsed = parse_bill_text(
            "账单详情\nPockyt Shop\n-135.57\n交易成功\n订单金额\n135.57元（20.00美元）\n支付时间\n2026-06-18 23:23:48",
            source_hint="alipay",
        )

        self.assertEqual(parsed.merchant, "Pockyt Shop")

    def test_alipay_title_drops_branch_whether_or_not_ocr_wraps_it(self) -> None:
        """Vision 把门店括号折到下一行，RapidOCR 整行给出：两种都只留商户主体。"""
        tail = "\n-34.42\n支付成功\n支付时间\n2026-08-12 14:10:57"
        for title in ("毛氏饭铺\n(湘菜，工商大学店)", "毛氏饭铺（湘菜,工商大学店）"):
            parsed = parse_bill_text("账单详情\n全部账单\n" + title + tail, source_hint="alipay")
            self.assertEqual(parsed.merchant, "毛氏饭铺", title)

    def test_store_names_parsed_from_platform_products(self) -> None:
        cases = {
            "Super Model超模厨房(长沙岳麓店) )- 美团App- 2608": "Super Model超模厨房",
            "李發財•现炒盖码饭（麓谷店）-美团Ap P-2606": "李發財•现炒盖码饭",
            "德天顺盖码饭（沙湾吉联MALL店）外卖订 单": "德天顺盖码饭",
            "团购-大众点评微信小程 序-2607": None,
            "美团跑腿-美团App- 26": None,
        }
        for product, expected in cases.items():
            with self.subTest(product=product):
                self.assertEqual(store_from_platform_product(product), expected)

    def test_payment_method_does_not_swallow_following_lines_or_noise(self) -> None:
        """支付方式后面遇到未收录标签、同行单号、优惠文案或无关折行时，不能窜行吞进支付方式。"""
        base = "账单详情\n示例门店\n-28.50\n支付成功\n支付时间\n2026-08-20 12:15:00\n"
        cases = [
            # 后续是未收录标签 + 值
            (
                base + "付款方式\n花呗>\n立减优惠\n0.50元\n账单分期\n已免息",
                "花呗",
                None,
            ),
            # 后续标签与单号挤在同一行
            (
                base + "支付方式\n招商银行信用卡（9063）\n交易单号 4500000438202610125140298648",
                "招商银行信用卡（9063）",
                "9063",
            ),
            # 同一行里支付方式后面直接拼了优惠/单号
            (
                base + "支付方式\n零钱 交易单号 4200002345202607121234567890",
                "零钱",
                None,
            ),
            # 后续紧跟随机立减 / 联系方式
            (
                base + "支付方式\n示例银行信用卡（1234）\n已享随机立减0.28元\n联系电话 13812345678",
                "示例银行信用卡（1234）",
                "1234",
            ),
            # 后续紧跟完全未知的普通说明行
            (
                base + "支付方式\n零钱通\n本次交易享免费额度\n订单号\n202608200001",
                "零钱通",
                None,
            ),
            # 真正属于支付方式的合法折行：括号折到下一行，必须完整保留
            (
                base + "付款方式\n支付宝小荷包\n（我们的家庭小荷包）>\n商品说明\n午餐",
                "支付宝小荷包（我们的家庭小荷包）",
                None,
            ),
            # 真正属于支付方式的合法折行：银行卡尾号折到下一行
            (
                base + "支付方式\n招商银行信用卡\n（9063）\n商户单号\n202608200002",
                "招商银行信用卡（9063）",
                "9063",
            ),
        ]
        for raw_text, expected_method, expected_last4 in cases:
            with self.subTest(expected=expected_method):
                parsed = parse_bill_text(raw_text, source_hint="alipay")
                self.assertEqual(parsed.payment_method, expected_method)
                self.assertEqual(parsed.card_last4, expected_last4)


class RefundParsingTests(unittest.TestCase):
    """付出去又退回的支付账单记净额支出；单独的退款到账页才是收入。"""

    PARTIAL = "\n".join([
        "账单 全部账单",
        "湘西博商新能源有限责任公司",
        "-40.00",
        "退款记录 已退款¥13.10 >",
        "2026年10月6日 21:17:12",
        "当前状态",
        "已退款(¥13.10)",
        "支付时间",
        "2026年10月6日 20:27:49",
        "商品",
        "充电预付费",
        "支付方式",
        "招商银行信用卡(9063)",
        "交易单号",
        "4500000449202610062255000692",
    ])

    def test_partial_refund_is_a_net_outflow(self) -> None:
        parsed = parse_bill_text(self.PARTIAL, source_hint="wechat")

        self.assertEqual(parsed.direction, "outflow")
        self.assertEqual(parsed.amount, 26.9)
        self.assertEqual(parsed.status, "partially_refunded")

    def test_paid_at_uses_payment_time_not_refund_time(self) -> None:
        parsed = parse_bill_text(self.PARTIAL, source_hint="wechat")

        self.assertEqual(parsed.paid_at, "2026-10-06T20:27:49")

    def test_full_refund_nets_to_zero_without_becoming_income(self) -> None:
        text = self.PARTIAL.replace("已退款¥13.10", "已全额退款").replace("已退款(¥13.10)", "已全额退款")
        parsed = parse_bill_text(text, source_hint="wechat")

        self.assertEqual(parsed.direction, "outflow")
        self.assertEqual(parsed.amount, 0.0)
        self.assertEqual(parsed.status, "refunded")
        self.assertNotIn("missing_amount", parsed.parse_warnings)

    def test_refund_receipt_with_plus_sign_is_income(self) -> None:
        text = "\n".join(["退款详情", "+89.00", "退款成功", "退款时间", "2026年10月7日 10:00:00", "商品", "淘宝退款"])
        parsed = parse_bill_text(text, source_hint="alipay")

        self.assertEqual(parsed.direction, "inflow")
        self.assertEqual(parsed.amount, 89.0)


if __name__ == "__main__":
    unittest.main()
