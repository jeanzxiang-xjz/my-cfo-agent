"""口述/对话记账全链路测试：WAV 解码、可插拔 ASR、草稿抽取、幂等入账与账后点评。"""

from __future__ import annotations

import io
import json
import math
import os
import sqlite3
import struct
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from cfo_agent_poc import asr_providers, bill_store, category_catalog

WEB_APP_DIR = Path(__file__).resolve().parents[1] / "web_app"
if str(WEB_APP_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_APP_DIR))

import server


def make_sine_wav(
    *,
    duration_sec: float = 1.0,
    sample_rate: int = 16000,
    amplitude: float = 0.25,
    channels: int = 1,
) -> bytes:
    frame_count = int(duration_sec * sample_rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(frame_count):
            val = int(max(-1.0, min(1.0, amplitude * math.sin(2 * math.pi * 440.0 * i / sample_rate))) * 32767)
            sample_bytes = struct.pack("<h", val)
            frames.extend(sample_bytes * channels)
        wf.writeframes(bytes(frames))
    return buf.getvalue()


class ASRProviderTests(unittest.TestCase):
    def test_parse_wav_pcm16_decodes_mono_and_downmixes_stereo(self) -> None:
        mono_wav = make_sine_wav(duration_sec=0.6, sample_rate=16000, channels=1)
        samples, sr = asr_providers.parse_wav_pcm16(mono_wav)
        self.assertEqual(sr, 16000)
        self.assertEqual(len(samples), 9600)

        stereo_wav = make_sine_wav(duration_sec=0.5, sample_rate=24000, channels=2)
        st_samples, st_sr = asr_providers.parse_wav_pcm16(stereo_wav)
        self.assertEqual(st_sr, 24000)
        self.assertEqual(len(st_samples), 12000)

    def test_parse_wav_rejects_empty_short_or_silent_audio(self) -> None:
        with self.assertRaises(asr_providers.ASRError) as empty_ctx:
            asr_providers.parse_wav_pcm16(b"")
        self.assertEqual(empty_ctx.exception.code, "empty_audio")

        too_short = make_sine_wav(duration_sec=0.1)
        with self.assertRaises(asr_providers.ASRError) as short_ctx:
            asr_providers.parse_wav_pcm16(too_short)
        self.assertEqual(short_ctx.exception.code, "audio_too_short")

        silent = make_sine_wav(duration_sec=0.8, amplitude=0.0)
        with self.assertRaises(asr_providers.ASRError) as silent_ctx:
            asr_providers.parse_wav_pcm16(silent)
        self.assertEqual(silent_ctx.exception.code, "silent_audio")

    def test_clean_transcript_strips_sensevoice_tags(self) -> None:
        raw = "<|zh|><|NEUTRAL|><|Speech|><|withitn|>  我吃肯德基花了58元。  "
        self.assertEqual(asr_providers.clean_transcript(raw), "我吃肯德基花了58元。")

    def test_sherpa_provider_transcribes_via_sensevoice_recognizer(self) -> None:
        fake_stream = SimpleNamespace(
            accept_waveform=MagicMock(),
            result=SimpleNamespace(text="<|zh|><|Speech|>吃德天顺花了46块钱。"),
        )
        fake_recognizer = SimpleNamespace(
            create_stream=MagicMock(return_value=fake_stream),
            decode_stream=MagicMock(),
        )
        wav = make_sine_wav(duration_sec=0.8)
        with (
            patch.dict(os.environ, {"CFO_ASR_PROVIDER": "sherpa"}, clear=False),
            patch.object(asr_providers, "_sherpa_recognizer", return_value=fake_recognizer),
        ):
            text = asr_providers.transcribe_wav(wav)

        self.assertEqual(text, "吃德天顺花了46块钱。")
        fake_stream.accept_waveform.assert_called_once()
        fake_recognizer.decode_stream.assert_called_once_with(fake_stream)

    def test_api_provider_posts_multipart_wav(self) -> None:
        wav = make_sine_wav(duration_sec=0.8)
        captured_req = {}

        class FakeResp:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self) -> bytes:
                return json.dumps({"text": "话费充值100元"}).encode("utf-8")

        def fake_urlopen(req, timeout=0):
            captured_req["url"] = req.full_url
            captured_req["auth"] = req.headers.get("Authorization")
            captured_req["ctype"] = req.headers.get("Content-type")
            captured_req["body"] = req.data
            return FakeResp()

        with (
            patch.dict(
                os.environ,
                {
                    "CFO_ASR_PROVIDER": "api",
                    "CFO_ASR_API_KEY": "sk-test-free",
                    "CFO_ASR_BASE_URL": "https://api.siliconflow.cn/v1",
                    "CFO_ASR_MODEL": "FunAudioLLM/SenseVoiceSmall",
                },
                clear=False,
            ),
            patch("urllib.request.urlopen", side_effect=fake_urlopen),
        ):
            text = asr_providers.transcribe_wav(wav)

        self.assertEqual(text, "话费充值100元")
        self.assertEqual(captured_req["url"], "https://api.siliconflow.cn/v1/audio/transcriptions")
        self.assertEqual(captured_req["auth"], "Bearer sk-test-free")
        self.assertIn("multipart/form-data", captured_req["ctype"])
        self.assertIn(b"FunAudioLLM/SenseVoiceSmall", captured_req["body"])


class OralBookkeepingFlowTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "cfo.sqlite"
        conn = sqlite3.connect(self.db_path)
        try:
            bill_store.ensure_bill_tables(conn)
            category_catalog.ensure_category_tables(conn)
            conn.commit()
        finally:
            conn.close()

        self.patches = [
            patch.object(bill_store, "APP_DB", self.db_path),
            patch.object(server, "DEMO_MODE", False),
        ]
        for item in self.patches:
            item.start()
        self.ledger_ctx = server.use_ledger(server.Ledger(self.db_path.parent, db_file=self.db_path))
        self.ledger_ctx.__enter__()

    def tearDown(self) -> None:
        self.ledger_ctx.__exit__(None, None, None)
        for item in self.patches:
            item.stop()
        self.temp_dir.cleanup()

    def test_local_spoken_parser_handles_colloquial_chinese_and_multi_bills(self) -> None:
        d1 = server.parse_spoken_bill_locally("我吃德天顺花了46块钱。")
        self.assertEqual(len(d1), 1)
        self.assertEqual(d1[0]["amount"], 46.0)
        self.assertEqual(d1[0]["merchant"], "德天顺")
        self.assertEqual(d1[0]["direction"], "outflow")

        d2 = server.parse_spoken_bill_locally("刚喝喜茶花了19块5")
        self.assertEqual(len(d2), 1)
        self.assertEqual(d2[0]["amount"], 19.5)
        self.assertEqual(d2[0]["category"], "coffee_tea")

        d3 = server.parse_spoken_bill_locally("午饭吃了三十八块五")
        self.assertEqual(len(d3), 1)
        self.assertEqual(d3[0]["amount"], 38.5)

        d4 = server.parse_spoken_bill_locally("收到闲鱼退款120元")
        self.assertEqual(len(d4), 1)
        self.assertEqual(d4[0]["direction"], "inflow")
        self.assertEqual(d4[0]["category"], "refund")

        multi = server.parse_spoken_bill_locally("早饭包子花了8块，瑞幸咖啡15.5元")
        self.assertEqual(len(multi), 2)
        self.assertEqual([item["amount"] for item in multi], [8.0, 15.5])

        # 查询语句绝不能被误判为记账草稿
        self.assertEqual(server.parse_spoken_bill_locally("我今天花了多少钱？"), [])
        self.assertEqual(server.parse_spoken_bill_locally("分析一下本周外卖消费"), [])

    def test_draft_normalization_ignores_dirty_alias_and_uses_merchant_memory(self) -> None:
        conn = sqlite3.connect(self.db_path)
        try:
            # 模拟历史遗留脏别名：口述草稿绝不能再读取 merchant_alias 篡改用户原话里的商户名
            conn.execute(
                "insert into merchant_alias (alias_key, alias, merchant, updated_at) values (?, ?, ?, ?)",
                ("肯德基", "肯德基", "历史脏别名错误店铺", "2026-12-01T00:00:00"),
            )
            bill_store.remember_merchant_classification(
                conn,
                merchant="德天顺",
                category="food_delivery",
                thing="涮羊肉",
                confidence=1.0,
                source="manual_override",
            )
            conn.commit()
        finally:
            conn.close()

        untouched = server.normalize_transaction_draft(
            {"amount": 58, "merchant": "肯德基", "category": "food_delivery"},
            raw_text="吃肯德基花了58",
        )
        self.assertEqual(untouched["merchant"], "肯德基")

        memorized = server.normalize_transaction_draft(
            {"amount": 128, "merchant": "德天顺", "category": "uncategorized"},
            raw_text="吃德天顺花了128",
        )
        self.assertEqual(memorized["category"], "food_delivery")
        self.assertEqual(memorized["thing"], "涮羊肉")

    def test_call_deepseek_fast_paths_pure_draft_tool_call_in_single_round(self) -> None:
        api_calls = []

        class FakeDeepSeekResp:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self) -> bytes:
                return json.dumps({
                    "model": "deepseek-chat",
                    "choices": [
                        {
                            "finish_reason": "tool_calls",
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call_draft_1",
                                        "type": "function",
                                        "function": {
                                            "name": "propose_transaction_draft",
                                            "arguments": json.dumps({
                                                "amount": 58,
                                                "direction": "outflow",
                                                "merchant": "肯德基",
                                                "thing": "晚餐套餐",
                                                "category": "food_delivery",
                                                "paid_at": "2026-12-11T23:05:00",
                                            }),
                                        },
                                    }
                                ],
                            },
                        }
                    ],
                }).encode("utf-8")

        def fake_urlopen(req, timeout=0):
            api_calls.append(req)
            return FakeDeepSeekResp()

        with (
            patch.dict(os.environ, {"DEEPSEEK_API_KEY": "sk-test"}, clear=False),
            patch("urllib.request.urlopen", side_effect=fake_urlopen),
        ):
            res = server.call_deepseek("我吃肯德基花了58。", "today", [], {"day": 100}, voice_entry=True)

        self.assertTrue(res["ok"])
        self.assertEqual(len(api_calls), 1, "纯记账工具调用应在一轮内直接返回草稿卡片")
        self.assertEqual(len(res["drafts"]), 1)
        draft = res["drafts"][0]
        self.assertEqual(draft["merchant"], "肯德基")
        self.assertEqual(draft["amount"], 58.0)
        self.assertEqual(draft["source"], "voice_chat")

    def test_create_manual_transaction_persists_idempotently_and_generates_post_comment(self) -> None:
        payload = {
            "draft_id": "draft_abc123",
            "source": "voice_chat",
            "raw_text": "深夜吃肯德基花了58。",
            "fields": {
                "amount": 58,
                "direction": "outflow",
                "paid_at": "2026-12-12T23:10:00",
                "merchant": "肯德基",
                "thing": "炸鸡桶",
                "category": "food_delivery",
                "payment_app": "wechat",
            },
        }
        created = server.create_manual_transaction(payload)
        self.assertTrue(created["ok"])
        self.assertTrue(created["created"])
        self.assertEqual(created["ocr_text"], "深夜吃肯德基花了58。")
        tx = created["transaction"]
        self.assertEqual(tx["source"], "voice_chat")
        self.assertEqual(tx["amount"], 58.0)
        self.assertTrue(tx["analysis_eligible"])

        # 同一张卡片重复点击确认不应产生重复入账
        duplicate = server.create_manual_transaction(payload)
        self.assertTrue(duplicate["ok"])
        self.assertFalse(duplicate["created"])
        self.assertEqual(duplicate["transaction"]["transaction_uid"], tx["transaction_uid"])

        snapshot = server.build_payload()
        self.assertEqual(len(snapshot["transactions"]), 1)
        self.assertEqual(snapshot["transactions"][0]["source"], "voice_chat")

        # 账后简短点评（无 API Key 时走真实统计兜底）
        with patch.dict(os.environ, {"DEEPSEEK_API_KEY": ""}, clear=False):
            comment_res = server.generate_post_entry_comment(tx, {"day": 100})
        self.assertTrue(comment_res["ok"])
        self.assertIn("58.00", comment_res["comment"])
        self.assertIn("第 1 笔", comment_res["comment"])

        # 泛化兜底词与平台壳子入账时应标记非 ok 质量，且绝不污染 merchant_category_memory
        generic_created = server.create_manual_transaction({
            "draft_id": "draft_generic_1",
            "source": "voice_chat",
            "raw_text": "今天花了30块",
            "fields": {
                "amount": 30,
                "direction": "outflow",
                "paid_at": "2026-12-12T14:00:00",
                "merchant": "日常消费",
                "thing": "日常消费",
                "category": "groceries",
            },
        })
        self.assertTrue(generic_created["ok"])
        platform_created = server.create_manual_transaction({
            "draft_id": "draft_platform_1",
            "source": "voice_chat",
            "raw_text": "美团平台商户花了22块",
            "fields": {
                "amount": 22,
                "direction": "outflow",
                "paid_at": "2026-12-12T15:00:00",
                "merchant": "美团平台商户",
                "thing": "午饭",
                "category": "food_delivery",
            },
        })
        self.assertTrue(platform_created["ok"])

        conn = sqlite3.connect(self.db_path)
        try:
            qualities = dict(
                conn.execute("select merchant, merchant_quality from transactions").fetchall()
            )
            memorized_merchants = {
                row[0] for row in conn.execute("select merchant from merchant_category_memory").fetchall()
            }
        finally:
            conn.close()
        self.assertEqual(qualities["肯德基"], "ok")
        self.assertEqual(qualities["日常消费"], "heuristic")
        self.assertEqual(qualities["美团平台商户"], "platform")
        self.assertIn("肯德基", memorized_merchants)
        self.assertNotIn("日常消费", memorized_merchants)
        self.assertNotIn("美团平台商户", memorized_merchants)

    def test_create_manual_transaction_respects_demo_readonly(self) -> None:
        with patch.object(server, "DEMO_MODE", True):
            res = server.create_manual_transaction({
                "fields": {
                    "amount": 25,
                    "direction": "outflow",
                    "paid_at": "2026-12-12T12:00:00",
                    "merchant": "瑞幸咖啡",
                    "category": "coffee_tea",
                }
            })
        self.assertFalse(res["ok"])
        self.assertEqual(res["code"], "demo_readonly")


if __name__ == "__main__":
    unittest.main()
