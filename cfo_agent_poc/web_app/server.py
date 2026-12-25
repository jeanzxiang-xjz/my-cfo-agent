from __future__ import annotations

import argparse
import hashlib
import html
import http.cookies
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import statistics
import sys
import threading
import urllib.error
import urllib.request
import uuid
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from generate_snapshot import build_payload as build_snapshot_payload, correction_fields
from chat_cards import synthesize_chat_cards


WEB_DIR = Path(__file__).resolve().parent
ROOT_DIR = WEB_DIR.parents[0]
FRONTEND_DIR = WEB_DIR / "dist" if (WEB_DIR / "dist" / "index.html").exists() else WEB_DIR


def load_env_file(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file(ROOT_DIR / ".env")
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from tenancy import Ledger, current_ledger, use_ledger
from accounts import AccountError, AccountStore, LoginThrottle, default_home
from ledger_time import ledger_now, ledger_now_iso, ledger_tz_name

DEMO_MODE = os.environ.get("CFO_DEMO") == "1"
# 演示模式免登录、只读，固定读 cfo_agent_poc 下的演示库（CFO_DB_PATH 可另指）
DEMO_LEDGER = Ledger(
    ROOT_DIR,
    display_name="演示用户",
    db_file=Path(os.environ["CFO_DB_PATH"]) if os.environ.get("CFO_DB_PATH") else ROOT_DIR / "data" / "cfo-demo.sqlite",
)
# 平台库和所有用户账本都在 CFO_HOME 下：platform.sqlite + tenants/<user_id>/
ACCOUNTS = AccountStore(default_home())
LOGIN_THROTTLE = LoginThrottle()
# 链路耗时追踪。默认关闭：这些日志会把工具调用参数打到标准输出，
# 而参数里带着用户的查询内容，不该在别人跑这个项目时默认刷屏。
DEBUG_TRACE = os.environ.get("CFO_DEBUG") == "1"

import asr_providers
import capture_queue
import ocr_providers
from asr_providers import ASRError
from bill_classifier import classify_locally
from capture_queue import CaptureRejected, CaptureWorker
from bill_store import (
    capture_overrides,
    ensure_bill_tables,
    merchant_memory_result,
    merchant_quality,
    remember_merchant_classification,
)
from classification_service import settle_stuck_transactions, start_background_enrichment
from custom_prompts import (
    create_prompt,
    delete_prompt,
    ensure_prompt_tables,
    list_prompts,
    patch_prompt,
    set_prompt_order,
)
from category_catalog import (
    CategoryError,
    category_labels,
    category_version,
    create_category,
    delete_category,
    ensure_category_tables,
    get_catalog,
    patch_category,
    set_primary_order,
)

PROMPT_PATH = ROOT_DIR / "prompts" / "cfo_system_prompt.md"
PROFILE_REPORT_PROMPT_PATH = ROOT_DIR / "prompts" / "profile_report_prompt.md"
PROFILE_REPORT_VERSION = "profile-v5"
DEEPSEEK_BASE_URL = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/")
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-v4-flash")
DEEPSEEK_THINKING = os.environ.get("DEEPSEEK_THINKING", "disabled")
DEEPSEEK_REASONING_EFFORT = os.environ.get("DEEPSEEK_REASONING_EFFORT", "high")
CHAT_TIMEOUT_SECONDS = float(os.environ.get("CFO_CHAT_TIMEOUT_SECONDS", "45"))
PROFILE_REPORT_TIMEOUT_SECONDS = float(os.environ.get("CFO_PROFILE_REPORT_TIMEOUT_SECONDS", "90"))
MAX_CONTEXT_TRANSACTIONS = 40
# 截图直传：上传体积上限、请求里同步等识别结果的最长时间、后台识别并发数
MAX_UPLOAD_BYTES = int(os.environ.get("CFO_MAX_UPLOAD_BYTES", str(15 * 1024 * 1024)))
# 被拒的上传最多读掉这么多再回话，好让手机收到提示；再大就直接断开
UPLOAD_DRAIN_LIMIT = 2 * MAX_UPLOAD_BYTES
CAPTURE_WAIT_SECONDS = float(os.environ.get("CFO_CAPTURE_WAIT_SECONDS", "8"))
CAPTURE_CONCURRENCY = int(os.environ.get("CFO_CAPTURE_CONCURRENCY", "2"))
# 对外访问地址，写进快捷指令的上传地址就从这里来；留空则按请求的 Host 推断
PUBLIC_BASE_URL = os.environ.get("CFO_PUBLIC_BASE_URL", "").strip().rstrip("/")
# 「记一笔」快捷指令的 iCloud 分享链接，配置后账户页会给出一键安装入口
SHORTCUT_INSTALL_URL = os.environ.get("CFO_SHORTCUT_URL", "").strip()
# 同一账户 10 分钟内最多上传 60 张，防止快捷指令被误设成循环或密钥泄露后被刷
UPLOAD_LIMIT = LoginThrottle(max_failures=60, window_seconds=600)
AUTH_COOKIE_NAME = "cfo_session"
SESSION_MAX_AGE_SECONDS = 30 * 24 * 3600
MAX_REQUEST_BODY_BYTES = int(os.environ.get("CFO_MAX_REQUEST_BODY_BYTES", "12000"))
MAX_CHAT_MESSAGE_CHARS = int(os.environ.get("CFO_MAX_CHAT_MESSAGE_CHARS", "600"))
CLASSIFICATION_TIMEOUT_SECONDS = float(os.environ.get("CFO_CLASSIFICATION_TIMEOUT_SECONDS", "12"))
ANALYSIS_ELIGIBLE_SQL = (
    "paid_at IS NOT NULL AND amount IS NOT NULL AND amount > 0 "
    "AND merchant IS NOT NULL AND TRIM(merchant) != ''"
)
READY_FOOD_DRINK_CATEGORIES = {"food_delivery", "coffee_tea", "bakery"}
FOOD_PATTERN_RULES = (
    {
        "key": "barbecue_grill",
        "label": "烧烤/烤串线索",
        "keywords": ("烧烤", "烤串", "串串", "烤肉", "炭火烤", "烤翅", "烧肉"),
    },
    {
        "key": "fried_fast_food",
        "label": "炸物/快餐线索",
        "keywords": (
            "炸鸡", "炸串", "汉堡", "薯条", "披萨", "方便面", "泡面", "鸡柳",
            "肯德基", "麦当劳", "汉堡王", "华莱士",
        ),
    },
    {
        "key": "sweet_drinks_desserts",
        "label": "甜饮/甜品线索",
        "keywords": (
            "奶茶", "果茶", "可乐", "汽水", "冰淇淋", "甜品", "蛋糕", "沪上阿姨",
            "果呀呀", "喜茶", "奈雪", "茶百道", "古茗", "蜜雪冰城", "益禾堂", "一点点",
        ),
    },
    {
        "key": "rich_flavor_takeout",
        "label": "重口外食线索",
        "keywords": (
            "盖码饭", "拌饭", "小炒", "黄焖鸡", "辣椒炒肉", "海底捞", "湘菜",
            "炒肉", "鸡柳", "抓饭", "泡面",
        ),
    },
)

TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "query_spending_summary",
            "description": (
                "按时间区间查询支出汇总统计。支持按分类、消费时段、日、周、月聚合。"
                "用于回答花了多少、哪个分类最多、对比两个时段、哪些商户反复出现等问题。"
                "可多次调用以对比不同时段（如本月 vs 上月）。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "start_date": {
                        "type": "string",
                        "description": "查询开始日期（含），格式 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM:SS",
                    },
                    "end_date": {
                        "type": "string",
                        "description": "查询结束日期（不含），格式 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM:SS",
                    },
                    "group_by": {
                        "type": "string",
                        "enum": ["category", "merchant", "time_slot", "day", "week", "month"],
                        "description": (
                            "聚合维度。不传只返回总计；category 按分类拆分；merchant 按商户拆分（按金额取前 40 家，"
                            "含笔数，可用来找反复出现的开销）；time_slot 按早餐前/白天/晚间/深夜拆分；day/week/month 按日期拆分。"
                        ),
                    },
                },
                "required": ["start_date", "end_date"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "query_lifestyle_health_signals",
            "description": (
                "按时间区间提取饮食付款时段、夜间餐饮，以及烧烤、炸物快餐、甜饮甜品等消费线索。"
                "用于消费分析中推测作息与饮食习惯。返回的是账单线索而非医学结论。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "start_date": {
                        "type": "string",
                        "description": "查询开始日期（含），格式 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM:SS",
                    },
                    "end_date": {
                        "type": "string",
                        "description": "查询结束日期（不含），格式 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM:SS",
                    },
                },
                "required": ["start_date", "end_date"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_transactions",
            "description": "搜索具体的账单记录。用于查找某笔交易、某商户的消费记录、最大单笔等需要查看原始记录的问题。",
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {
                        "type": "string",
                        "description": "关键词，模糊匹配商户名(merchant)、商品说明(product)或品类描述(thing)",
                    },
                    "category": {
                        "type": "string",
                        "description": "按分类过滤，如 food_delivery、coffee_tea、transport 等",
                    },
                    "start_date": {"type": "string", "description": "开始日期（含），格式 YYYY-MM-DD"},
                    "end_date": {"type": "string", "description": "结束日期（不含），格式 YYYY-MM-DD"},
                    "min_amount": {"type": "number", "description": "最小金额（元）"},
                    "max_amount": {"type": "number", "description": "最大金额（元）"},
                    "limit": {
                        "type": "integer",
                        "description": "返回条数上限，默认 20，最大 50",
                        "default": 20,
                    },
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_transaction_draft",
            "description": (
                "当用户口述或输入一笔新账单（如“吃肯德基花了58”“昨晚打车32”“话费充值100”“收到退款50”）时，"
                "提取结构化账单草稿供用户在界面卡片二次确认。此工具不会直接写库，一句话含多笔消费可多次调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "amount": {
                        "type": "number",
                        "description": "交易金额（元，正数；若用户未提具体金额传 0）",
                    },
                    "direction": {
                        "type": "string",
                        "enum": ["outflow", "inflow"],
                        "description": "支出填 outflow；收入、收款、退款到账填 inflow",
                    },
                    "merchant": {
                        "type": "string",
                        "description": "商户或品牌名称（如“肯德基”“滴滴出行”；未提店名时填简短消费对象或场景，如“早餐”“话费充值”）",
                    },
                    "thing": {
                        "type": "string",
                        "description": "具体消费内容或商品名（12 字以内，如“炸鸡”“拿铁”“打车”）",
                    },
                    "category": {
                        "type": "string",
                        "description": "分类 ID，优先从 enabled_category_catalog 中选择最匹配的 id（如 food_delivery、coffee_tea、transport）",
                    },
                    "paid_at": {
                        "type": "string",
                        "description": "交易时间，ISO 格式 YYYY-MM-DDTHH:MM:SS（按上下文 now 换算相对时间；未提时间则填 now）",
                    },
                    "payment_app": {
                        "type": "string",
                        "enum": ["", "wechat", "alipay"],
                        "description": "仅在用户明确提到微信或支付宝时填写 wechat / alipay，否则传空串",
                    },
                },
                "required": ["amount", "merchant", "category"],
            },
        },
    },
]
AUTH_PAGE = """<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#0a0e0d" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <meta name="apple-mobile-web-app-title" content="Jeanz CFO" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Jeanz CFO · {title}</title>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <link rel="apple-touch-icon" sizes="167x167" href="/apple-touch-icon-167x167.png" />
    <link rel="apple-touch-icon" sizes="152x152" href="/apple-touch-icon-152x152.png" />
    <link rel="apple-touch-icon" sizes="120x120" href="/apple-touch-icon-120x120.png" />
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
    <link rel="shortcut icon" href="/favicon.ico" />
    <style>
      /* 与 web_app/styles.css 使用同一套墨绿中性色 + 玉色强调色 */
      :root {
        color-scheme: dark;
        --ink-0: #070a09;
        --ink-1: #0a0e0d;
        --ink-2: #0f1413;
        --ink-3: #141a18;
        --line: #202a27;
        --line-strong: #2b3733;
        --text: #d7dedb;
        --text-strong: #f1f5f3;
        --muted: #8a9793;
        --muted-dim: #75837f;
        --jade-7: #3bb48d;
        --jade-8: #58cda4;
        --jade-line: #23453b;
        --rose-8: #e58379;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: max(24px, env(safe-area-inset-top)) 24px max(24px, env(safe-area-inset-bottom));
        background:
          radial-gradient(120% 80% at 88% -10%, rgba(46, 158, 123, 0.1), transparent 58%),
          linear-gradient(180deg, var(--ink-1), var(--ink-0));
        color: var(--text);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
          "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
        font-size: 14.5px;
        line-height: 1.65;
      }
      main {
        width: min(400px, 100%);
        padding: 32px;
        border: 1px solid var(--line);
        border-radius: 22px;
        background: var(--ink-2);
        box-shadow:
          0 10px 24px rgba(3, 6, 5, 0.46),
          0 56px 110px -28px rgba(3, 6, 5, 0.78),
          inset 0 1px 0 rgba(255, 255, 255, 0.04);
      }
      .mark {
        display: block;
        width: 36px;
        height: 36px;
        margin-bottom: 22px;
        border-radius: 10px;
        border: 1px solid var(--line-strong);
        background: var(--ink-3);
        object-fit: cover;
      }
      h1 {
        margin: 0 0 6px;
        color: var(--text-strong);
        font-size: 22px;
        font-weight: 600;
        letter-spacing: -0.018em;
      }
      .lede { margin: 0 0 26px; color: var(--muted); font-size: 13px; }
      label {
        display: block;
        margin-bottom: 7px;
        color: var(--muted);
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.05em;
      }
      input {
        width: 100%;
        height: 44px;
        padding: 0 14px;
        border: 1px solid var(--line);
        border-radius: 10px;
        background: var(--ink-1);
        color: var(--text-strong);
        font: inherit;
        font-size: 16px;
        outline: 0;
        transition: border-color 200ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 200ms cubic-bezier(0.16, 1, 0.3, 1);
      }
      input:focus {
        border-color: var(--jade-line);
        box-shadow: 0 0 0 3px rgba(46, 158, 123, 0.12);
      }
      button {
        width: 100%;
        height: 44px;
        margin-top: 14px;
        border: 0;
        border-radius: 10px;
        background: var(--jade-8);
        color: var(--ink-0);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: background 200ms cubic-bezier(0.16, 1, 0.3, 1), transform 120ms;
      }
      button:hover { background: #93e4c4; }
      button:active { transform: translateY(1px); }
      button:focus-visible {
        outline: 0;
        box-shadow: 0 0 0 2px var(--ink-2), 0 0 0 4px var(--jade-7);
      }
      .error:not(:empty) {
        margin-top: 14px;
        padding: 9px 12px;
        border: 1px solid #b8564b;
        border-radius: 10px;
        background: #241110;
        color: var(--rose-8);
        font-size: 13px;
      }
      .field + .field { margin-top: 14px; }
      .hint { margin: 6px 0 0; color: var(--muted-dim); font-size: 11.5px; }
      .switch { margin: 18px 0 0; color: var(--muted); font-size: 13px; text-align: center; }
      .switch a { color: var(--jade-8); text-decoration: none; }
      .switch a:hover { text-decoration: underline; }
      .foot {
        margin: 22px 0 0;
        padding-top: 18px;
        border-top: 1px solid var(--line);
        color: var(--muted-dim);
        font-size: 11px;
        line-height: 1.6;
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition-duration: 0.01ms !important; }
      }
    </style>
  </head>
  <body>
    <main>
      <img class="mark" src="/apple-touch-icon-120x120.png" alt="" width="36" height="36" aria-hidden="true" />
      <h1>{heading}</h1>
      <p class="lede">{lede}</p>
      <form method="post" action="{action}">
        {fields}
        <button type="submit">{submit}</button>
      </form>
      <div class="error" role="alert">{error}</div>
      <p class="switch">{switch}</p>
      <p class="foot">每个账户的账本单独存放，彼此不可见。</p>
    </main>
  </body>
</html>"""


def _auth_field(name: str, label: str, input_type: str, autocomplete: str, value: str = "", *, hint: str = "", autofocus: bool = False) -> str:
    value_attr = f' value="{html.escape(value)}"' if value and input_type != "password" else ""
    focus_attr = " autofocus" if autofocus else ""
    hint_html = f'<p class="hint">{html.escape(hint)}</p>' if hint else ""
    return (
        f'<div class="field"><label for="{name}">{html.escape(label)}</label>'
        f'<input id="{name}" name="{name}" type="{input_type}" autocomplete="{autocomplete}"{value_attr}{focus_attr} />'
        f"{hint_html}</div>"
    )


def render_auth_page(mode: str, error: str = "", values: dict | None = None, *, needs_invite: bool = True) -> bytes:
    """登录 / 注册页。values 用来在出错时把用户填过的邮箱、称呼带回去（密码不回填）。"""
    values = values or {}
    if mode == "register":
        fields = [
            _auth_field("email", "邮箱", "email", "email", values.get("email", ""), autofocus=True),
            _auth_field("display_name", "称呼", "text", "nickname", values.get("display_name", ""), hint="CFO 会这样称呼你，之后可以改"),
            _auth_field("password", "密码", "password", "new-password", hint="至少 8 位"),
        ]
        if needs_invite:
            fields.append(_auth_field("invite", "邀请码", "text", "off", values.get("invite", "")))
        page = {
            "title": "注册",
            "heading": "创建你的账本",
            "lede": "注册后会得到一个只属于你的账本。" if needs_invite else "你是第一位用户，注册后自动成为管理员。",
            "action": "/api/v1/register",
            "submit": "注册并进入",
            "switch": '已经有账户？<a href="/login">去登录</a>',
        }
    else:
        fields = [
            _auth_field("email", "邮箱", "email", "username", values.get("email", ""), autofocus=True),
            _auth_field("password", "密码", "password", "current-password"),
        ]
        page = {
            "title": "登录",
            "heading": "Jeanz CFO",
            "lede": "登录后查看你的私人财务账本。",
            "action": "/api/v1/login",
            "submit": "进入账本",
            "switch": '还没有账户？<a href="/register">注册</a>',
        }
    body = AUTH_PAGE
    for key, value in page.items():
        body = body.replace("{" + key + "}", value if key == "switch" else html.escape(value))
    return body.replace("{fields}", "\n        ".join(fields)).replace("{error}", html.escape(error)).encode("utf-8")


def parse_form(raw_body: str) -> dict[str, str]:
    parsed = parse_qs(raw_body, keep_blank_values=True)
    return {key: values[0] for key, values in parsed.items() if values}


def parse_paid_at(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def ledger_db() -> Path:
    return current_ledger().db_path


def build_payload() -> dict:
    return build_snapshot_payload(ledger_db())


def is_analysis_eligible(tx: dict) -> bool:
    return not correction_fields(tx)


def start_of_week(value: datetime) -> datetime:
    start = value.replace(hour=0, minute=0, second=0, microsecond=0)
    return start - timedelta(days=start.isoweekday() - 1)


def scoped_transactions(transactions: list[dict], period: str) -> list[dict]:
    # 与前端 scopedTransactions 同口径：以账本时区的"现在"为锚点，并排除时间晚于现在的交易
    now = ledger_now()
    dated = [
        (tx, parse_paid_at(tx.get("paid_at")))
        for tx in transactions
        if tx.get("analysis_eligible", is_analysis_eligible(tx))
    ]
    dated = [(tx, paid_at) for tx, paid_at in dated if paid_at and paid_at <= now]
    if not dated:
        return []

    if period == "today":
        return [tx for tx, paid_at in dated if paid_at.date() == now.date()]
    if period == "week":
        start = start_of_week(now)
        end = start + timedelta(days=7)
        return [tx for tx, paid_at in dated if start <= paid_at < end]
    if period == "month":
        return [tx for tx, paid_at in dated if paid_at.year == now.year and paid_at.month == now.month]
    if period == "year":
        return [tx for tx, paid_at in dated if paid_at.year == now.year]
    return [tx for tx, _ in dated]


def amount_value(tx: dict) -> float:
    amount = abs(float(tx.get("amount") or 0))
    return -amount if tx.get("direction") == "inflow" else amount


def category_summary(transactions: list[dict]) -> list[dict]:
    labels = category_labels(ledger_db())
    grouped: dict[str, dict] = {}
    for tx in transactions:
        category = tx.get("category") or "uncategorized"
        if category not in grouped:
            grouped[category] = {
                "category": category,
                "category_name": labels.get(category, category),
                "amount": 0.0,
                "count": 0,
            }
        grouped[category]["amount"] += max(amount_value(tx), 0)
        grouped[category]["count"] += 1

    return sorted(grouped.values(), key=lambda item: item["amount"], reverse=True)


def sanitized_budgets(value: object) -> dict:
    if not isinstance(value, dict):
        return {}
    result = {}
    for key in ("day", "week", "month"):
        try:
            amount = float(value.get(key, 0))
        except (TypeError, ValueError):
            amount = 0
        if amount > 0:
            result[key] = round(amount, 2)
    return result


def parse_cookies(header: str | None) -> dict[str, str]:
    if not header:
        return {}
    cookies = http.cookies.SimpleCookie()
    try:
        cookies.load(header)
    except http.cookies.CookieError:
        return {}
    return {key: morsel.value for key, morsel in cookies.items()}


def safe_error_message(prefix: str, exc: Exception) -> str:
    return f"{prefix}：{type(exc).__name__}。请检查本机服务日志或配置后重试。"


# 站点品牌图标与 PWA 清单：不含任何用户数据；iOS「添加到主屏幕」和登录页拉取图标时
# 可能不带会话 Cookie，必须在登录拦截之前公开返回，避免被 401/303 拦截而回退成网页截图。
PUBLIC_BRAND_FILES: dict[str, tuple[str, str, str]] = {
    "/apple-touch-icon.png": ("apple-touch-icon.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-precomposed.png": ("apple-touch-icon.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-180x180.png": ("apple-touch-icon.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-180x180-precomposed.png": ("apple-touch-icon.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-167x167.png": ("apple-touch-icon-167x167.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-167x167-precomposed.png": ("apple-touch-icon-167x167.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-152x152.png": ("apple-touch-icon-152x152.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-152x152-precomposed.png": ("apple-touch-icon-152x152.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-120x120.png": ("apple-touch-icon-120x120.png", "image/png", "public, max-age=86400"),
    "/apple-touch-icon-120x120-precomposed.png": ("apple-touch-icon-120x120.png", "image/png", "public, max-age=86400"),
    "/icon-192.png": ("icon-192.png", "image/png", "public, max-age=86400"),
    "/icon-512.png": ("icon-512.png", "image/png", "public, max-age=86400"),
    "/favicon-32x32.png": ("favicon-32x32.png", "image/png", "public, max-age=86400"),
    "/favicon.ico": ("favicon.ico", "image/x-icon", "public, max-age=86400"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json; charset=utf-8", "public, max-age=3600"),
}


def resolve_public_brand_file(path: str) -> tuple[Path, str, str] | None:
    spec = PUBLIC_BRAND_FILES.get(path)
    if spec is None:
        return None
    filename, content_type, cache_control = spec
    for base_dir in (FRONTEND_DIR, WEB_DIR / "public"):
        candidate = base_dir / filename
        if candidate.is_file():
            return candidate, content_type, cache_control
    return None


def is_public_static_path(path: str) -> bool:
    if path.startswith("/assets/"):
        return True
    return path in {
        "/",
        "/index.html",
        "/favicon.ico",
    }


def chat_context(period: str, budgets: dict | None = None) -> dict:
    payload = build_payload()
    transactions = payload.get("transactions", [])
    labels = category_labels(ledger_db())
    selected = scoped_transactions(transactions, period)
    largest = max(selected, key=lambda tx: amount_value(tx), default=None)
    selected_total = sum(amount_value(tx) for tx in selected)
    month = scoped_transactions(transactions, "month")

    return {
        "generated_at": payload.get("generated_at"),
        "selected_period": period,
        "user_budget_config": budgets or {},
        "selected_period_stats": {
            "transaction_count": len(selected),
            "total_spend_cny": round(selected_total, 2),
            "category_summary": category_summary(selected),
            "largest_transaction": largest,
        },
        "month_stats": {
            "transaction_count": len(month),
            "total_spend_cny": round(sum(amount_value(tx) for tx in month), 2),
            "category_summary": category_summary(month),
        },
        "recent_transactions": [
            {**tx, "category_name": labels.get(tx.get("category") or "uncategorized", tx.get("category") or "未分类")}
            for tx in transactions
            if tx.get("analysis_eligible", is_analysis_eligible(tx))
        ][:MAX_CONTEXT_TRANSACTIONS],
    }


def load_system_prompt() -> str:
    if PROMPT_PATH.exists():
        prompt = PROMPT_PATH.read_text(encoding="utf-8").strip()
    else:
        prompt = "你是 {{OWNER_NAME}} 的个人财务 CFO Agent。请基于提供的账本数据，用中文给出简洁、具体、可执行的回答。"
    return prompt.replace("{{OWNER_NAME}}", current_ledger().display_name)


def load_profile_report_prompt() -> str:
    if PROFILE_REPORT_PROMPT_PATH.exists():
        prompt = PROFILE_REPORT_PROMPT_PATH.read_text(encoding="utf-8").strip()
    else:
        prompt = "请根据账本聚合特征生成有趣、克制且有证据的消费人格报告，并只返回 JSON。"
    return prompt.replace("{{OWNER_NAME}}", current_ledger().display_name)


def _profile_outflows() -> list[dict]:
    rows = []
    for tx in build_payload().get("transactions", []):
        if (
            not tx.get("analysis_eligible", is_analysis_eligible(tx))
            or tx.get("direction") == "inflow"
            or tx.get("status") == "failed"
        ):
            continue
        paid_at = parse_paid_at(tx.get("paid_at"))
        try:
            amount = abs(float(tx.get("amount") or 0))
        except (TypeError, ValueError):
            amount = 0
        if paid_at is None or amount <= 0:
            continue
        rows.append({**tx, "_paid_at": paid_at, "_amount": round(amount, 2)})
    return sorted(rows, key=lambda item: (item["_paid_at"], item.get("transaction_uid") or ""))


def build_lifestyle_health_features(transactions: list[dict]) -> dict:
    """把付款时间与餐饮类型组合成可核对的生活健康线索。

    这里不直接判断健康状况：付款时间未必等于进食时间，商户名和商品词也不能
    代替营养成分。函数只负责提供给模型可复核的时段、频次和关键词证据。
    """
    labels = category_labels(ledger_db())
    slots = {
        "breakfast_reference": {"label": "早餐参考时段（5-10点）", "count": 0, "amount_cny": 0.0},
        "lunch_reference": {"label": "午餐参考时段（10-15点）", "count": 0, "amount_cny": 0.0},
        "afternoon": {"label": "下午（15-17点）", "count": 0, "amount_cny": 0.0},
        "dinner_reference": {"label": "晚餐参考时段（17-21点）", "count": 0, "amount_cny": 0.0},
        "late_night": {"label": "夜间（21-次日5点）", "count": 0, "amount_cny": 0.0},
    }
    pattern_groups = {
        rule["key"]: {
            "key": rule["key"],
            "label": rule["label"],
            "count": 0,
            "amount_cny": 0.0,
            "late_night_count": 0,
            "examples": [],
        }
        for rule in FOOD_PATTERN_RULES
    }
    food_rows = []
    late_rows = []
    pattern_matched_indexes: set[int] = set()
    active_days = set()

    for index, tx in enumerate(transactions):
        if tx.get("direction") == "inflow" or tx.get("status") == "failed":
            continue
        paid_at = tx.get("_paid_at")
        if not isinstance(paid_at, datetime):
            paid_at = parse_paid_at(tx.get("paid_at"))
        try:
            amount = abs(float(tx.get("_amount", tx.get("amount", 0)) or 0))
        except (TypeError, ValueError):
            amount = 0
        if paid_at is None or amount <= 0:
            continue

        category = tx.get("category") or "uncategorized"
        merchant = str(tx.get("merchant") or "").strip()
        product = str(tx.get("product") or tx.get("thing") or "").strip()
        searchable = " ".join(part for part in (merchant, product) if part).lower()
        matched_rules = [
            rule
            for rule in FOOD_PATTERN_RULES
            if searchable and any(keyword.lower() in searchable for keyword in rule["keywords"])
        ]
        is_ready_food_drink = category in READY_FOOD_DRINK_CATEGORIES or bool(matched_rules)
        if not is_ready_food_drink:
            continue

        hour = paid_at.hour
        if hour < 5 or hour >= 21:
            slot_key = "late_night"
        elif hour < 10:
            slot_key = "breakfast_reference"
        elif hour < 15:
            slot_key = "lunch_reference"
        elif hour < 17:
            slot_key = "afternoon"
        else:
            slot_key = "dinner_reference"

        row = {
            "paid_at": paid_at.isoformat(timespec="minutes"),
            "merchant": merchant or product or "未知商户",
            "category": labels.get(category, category),
            "amount_cny": round(amount, 2),
        }
        food_rows.append(row)
        active_days.add(paid_at.date().isoformat())
        slots[slot_key]["count"] += 1
        slots[slot_key]["amount_cny"] += amount
        if slot_key == "late_night":
            late_rows.append(row)

        for rule in matched_rules:
            group = pattern_groups[rule["key"]]
            group["count"] += 1
            group["amount_cny"] += amount
            if slot_key == "late_night":
                group["late_night_count"] += 1
            example = merchant or product
            if example and example not in group["examples"] and len(group["examples"]) < 3:
                group["examples"].append(example)
            pattern_matched_indexes.add(index)

    food_count = len(food_rows)
    food_total = round(sum(row["amount_cny"] for row in food_rows), 2)
    for slot in slots.values():
        slot["amount_cny"] = round(slot["amount_cny"], 2)
        slot["count_share_percent"] = round(slot["count"] / food_count * 100, 1) if food_count else 0

    food_type_signals = []
    for group in pattern_groups.values():
        if not group["count"]:
            continue
        group["amount_cny"] = round(group["amount_cny"], 2)
        group["count_share_percent"] = round(group["count"] / food_count * 100, 1) if food_count else 0
        food_type_signals.append(group)
    food_type_signals.sort(key=lambda item: (item["count"], item["amount_cny"]), reverse=True)

    active_day_count = len(active_days)
    if food_count >= 20 and active_day_count >= 10:
        sample_confidence = "较高"
    elif food_count >= 6 and active_day_count >= 3:
        sample_confidence = "中"
    else:
        sample_confidence = "低"

    late_count = len(late_rows)
    return {
        "ready_food_drink_payment_count": food_count,
        "ready_food_drink_total_cny": food_total,
        "active_day_count": active_day_count,
        "sample_confidence": sample_confidence,
        "payment_time_distribution": list(slots.values()),
        "late_food_drink_payments": {
            "count": late_count,
            "amount_cny": round(sum(row["amount_cny"] for row in late_rows), 2),
            "count_share_percent": round(late_count / food_count * 100, 1) if food_count else 0,
            "examples": late_rows[-4:],
        },
        "food_type_signals": food_type_signals,
        "potential_less_balanced_food_share": {
            "matched_transaction_count": len(pattern_matched_indexes),
            "count_share_percent": round(len(pattern_matched_indexes) / food_count * 100, 1) if food_count else 0,
            "note": "仅按商户/商品关键词识别烧烤、炸物快餐、甜饮甜品和重口外食线索，不等同于营养成分判断。",
        },
        "inference_limits": [
            "付款时间不等于实际进食、入睡或起床时间。",
            "外卖、商户名称和商品关键词只能提供饮食线索，不能直接定义为垃圾食品。",
        ],
    }


def profile_ledger_fingerprint(
    transactions: list[dict] | None = None, *, catalog_version: int = 1
) -> str:
    rows = transactions if transactions is not None else _profile_outflows()
    material = [
        {
            "uid": tx.get("transaction_uid") or "",
            "paid_at": tx.get("paid_at") or "",
            "amount": tx.get("_amount", 0),
            "merchant": tx.get("merchant") or "",
            "product": tx.get("product") or tx.get("thing") or "",
            "category": tx.get("category") or "uncategorized",
            "status": tx.get("status") or "",
            "classification_status": tx.get("classification_status") or "",
        }
        for tx in rows
    ]
    encoded = json.dumps(
        {"catalog_version": catalog_version, "transactions": material},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def build_profile_features(transactions: list[dict] | None = None) -> dict:
    rows = transactions if transactions is not None else _profile_outflows()
    labels = category_labels(ledger_db())
    if not rows:
        return {
            "coverage": {"start_date": None, "end_date": None, "transaction_count": 0, "total_outflow_cny": 0, "active_days": 0, "active_months": 0},
            "amount_profile": {"average_cny": 0, "median_cny": 0, "max_single_cny": 0},
            "categories": [],
            "merchants": [],
            "weekday_distribution": [],
            "time_distribution": [],
            "monthly_distribution": [],
            "representative_transactions": [],
            "lifestyle_health_features": build_lifestyle_health_features([]),
        }

    category_groups: dict[str, dict] = {}
    merchant_groups: dict[str, dict] = {}
    weekday_groups = {label: {"label": label, "amount_cny": 0.0, "count": 0} for label in ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]}
    time_groups = {
        "早餐前": {"label": "早餐前（0-8点）", "amount_cny": 0.0, "count": 0},
        "白天": {"label": "白天（8-18点）", "amount_cny": 0.0, "count": 0},
        "晚间": {"label": "晚间（18-22点）", "amount_cny": 0.0, "count": 0},
        "深夜": {"label": "深夜（22-24点）", "amount_cny": 0.0, "count": 0},
    }
    monthly_groups: dict[str, dict] = {}
    active_days = set()
    amounts = []

    for tx in rows:
        paid_at = tx["_paid_at"]
        amount = tx["_amount"]
        amounts.append(amount)
        active_days.add(paid_at.date().isoformat())

        category = tx.get("category") or "uncategorized"
        category_item = category_groups.setdefault(category, {
            "key": category,
            "label": labels.get(category, category),
            "amount_cny": 0.0,
            "count": 0,
        })
        category_item["amount_cny"] += amount
        category_item["count"] += 1

        merchant = (tx.get("merchant") or tx.get("product") or tx.get("thing") or "").strip()
        if merchant:
            merchant_item = merchant_groups.setdefault(merchant, {
                "merchant": merchant,
                "category": labels.get(category, category),
                "amount_cny": 0.0,
                "count": 0,
            })
            merchant_item["amount_cny"] += amount
            merchant_item["count"] += 1

        weekday_item = weekday_groups[list(weekday_groups)[paid_at.weekday()]]
        weekday_item["amount_cny"] += amount
        weekday_item["count"] += 1

        hour = paid_at.hour
        time_key = "早餐前" if hour < 8 else "白天" if hour < 18 else "晚间" if hour < 22 else "深夜"
        time_groups[time_key]["amount_cny"] += amount
        time_groups[time_key]["count"] += 1

        month_key = paid_at.strftime("%Y-%m")
        month_item = monthly_groups.setdefault(month_key, {"month": month_key, "amount_cny": 0.0, "count": 0})
        month_item["amount_cny"] += amount
        month_item["count"] += 1

    total = round(sum(amounts), 2)

    def finalize(items: list[dict], limit: int | None = None, key: str = "amount_cny") -> list[dict]:
        ordered = sorted(items, key=lambda item: (item.get(key, 0), item.get("count", 0)), reverse=True)
        if limit is not None:
            ordered = ordered[:limit]
        for item in ordered:
            if "amount_cny" in item:
                item["amount_cny"] = round(item["amount_cny"], 2)
                item["share_percent"] = round(item["amount_cny"] / total * 100, 1) if total else 0
        return ordered

    top_merchants = finalize(list(merchant_groups.values()), 10)
    largest_rows = sorted(rows, key=lambda item: item["_amount"], reverse=True)[:6]
    representative = []
    seen_uids = set()
    for tx in largest_rows:
        uid = tx.get("transaction_uid") or f"{tx.get('paid_at')}-{tx.get('_amount')}"
        if uid in seen_uids:
            continue
        seen_uids.add(uid)
        representative.append({
            "paid_at": tx.get("paid_at"),
            "merchant": tx.get("merchant") or tx.get("product") or tx.get("thing") or "未知商户",
            "category": labels.get(tx.get("category") or "uncategorized", tx.get("category") or "未分类"),
            "amount_cny": tx["_amount"],
        })

    return {
        "coverage": {
            "start_date": rows[0]["_paid_at"].date().isoformat(),
            "end_date": rows[-1]["_paid_at"].date().isoformat(),
            "transaction_count": len(rows),
            "total_outflow_cny": total,
            "active_days": len(active_days),
            "active_months": len(monthly_groups),
        },
        "amount_profile": {
            "average_cny": round(statistics.fmean(amounts), 2),
            "median_cny": round(statistics.median(amounts), 2),
            "max_single_cny": round(max(amounts), 2),
        },
        "categories": finalize(list(category_groups.values()), 10),
        "merchants": top_merchants,
        "weekday_distribution": finalize(list(weekday_groups.values())),
        "time_distribution": finalize(list(time_groups.values())),
        "monthly_distribution": sorted(finalize(list(monthly_groups.values())), key=lambda item: item["month"])[-36:],
        "representative_transactions": representative,
        "lifestyle_health_features": build_lifestyle_health_features(rows),
    }


def _report_text(value: object, max_length: int) -> str:
    text = " ".join(str(value or "").strip().split())
    return text[:max_length]


def normalize_profile_report(raw: object, features: dict) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("报告不是 JSON 对象")
    persona = raw.get("persona") if isinstance(raw.get("persona"), dict) else {}
    title = _report_text(persona.get("title"), 24)
    subtitle = _report_text(persona.get("subtitle"), 48)
    intro = _report_text(persona.get("intro") or persona.get("summary"), 64)
    if not title or not intro:
        raise ValueError("报告缺少人格标题或短导语")

    def normalize_items(name: str, minimum: int, maximum: int, fields: tuple[tuple[str, int], ...]) -> list[dict]:
        source = raw.get(name) if isinstance(raw.get(name), list) else []
        items = []
        for source_item in source[:maximum]:
            if not isinstance(source_item, dict):
                continue
            item = {field: _report_text(source_item.get(field), length) for field, length in fields}
            if all(item.values()):
                items.append(item)
        if len(items) < minimum:
            raise ValueError(f"报告的 {name} 数量不足")
        return items

    def normalize_nested_items(source: object, minimum: int, maximum: int, fields: tuple[tuple[str, int], ...]) -> list[dict]:
        items = []
        for source_item in (source if isinstance(source, list) else [])[:maximum]:
            if not isinstance(source_item, dict):
                continue
            item = {field: _report_text(source_item.get(field), length) for field, length in fields}
            if all(item.values()):
                items.append(item)
        if len(items) < minimum:
            raise ValueError("报告的分段要点数量不足")
        return items

    traits = normalize_nested_items(
        persona.get("traits"),
        2,
        3,
        (("emoji", 4), ("label", 12), ("text", 54), ("evidence", 56)),
    )
    tags = normalize_items("tags", 3, 5, (("emoji", 4), ("label", 12), ("reason", 54), ("evidence", 56)))
    highlights = normalize_items("highlights", 3, 3, (("emoji", 4), ("value", 24), ("label", 20), ("context", 54)))

    moments_source = raw.get("moments") if isinstance(raw.get("moments"), list) else []
    moments = []
    for source_item in moments_source[:3]:
        if not isinstance(source_item, dict):
            continue
        lines = [
            _report_text(line, 56)
            for line in (source_item.get("lines") if isinstance(source_item.get("lines"), list) else [])[:2]
            if _report_text(line, 56)
        ]
        if not lines and _report_text(source_item.get("detail"), 56):
            lines = [_report_text(source_item.get("detail"), 56)]
        moment = {
            "emoji": _report_text(source_item.get("emoji"), 4),
            "title": _report_text(source_item.get("title"), 28),
            "lines": lines,
            "evidence": _report_text(source_item.get("evidence"), 64),
        }
        if moment["emoji"] and moment["title"] and moment["lines"] and moment["evidence"]:
            moments.append(moment)
    if len(moments) < 2:
        raise ValueError("报告的 moments 数量不足")

    wellbeing_source = raw.get("wellbeing") if isinstance(raw.get("wellbeing"), dict) else {}

    def normalize_confidence(value: object) -> str:
        text = _report_text(value, 8)
        if text in {"较高", "高"}:
            return "较高"
        if text in {"中", "中等"}:
            return "中"
        return "低"

    wellbeing_headline = _report_text(wellbeing_source.get("headline"), 48)
    wellbeing_summary = _report_text(wellbeing_source.get("summary"), 96)
    wellbeing_reminder = _report_text(wellbeing_source.get("reminder"), 72)
    wellbeing_disclaimer = _report_text(wellbeing_source.get("disclaimer"), 96)
    wellbeing_signals = []
    for source_item in (wellbeing_source.get("signals") if isinstance(wellbeing_source.get("signals"), list) else [])[:3]:
        if not isinstance(source_item, dict):
            continue
        signal = {
            "label": _report_text(source_item.get("label"), 16),
            "inference": _report_text(source_item.get("inference"), 64),
            "evidence": _report_text(source_item.get("evidence"), 72),
            "confidence": normalize_confidence(source_item.get("confidence")),
        }
        if signal["label"] and signal["inference"] and signal["evidence"]:
            wellbeing_signals.append(signal)
    if (
        not wellbeing_headline
        or not wellbeing_summary
        or len(wellbeing_signals) < 2
        or not wellbeing_reminder
        or not wellbeing_disclaimer
    ):
        raise ValueError("报告缺少生活健康画像")

    cfo = raw.get("cfo") if isinstance(raw.get("cfo"), dict) else {}
    headline = _report_text(cfo.get("headline") or cfo.get("verdict"), 64)
    takeaways = normalize_nested_items(
        cfo.get("takeaways"),
        2,
        2,
        (("emoji", 4), ("label", 12), ("text", 64)),
    )
    suggestions = [_report_text(item, 64) for item in (cfo.get("suggestions") or []) if _report_text(item, 64)][:2]
    if not headline or not suggestions:
        raise ValueError("报告缺少 CFO 总结")

    return {
        "persona": {"title": title, "subtitle": subtitle, "intro": intro, "traits": traits},
        "tags": tags,
        "highlights": highlights,
        "moments": moments,
        "wellbeing": {
            "headline": wellbeing_headline,
            "summary": wellbeing_summary,
            "confidence": normalize_confidence(wellbeing_source.get("confidence")),
            "signals": wellbeing_signals,
            "reminder": wellbeing_reminder,
            "disclaimer": wellbeing_disclaimer,
        },
        "cfo": {"headline": headline, "takeaways": takeaways, "suggestions": suggestions},
        "coverage": features["coverage"],
    }


def _parse_profile_json(content: str) -> dict:
    candidate = content.strip()
    if candidate.startswith("```"):
        lines = candidate.splitlines()
        candidate = "\n".join(lines[1:-1]).strip()
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        start = candidate.find("{")
        end = candidate.rfind("}")
        if start >= 0 and end > start:
            return json.loads(candidate[start:end + 1])
        raise


def call_profile_report_deepseek(features: dict) -> dict:
    api_key = os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        return {"ok": False, "code": "missing_api_key", "answer": "DeepSeek API Key 还没有配置，暂时无法生成账单人格报告。"}

    request_body: dict = {
        "model": DEEPSEEK_MODEL,
        "messages": [
            {"role": "system", "content": load_profile_report_prompt()},
            {"role": "user", "content": "以下是本机基于全部有效支出生成的统计特征：\n" + json.dumps(features, ensure_ascii=False)},
        ],
        "temperature": 0.72,
        "response_format": {"type": "json_object"},
        "stream": False,
    }
    body = json.dumps(request_body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{DEEPSEEK_BASE_URL}/chat/completions",
        data=body,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=PROFILE_REPORT_TIMEOUT_SECONDS) as response:
            data = json.loads(response.read().decode("utf-8"))
        content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
        report = normalize_profile_report(_parse_profile_json(content), features)
        return {"ok": True, "model": data.get("model", DEEPSEEK_MODEL), "report": report}
    except urllib.error.HTTPError as exc:
        return {"ok": False, "code": "deepseek_http_error", "answer": f"DeepSeek 返回 HTTP {exc.code}，请检查模型配置后重试。"}
    except (json.JSONDecodeError, ValueError, KeyError) as exc:
        return {"ok": False, "code": "profile_report_invalid", "answer": f"这次画像没有整理成可展示的结构：{exc}。请重新生成。"}
    except Exception as exc:
        return {"ok": False, "code": "deepseek_request_failed", "answer": safe_error_message("账单人格报告生成失败", exc)}


def latest_profile_report() -> dict:
    transactions = _profile_outflows()
    fingerprint = profile_ledger_fingerprint(transactions, catalog_version=category_version(ledger_db()))
    features = build_profile_features(transactions)
    conn = sqlite3.connect(ledger_db())
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute(
            "select report_json, ledger_fingerprint, model, generated_at from profile_reports where prompt_version = ? order by generated_at desc limit 1",
            (PROFILE_REPORT_VERSION,),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return {"ok": True, "has_report": False, "stale": False, "fingerprint": fingerprint, "coverage": features["coverage"]}
    try:
        report = json.loads(row["report_json"])
    except json.JSONDecodeError:
        return {"ok": True, "has_report": False, "stale": False, "fingerprint": fingerprint, "coverage": features["coverage"]}
    return {
        "ok": True,
        "has_report": True,
        "stale": row["ledger_fingerprint"] != fingerprint,
        "fingerprint": fingerprint,
        "report": report,
        "model": row["model"],
        "generated_at": row["generated_at"],
    }


def generate_profile_report(force: bool = False) -> dict:
    transactions = _profile_outflows()
    features = build_profile_features(transactions)
    fingerprint = profile_ledger_fingerprint(transactions, catalog_version=category_version(ledger_db()))
    if not transactions:
        return {"ok": False, "code": "empty_ledger", "answer": "账本里还没有可用于生成画像的支出记录。"}

    if not force:
        cached = latest_profile_report()
        if cached.get("has_report") and not cached.get("stale"):
            return {**cached, "cached": True}

    generated = call_profile_report_deepseek(features)
    if not generated.get("ok"):
        return generated

    generated_at = ledger_now_iso()
    report = {**generated["report"], "generated_at": generated_at}
    conn = sqlite3.connect(ledger_db())
    try:
        conn.execute(
            """
            insert into profile_reports (ledger_fingerprint, prompt_version, report_json, model, generated_at)
            values (?, ?, ?, ?, ?)
            on conflict(ledger_fingerprint, prompt_version) do update set
                report_json = excluded.report_json,
                model = excluded.model,
                generated_at = excluded.generated_at
            """,
            (fingerprint, PROFILE_REPORT_VERSION, json.dumps(report, ensure_ascii=False), generated.get("model"), generated_at),
        )
        conn.commit()
    finally:
        conn.close()
    return {
        "ok": True,
        "has_report": True,
        "stale": False,
        "cached": False,
        "fingerprint": fingerprint,
        "report": report,
        "model": generated.get("model"),
        "generated_at": generated_at,
    }


PERIOD_LABELS = {
    "today": "今日",
    "week": "本周",
    "month": "本月",
    "last_month": "上月",
    "year": "今年",
    "all": "全部",
}


def parse_custom_range(custom_range: dict | None) -> dict | None:
    """
    前端传来的是闭区间日期（YYYY-MM-DD），这里转成和其余周期一致的半开区间
    [start 00:00, end+1 天 00:00)。任何解析不出来或首尾颠倒的输入都返回 None，
    交给调用方退回「全部」口径，而不是抛错让整轮对话失败。
    """
    if not isinstance(custom_range, dict):
        return None
    try:
        start = date.fromisoformat(str(custom_range.get("start", "")).strip()[:10])
        end = date.fromisoformat(str(custom_range.get("end", "")).strip()[:10])
    except ValueError:
        return None
    if end < start:
        return None
    return {
        "start": datetime.combine(start, datetime.min.time()).isoformat(timespec="seconds"),
        "end": datetime.combine(end + timedelta(days=1), datetime.min.time()).isoformat(timespec="seconds"),
    }


def sanitize_period_label(raw: object) -> str:
    """清理前端传入的自然周期展示名（如「2025年11月」「2025年」），拒绝换行与超长噪声。"""
    if not isinstance(raw, str):
        return ""
    cleaned = re.sub(r"[\r\n\t]+", " ", raw).strip()
    return cleaned[:32]


def custom_period_label(custom_range: dict | None, *, current_year: int | None = None) -> str:
    """把闭区间日期读成中文；首尾同一天只说那一天，跨年或非本年自动带上年份。"""
    if not isinstance(custom_range, dict):
        return "全部"
    try:
        start = date.fromisoformat(str(custom_range.get("start", "")).strip()[:10])
        end = date.fromisoformat(str(custom_range.get("end", "")).strip()[:10])
    except ValueError:
        return "全部"
    if start > end:
        start, end = end, start
    ref_year = current_year if current_year is not None else ledger_now().year
    if start == end:
        if start.year != ref_year:
            return f"{start.year}年{start.month}月{start.day}日"
        return f"{start.month}月{start.day}日"
    if start.year != end.year:
        return f"{start.year}年{start.month}月{start.day}日–{end.year}年{end.month}月{end.day}日"
    if start.year != ref_year:
        return f"{start.year}年{start.month}月{start.day}日–{end.month}月{end.day}日"
    return f"{start.month}月{start.day}日–{end.month}月{end.day}日"


def compute_period_date_range(period: str, custom_range: dict | None = None) -> dict | None:
    if period == "custom":
        return parse_custom_range(custom_range)
    # 账本时区的"现在"（默认北京时间），与服务器所在时区无关，和前端 getAnchorDate 同口径
    now = ledger_now()
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if period == "today":
        return {
            "start": today_start.isoformat(timespec="seconds"),
            "end": (today_start + timedelta(days=1)).isoformat(timespec="seconds"),
        }
    if period == "week":
        week_start = today_start - timedelta(days=today_start.isoweekday() - 1)
        return {
            "start": week_start.isoformat(timespec="seconds"),
            "end": (week_start + timedelta(days=7)).isoformat(timespec="seconds"),
        }
    if period == "month":
        month_start = today_start.replace(day=1)
        next_month = (month_start + timedelta(days=32)).replace(day=1)
        return {
            "start": month_start.isoformat(timespec="seconds"),
            "end": next_month.isoformat(timespec="seconds"),
        }
    if period == "last_month":
        this_month_start = today_start.replace(day=1)
        last_month_start = (this_month_start - timedelta(days=1)).replace(day=1)
        return {
            "start": last_month_start.isoformat(timespec="seconds"),
            "end": this_month_start.isoformat(timespec="seconds"),
        }
    if period == "year":
        year_start = today_start.replace(month=1, day=1)
        next_year = year_start.replace(year=year_start.year + 1)
        return {
            "start": year_start.isoformat(timespec="seconds"),
            "end": next_year.isoformat(timespec="seconds"),
        }
    return None  # "all" 或未知，表示不限时间范围


def get_orientation_context(period: str, budgets: dict | None = None, custom_range: dict | None = None) -> dict:
    import sqlite3 as _sqlite3
    try:
        conn = _sqlite3.connect(str(ledger_db()))
        conn.row_factory = _sqlite3.Row
        row = conn.execute(
            "SELECT MIN(paid_at) as earliest, MAX(paid_at) as latest, COUNT(*) as total "
            f"FROM transactions WHERE {ANALYSIS_ELIGIBLE_SQL} AND COALESCE(status, '') != 'failed'"
        ).fetchone()
        catalog_names = category_labels(ledger_db(), enabled_only=True)
        cats = [
            {"id": r[0], "name": catalog_names.get(r[0], r[0])}
            for r in conn.execute(
                "SELECT DISTINCT category FROM transactions WHERE category IS NOT NULL ORDER BY category"
            ).fetchall()
            if r[0] in catalog_names
        ]
        conn.close()
        data_range = {
            "earliest_transaction": row["earliest"],
            "latest_transaction": row["latest"],
            "total_transaction_count": row["total"],
        }
    except Exception:
        data_range = {}
        cats = []

    try:
        enabled_catalog = [
            {"id": cid, "name": cname}
            for cid, cname in category_labels(ledger_db(), enabled_only=True).items()
        ]
    except Exception:
        enabled_catalog = cats

    now_dt = ledger_now().replace(microsecond=0)
    parsed_custom = parse_custom_range(custom_range) if period == "custom" else None
    explicit_label = sanitize_period_label(custom_range.get("label")) if isinstance(custom_range, dict) else ""
    if period == "custom":
        resolved_label = (
            explicit_label
            if (parsed_custom and explicit_label)
            else custom_period_label(custom_range, current_year=now_dt.year)
        )
    else:
        resolved_label = PERIOD_LABELS.get(period, "全部")
    context: dict = {
        "today": now_dt.date().isoformat(),
        "now": now_dt.isoformat(timespec="seconds"),
        # 让模型理解"昨天/今晚"等相对时间时按账本时区算
        "timezone": ledger_tz_name(),
        "ui_selected_period": period,
        "current_period_label": resolved_label,
        "user_budget_config": budgets or {},
        "data_range": data_range,
        "available_categories": cats,
        "enabled_category_catalog": enabled_catalog,
    }

    # 预注入选中时段的权威汇总：常见问题模型可直接引用、无需再调工具（省一轮 API）。
    # 复用 _tool_query_spending_summary 保证口径与工具完全一致。
    period_range = compute_period_date_range(period, custom_range)
    if period_range is None:  # "all"、非法自定义区间：回退到最早交易 ~ 明日零点
        tomorrow = (ledger_now().replace(hour=0, minute=0, second=0, microsecond=0)
                    + timedelta(days=1)).isoformat(timespec="seconds")
        period_range = {
            "start": data_range.get("earliest_transaction") or "1970-01-01T00:00:00",
            "end": tomorrow,
        }
    context["current_period_date_range"] = period_range

    query_args = {"start_date": period_range["start"], "end_date": period_range["end"]}
    summary = _tool_query_spending_summary(query_args)
    grouped = _tool_query_spending_summary({**query_args, "group_by": "category"})
    time_grouped = _tool_query_spending_summary({**query_args, "group_by": "time_slot"})
    lifestyle_health = _tool_query_lifestyle_health_signals(query_args)
    if "error" not in summary:
        top_categories = grouped.get("rows", [])[:5] if "error" not in grouped else []
        time_distribution = time_grouped.get("rows", []) if "error" not in time_grouped else []
        context["current_period_summary"] = {
            **summary.get("summary", {}),
            "top_categories": top_categories,
            "time_distribution": time_distribution,
            "lifestyle_health_features": lifestyle_health.get("features", {}) if "error" not in lifestyle_health else {},
        }
    return context


def _tool_query_spending_summary(args: dict) -> dict:
    import sqlite3 as _sqlite3
    start_date = args.get("start_date", "")
    end_date = args.get("end_date", "")
    group_by = args.get("group_by")
    if not start_date or not end_date:
        return {"error": "start_date 和 end_date 为必填项"}
    try:
        conn = _sqlite3.connect(str(ledger_db()))
        conn.row_factory = _sqlite3.Row
        base_where = (
            f"{ANALYSIS_ELIGIBLE_SQL} AND paid_at >= ? AND paid_at < ? "
            "AND COALESCE(status, '') != 'failed'"
        )
        params: list = [start_date, end_date]

        # 权威区间总计：所有分组/无分组场景共用，避免模型自行求和
        total_row = conn.execute(
            f"SELECT "
            f"SUM(CASE WHEN direction='outflow' THEN 1 ELSE 0 END) as out_cnt, "
            f"SUM(CASE WHEN direction='inflow' THEN 1 ELSE 0 END) as in_cnt, "
            f"COUNT(*) as total_cnt, "
            f"SUM(CASE WHEN direction='outflow' THEN amount ELSE 0 END) as total_out, "
            f"SUM(CASE WHEN direction='inflow' THEN amount ELSE 0 END) as total_in, "
            f"MAX(CASE WHEN direction='outflow' THEN amount ELSE NULL END) as max_out "
            f"FROM transactions WHERE {base_where}",
            params,
        ).fetchone()
        authoritative_total = {
            "outflow_transaction_count": total_row["out_cnt"] or 0,
            "inflow_transaction_count": total_row["in_cnt"] or 0,
            "total_transaction_count": total_row["total_cnt"] or 0,
            "total_outflow_cny": round(total_row["total_out"] or 0, 2),
            "total_inflow_cny": round(total_row["total_in"] or 0, 2),
            "max_single_outflow_cny": round(total_row["max_out"] or 0, 2),
        }

        if group_by == "category":
            group_expr = "category"
            select_col = "category"
        elif group_by == "merchant":
            # 商户缺失时退回商品名，和前端 merchantKey 同一口径
            group_expr = "COALESCE(NULLIF(TRIM(merchant), ''), NULLIF(TRIM(product), ''), '未知商户')"
            select_col = group_expr
        elif group_by == "time_slot":
            time_slot_expr = (
                "CASE "
                "WHEN strftime('%H', paid_at) IS NULL THEN '时间未知' "
                "WHEN CAST(strftime('%H', paid_at) AS INTEGER) < 8 THEN '早餐前（0-8点）' "
                "WHEN CAST(strftime('%H', paid_at) AS INTEGER) < 18 THEN '白天（8-18点）' "
                "WHEN CAST(strftime('%H', paid_at) AS INTEGER) < 22 THEN '晚间（18-22点）' "
                "ELSE '深夜（22-24点）' END"
            )
            group_expr = time_slot_expr
            select_col = time_slot_expr
        elif group_by == "day":
            group_expr = "date(paid_at)"
            select_col = "date(paid_at)"
        elif group_by == "week":
            group_expr = "strftime('%Y-W%W', paid_at)"
            select_col = "strftime('%Y-W%W', paid_at)"
        elif group_by == "month":
            group_expr = "strftime('%Y-%m', paid_at)"
            select_col = "strftime('%Y-%m', paid_at)"
        else:
            conn.close()
            return {
                "period": {"start": start_date, "end": end_date},
                "summary": authoritative_total,
                "note": "消费口径请使用 outflow_transaction_count 与 total_outflow_cny，请直接引用勿自行加总。",
            }

        rows = conn.execute(
            f"SELECT {select_col} as grp, "
            f"SUM(CASE WHEN direction='outflow' THEN 1 ELSE 0 END) as out_cnt, "
            f"SUM(CASE WHEN direction='outflow' THEN amount ELSE 0 END) as out, "
            f"SUM(CASE WHEN direction='inflow' THEN amount ELSE 0 END) as infl, "
            f"MAX(CASE WHEN direction='outflow' THEN amount ELSE NULL END) as max_out "
            f"FROM transactions WHERE {base_where} GROUP BY {group_expr} ORDER BY out DESC"
            # 商户可能有几百家，只给模型金额最大的一截，免得把上下文撑爆
            + (" LIMIT 40" if group_by == "merchant" else ""),
            params,
        ).fetchall()
        conn.close()
        result_rows = [
            {
                "group": r["grp"],
                "outflow_count": r["out_cnt"] or 0,
                "outflow_cny": round(r["out"] or 0, 2),
                "inflow_cny": round(r["infl"] or 0, 2),
                "max_single_cny": round(r["max_out"] or 0, 2),
            }
            for r in rows
        ]
        if group_by == "category":
            labels = category_labels(ledger_db())
            for item in result_rows:
                item["group_name"] = labels.get(item["group"] or "uncategorized", item["group"] or "未分类")
        return {
            "period": {"start": start_date, "end": end_date},
            "group_by": group_by,
            "total": authoritative_total,
            "rows": result_rows,
            "note": "区间总计请引用顶层 total（total_outflow_cny / outflow_transaction_count），勿对 rows 自行加总。",
        }
    except Exception as exc:
        return {"error": str(exc)}


def _tool_query_lifestyle_health_signals(args: dict) -> dict:
    import sqlite3 as _sqlite3
    start_date = args.get("start_date", "")
    end_date = args.get("end_date", "")
    if not start_date or not end_date:
        return {"error": "start_date 和 end_date 为必填项"}
    try:
        conn = _sqlite3.connect(str(ledger_db()))
        conn.row_factory = _sqlite3.Row
        rows = conn.execute(
            "SELECT paid_at, merchant, product, thing, category, amount, direction, status "
            "FROM transactions "
            "WHERE paid_at >= ? AND paid_at < ? "
            f"AND {ANALYSIS_ELIGIBLE_SQL} "
            "AND direction = 'outflow' AND COALESCE(status, '') != 'failed' "
            "ORDER BY paid_at ASC",
            [start_date, end_date],
        ).fetchall()
        conn.close()
        labels = category_labels(ledger_db())
        return {
            "period": {"start": start_date, "end": end_date},
            "features": build_lifestyle_health_features([dict(row) for row in rows]),
            "note": "这是基于付款时间和消费类型的生活健康线索，不是医学诊断；推断时必须同时展示证据与可信度。",
        }
    except Exception as exc:
        return {"error": str(exc)}


def _tool_search_transactions(args: dict) -> dict:
    import sqlite3 as _sqlite3
    keyword = args.get("keyword")
    category = args.get("category")
    start_date = args.get("start_date")
    end_date = args.get("end_date")
    min_amount = args.get("min_amount")
    max_amount = args.get("max_amount")
    limit = min(int(args.get("limit", 20)), 50)
    try:
        labels = category_labels(ledger_db())
        conn = _sqlite3.connect(str(ledger_db()))
        conn.row_factory = _sqlite3.Row
        conditions = [ANALYSIS_ELIGIBLE_SQL, "COALESCE(status, '') != 'failed'"]
        params: list = []
        if start_date:
            conditions.append("paid_at >= ?")
            params.append(start_date)
        if end_date:
            conditions.append("paid_at < ?")
            params.append(end_date)
        if category:
            conditions.append("category = ?")
            params.append(category)
        if min_amount is not None:
            conditions.append("amount >= ?")
            params.append(min_amount)
        if max_amount is not None:
            conditions.append("amount <= ?")
            params.append(max_amount)
        if keyword:
            conditions.append("(merchant LIKE ? OR product LIKE ? OR thing LIKE ?)")
            pattern = f"%{keyword}%"
            params.extend([pattern, pattern, pattern])
        where_clause = " AND ".join(conditions)
        order_clause = "amount DESC, paid_at DESC" if args.get("sort_by") == "amount_desc" else "paid_at DESC"
        rows = conn.execute(
            f"SELECT transaction_uid, paid_at, merchant, thing, category, amount, direction, status, platform, product "
            f"FROM transactions WHERE {where_clause} ORDER BY {order_clause} LIMIT ?",
            params + [limit],
        ).fetchall()
        conn.close()
        return {
            "transaction_count": len(rows),
            "transactions": [
                {
                    "transaction_uid": r["transaction_uid"],
                    "paid_at": r["paid_at"],
                    "merchant": r["merchant"],
                    "thing": r["thing"],
                    "category": r["category"],
                    "category_name": labels.get(r["category"] or "uncategorized", r["category"] or "未分类"),
                    "amount_cny": r["amount"],
                    "direction": r["direction"],
                    "status": r["status"],
                    "platform": r["platform"],
                    "product": r["product"],
                }
                for r in rows
            ],
        }
    except Exception as exc:
        return {"error": str(exc)}


def execute_tool(name: str, args: dict, *, raw_text: str = "", source: str = "chat_manual") -> dict:
    if name == "query_spending_summary":
        return _tool_query_spending_summary(args)
    if name == "query_lifestyle_health_signals":
        return _tool_query_lifestyle_health_signals(args)
    if name == "search_transactions":
        return _tool_search_transactions(args)
    if name == "propose_transaction_draft":
        draft = normalize_transaction_draft(args, raw_text=raw_text, source=source)
        return {
            "status": "draft_ready",
            "draft": draft,
            "note": "账单草稿已生成并在界面卡片展示给用户，需用户点击「确认入账」后才会写入账本。",
        }
    return {"error": f"未知工具：{name}"}


# ---------------------------- 口述/对话记账草稿与入库 ----------------------------

_QUESTION_CUE_RE = re.compile(
    r"(多少|几笔|几次|什么|哪些|哪个|哪家|哪笔|分析|报告|画像|趋势|预算|占比|汇总|统计|对比|怎么|为什么|有没有|多吗|正常吗|[?？])"
)
_BOOKKEEPING_CUE_RE = re.compile(
    r"(花了|花掉|消费|支出|付了|支付|买了|买|吃了|吃|喝了|喝|点了|充了|充值|缴费|交了|打车|地铁|停车|加油|充电|转账|红包|收到|收款|收入|退款|退回|报销|记一笔|记账|[¥￥]|块钱|块|元)"
)
_INFLOW_CUE_RE = re.compile(r"(收到|收款|收入|退款|退回|报销到账|工资|奖金|入账)")
_CN_DIGITS = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNITS = {"十": 10, "百": 100, "千": 1000, "万": 10000}


def _chinese_number_to_float(token: str) -> float | None:
    text = str(token or "").strip()
    if not text:
        return None
    if "点" in text:
        int_part, dec_part = text.split("点", 1)
    else:
        int_part, dec_part = text, ""

    total = 0
    section = 0
    current = 0
    for ch in int_part:
        if ch in _CN_DIGITS:
            current = _CN_DIGITS[ch]
        elif ch in _CN_UNITS:
            unit = _CN_UNITS[ch]
            if unit == 10000:
                section = (section + (current or 1)) * unit
                total += section
                section = 0
                current = 0
            else:
                section += (current if current or ch != "十" else 1) * unit
                current = 0
        else:
            return None
    value = float(total + section + current)
    if dec_part:
        frac = "".join(str(_CN_DIGITS[ch]) for ch in dec_part if ch in _CN_DIGITS)
        if not frac or len(frac) != len(dec_part):
            return None
        value += float(f"0.{frac}")
    return round(value, 2) if value > 0 else None


def _extract_spoken_amount(clause: str) -> tuple[float | None, tuple[int, int] | None]:
    # 1. 口语「38块5」「38元5角」
    colloquial = re.search(r"(\d+)\s*(?:块|元)\s*([1-9])\s*(?:毛|角)?(?![0-9])", clause)
    if colloquial:
        val = round(float(f"{colloquial.group(1)}.{colloquial.group(2)}"), 2)
        if 0 < val <= MAX_EDIT_AMOUNT:
            return val, colloquial.span()

    # 2. 阿拉伯数字金额（排除「8点」「12月」「3笔」等时间/计数词）
    for match in re.finditer(
        r"(?<![0-9A-Za-z])[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元|rmb|RMB)?(?![0-9年月日号点时分秒笔次个天周岁折%])",
        clause,
    ):
        # 避开「2026-12-11」或「12:30」片段
        start, end = match.span()
        before = clause[max(0, start - 1) : start]
        after = clause[end : min(len(clause), end + 1)]
        if before in {"-", "/", ":"} or after in {"-", "/", ":"}:
            continue
        val = round(float(match.group(1)), 2)
        if 0 < val <= MAX_EDIT_AMOUNT:
            # 优先挑带货币单位或紧跟「花/付/买/充/退/收」之后的数字，取最后一个更贴近中文语序（「吃5号套餐花了46」）
            best_val, best_span = val, match.span()
    if "best_val" in locals():
        return best_val, best_span

    # 3. 纯中文数字金额（「五十八块」「三十八块五」）
    cn_match = re.search(
        r"([零〇一二两三四五六七八九十百千万点]+)\s*(?:块钱|块|元)(?:\s*([一二两三四五六七八九])\s*(?:毛|角)?)?",
        clause,
    )
    if cn_match:
        base = _chinese_number_to_float(cn_match.group(1))
        if base is not None:
            tenths = _CN_DIGITS.get(cn_match.group(2) or "", 0) * 0.1
            val = round(base + tenths, 2)
            if 0 < val <= MAX_EDIT_AMOUNT:
                return val, cn_match.span()
    return None, None


def _infer_spoken_paid_at(text: str) -> str:
    now = ledger_now().replace(microsecond=0)
    target = now
    day_shifted = False
    if "前天" in text:
        target = now - timedelta(days=2)
        day_shifted = True
    elif any(word in text for word in ("昨天", "昨日", "昨晚")):
        target = now - timedelta(days=1)
        day_shifted = True

    hour_override: tuple[int, int] | None = None
    if any(word in text for word in ("昨晚", "夜宵", "深夜")):
        hour_override = (22, 0) if "深夜" in text or "夜宵" in text else (20, 30)
    elif any(word in text for word in ("早上", "今早", "早饭", "早餐")):
        hour_override = (8, 30)
    elif any(word in text for word in ("中午", "午饭", "午餐")):
        hour_override = (12, 30)
    elif any(word in text for word in ("下午", "下午茶")):
        hour_override = (15, 30)
    elif any(word in text for word in ("晚上", "晚饭", "晚餐", "今晚")):
        hour_override = (19, 30)

    if hour_override is not None:
        candidate = target.replace(hour=hour_override[0], minute=hour_override[1], second=0)
        # 当天还没到那个钟点时保留当前时刻，只有回忆更早时段或昨天前天才覆写钟点
        if day_shifted or candidate <= now:
            target = candidate
    elif day_shifted:
        target = target.replace(second=0)
    return target.isoformat(timespec="seconds")


def normalize_transaction_draft(
    raw_args: dict | None,
    *,
    raw_text: str = "",
    source: str = "voice_chat",
) -> dict:
    args = raw_args if isinstance(raw_args, dict) else {}
    clean_source = source if source in {"voice_chat", "chat_manual"} else "voice_chat"
    utterance = " ".join(str(raw_text or "").split())[:600]

    try:
        raw_amount = float(args.get("amount") or 0)
    except (TypeError, ValueError):
        raw_amount = 0.0
    amount: float | None = round(raw_amount, 2) if 0 < raw_amount <= MAX_EDIT_AMOUNT else None

    raw_dir = str(args.get("direction") or "").strip().lower()
    if raw_dir not in {"outflow", "inflow"}:
        raw_dir = "inflow" if _INFLOW_CUE_RE.search(utterance) else "outflow"

    merchant = " ".join(str(args.get("merchant") or "").split())[:60]
    thing = " ".join(str(args.get("thing") or "").split())[:40]
    raw_category = str(args.get("category") or "").strip()

    payment_app = str(args.get("payment_app") or "").strip().lower()
    if payment_app not in PAYMENT_APP_LABELS:
        if "微信" in utterance:
            payment_app = "wechat"
        elif "支付宝" in utterance:
            payment_app = "alipay"
        else:
            payment_app = ""

    raw_paid_at = str(args.get("paid_at") or "").strip()
    paid_at = ""
    if raw_paid_at:
        try:
            paid_at = _edit_paid_at(raw_paid_at)
        except FieldError:
            paid_at = ""
    if not paid_at:
        paid_at = _infer_spoken_paid_at(utterance)

    enabled_labels: dict[str, str] = {}
    memory_hit = None
    try:
        db_file = ledger_db()
        if db_file.exists():
            conn = sqlite3.connect(db_file)
            conn.row_factory = sqlite3.Row
            has_cat_table = False
            try:
                has_cat_table = _has_table(conn, "category_catalog")
                if _has_table(conn, "merchant_category_memory") and merchant and has_cat_table:
                    memory_hit = merchant_memory_result(conn, merchant)
            finally:
                conn.close()
            if has_cat_table:
                enabled_labels = category_labels(db_file, enabled_only=True)
    except Exception:
        enabled_labels = {}

    if not enabled_labels:
        try:
            from category_catalog import DEFAULT_CATEGORIES

            enabled_labels = {cid: dname for cid, _sname, dname, _icon, _color in DEFAULT_CATEGORIES}
        except Exception:
            enabled_labels = {"uncategorized": "未分类"}

    category = raw_category if raw_category in enabled_labels else ""
    if memory_hit is not None and memory_hit.category in enabled_labels:
        category = memory_hit.category
        if not thing and memory_hit.thing:
            thing = str(memory_hit.thing)[:40]

    if not category or category == "uncategorized":
        local_cls = classify_locally(
            merchant=merchant or None,
            product=thing or None,
            platform=None,
            payment_app=payment_app or None,
            text=utterance,
        )
        if local_cls.category in enabled_labels and local_cls.category != "uncategorized":
            category = local_cls.category
            if not thing and local_cls.thing:
                thing = str(local_cls.thing)[:40]
        elif raw_dir == "outflow":
            if re.search(r"(喝|奶茶|咖啡|果茶)", utterance) and "coffee_tea" in enabled_labels:
                category = "coffee_tea"
            elif re.search(r"(吃|早饭|早餐|午饭|午餐|晚饭|晚餐|夜宵|宵夜|食堂|火锅|烧烤)", utterance) and "food_delivery" in enabled_labels:
                category = "food_delivery"
            elif re.search(r"(打车|网约车|出租车|地铁|公交|高铁|火车)", utterance) and "transport" in enabled_labels:
                category = "transport"

    if raw_dir == "inflow" and (not category or category == "uncategorized"):
        if "退款" in utterance and "refund" in enabled_labels:
            category = "refund"
        elif "income" in enabled_labels:
            category = "income"

    if not category or category not in enabled_labels:
        category = "uncategorized"

    category_name = enabled_labels.get(category, "未分类")
    if not merchant and thing:
        merchant = thing[:60]
    if not merchant:
        merchant = category_name if category != "uncategorized" else "日常消费"
    if not thing:
        thing = merchant[:40]

    return {
        "draft_id": uuid.uuid4().hex[:16],
        "source": clean_source,
        "amount": amount,
        "direction": raw_dir,
        "merchant": merchant,
        "thing": thing,
        "category": category,
        "paid_at": paid_at,
        "payment_app": payment_app or None,
        "raw_text": utterance,
    }


def _clean_spoken_subject(clause: str, amount_span: tuple[int, int] | None) -> str:
    text = clause
    if amount_span is not None:
        left = clause[: amount_span[0]]
        right = clause[amount_span[1] :]
        left = re.sub(r"(一共|总共|合计|大概|差不多)?\s*(花了|花掉|消费了|消费|支出了|支出|付了|支付了|买了|充了|充值|交了|缴了|收到|退了|入账|到账)?\s*$", "", left)
        right = re.sub(r"^\s*(块钱|块|元|多块|多元)?", "", right)
        text = f"{left} {right}"

    text = re.sub(r"[。，、！？；,.!?;：:\"'“”‘’（）()]+", " ", text)
    text = re.sub(
        r"^(我|今天|今日|昨天|昨日|昨晚|前天|刚才|刚刚|早上|今早|上午|中午|下午|晚上|今晚|深夜|夜宵|用微信|用支付宝|微信|支付宝|\s)+",
        "",
        text,
    )
    # 去掉口语助词与引导动词（如「吃呢德天顺」里的「吃呢」或「去吃了」）
    text = re.sub(r"^(去|在|到|给)?\s*(吃了|吃呢|吃个|吃|喝了|喝杯|喝|点了|点个|点|买了|买个|买|付了|充了|交了|缴了|记一笔|记账)\s*", "", text)
    text = re.sub(r"\s*(花了|花掉|消费|支出|付了|支付|一共|合计)\s*$", "", text)
    return " ".join(text.split())[:60]


def parse_spoken_bill_locally(
    message: str,
    *,
    force_draft: bool = False,
    source: str = "voice_chat",
) -> list[dict]:
    """未配置大模型 Key（如 --demo 模式）时的本地口述账单解析兜底。"""
    clean_msg = " ".join(str(message or "").split())
    if not clean_msg:
        return []
    if _QUESTION_CUE_RE.search(clean_msg):
        return []
    if not force_draft and not _BOOKKEEPING_CUE_RE.search(clean_msg):
        return []

    # 若一句话用逗号/分号隔开了多笔独立带金额的账单（「早饭包子8块，咖啡15块」），逐段拆出多张卡片
    clauses = [seg.strip() for seg in re.split(r"[；;，,\n]+", clean_msg) if seg.strip()]
    with_amounts = [seg for seg in clauses if _extract_spoken_amount(seg)[0] is not None]
    target_clauses = with_amounts if len(with_amounts) >= 2 else [clean_msg]

    drafts: list[dict] = []
    for clause in target_clauses:
        amount, span = _extract_spoken_amount(clause)
        if amount is None and not force_draft:
            continue
        subject = _clean_spoken_subject(clause, span)
        direction = "inflow" if _INFLOW_CUE_RE.search(clause) else "outflow"
        drafts.append(
            normalize_transaction_draft(
                {
                    "amount": amount or 0,
                    "direction": direction,
                    "merchant": subject,
                    "thing": subject[:40],
                    "paid_at": _infer_spoken_paid_at(clause),
                },
                raw_text=clause,
                source=source,
            )
        )
    return drafts


def _demo_lifestyle_tip(features: dict) -> str:
    """用演示账本的组合线索给出一条克制提醒，不把推测写成诊断。"""
    late = features.get("late_food_drink_payments") or {}
    if late.get("count", 0) > 0:
        return (
            f"🌿 生活提醒：本期有 {late['count']} 笔餐饮或饮品付款落在夜间；"
            "若多为即时消费，可以尝试把最后一餐或最后一杯提前。"
        )

    signals = features.get("food_type_signals") or []
    if not signals:
        return ""
    signal = signals[0]
    return f"🌿 生活提醒：账单里有 {signal['count']} 笔{signal['label']}；下次点单时给清淡、少糖或少油的选项留一个位置。"


def demo_answer(
    message: str,
    period: str,
    custom_range: dict | None = None,
    budgets: dict | None = None,
) -> dict:
    """Demo 模式且未配置 LLM Key 时的兜底回答：直接查询演示账本并模板化输出。"""
    orientation = get_orientation_context(period, budgets, custom_range)
    period_range = orientation.get("current_period_date_range") or {}
    query_args = {"start_date": period_range.get("start", ""), "end_date": period_range.get("end", "")}
    cur_summary = orientation.get("current_period_summary") or {}
    label = orientation.get("current_period_label") or PERIOD_LABELS.get(period, "全部")

    lines = []
    count = cur_summary.get("outflow_transaction_count", 0)
    total = cur_summary.get("total_outflow_cny", 0)
    lines.append(f"{label}共消费 {count} 笔，合计 ¥{total:.2f}。")

    rows = cur_summary.get("top_categories") or []
    tops = [
        f"{row.get('group_name') or row['group'] or '未分类'} ¥{row['outflow_cny']:.2f}（{row['outflow_count']} 笔）"
        for row in rows[:3]
        if row.get("outflow_cny")
    ]
    if tops:
        lines.append("支出最高的场景：" + "、".join(tops) + "。")

    max_out = cur_summary.get("max_single_outflow_cny", 0)
    if max_out:
        hits = _tool_search_transactions({**query_args, "min_amount": max_out, "limit": 1}).get("transactions", [])
        if hits:
            tx = hits[0]
            paid_day = (tx.get("paid_at") or "")[:10]
            lines.append(f"最大单笔：¥{max_out:.2f}，{tx.get('merchant') or tx.get('thing') or '未知商户'}（{paid_day}）。")

    if any(keyword in message for keyword in ("分析", "消费情况", "消费习惯", "消费健康", "生活")):
        lifestyle_tip = _demo_lifestyle_tip(cur_summary.get("lifestyle_health_features") or {})
        if lifestyle_tip:
            lines.append(lifestyle_tip)

    lines.append("——以上是 Demo 模式的内置分析（当前展示的均为虚构数据）。配置 DEEPSEEK_API_KEY 后，可用自然语言向真实 LLM 追问任何账本问题。")
    cards = synthesize_chat_cards(
        message=message,
        period=period,
        orientation=orientation,
        budgets=budgets,
        tool_trace=[],
        drafts=[],
        now_dt=ledger_now(),
        query_spending_summary=_tool_query_spending_summary,
        search_transactions=_tool_search_transactions,
        query_lifestyle_health_signals=_tool_query_lifestyle_health_signals,
    )
    payload: dict = {
        "ok": True,
        "model": "demo",
        "answer": "\n\n".join(lines),
        "generated_at": ledger_now_iso(),
    }
    if cards:
        payload["cards"] = cards
    return payload


def call_deepseek(
    message: str,
    period: str,
    history: list[dict],
    budgets: dict | None = None,
    custom_range: dict | None = None,
    *,
    voice_entry: bool = False,
) -> dict:
    draft_source = "voice_chat" if voice_entry else "chat_manual"
    api_key = os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        local_drafts = parse_spoken_bill_locally(message, force_draft=False, source=draft_source)
        if local_drafts:
            return {
                "ok": True,
                "model": "local_draft",
                "answer": "",
                "drafts": local_drafts,
                "generated_at": ledger_now_iso(),
            }
        if DEMO_MODE:
            return demo_answer(message, period, custom_range, budgets)
        return {
            "ok": False,
            "code": "missing_api_key",
            "answer": "DeepSeek API Key 还没有配置。请在启动 Web 服务前设置 DEEPSEEK_API_KEY，然后刷新页面重试。",
        }

    orientation = get_orientation_context(period, budgets, custom_range)
    compact_history = [
        {"role": item.get("role"), "content": str(item.get("content", ""))[:1200]}
        for item in history[-8:]
        if item.get("role") in {"user", "assistant"} and item.get("content")
    ]
    messages: list[dict] = [
        {"role": "system", "content": load_system_prompt()},
        {
            "role": "user",
            "content": "账本元信息（用于确定查询范围，具体数据请通过工具获取）：\n"
                       + json.dumps(orientation, ensure_ascii=False, indent=2),
        },
        *compact_history,
        {"role": "user", "content": message},
    ]

    import time as _time
    t_total_start = _time.monotonic()
    MAX_TOOL_ROUNDS = 5
    collected_drafts: list[dict] = []
    tool_trace: list[dict] = []
    for round_idx in range(MAX_TOOL_ROUNDS):
        request_body: dict = {
            "model": DEEPSEEK_MODEL,
            "messages": messages,
            "temperature": 0.35,
            "tools": TOOL_DEFINITIONS,
            "stream": False,
        }
        if DEEPSEEK_THINKING == "enabled":
            request_body["thinking"] = {"type": DEEPSEEK_THINKING}
            request_body["reasoning_effort"] = DEEPSEEK_REASONING_EFFORT

        body = json.dumps(request_body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            f"{DEEPSEEK_BASE_URL}/chat/completions",
            data=body,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )

        t_api_start = _time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=CHAT_TIMEOUT_SECONDS) as response:
                data = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            error_body = exc.read().decode("utf-8", errors="replace")
            return {
                "ok": False,
                "code": "deepseek_http_error",
                "answer": f"DeepSeek 返回 HTTP {exc.code}，请检查模型名、API Key 或账户状态。",
                "detail": error_body[:1200],
            }
        except Exception as exc:
            return {
                "ok": False,
                "code": "deepseek_request_failed",
                "answer": f"DeepSeek 请求失败：{exc}",
            }
        t_api_elapsed = _time.monotonic() - t_api_start

        choice = data.get("choices", [{}])[0]
        finish_reason = choice.get("finish_reason", "stop")
        assistant_message = choice.get("message", {})
        usage = data.get("usage", {})
        if DEBUG_TRACE:
            print(
                f"[CFO] round={round_idx+1} api={t_api_elapsed:.2f}s "
                f"finish={finish_reason} "
                f"prompt_tokens={usage.get('prompt_tokens','-')} "
                f"completion_tokens={usage.get('completion_tokens','-')}",
                flush=True,
            )
        messages.append(assistant_message)

        if finish_reason != "tool_calls":
            answer = (assistant_message.get("content") or "").strip()
            if DEBUG_TRACE:
                print(f"[CFO] total={_time.monotonic()-t_total_start:.2f}s rounds={round_idx+1}", flush=True)
            cards = synthesize_chat_cards(
                message=message,
                period=period,
                orientation=orientation,
                budgets=budgets,
                tool_trace=tool_trace,
                drafts=collected_drafts,
                now_dt=ledger_now(),
                query_spending_summary=_tool_query_spending_summary,
                search_transactions=_tool_search_transactions,
                query_lifestyle_health_signals=_tool_query_lifestyle_health_signals,
            )
            result_payload: dict = {
                "ok": True,
                "model": data.get("model", DEEPSEEK_MODEL),
                "answer": answer if (answer or collected_drafts) else "DeepSeek 没有返回可展示内容。",
                "generated_at": ledger_now_iso(),
            }
            if collected_drafts:
                result_payload["drafts"] = collected_drafts
            if cards:
                result_payload["cards"] = cards
            return result_payload

        tool_calls = assistant_message.get("tool_calls", [])
        only_draft_tools = bool(tool_calls)
        for tc in tool_calls:
            tool_name = tc.get("function", {}).get("name", "")
            if tool_name != "propose_transaction_draft":
                only_draft_tools = False
            try:
                tool_args = json.loads(tc.get("function", {}).get("arguments", "{}"))
            except json.JSONDecodeError:
                tool_args = {}
            t_tool_start = _time.monotonic()
            result = execute_tool(tool_name, tool_args, raw_text=message, source=draft_source)
            tool_trace.append({"name": tool_name, "args": tool_args, "result": result})
            if tool_name == "propose_transaction_draft" and isinstance(result.get("draft"), dict):
                collected_drafts.append(result["draft"])
            if DEBUG_TRACE:
                print(f"[CFO] tool={tool_name} args={tool_args} took={_time.monotonic()-t_tool_start:.3f}s", flush=True)
            messages.append({
                "role": "tool",
                "tool_call_id": tc.get("id", ""),
                "content": json.dumps(result, ensure_ascii=False),
            })

        # 纯记账语句在一轮工具调用后直接出卡，省去第二轮冗余寒暄（账后点评在确认入账后触发）
        if only_draft_tools and collected_drafts:
            if DEBUG_TRACE:
                print(f"[CFO] draft-fastpath total={_time.monotonic()-t_total_start:.2f}s drafts={len(collected_drafts)}", flush=True)
            return {
                "ok": True,
                "model": data.get("model", DEEPSEEK_MODEL),
                "answer": (assistant_message.get("content") or "").strip(),
                "drafts": collected_drafts,
                "generated_at": ledger_now_iso(),
            }

    return {
        "ok": False,
        "code": "tool_loop_exceeded",
        "answer": "工具调用轮次超限，请简化问题后重试。",
    }


def transaction_count() -> int:
    return len(build_payload().get("transactions", []))


def _safe_capture_image_path(image_path: str | None) -> Path | None:
    if not image_path:
        return None
    candidate = Path(image_path).expanduser()
    if not candidate.is_absolute():
        candidate = current_ledger().root / candidate
    try:
        resolved = candidate.resolve(strict=True)
        data_root = current_ledger().data_dir.resolve(strict=True)
        resolved.relative_to(data_root)
    except (FileNotFoundError, OSError, ValueError):
        return None
    return resolved if resolved.is_file() else None


def transaction_evidence(transaction_uid: str) -> dict | None:
    if not transaction_uid:
        return None
    conn = sqlite3.connect(ledger_db())
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute(
            """
            select t.*, c.ocr_text, c.image_path, c.captured_at
            from transactions t
            left join raw_bill_captures c on c.capture_hash = t.raw_capture_hash
            where t.transaction_uid = ?
            limit 1
            """,
            (transaction_uid,),
        ).fetchone()
        edited_fields = sorted(capture_overrides(conn, row["raw_capture_hash"])) if row and row["raw_capture_hash"] else []
    finally:
        conn.close()
    if row is None:
        return None

    record = dict(row)
    raw_warnings = record.pop("parse_warnings", "[]")
    try:
        warnings = json.loads(raw_warnings or "[]")
    except json.JSONDecodeError:
        warnings = [str(raw_warnings)] if raw_warnings else []
    if not isinstance(warnings, list):
        warnings = [str(warnings)]

    image_path = _safe_capture_image_path(record.pop("image_path", None))
    capture_ocr_text = record.pop("ocr_text", None)
    transaction_raw_text = record.pop("raw_text", "")
    ocr_text = capture_ocr_text or transaction_raw_text
    record.pop("raw_capture_hash", None)
    missing = correction_fields(record)
    record["correction_fields"] = missing
    record["analysis_eligible"] = not missing
    active_warnings = [
        warning
        for warning in warnings
        if not any(
            warning in {f"missing_{field}", f"invalid_{field}"} and field not in missing
            for field in ("amount", "paid_at", "merchant")
        )
    ]
    return {
        "ok": True,
        "transaction": record,
        "ocr_text": ocr_text,
        "parse_warnings": active_warnings,
        "original_parse_warnings": warnings,
        "edited_fields": edited_fields,
        "editable": not DEMO_MODE,
        "image_url": f"/api/transaction-evidence-image?uid={quote(transaction_uid)}" if image_path else None,
    }


# ---------------------------- 解析字段人工校正 ----------------------------
# OCR 会认错，规则会解析歪。这里给一条兜底通道：人工改过的字段写进
# transaction_overrides，重新解析同一张截图时由 apply_persisted_classification 回放，
# 所以校正不会被下一次同步冲掉。

MAX_EDIT_AMOUNT = 1_000_000.0
PAYMENT_APP_LABELS = {"wechat": "微信", "alipay": "支付宝"}


class FieldError(ValueError):
    """字段没通过校验，message 直接给用户看。"""


def _edit_text(value: object, label: str, limit: int) -> str | None:
    text = " ".join(str(value or "").split())
    if len(text) > limit:
        raise FieldError(f"{label}最多 {limit} 个字符。")
    return text or None


def _edit_amount(value: object) -> float:
    try:
        amount = float(str(value).strip())
    except (TypeError, ValueError):
        raise FieldError("金额要填一个数字。") from None
    if not amount == amount or amount in (float("inf"), float("-inf")):
        raise FieldError("金额要填一个数字。")
    if amount <= 0:
        raise FieldError("金额要大于 0。")
    if amount > MAX_EDIT_AMOUNT:
        raise FieldError(f"金额看起来不对，上限是 {MAX_EDIT_AMOUNT:,.0f}。")
    return round(amount, 2)


def _edit_direction(value: object) -> str:
    direction = str(value or "").strip().lower()
    if direction not in ("outflow", "inflow"):
        raise FieldError("收支方向只能是支出或收入。")
    return direction


def _edit_paid_at(value: object) -> str:
    text = str(value or "").strip().replace("/", "-").replace(" ", "T")
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        raise FieldError("交易时间格式不对，应该像 2026-08-10T13:01。") from None
    if not 2000 <= moment.year <= 2100:
        raise FieldError("交易时间超出了合理范围。")
    return moment.replace(microsecond=0).isoformat(timespec="seconds")


def _edit_category(value: object) -> str:
    category = str(value or "").strip()
    if category not in category_labels(ledger_db()):
        raise FieldError("这个分类不在可选范围里。")
    return category


def _edit_payment_app(value: object) -> str | None:
    app = str(value or "").strip().lower()
    if not app:
        return None
    if app not in PAYMENT_APP_LABELS:
        raise FieldError("支付渠道只能是微信或支付宝。")
    return app


def _edit_card_last4(value: object) -> str | None:
    digits = str(value or "").strip()
    if not digits:
        return None
    if not (len(digits) == 4 and digits.isdigit()):
        raise FieldError("卡片尾号要填 4 位数字。")
    return digits


EDITABLE_FIELDS = {
    "amount": _edit_amount,
    # 解析只在「已退款」时判成收入，转账收款、红包会被记成支出，得能人工改回来
    "direction": _edit_direction,
    "paid_at": _edit_paid_at,
    "merchant": lambda v: _edit_text(v, "商户", 60),
    "thing": lambda v: _edit_text(v, "消费内容", 40),
    "category": _edit_category,
    "payment_app": _edit_payment_app,
    "payment_method": lambda v: _edit_text(v, "支付方式", 30),
    "card_last4": _edit_card_last4,
}


def _same_field(new_value: object, stored: object) -> bool:
    """空串和 NULL 视为同一件事；金额按分比较，避免 10 和 10.0 被当成改动。"""
    if new_value is None and (stored is None or stored == ""):
        return True
    if isinstance(new_value, float) or isinstance(stored, float):
        try:
            return round(float(new_value), 2) == round(float(stored), 2)
        except (TypeError, ValueError):
            return False
    return str(new_value) == str(stored or "")


def update_transaction_fields(transaction_uid: str, fields: dict) -> dict:
    if DEMO_MODE:
        return {"ok": False, "code": "demo_readonly", "answer": "演示模式下账本是只读的，不能修改交易。"}
    if not transaction_uid:
        return {"ok": False, "code": "missing_uid", "answer": "缺少交易编号。"}
    if not isinstance(fields, dict) or not fields:
        return {"ok": False, "code": "empty_payload", "answer": "没有需要保存的改动。"}

    unknown = set(fields) - set(EDITABLE_FIELDS)
    if unknown:
        return {"ok": False, "code": "unknown_field", "answer": f"不支持修改这些字段：{'、'.join(sorted(unknown))}。"}

    conn = sqlite3.connect(ledger_db())
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute(
            "select * from transactions where transaction_uid = ? limit 1",
            (transaction_uid,),
        ).fetchone()
        if row is None:
            return {"ok": False, "code": "not_found", "answer": "找不到这笔交易。"}
        capture_hash = row["raw_capture_hash"]

        # 表单提交时会带上全部字段；历史 OCR 脏数据若本来就超过长度上限（比如窜行的支付方式），
        # 用户这次根本没改它时不应拦住对分类/金额等其它字段的订正。
        untouched_text_fields = {"payment_method", "thing", "merchant"}
        cleaned: dict[str, object] = {}
        try:
            for name, raw in fields.items():
                if name in untouched_text_fields:
                    normalized_raw = " ".join(str(raw or "").split()) or None
                    if _same_field(normalized_raw, row[name]):
                        cleaned[name] = row[name]
                        continue
                cleaned[name] = EDITABLE_FIELDS[name](raw)
        except FieldError as exc:
            return {"ok": False, "code": "invalid_field", "answer": str(exc)}

        # 只记录真正被改动的字段。表单每次都会把 8 个字段整份提交，
        # 全部当成「人工校正」会让「已校正」标记失去意义。
        changed = {name: value for name, value in cleaned.items() if not _same_field(value, row[name])}
        reviewed_at = ledger_now_iso()

        # 打开证据面板对着截图按了保存，本身就是一次人工核对——哪怕一个字都没改。
        # 解析置信低不等于解析错了，「看过，没问题」必须能让这笔不再挂在待核实。
        if not changed:
            conn.execute(
                "update transactions set reviewed_at = ? where transaction_uid = ?",
                (reviewed_at, transaction_uid),
            )
            conn.commit()
            evidence = transaction_evidence(transaction_uid)
            evidence["saved_fields"] = []
            evidence["persisted"] = bool(capture_hash)
            return evidence

        if "category" in changed and changed["category"] not in category_labels(ledger_db(), enabled_only=True):
            return {"ok": False, "code": "disabled_category", "answer": "这个分类已停用，不能再用于新的校正。"}

        assignments = dict(changed)
        assignments["reviewed_at"] = reviewed_at
        # 只有分类被改动时才动分类元数据，改个金额不该把分类来源写成人工。
        # 人工定了商户，就不再排队让模型补抽商户，免得被模型结果盖掉
        if "merchant" in changed:
            assignments.update({"merchant_quality": "ok", "extraction_status": "done"})
        if "category" in changed:
            assignments.update({
                "classification_source": "manual_override",
                "classification_confidence": 1.0,
                "classification_status": "resolved",
                "classification_reason": "capture_override",
            })

        columns = ", ".join(f"{name} = ?" for name in assignments)
        conn.execute(
            f"update transactions set {columns} where transaction_uid = ?",
            (*assignments.values(), transaction_uid),
        )

        # 持久层：截图重新解析时靠它回放。没有截图的记录（手工/演示）只改行。
        if capture_hash:
            now = ledger_now_iso()
            for name, value in changed.items():
                conn.execute(
                    """
                    insert into transaction_overrides (raw_capture_hash, field, value, created_at)
                    values (?, ?, ?, ?)
                    on conflict(raw_capture_hash, field) do update set value = excluded.value, created_at = excluded.created_at
                    """,
                    (capture_hash, name, None if value is None else str(value), now),
                )
        conn.commit()
    finally:
        conn.close()

    evidence = transaction_evidence(transaction_uid)
    if evidence is None:
        return {"ok": False, "code": "not_found", "answer": "保存后读不到这笔交易了。"}
    evidence["saved_fields"] = sorted(changed)
    evidence["persisted"] = bool(capture_hash)
    return evidence


def create_manual_transaction(payload: dict) -> dict:
    """二次确认后把口述/对话账单草稿正式写入 transactions 表。"""
    if DEMO_MODE:
        return {"ok": False, "code": "demo_readonly", "answer": "演示模式下账本是只读的，不能写入新交易。"}
    if not isinstance(payload, dict):
        return {"ok": False, "code": "invalid_payload", "answer": "请求内容格式不正确。"}

    fields = payload.get("fields") if isinstance(payload.get("fields"), dict) else payload
    raw_source = str(payload.get("source") or fields.get("source") or "voice_chat").strip()
    source = raw_source if raw_source in {"voice_chat", "chat_manual"} else "voice_chat"
    raw_text = " ".join(str(payload.get("raw_text") or fields.get("raw_text") or "").split())[:600]
    draft_id = re.sub(r"[^A-Za-z0-9_-]", "", str(payload.get("draft_id") or fields.get("draft_id") or ""))[:48]

    db_file = ledger_db()
    conn = sqlite3.connect(db_file)
    conn.row_factory = sqlite3.Row
    try:
        ensure_bill_tables(conn)
        ensure_category_tables(conn)
        conn.commit()
        enabled = {
            row["id"]: row["display_name"]
            for row in conn.execute("select id, display_name from category_catalog where is_enabled = 1").fetchall()
        }

        try:
            amount = _edit_amount(fields.get("amount"))
            direction = _edit_direction(fields.get("direction") or "outflow")
            paid_at = _edit_paid_at(fields.get("paid_at") or ledger_now().replace(microsecond=0).isoformat(timespec="seconds"))
            category = str(fields.get("category") or "uncategorized").strip()
            if category not in enabled:
                all_ids = {row[0] for row in conn.execute("select id from category_catalog").fetchall()}
                if category in all_ids:
                    raise FieldError("这个分类已停用，请换一个可用分类。")
                raise FieldError("这个分类不在可选范围里。")
            merchant = _edit_text(fields.get("merchant"), "商户", 60)
            thing = _edit_text(fields.get("thing"), "消费内容", 40)
            payment_app = _edit_payment_app(fields.get("payment_app"))
            payment_method = _edit_text(fields.get("payment_method"), "支付方式", 30)
            card_last4 = _edit_card_last4(fields.get("card_last4"))
        except FieldError as exc:
            return {"ok": False, "code": "invalid_field", "answer": str(exc)}

        if not merchant and thing:
            merchant = thing[:60]
        if not merchant:
            return {"ok": False, "code": "invalid_field", "answer": "请填写商户或消费内容。"}
        if not thing:
            thing = merchant[:40]

        if draft_id:
            digest = hashlib.sha256(f"{source}:{draft_id}".encode("utf-8")).hexdigest()[:18]
            transaction_uid = f"oral_{digest}"
            existing = conn.execute(
                "select 1 from transactions where transaction_uid = ? limit 1",
                (transaction_uid,),
            ).fetchone()
            if existing is not None:
                evidence = transaction_evidence(transaction_uid)
                if evidence is not None:
                    evidence["created"] = False
                    return evidence
        else:
            transaction_uid = f"oral_{secrets.token_hex(9)}"

        now = ledger_now_iso()
        status = "已收款" if direction == "inflow" else "支付成功"
        trace_text = raw_text or f"{merchant} {'+' if direction == 'inflow' else '-'}¥{amount:.2f}"
        placeholder_merchants = {"日常消费"} | set(enabled.values())
        tx_quality = "heuristic" if merchant in placeholder_merchants else merchant_quality(merchant)
        try:
            conn.execute(
                """
                insert into transactions (
                    transaction_uid, source, payment_app, amount, direction, status, paid_at,
                    merchant, platform, thing, category, product, payment_method, card_last4,
                    confidence, raw_capture_hash, raw_text, created_at,
                    classification_source, classification_confidence, classification_status,
                    classification_reason, parse_warnings, reviewed_at, merchant_quality, extraction_status
                ) values (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1.0, NULL, ?, ?, 'manual_override', 1.0, 'resolved', 'oral_confirmed', '[]', ?, ?, 'done')
                """,
                (
                    transaction_uid,
                    source,
                    payment_app,
                    amount,
                    direction,
                    status,
                    paid_at,
                    merchant,
                    thing,
                    category,
                    thing,
                    payment_method,
                    card_last4,
                    trace_text,
                    now,
                    now,
                    tx_quality,
                ),
            )
        except sqlite3.IntegrityError:
            if draft_id:
                evidence = transaction_evidence(transaction_uid)
                if evidence is not None:
                    evidence["created"] = False
                    return evidence
            raise
        if direction == "outflow" and tx_quality == "ok":
            remember_merchant_classification(
                conn,
                merchant=merchant,
                category=category,
                thing=thing,
                confidence=1.0,
                source="manual_override",
            )
        conn.commit()
    finally:
        conn.close()

    evidence = transaction_evidence(transaction_uid)
    if evidence is None:
        return {"ok": False, "code": "not_found", "answer": "入账后未能读取交易记录。"}
    evidence["created"] = True
    return evidence


def _post_entry_facts(tx: dict, budgets: dict | None = None) -> dict:
    amount = round(float(tx.get("amount") or 0), 2)
    direction = str(tx.get("direction") or "outflow")
    category = str(tx.get("category") or "uncategorized")
    merchant = str(tx.get("merchant") or tx.get("thing") or "这笔消费").strip()
    thing = str(tx.get("thing") or "").strip()
    paid_at_str = str(tx.get("paid_at") or ledger_now_iso())
    paid_dt = parse_paid_at(paid_at_str) or ledger_now()

    day_start = paid_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    day_end = day_start + timedelta(days=1)
    month_start = paid_dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if month_start.month == 12:
        month_end = month_start.replace(year=month_start.year + 1, month=1)
    else:
        month_end = month_start.replace(month=month_start.month + 1)

    labels = category_labels(ledger_db())
    cat_name = labels.get(category, category or "未分类")

    day_summary = _tool_query_spending_summary({
        "start_date": day_start.isoformat(timespec="seconds"),
        "end_date": day_end.isoformat(timespec="seconds"),
    }).get("summary", {})
    month_cat_rows = _tool_query_spending_summary({
        "start_date": month_start.isoformat(timespec="seconds"),
        "end_date": month_end.isoformat(timespec="seconds"),
        "group_by": "category",
    }).get("rows", [])

    day_total = round(float(day_summary.get("total_outflow_cny") or 0), 2)
    day_count = int(day_summary.get("outflow_transaction_count") or 0)
    cat_row = next((r for r in month_cat_rows if r.get("group") == category), None)
    month_cat_count = int((cat_row or {}).get("outflow_count") or 0)
    month_cat_total = round(float((cat_row or {}).get("outflow_cny") or 0), 2)

    # 演示模式未真实写库时，把当前预览入账的这一笔计入口径，保证点评数字与画面一致
    if DEMO_MODE and direction == "outflow" and amount > 0:
        day_total = round(day_total + amount, 2)
        day_count += 1
        month_cat_count += 1
        month_cat_total = round(month_cat_total + amount, 2)

    clean_budgets = sanitized_budgets(budgets)
    day_budget = float(clean_budgets.get("day") or 0)
    month_budget = float(clean_budgets.get("month") or 0)
    is_today = paid_dt.date() == ledger_now().date()
    is_late_night_food = (
        direction == "outflow"
        and category in READY_FOOD_DRINK_CATEGORIES
        and (paid_dt.hour >= 22 or paid_dt.hour < 5)
    )
    return {
        "amount_cny": amount,
        "direction": direction,
        "merchant": merchant,
        "thing": thing,
        "category": category,
        "category_name": cat_name,
        "paid_at": paid_dt.isoformat(timespec="seconds"),
        "hour": paid_dt.hour,
        "is_today": is_today,
        "is_late_night_food": is_late_night_food,
        "day_outflow_total_cny": day_total,
        "day_outflow_count": day_count,
        "month_category_count": month_cat_count,
        "month_category_total_cny": month_cat_total,
        "day_budget_cny": day_budget if day_budget > 0 else None,
        "day_budget_remaining_cny": round(day_budget - day_total, 2) if day_budget > 0 else None,
        "month_budget_cny": month_budget if month_budget > 0 else None,
    }


def _fallback_post_entry_comment(facts: dict) -> str:
    amount = facts["amount_cny"]
    cat_name = facts["category_name"]
    if facts["direction"] == "inflow":
        return f"这笔 ¥{amount:.2f} 收入已记妥，不会混入日常支出统计。"

    cat_count = facts["month_category_count"]
    cat_total = facts["month_category_total_cny"]
    if facts["is_late_night_food"]:
        return f"深夜这笔 ¥{amount:.2f} 已归入{cat_name}（当月第 {cat_count} 笔，累计 ¥{cat_total:.2f}），吃完早点休息。"

    rem = facts["day_budget_remaining_cny"]
    if facts["is_today"] and rem is not None:
        if rem >= 0:
            return f"已归入{cat_name}（本月第 {cat_count} 笔）；今日共支出 ¥{facts['day_outflow_total_cny']:.2f}，日预算还剩 ¥{rem:.2f}。"
        return f"已归入{cat_name}（本月第 {cat_count} 笔）；今日支出 ¥{facts['day_outflow_total_cny']:.2f}，已超日预算 ¥{abs(rem):.2f}。"

    date_prefix = "今日" if facts["is_today"] else facts["paid_at"][:10]
    return f"已记妥，{date_prefix}已支出 ¥{facts['day_outflow_total_cny']:.2f}；本月{cat_name}第 {cat_count} 笔（累计 ¥{cat_total:.2f}）。"


def generate_post_entry_comment(tx: dict | None, budgets: dict | None = None) -> dict:
    """入账成功后生成一句 25~50 字、忠于最新账本数字的简短 CFO 点评。"""
    if not isinstance(tx, dict) or not tx.get("amount"):
        return {"ok": False, "code": "invalid_transaction", "comment": ""}

    facts = _post_entry_facts(tx, budgets)
    api_key = os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        return {"ok": True, "model": "local", "comment": _fallback_post_entry_comment(facts)}

    system = (
        "你是用户的私人 CFO Agent。用户刚刚确认入账了一笔账单，请基于给定的最新权威统计，"
        "回一句简短、自然、有温度又有分寸的账后点评（严格控制在 1 句话、24 到 52 个汉字以内，不要换行、不要列表、不要标题）。"
        "要求：1. 必须带 1 到 2 个真实数据锚点（如本月该分类第几笔/累计多少，或今日预算还剩/超了多少）；"
        "2. 若 is_late_night_food 为 true，可顺带一句温和的晚间休息提醒；"
        "3. 若 direction 为 inflow，只确认入账且不混入支出口径；"
        "4. 严禁编造 JSON 之外的数字，严禁说教或使用“温馨提示/根据数据”等模板腔。"
    )
    request_body = {
        "model": DEEPSEEK_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": json.dumps(facts, ensure_ascii=False)},
        ],
        "temperature": 0.45,
        "max_tokens": 110,
        "stream": False,
    }
    req = urllib.request.Request(
        f"{DEEPSEEK_BASE_URL}/chat/completions",
        data=json.dumps(request_body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8.0) as response:
            data = json.loads(response.read().decode("utf-8"))
        comment = " ".join(str(data.get("choices", [{}])[0].get("message", {}).get("content") or "").split()).strip()
        if comment:
            return {"ok": True, "model": data.get("model", DEEPSEEK_MODEL), "comment": comment}
    except Exception:
        pass
    return {"ok": True, "model": "fallback", "comment": _fallback_post_entry_comment(facts)}


def _safe_related_ocr_path(image_path: str | None) -> Path | None:
    image = _safe_capture_image_path(image_path)
    if image is None:
        return None
    candidate = current_ledger().ocr_text_dir / f"{image.stem}.txt"
    try:
        resolved = candidate.resolve(strict=True)
        resolved.relative_to(current_ledger().data_dir.resolve(strict=True))
    except (FileNotFoundError, OSError, ValueError):
        return None
    return resolved if resolved.is_file() else None


def _has_table(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute("select 1 from sqlite_master where type = 'table' and name = ?", (name,)).fetchone() is not None


def _image_still_referenced(conn: sqlite3.Connection, image_path: str, has_jobs: bool) -> bool:
    """旧邮件链路里一张图可能对应多条捕获，还有别的记录在用就留着文件。"""
    if conn.execute("select 1 from raw_bill_captures where image_path = ? limit 1", (image_path,)).fetchone():
        return True
    return has_jobs and conn.execute("select 1 from capture_jobs where image_path = ? limit 1", (image_path,)).fetchone() is not None


def delete_transaction(transaction_uid: str) -> dict:
    if DEMO_MODE:
        return {"ok": False, "code": "demo_readonly", "answer": "演示模式下账本是只读的，不能删除交易。"}
    if not transaction_uid:
        return {"ok": False, "code": "missing_uid", "answer": "缺少交易编号。"}

    conn = sqlite3.connect(ledger_db())
    conn.row_factory = sqlite3.Row
    deleted_files: list[str] = []
    try:
        row = conn.execute(
            """
            select t.raw_capture_hash, c.image_path
            from transactions t
            left join raw_bill_captures c on c.capture_hash = t.raw_capture_hash
            where t.transaction_uid = ? limit 1
            """,
            (transaction_uid,),
        ).fetchone()
        if row is None:
            return {"ok": False, "code": "not_found", "answer": "找不到这笔交易。"}

        # 同一笔交易可能被截过好几次：每次上传都有自己的截图、OCR 原文和上传记录，
        # 交易行只指向最新那张。删交易时把这几份一起清掉，「记一笔」里也就不再列出它们。
        captures = {row["raw_capture_hash"]: row["image_path"]} if row["raw_capture_hash"] else {}
        has_jobs = _has_table(conn, "capture_jobs")
        job_images = (
            [job["image_path"] for job in conn.execute(
                "select image_path from capture_jobs where transaction_uid = ?", (transaction_uid,)
            )]
            if has_jobs
            else []
        )
        for job_image in job_images:
            for capture in conn.execute(
                "select capture_hash, image_path from raw_bill_captures where image_path = ?", (job_image,)
            ):
                captures[capture["capture_hash"]] = capture["image_path"]

        conn.execute("delete from transactions where transaction_uid = ?", (transaction_uid,))
        if has_jobs:
            conn.execute("delete from capture_jobs where transaction_uid = ?", (transaction_uid,))
        orphaned = [
            capture_hash
            for capture_hash in captures
            if not conn.execute("select 1 from transactions where raw_capture_hash = ? limit 1", (capture_hash,)).fetchone()
        ]
        for capture_hash in orphaned:
            conn.execute("delete from transaction_overrides where raw_capture_hash = ?", (capture_hash,))
            conn.execute("delete from raw_bill_captures where capture_hash = ?", (capture_hash,))
        images = {captures[capture_hash] for capture_hash in orphaned} | set(job_images)
        for image_path in sorted(path for path in images if path):
            if _image_still_referenced(conn, image_path, has_jobs):
                continue
            # 先删本地工件；若文件系统拒绝操作，数据库事务不会提交，记录仍可追溯。
            for artifact in (_safe_capture_image_path(image_path), _safe_related_ocr_path(image_path)):
                if artifact is not None:
                    artifact.unlink()
                    deleted_files.append(str(artifact))
        capture_is_orphaned = bool(orphaned)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return {
        "ok": True,
        "deleted_uid": transaction_uid,
        "deleted_capture": bool(capture_is_orphaned),
        "deleted_file_count": len(deleted_files),
    }


def transaction_evidence_image_path(transaction_uid: str) -> Path | None:
    if not transaction_uid:
        return None
    conn = sqlite3.connect(ledger_db())
    try:
        row = conn.execute(
            """
            select c.image_path
            from transactions t
            join raw_bill_captures c on c.capture_hash = t.raw_capture_hash
            where t.transaction_uid = ?
            limit 1
            """,
            (transaction_uid,),
        ).fetchone()
    finally:
        conn.close()
    return _safe_capture_image_path(row[0] if row else None)


_SCHEMA_READY: set[str] = set()
_SCHEMA_LOCK = threading.Lock()


def ensure_ledger_schema(ledger: Ledger) -> None:
    """每个账本在本进程里第一次被访问时建表/补列，之后直接跳过。"""
    key = str(ledger.db_path.resolve())
    if key in _SCHEMA_READY:
        return
    with _SCHEMA_LOCK:
        if key in _SCHEMA_READY:
            return
        ledger.db_path.parent.mkdir(parents=True, exist_ok=True)
        _create_schema(ledger.db_path)
        _SCHEMA_READY.add(key)


def _create_schema(db_path: Path) -> None:
    conn = sqlite3.connect(db_path)
    try:
        ensure_bill_tables(conn)
        ensure_category_tables(conn)
        ensure_prompt_tables(conn)
        conn.execute(
            """
            create table if not exists profile_reports (
                id integer primary key autoincrement,
                ledger_fingerprint text not null,
                prompt_version text not null,
                report_json text not null,
                model text,
                generated_at text not null,
                unique (ledger_fingerprint, prompt_version)
            )
            """
        )
        # AI 推荐提问已改为前端内置问题库，这张缓存表不再有人读写。
        conn.execute("drop table if exists suggested_questions")
        conn.commit()
    finally:
        conn.close()


def trigger_background_classification() -> bool:
    if DEMO_MODE:
        return False
    return start_background_enrichment(
        ledger_db(),
        api_key=os.environ.get("DEEPSEEK_API_KEY"),
        base_url=DEEPSEEK_BASE_URL,
        model=DEEPSEEK_MODEL,
        timeout=CLASSIFICATION_TIMEOUT_SECONDS,
    )


_CAPTURE_WORKER: CaptureWorker | None = None
_CAPTURE_WORKER_LOCK = threading.Lock()


def _classify_after_capture(ledger: Ledger) -> None:
    with use_ledger(ledger):
        trigger_background_classification()


def capture_worker() -> CaptureWorker:
    global _CAPTURE_WORKER
    with _CAPTURE_WORKER_LOCK:
        if _CAPTURE_WORKER is None:
            _CAPTURE_WORKER = CaptureWorker(CAPTURE_CONCURRENCY, on_stored=_classify_after_capture)
        return _CAPTURE_WORKER


CORRECTION_LABELS = {"amount": "金额", "paid_at": "支付时间", "merchant": "商户"}


def describe_capture_job(job: dict, *, duplicate: bool = False) -> dict:
    """把任务整理成快捷指令和网页都能直接用的结果；message 会被快捷指令原样弹成通知。"""
    status = job.get("status") or "queued"
    payload = {
        "ok": status != "failed",
        "status": status,
        "duplicate": duplicate,
        "job_id": job.get("id"),
        "source": job.get("source"),
        "created_at": job.get("created_at"),
        "transaction_uid": job.get("transaction_uid"),
        "amount": job.get("amount"),
        "merchant": job.get("merchant"),
        "paid_at": job.get("paid_at"),
        "needs_correction": False,
        "missing_fields": [],
    }
    if status == "done":
        missing = correction_fields(job)
        payload["needs_correction"] = bool(missing)
        payload["missing_fields"] = missing
        amount = job.get("amount")
        if missing:
            labels = "、".join(CORRECTION_LABELS[field] for field in missing)
            message = f"已收到，但{labels}没认出来，请到网页里补全"
        else:
            message = f"已记账 ¥{float(amount):.2f} · {job.get('merchant')}"
            if duplicate:
                message = f"这张截图记过了：¥{float(amount):.2f} · {job.get('merchant')}"
    elif status == "failed":
        message = f"识别失败：{job.get('error') or '未知错误'}"
    else:
        message = "已收到，正在识别，稍后在网页里查看"
    payload["message"] = message
    return payload


def extract_upload_image(content_type: str, body: bytes) -> bytes:
    """快捷指令「获取 URL 内容」两种发法都接：表单（multipart）或直接把文件当请求体。"""
    if content_type.lower().startswith("multipart/form-data"):
        from email import policy
        from email.parser import BytesParser

        message = BytesParser(policy=policy.HTTP).parsebytes(
            f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1", errors="replace") + body
        )
        parts = [part for part in message.iter_parts() if not part.is_multipart()] if message.is_multipart() else []
        # 优先取带文件名的那一段；快捷指令的字段名用户可能随手改，不按字段名找
        parts.sort(key=lambda part: part.get_filename() is None)
        for part in parts:
            data = part.get_payload(decode=True) or b""
            if data:
                return data
        raise CaptureRejected("表单里没有找到截图文件。", code="missing_image")
    if not body:
        raise CaptureRejected("请求里没有截图。", code="missing_image")
    return body


class CFORequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    user: dict | None = None
    via_upload_token = False

    def session_token(self) -> str | None:
        return parse_cookies(self.headers.get("Cookie")).get(AUTH_COOKIE_NAME)

    def bearer_token(self) -> str | None:
        header = self.headers.get("Authorization", "")
        if header[:7].lower() != "bearer ":
            return None
        return header[7:].strip() or None

    def request_ledger(self) -> Ledger | None:
        if DEMO_MODE:
            return DEMO_LEDGER
        self.via_upload_token = False
        bearer = self.bearer_token()
        if bearer and self.command == "POST" and urlparse(self.path).path == "/api/v1/captures":
            # 上传密钥只在这一个接口上认，拿着它访问别的接口一律当未登录
            self.user = ACCOUNTS.upload_token_user(bearer)
            self.via_upload_token = self.user is not None
        else:
            self.user = ACCOUNTS.session_user(self.session_token())
        return ACCOUNTS.ledger_for(self.user) if self.user else None

    def dispatch_with_ledger(self, route) -> None:
        # 请求头解析完才知道是谁，所以在这里而不是更早绑定账本；
        # 业务函数一律通过 current_ledger() 读取，请求结束即解绑。
        # 未登录时不绑定任何账本：漏了鉴权的路由会直接报错，而不是读到某个默认库。
        self.user = None
        ledger = self.request_ledger()
        if ledger is None:
            route()
            return
        ensure_ledger_schema(ledger)
        with use_ledger(ledger):
            route()

    def do_GET(self) -> None:
        self.dispatch_with_ledger(self.route_GET)

    def do_HEAD(self) -> None:
        self.dispatch_with_ledger(self.route_HEAD)

    def do_POST(self) -> None:
        self.dispatch_with_ledger(self.route_POST)

    def do_PATCH(self) -> None:
        self.dispatch_with_ledger(self.route_PATCH)

    def do_PUT(self) -> None:
        self.dispatch_with_ledger(self.route_PUT)

    def do_DELETE(self) -> None:
        self.dispatch_with_ledger(self.route_DELETE)

    def end_headers(self) -> None:
        path = urlparse(self.path).path
        if path.startswith("/assets/"):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        elif path in PUBLIC_BRAND_FILES:
            self.send_header("Cache-Control", PUBLIC_BRAND_FILES[path][2])
        else:
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def is_authenticated(self) -> bool:
        return DEMO_MODE or self.user is not None

    def client_ip(self) -> str:
        # 网关后面时取 X-Forwarded-For 的第一个地址，只用于登录限流
        forwarded = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        return forwarded or self.client_address[0]

    def is_cross_site_write(self) -> bool:
        """写请求带了 Origin 且和 Host 不一致，就当跨站伪造拒掉（配合 SameSite=Lax 兜底）。"""
        origin = self.headers.get("Origin")
        if not origin or origin == "null":
            return bool(origin)
        return urlparse(origin).netloc != self.headers.get("Host", "")

    def send_auth_page(
        self, mode: str = "login", error: str = "", status: HTTPStatus = HTTPStatus.OK, values: dict | None = None
    ) -> None:
        body = render_auth_page(mode, error, values, needs_invite=ACCOUNTS.needs_invite())
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def redirect(self, location: str, *, cookie: str | None = None) -> None:
        self.send_response(HTTPStatus.SEE_OTHER)
        self.send_header("Location", location)
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()

    def session_cookie(self, token: str) -> str:
        secure_flag = "Secure; " if self.headers.get("X-Forwarded-Proto", "").lower() == "https" else ""
        return f"{AUTH_COOKIE_NAME}={token}; HttpOnly; {secure_flag}SameSite=Lax; Path=/; Max-Age={SESSION_MAX_AGE_SECONDS}"

    @staticmethod
    def cleared_session_cookie() -> str:
        return f"{AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"

    def read_form_body(self) -> dict[str, str]:
        length = min(int(self.headers.get("Content-Length", "0") or 0), MAX_REQUEST_BODY_BYTES)
        return parse_form(self.rfile.read(length).decode("utf-8", errors="replace"))

    def handle_login(self) -> None:
        form = self.read_form_body()
        email = form.get("email", "").strip().lower()
        throttle_keys = (f"ip:{self.client_ip()}", f"email:{email}")
        if LOGIN_THROTTLE.blocked(*throttle_keys):
            self.send_auth_page("login", "尝试次数太多，请 15 分钟后再试。", HTTPStatus.TOO_MANY_REQUESTS, form)
            return
        try:
            user = ACCOUNTS.authenticate(email, form.get("password", ""))
        except AccountError as exc:
            LOGIN_THROTTLE.fail(*throttle_keys)
            self.send_auth_page("login", str(exc), HTTPStatus(exc.status), form)
            return
        LOGIN_THROTTLE.clear(f"email:{email}")
        token = ACCOUNTS.create_session(user["id"], self.headers.get("User-Agent"))
        self.redirect("/", cookie=self.session_cookie(token))

    def handle_register(self) -> None:
        form = self.read_form_body()
        throttle_key = f"register:{self.client_ip()}"
        if LOGIN_THROTTLE.blocked(throttle_key):
            self.send_auth_page("register", "尝试次数太多，请稍后再试。", HTTPStatus.TOO_MANY_REQUESTS, form)
            return
        try:
            user = ACCOUNTS.register(
                form.get("email"), form.get("password"), form.get("display_name"), form.get("invite")
            )
        except AccountError as exc:
            if exc.code == "invalid_invite":
                LOGIN_THROTTLE.fail(throttle_key)
            self.send_auth_page("register", str(exc), HTTPStatus(exc.status), form)
            return
        ensure_ledger_schema(ACCOUNTS.ledger_for(user))
        token = ACCOUNTS.create_session(user["id"], self.headers.get("User-Agent"))
        self.redirect("/", cookie=self.session_cookie(token))

    def account_error(self, error: AccountError) -> None:
        self.send_json({"ok": False, "code": error.code, "answer": str(error)}, status=HTTPStatus(error.status))

    def me_payload(self) -> dict:
        if DEMO_MODE:
            return {"ok": True, "demo": True, "user": {"display_name": DEMO_LEDGER.display_name, "is_admin": False}}
        user = self.user or {}
        return {
            "ok": True,
            "demo": False,
            "user": {
                "email": user.get("email"),
                "display_name": user.get("display_name"),
                "is_admin": bool(user.get("is_admin")),
                "created_at": user.get("created_at"),
            },
        }

    def discard_request_body(self, length: int) -> None:
        """拒绝上传前先把请求体读完再回话：iPhone 还在发截图时连接被掐断，
        快捷指令只会报「网络连接已中断」，看不到我们给的提示。太大的就不读了，直接断开。"""
        if length <= 0 or length > UPLOAD_DRAIN_LIMIT:
            # 没读的请求体留在连接里会污染下一个请求
            self.close_connection = True
            return
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 64 * 1024))
            if not chunk:
                self.close_connection = True
                return
            remaining -= len(chunk)

    def handle_capture_upload(self) -> None:
        if DEMO_MODE:
            self.send_json({"ok": False, "code": "demo_readonly", "message": "演示模式不能上传截图。"}, status=HTTPStatus.FORBIDDEN)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if self.user is None:
            self.discard_request_body(length)
            self.send_json(
                {"ok": False, "code": "unauthorized", "message": "上传密钥无效或已失效，请在网页「记一笔 → 连接 iPhone」里重新生成。"},
                status=HTTPStatus.UNAUTHORIZED,
            )
            return
        if not self.via_upload_token and self.is_cross_site_write():
            self.discard_request_body(length)
            self.send_json({"ok": False, "code": "cross_site", "message": "请求来源不受信任。"}, status=HTTPStatus.FORBIDDEN)
            return
        if length <= 0 or length > MAX_UPLOAD_BYTES:
            self.discard_request_body(length)
            too_big = length > MAX_UPLOAD_BYTES
            self.send_json(
                {
                    "ok": False,
                    "code": "payload_too_large" if too_big else "missing_image",
                    "message": f"截图太大了（上限 {MAX_UPLOAD_BYTES // 1024 // 1024}MB）。" if too_big else "请求里没有截图。",
                },
                status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE if too_big else HTTPStatus.BAD_REQUEST,
            )
            return
        body = self.rfile.read(length)
        limit_key = f"upload:{self.user['id']}"
        if UPLOAD_LIMIT.blocked(limit_key):
            self.send_json({"ok": False, "code": "rate_limited", "message": "上传太频繁了，请过几分钟再试。"}, status=HTTPStatus.TOO_MANY_REQUESTS)
            return
        UPLOAD_LIMIT.fail(limit_key)
        ledger = current_ledger()
        try:
            image = extract_upload_image(self.headers.get("Content-Type", ""), body)
            job, created = capture_queue.save_capture(
                ledger, image, source="shortcut_upload" if self.via_upload_token else "web_upload"
            )
        except CaptureRejected as exc:
            self.send_json({"ok": False, "code": exc.code, "message": str(exc)}, status=HTTPStatus(exc.status))
            return
        if job["status"] == "queued":
            future = capture_worker().submit(ledger, job["id"])
            try:
                job = future.result(timeout=CAPTURE_WAIT_SECONDS)
            except Exception:
                # 超时：识别还在后台跑，先告诉手机「收到了」，结果去网页看
                job = capture_queue.get_job(ledger, job["id"]) or job
        payload = describe_capture_job(job, duplicate=not created)
        status = HTTPStatus.ACCEPTED if job.get("status") in {"queued", "processing"} else HTTPStatus.OK
        if job.get("status") == "failed":
            status = HTTPStatus.UNPROCESSABLE_ENTITY
        self.send_json(payload, status=status)

    def public_base_url(self) -> str:
        if PUBLIC_BASE_URL:
            return PUBLIC_BASE_URL
        proto = self.headers.get("X-Forwarded-Proto", "").split(",")[0].strip() or "http"
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost"
        return f"{proto}://{host}"

    def upload_settings_payload(self, token: str | None = None) -> dict:
        status = ACCOUNTS.upload_token_status(self.user["id"])
        jobs = capture_queue.recent_jobs(current_ledger(), limit=1)
        return {
            "ok": True,
            "upload_url": f"{self.public_base_url()}/api/v1/captures",
            "shortcut_url": SHORTCUT_INSTALL_URL or None,
            "token": token,
            "token_status": status,
            "last_capture": describe_capture_job(jobs[0]) if jobs else None,
        }

    def route_account_api(self, method: str, path: str) -> bool:
        """/api/v1/me、/api/v1/settings/*、/api/v1/invites。返回 True 表示已处理。"""
        if path == "/api/v1/me" and method == "GET":
            self.send_json(self.me_payload())
            return True
        if path == "/api/v1/settings/budgets" and method == "GET":
            budgets = None if DEMO_MODE else ACCOUNTS.get_budgets(self.user["id"])
            self.send_json({"ok": True, "budgets": budgets})
            return True
        if path == "/api/v1/upload-token" and method == "GET":
            if DEMO_MODE:
                self.send_json({"ok": False, "code": "demo_readonly", "answer": "演示模式不能连接 iPhone。"}, status=HTTPStatus.FORBIDDEN)
            else:
                self.send_json(self.upload_settings_payload())
            return True
        if path == "/api/v1/captures" and method == "GET":
            jobs = [] if DEMO_MODE else capture_queue.recent_jobs(current_ledger())
            self.send_json({"ok": True, "captures": [describe_capture_job(job) for job in jobs]})
            return True
        if path == "/api/v1/invites" and method == "GET":
            if DEMO_MODE or not self.user.get("is_admin"):
                self.send_json({"ok": False, "code": "forbidden", "answer": "只有管理员能管理邀请码。"}, status=HTTPStatus.FORBIDDEN)
            else:
                self.send_json({"ok": True, "invites": ACCOUNTS.list_invites()})
            return True
        if method == "GET" or not path.startswith("/api/v1/"):
            return False
        if DEMO_MODE:
            self.send_json({"ok": False, "code": "demo_readonly", "answer": "演示模式不能修改账户设置。"}, status=HTTPStatus.FORBIDDEN)
            return True
        try:
            if path == "/api/v1/me" and method == "PATCH":
                user = ACCOUNTS.update_display_name(self.user["id"], self.read_json_body().get("display_name"))
                self.user = user
                self.send_json(self.me_payload())
            elif path == "/api/v1/me/password" and method == "POST":
                payload = self.read_json_body()
                ACCOUNTS.change_password(
                    self.user["id"],
                    payload.get("current_password"),
                    payload.get("new_password"),
                    keep_session=self.session_token(),
                )
                self.send_json({"ok": True})
            elif path == "/api/v1/settings/budgets" and method == "PUT":
                budgets = ACCOUNTS.set_budgets(self.user["id"], self.read_json_body().get("budgets"))
                self.send_json({"ok": True, "budgets": budgets})
            elif path == "/api/v1/upload-token" and method == "POST":
                token = ACCOUNTS.rotate_upload_token(self.user["id"])["token"]
                self.send_json(self.upload_settings_payload(token), status=HTTPStatus.CREATED)
            elif path == "/api/v1/upload-token" and method == "DELETE":
                ACCOUNTS.revoke_upload_tokens(self.user["id"])
                self.send_json(self.upload_settings_payload())
            elif path == "/api/v1/invites" and method == "POST":
                if not self.user.get("is_admin"):
                    self.send_json({"ok": False, "code": "forbidden", "answer": "只有管理员能生成邀请码。"}, status=HTTPStatus.FORBIDDEN)
                else:
                    self.send_json({"ok": True, "invite": ACCOUNTS.create_invite(self.user["id"])}, status=HTTPStatus.CREATED)
            else:
                return False
        except AccountError as exc:
            self.account_error(exc)
        except CategoryError as exc:
            self.category_error(exc)
        except json.JSONDecodeError:
            self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
        return True

    def guard_write(self, method: str, path: str) -> bool:
        """写请求的公共入口检查：跨站拦截、登录校验、账户类接口分流。返回 True 表示已处理完。"""
        if self.is_cross_site_write():
            self.send_json({"ok": False, "code": "cross_site", "answer": "请求来源不受信任。"}, status=HTTPStatus.FORBIDDEN)
            return True
        if not self.is_authenticated():
            self.send_unauthorized_json()
            return True
        return self.route_account_api(method, path)

    def send_unauthorized_json(self) -> None:
        self.send_json({"ok": False, "code": "unauthorized", "answer": "请先登录后再访问。"}, status=HTTPStatus.UNAUTHORIZED)

    def send_json(self, payload: dict, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length > MAX_REQUEST_BODY_BYTES:
            raise CategoryError("请求内容过长。", code="payload_too_large", status=413)
        payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        if not isinstance(payload, dict):
            raise CategoryError("请求格式必须是 JSON 对象。", code="invalid_json")
        return payload

    def category_error(self, error: CategoryError) -> None:
        self.send_json(
            {"ok": False, "code": error.code, "answer": str(error), **error.detail},
            status=HTTPStatus(error.status),
        )

    def allow_category_write(self, subject: str = "分类") -> bool:
        if DEMO_MODE:
            self.send_json(
                {"ok": False, "code": "demo_readonly", "answer": f"演示模式只能查看{subject}，不能修改。"},
                status=HTTPStatus.FORBIDDEN,
            )
            return False
        if not self.is_authenticated():
            self.send_unauthorized_json()
            return False
        return True

    def send_public_brand_file(self, path: str, *, head_only: bool = False) -> bool:
        resolved = resolve_public_brand_file(path)
        if resolved is None:
            return False
        file_path, content_type, _cache_control = resolved
        content = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        if not head_only:
            self.wfile.write(content)
        return True

    def route_HEAD(self) -> None:
        path = urlparse(self.path).path
        if path == "/health":
            body = json.dumps({"ok": True}, ensure_ascii=False).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return

        if self.send_public_brand_file(path, head_only=True):
            return

        if not self.is_authenticated():
            if path == "/" or path.endswith(".html"):
                self.redirect("/login" if ACCOUNTS.needs_invite() else "/register")
            else:
                self.send_response(HTTPStatus.UNAUTHORIZED)
                self.send_header("Content-Length", "0")
                self.end_headers()
            return

        if not is_public_static_path(path):
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        super().do_HEAD()

    def route_GET(self) -> None:
        parsed_url = urlparse(self.path)
        path = parsed_url.path
        if path == "/health":
            self.send_json({"ok": True})
            return

        if self.send_public_brand_file(path):
            return

        if path in {"/login", "/register"}:
            if self.is_authenticated():
                self.redirect("/")
            else:
                self.send_auth_page(path.lstrip("/"))
            return

        if not self.is_authenticated():
            if path == "/" or path.endswith(".html"):
                # 一个账户都没有时直接去注册页，第一个注册的人就是管理员
                self.redirect("/login" if ACCOUNTS.needs_invite() else "/register")
            else:
                self.send_unauthorized_json()
            return

        if path.startswith("/api/v1/") and self.route_account_api("GET", path):
            return

        if path == "/data.json":
            try:
                self.send_json(build_payload())
            except Exception as exc:
                self.send_json({"ok": False, "error": safe_error_message("账本读取失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/categories":
            try:
                self.send_json(get_catalog(ledger_db(), demo=DEMO_MODE))
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("分类目录读取失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/custom-prompts":
            try:
                self.send_json(list_prompts(ledger_db()))
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("我的常问读取失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/profile-report":
            try:
                self.send_json(latest_profile_report())
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("账单人格报告读取失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/voice/status":
            self.send_json(asr_providers.asr_status())
            return

        if path == "/api/transaction-evidence":
            transaction_uid = parse_qs(parsed_url.query).get("uid", [""])[0]
            try:
                payload = transaction_evidence(transaction_uid)
                if payload is None:
                    self.send_json({"ok": False, "answer": "没有找到这笔交易。"}, status=HTTPStatus.NOT_FOUND)
                else:
                    self.send_json(payload)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("交易证据读取失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/transaction-evidence-image":
            transaction_uid = parse_qs(parsed_url.query).get("uid", [""])[0]
            image_path = transaction_evidence_image_path(transaction_uid)
            if image_path is None:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            content = image_path.read_bytes()
            # 新截图留底是 WebP；老版本 Python 的 mimetypes 不一定认识它
            mime_type = (
                "image/webp" if image_path.suffix.lower() == ".webp"
                else mimetypes.guess_type(image_path.name)[0] or "application/octet-stream"
            )
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", mime_type)
            self.send_header("Content-Length", str(len(content)))
            # 证据图入账后不会再变，反复打开同一笔账不用重新下载
            self.send_header("Cache-Control", "private, max-age=86400")
            self.end_headers()
            self.wfile.write(content)
            return

        if not is_public_static_path(path):
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        if path in {"/", "/index.html"}:
            self.send_index_page()
            return

        super().do_GET()

    def send_index_page(self) -> None:
        """首页带上当前账户的称呼，开场页第一帧就能显示，不用等接口。
        称呼是验证登录时顺手查出来的，不多查库；首页是 no-store，不会串到别人那里。"""
        page = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        owner = "" if DEMO_MODE else str((self.user or {}).get("display_name") or "")
        meta = f'<meta name="cfo-owner" content="{html.escape(owner, quote=True)}" />'
        body = page.replace("</head>", f"    {meta}\n  </head>", 1).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def route_POST(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/v1/login" or path == "/api/v1/register":
            if DEMO_MODE:
                self.redirect("/")
            elif self.is_cross_site_write():
                self.send_auth_page("login", "请求来源不受信任。", HTTPStatus.FORBIDDEN)
            elif path == "/api/v1/login":
                self.handle_login()
            else:
                self.handle_register()
            return

        if path == "/api/v1/captures":
            self.handle_capture_upload()
            return

        if path == "/api/v1/logout":
            if not self.is_cross_site_write():
                ACCOUNTS.revoke_session(self.session_token())
            self.redirect("/login", cookie=self.cleared_session_cookie())
            return

        if self.guard_write("POST", path):
            return

        if path == "/api/categories":
            if DEMO_MODE:
                self.send_json({"ok": False, "code": "demo_readonly", "answer": "演示模式只能查看分类，不能新建。"}, status=HTTPStatus.FORBIDDEN)
                return
            try:
                item = create_category(ledger_db(), self.read_json_body())
                self.send_json({"ok": True, "category": item}, status=HTTPStatus.CREATED)
            except CategoryError as exc:
                self.category_error(exc)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("新建分类失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/custom-prompts":
            if not self.allow_category_write("我的常问"):
                return
            try:
                item = create_prompt(ledger_db(), self.read_json_body())
                self.send_json({"ok": True, "prompt": item}, status=HTTPStatus.CREATED)
            except CategoryError as exc:
                self.category_error(exc)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("新建常问失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/voice/transcribe":
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length <= 0 or length > asr_providers.MAX_AUDIO_BYTES:
                self.discard_request_body(length)
                too_large = length > asr_providers.MAX_AUDIO_BYTES
                self.send_json(
                    {
                        "ok": False,
                        "code": "audio_too_large" if too_large else "empty_audio",
                        "answer": "录音文件过大，单条口述请控制在 60 秒以内。" if too_large else "没有收到语音数据。",
                    },
                    status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE if too_large else HTTPStatus.BAD_REQUEST,
                )
                return
            audio_body = self.rfile.read(length)
            try:
                text = asr_providers.transcribe_wav(audio_body)
                self.send_json({"ok": True, "text": text, "provider": asr_providers.provider_name()})
            except ASRError as exc:
                self.send_json({"ok": False, "code": exc.code, "answer": str(exc)}, status=HTTPStatus(exc.status))
            except Exception as exc:
                self.send_json(
                    {"ok": False, "code": "asr_failed", "answer": safe_error_message("语音识别失败", exc)},
                    status=HTTPStatus.INTERNAL_SERVER_ERROR,
                )
            return

        if path == "/api/transaction-create":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length > MAX_REQUEST_BODY_BYTES:
                    self.send_json({"ok": False, "answer": "请求内容过长。"}, status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                    return
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                result = create_manual_transaction(payload)
                status = (
                    (HTTPStatus.CREATED if result.get("created") else HTTPStatus.OK)
                    if result.get("ok")
                    else (HTTPStatus.FORBIDDEN if result.get("code") == "demo_readonly" else HTTPStatus.BAD_REQUEST)
                )
                self.send_json(result, status=status)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("创建交易失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/transaction-comment":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length > MAX_REQUEST_BODY_BYTES:
                    self.send_json({"ok": False, "answer": "请求内容过长。"}, status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                    return
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                result = generate_post_entry_comment(payload.get("transaction"), payload.get("budgets"))
                self.send_json(result, status=HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "comment": ""}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/transaction-edit":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length > MAX_REQUEST_BODY_BYTES:
                    self.send_json({"ok": False, "answer": "请求内容过长。"}, status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                    return
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                result = update_transaction_fields(str(payload.get("uid", "")).strip(), payload.get("fields"))
                status = HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST
                if result.get("code") == "not_found":
                    status = HTTPStatus.NOT_FOUND
                elif result.get("code") == "demo_readonly":
                    status = HTTPStatus.FORBIDDEN
                self.send_json(result, status=status)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("保存交易改动失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/transaction-delete":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length > MAX_REQUEST_BODY_BYTES:
                    self.send_json({"ok": False, "answer": "请求内容过长。"}, status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                    return
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                result = delete_transaction(str(payload.get("uid", "")).strip())
                status = HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST
                if result.get("code") == "not_found":
                    status = HTTPStatus.NOT_FOUND
                elif result.get("code") == "demo_readonly":
                    status = HTTPStatus.FORBIDDEN
                self.send_json(result, status=status)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("删除交易失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/profile-report":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length > MAX_REQUEST_BODY_BYTES:
                    self.send_json({"ok": False, "answer": "请求内容过长。"}, status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                    return
                raw_body = self.rfile.read(length).decode("utf-8")
                payload = json.loads(raw_body or "{}")
                result = generate_profile_report(force=bool(payload.get("force")))
                self.send_json(result, status=HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_GATEWAY)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("账单人格报告生成失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path != "/api/chat":
            self.send_json({"error": "not found"}, status=HTTPStatus.NOT_FOUND)
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > MAX_REQUEST_BODY_BYTES:
                self.send_json({"ok": False, "answer": "请求内容过长，请缩短问题后重试。"}, status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                return
            raw_body = self.rfile.read(length).decode("utf-8")
            payload = json.loads(raw_body or "{}")
            message = str(payload.get("message", "")).strip()
            period = str(payload.get("period", "month"))
            # 自定义区间或历史步进周期的闭区间日期，校验交给 parse_custom_range，非法值退回「全部」。
            custom_range = {
                "start": str(payload.get("start_date", ""))[:32],
                "end": str(payload.get("end_date", ""))[:32],
                "label": str(payload.get("period_label", ""))[:40],
            }
            history = payload.get("history") if isinstance(payload.get("history"), list) else []
            budgets = sanitized_budgets(payload.get("budgets"))
            voice_entry = bool(payload.get("voice_entry"))
            if not message:
                self.send_json({"ok": False, "answer": "请输入问题。"}, status=HTTPStatus.BAD_REQUEST)
                return
            if len(message) > MAX_CHAT_MESSAGE_CHARS:
                self.send_json({"ok": False, "answer": f"问题太长了，请控制在 {MAX_CHAT_MESSAGE_CHARS} 个字以内。"}, status=HTTPStatus.BAD_REQUEST)
                return
            self.send_json(call_deepseek(message, period, history, budgets, custom_range, voice_entry=voice_entry))
        except json.JSONDecodeError:
            self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self.send_json({"ok": False, "answer": safe_error_message("对话请求失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    def route_PATCH(self) -> None:
        path = urlparse(self.path).path
        if self.guard_write("PATCH", path):
            return
        prompt_prefix = "/api/custom-prompts/"
        if path.startswith(prompt_prefix) and path[len(prompt_prefix):]:
            if not self.allow_category_write("我的常问"):
                return
            try:
                item = patch_prompt(ledger_db(), path[len(prompt_prefix):], self.read_json_body())
                self.send_json({"ok": True, "prompt": item})
            except CategoryError as exc:
                self.category_error(exc)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("保存常问失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        prefix = "/api/categories/"
        if not path.startswith(prefix) or not path[len(prefix):]:
            self.send_json({"error": "not found"}, status=HTTPStatus.NOT_FOUND)
            return
        if not self.allow_category_write():
            return
        try:
            item = patch_category(ledger_db(), path[len(prefix):], self.read_json_body())
            self.send_json({"ok": True, "category": item})
        except CategoryError as exc:
            self.category_error(exc)
        except json.JSONDecodeError:
            self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self.send_json({"ok": False, "answer": safe_error_message("保存分类失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    def route_PUT(self) -> None:
        path = urlparse(self.path).path
        if self.guard_write("PUT", path):
            return
        if path == "/api/custom-prompts/order":
            if not self.allow_category_write("我的常问"):
                return
            try:
                items = set_prompt_order(ledger_db(), self.read_json_body().get("prompt_ids"))
                self.send_json({"ok": True, "prompts": items})
            except CategoryError as exc:
                self.category_error(exc)
            except json.JSONDecodeError:
                self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("保存常问顺序失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path != "/api/categories/primary-order":
            self.send_json({"error": "not found"}, status=HTTPStatus.NOT_FOUND)
            return
        if not self.allow_category_write():
            return
        try:
            payload = self.read_json_body()
            items = set_primary_order(ledger_db(), payload.get("category_ids"))
            self.send_json({"ok": True, "categories": items})
        except CategoryError as exc:
            self.category_error(exc)
        except json.JSONDecodeError:
            self.send_json({"ok": False, "answer": "请求格式不是合法 JSON。"}, status=HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self.send_json({"ok": False, "answer": safe_error_message("保存常用顺序失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    def route_DELETE(self) -> None:
        path = urlparse(self.path).path
        if self.guard_write("DELETE", path):
            return
        prompt_prefix = "/api/custom-prompts/"
        if path.startswith(prompt_prefix) and path[len(prompt_prefix):]:
            if not self.allow_category_write("我的常问"):
                return
            try:
                self.send_json(delete_prompt(ledger_db(), path[len(prompt_prefix):]))
            except CategoryError as exc:
                self.category_error(exc)
            except Exception as exc:
                self.send_json({"ok": False, "answer": safe_error_message("删除常问失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        prefix = "/api/categories/"
        if not path.startswith(prefix) or not path[len(prefix):]:
            self.send_json({"error": "not found"}, status=HTTPStatus.NOT_FOUND)
            return
        if not self.allow_category_write():
            return
        try:
            self.send_json(delete_category(ledger_db(), path[len(prefix):]))
        except CategoryError as exc:
            self.category_error(exc)
        except Exception as exc:
            self.send_json({"ok": False, "answer": safe_error_message("删除分类失败", exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)


def _warm_up_ocr() -> None:
    try:
        provider = ocr_providers.provider_name()
        print(f"[CFO] OCR 后端：{provider}" + ("，模型已预热" if ocr_providers.warm_up() else ""))
    except Exception as exc:  # 预热失败不挡启动，第一张截图识别时会再报具体错误
        print(f"[CFO] OCR 预热失败：{type(exc).__name__}: {str(exc)[:200]}")


def _warm_up_asr() -> None:
    try:
        provider = asr_providers.provider_name()
        warmed = asr_providers.warm_up()
        if warmed:
            print(f"[CFO] ASR 后端：{provider}，离线语音模型已预热")
    except Exception as exc:  # 预热失败不挡启动
        print(f"[CFO] ASR 预热跳过：{type(exc).__name__}: {str(exc)[:200]}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve Jeanz CFO web app with live SQLite-backed data.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8091)
    args = parser.parse_args()

    if DEMO_MODE:
        ensure_ledger_schema(DEMO_LEDGER)
    else:
        # 后台加载 OCR 与已缓存的离线语音模型，不拖慢启动
        threading.Thread(target=_warm_up_ocr, name="cfo-ocr-warmup", daemon=True).start()
        threading.Thread(target=_warm_up_asr, name="cfo-asr-warmup", daemon=True).start()
        # 上次进程可能是在分类跑到一半时挂的，那些行会一直停在 pending。
        # 启动时把每个账本都收一次尾，保证界面上不会留着「识别中」。
        users = ACCOUNTS.list_users()
        for user in users:
            ledger = ACCOUNTS.ledger_for(user)
            try:
                ensure_ledger_schema(ledger)
                settled = settle_stuck_transactions(ledger.db_path)
                if settled:
                    print(f"[CFO] {user['id']}：结案 {settled} 笔滞留的待分类交易")
                with use_ledger(ledger):
                    trigger_background_classification()
            except Exception as exc:  # 单个账本出问题不该挡住启动
                print(f"[CFO] {user['id']}：启动清扫跳过：{type(exc).__name__}")
        # 上次没跑完的截图任务（图片已落盘）接着跑
        resumed = capture_worker().resume(ACCOUNTS.ledger_for(user) for user in users)
        if resumed:
            print(f"[CFO] 续跑 {resumed} 个未完成的截图任务")
    server = ThreadingHTTPServer((args.host, args.port), CFORequestHandler)
    mode = "demo" if DEMO_MODE else f"{len(ACCOUNTS.list_users())} 个账户，数据目录 {ACCOUNTS.home}"
    print(f"Serving CFO web app at http://{args.host}:{args.port}/ （{mode}）")
    server.serve_forever()


if __name__ == "__main__":
    main()
