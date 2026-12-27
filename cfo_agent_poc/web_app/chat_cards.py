"""CFO Agent 对话结构化信息卡片合成器。

所有卡片数字严格来自 SQLite 聚合结果与既有工具返回值（绝不由模型手写算术），
支持真实 DeepSeek 工具调用轨迹与零工具快速通道（orientation / demo），
确保口径 100% 与账本一致，并附带 transaction_uid / category_id 支持交互下钻。
"""

from __future__ import annotations

import calendar
import re
from datetime import date, datetime, timedelta
from typing import Callable

CARD_SCHEMA_VERSION = 1

TEXT_ONLY_PATTERNS = (
    "只要文字",
    "纯文字",
    "不用卡片",
    "不要卡片",
    "别出卡",
    "不用图表",
    "不要图表",
    "别画图",
)

BUDGET_KEYWORDS = (
    "预算",
    "超支",
    "限额",
    "还能花多少",
    "每天还能花",
    "月底会花",
    "会超吗",
    "使用率",
)

COMPARISON_KEYWORDS = (
    "对比",
    "比较",
    "同比",
    "环比",
    "vs",
    "比去年",
    "去年比",
    "和去年",
    "比上月",
    "上月比",
    "比上周",
    "上周比",
    "比昨天",
    "多花了吗",
    "少花了吗",
    "涨得最快",
    "哪类变多",
    "悄悄变化",
)

RHYTHM_KEYWORDS = (
    "夜间",
    "熬夜",
    "作息",
    "饮食",
    "消费习惯",
    "生活节奏",
    "时段",
    "几点",
    "深夜",
    "健康",
    "规律",
)

LARGEST_KEYWORDS = (
    "最大",
    "最贵",
    "最高的一笔",
    "单笔最高",
    "花得最多的一笔",
    "大额",
)

DETAIL_KEYWORDS = (
    "明细",
    "记录",
    "流水",
    "哪几笔",
    "具体花了",
    "点得多吗",
    "喝了多少",
    "买了几次",
    "查一下",
    "列出",
)

OVERVIEW_KEYWORDS = (
    "花了多少",
    "总支出",
    "支出",
    "消费情况",
    "消费分析",
    "消费概况",
    "消费报告",
    "花在哪",
    "占比",
    "排行",
    "分类",
    "汇总",
    "报告",
    "账本",
    "复盘",
    "少花",
    "哪几类",
)

# 常见口语关键词到默认系统分类 ID 的轻量映射（找不到时再按完整分类目录名匹配）
SPOKEN_CATEGORY_HINTS: tuple[tuple[tuple[str, ...], str, str], ...] = (
    (("外卖", "点餐", "餐饮", "吃饭", "午饭", "晚饭", "早饭"), "food_delivery", "外卖/餐饮"),
    (("咖啡", "奶茶", "饮品", "喜茶", "瑞幸", "星巴克", "霸王茶姬"), "coffee_tea", "咖啡/茶饮"),
    (("打车", "出行", "交通", "地铁", "公交", "高铁", "滴滴"), "transport", "交通出行"),
    (("超市", "便利店", "零食", "买菜"), "grocery", "超市便利"),
    (("购物", "网购", "淘宝", "京东", "拼多多", "衣服"), "shopping", "日常购物"),
    (("娱乐", "电影", "游戏", "演出"), "entertainment", "休闲娱乐"),
)


def _round2(value: object) -> float:
    try:
        return round(float(value or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def _pct(part: float, total: float) -> float:
    if total <= 0:
        return 0.0
    return round((part / total) * 100.0, 1)


def _parse_iso_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except ValueError:
        return None


def _format_range_label(start_str: str | None, end_str: str | None, fallback: str = "") -> str:
    start_d = _parse_iso_date(start_str)
    end_d = _parse_iso_date(end_str)
    if not start_d or not end_d:
        return fallback
    # 后端 end_date 是半开区间上界，展示时退一天变成闭区间
    inclusive_end = end_d - timedelta(days=1) if end_d > start_d else start_d
    if start_d.year <= 1971:
        return fallback or "全部"
    if start_d == inclusive_end:
        return f"{start_d.month:02d}/{start_d.day:02d}"
    if start_d.year == inclusive_end.year:
        return f"{start_d.month:02d}/{start_d.day:02d}–{inclusive_end.month:02d}/{inclusive_end.day:02d}"
    return f"{start_d.year}/{start_d.month:02d}–{inclusive_end.year}/{inclusive_end.month:02d}"


def _range_bounds(period_range: dict | None) -> tuple[date | None, date | None]:
    start_d = _parse_iso_date((period_range or {}).get("start"))
    end_d = _parse_iso_date((period_range or {}).get("end"))
    if start_d and end_d and start_d.year > 1971 and end_d > start_d:
        return start_d, end_d
    return None, None


def _infer_period_from_range(period_range: dict | None) -> str | None:
    """严格从半开区间 [start, end) 反推自然周期；无法精确匹配时返回 None。"""
    start_d, end_d = _range_bounds(period_range)
    if not start_d or not end_d:
        return None
    span = (end_d - start_d).days
    if span == 1:
        return "today"
    if span == 7 and start_d.isoweekday() == 1:
        return "week"
    next_month = (start_d.replace(day=28) + timedelta(days=4)).replace(day=1)
    if start_d.day == 1 and end_d == next_month:
        return "month"
    if start_d.month == 1 and start_d.day == 1 and end_d == date(start_d.year + 1, 1, 1):
        return "year"
    return None


def _ranges_match(left: dict | None, right: dict | None) -> bool:
    l_start, l_end = _range_bounds(left)
    r_start, r_end = _range_bounds(right)
    return bool(l_start and r_start and l_start == r_start and l_end == r_end)


def _canonical_budget_range(budget_key: str, now_dt: datetime) -> tuple[dict, str]:
    """返回 budget_key 对应的当前自然周期半开区间与中文标签。"""
    today_start = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    if budget_key == "day":
        return (
            {
                "start": today_start.isoformat(timespec="seconds"),
                "end": (today_start + timedelta(days=1)).isoformat(timespec="seconds"),
            },
            "今日",
        )
    if budget_key == "week":
        week_start = today_start - timedelta(days=today_start.isoweekday() - 1)
        return (
            {
                "start": week_start.isoformat(timespec="seconds"),
                "end": (week_start + timedelta(days=7)).isoformat(timespec="seconds"),
            },
            "本周",
        )
    if budget_key == "year":
        year_start = today_start.replace(month=1, day=1)
        next_year = year_start.replace(year=year_start.year + 1)
        return (
            {
                "start": year_start.isoformat(timespec="seconds"),
                "end": next_year.isoformat(timespec="seconds"),
            },
            "今年",
        )
    month_start = today_start.replace(day=1)
    next_month = (month_start.replace(day=28) + timedelta(days=4)).replace(day=1)
    return (
        {
            "start": month_start.isoformat(timespec="seconds"),
            "end": next_month.isoformat(timespec="seconds"),
        },
        "本月",
    )


def _elapsed_and_total_days(period: str, period_range: dict | None, now_dt: datetime) -> tuple[int, int]:
    """计算区间已过天数和总天数，优先严格基于 period_range，避免历史区间误用今天进度。"""
    today = now_dt.date()
    start_d, end_d = _range_bounds(period_range)
    if start_d and end_d:
        total_days = max(1, (end_d - start_d).days)
        inclusive_end = end_d - timedelta(days=1)
        if today < start_d:
            return 1, total_days
        if today >= inclusive_end:
            return total_days, total_days
        return min((today - start_d).days + 1, total_days), total_days

    if period == "today":
        return 1, 1
    if period == "week":
        return max(1, today.isoweekday()), 7
    if period == "month":
        days_in_month = calendar.monthrange(today.year, today.month)[1]
        return max(1, today.day), days_in_month
    if period == "year":
        year_start = date(today.year, 1, 1)
        total_days = 366 if calendar.isleap(today.year) else 365
        return max(1, (today - year_start).days + 1), total_days
    return 1, 1


def _annual_budget_from_month(budgets: dict | None) -> float:
    month_budget = _round2((budgets or {}).get("month"))
    return _round2(month_budget * 12) if month_budget > 0 else 0.0


def _resolve_budget_scope(period: str, budgets: dict, message: str) -> tuple[str | None, float]:
    """匹配最贴合当前问题/周期的预算档位。"""
    msg = message or ""
    if any(k in msg for k in ("日预算", "今日预算", "今天预算", "每天预算")):
        return "day", _round2(budgets.get("day"))
    if any(k in msg for k in ("周预算", "本周预算", "这周预算")):
        return "week", _round2(budgets.get("week"))
    if any(k in msg for k in ("月预算", "本月预算", "这个月预算", "月底")):
        return "month", _round2(budgets.get("month"))
    if any(k in msg for k in ("年预算", "今年预算", "年度预算", "全年预算")):
        return "year", _annual_budget_from_month(budgets)
    mapping = {"today": "day", "week": "week", "month": "month", "year": "year"}
    key = mapping.get(period)
    if key == "year":
        return "year", _annual_budget_from_month(budgets)
    if key:
        return key, _round2(budgets.get(key))
    # 自定义/全部周期若用户显式问预算，优先取月预算再退回周/日预算
    for fallback_key in ("month", "week", "day"):
        if _round2(budgets.get(fallback_key)) > 0:
            return fallback_key, _round2(budgets.get(fallback_key))
    return "month", 0.0


def _budget_status(usage_pct: float) -> str:
    if usage_pct > 100.0:
        return "over"
    if usage_pct >= 80.0:
        return "warning"
    return "healthy"


def _budget_scope_label(budget_key: str) -> str:
    return {"day": "日预算", "week": "周预算", "month": "月预算", "year": "年预算参考"}.get(budget_key, "预算")


def _extract_category_or_keyword_focus(message: str, orientation: dict) -> tuple[str | None, str | None, str]:
    """从用户提问中识别是否指向特定分类或商户关键词，返回 (category_id, keyword, display_label)。"""
    msg = (message or "").strip()
    if not msg:
        return None, None, ""
    catalog = orientation.get("enabled_category_catalog") or []
    # 1. 优先匹配用户账本实际启用的分类名
    for item in catalog:
        cid = str(item.get("id") or "").strip()
        cname = str(item.get("name") or "").strip()
        if not cid or not cname:
            continue
        if cname in msg:
            return cid, None, cname
        # 支持斜杠分类（如 "外卖/餐饮" 中的 "外卖" 或 "餐饮"）
        for part in re.split(r"[/／、\s]+", cname):
            if len(part) >= 2 and part in msg:
                return cid, None, cname
    # 2. 口语关键词回退映射
    enabled_ids = {str(item.get("id") or ""): str(item.get("name") or "") for item in catalog}
    for words, cid, fallback_name in SPOKEN_CATEGORY_HINTS:
        if any(w in msg for w in words):
            if cid in enabled_ids:
                return cid, None, enabled_ids[cid] or fallback_name
            matched_word = next(w for w in words if w in msg)
            return None, matched_word, matched_word
    return None, None, ""


def build_spending_overview_card(
    *,
    period: str,
    period_label: str,
    period_range: dict | None,
    total_outflow: float,
    tx_count: int,
    max_single: float,
    rows: list[dict],
    budgets: dict,
    now_dt: datetime,
    group_kind: str = "category",
    footnote: str = "",
) -> dict:
    total = _round2(total_outflow)
    count = int(tx_count or 0)
    elapsed_days, _total_days = _elapsed_and_total_days(period, period_range, now_dt)
    date_range_label = _format_range_label(
        (period_range or {}).get("start"),
        (period_range or {}).get("end"),
        fallback=period_label,
    )

    metrics = [
        {"label": f"{period_label}总支出", "value": total, "format": "currency", "tone": "accent"},
        {"label": "消费笔数", "value": count, "format": "count", "unit": "笔", "tone": "default"},
    ]
    if elapsed_days > 1 and total > 0:
        metrics.append(
            {"label": "日均支出", "value": _round2(total / elapsed_days), "format": "currency", "tone": "muted"}
        )
    elif count > 0:
        metrics.append(
            {"label": "笔均支出", "value": _round2(total / count), "format": "currency", "tone": "muted"}
        )

    # 迷你预算进度条：严格按数据实际区间 period_range 推断周期，避免 UI 周期与工具区间错配
    budget_block = None
    budget_key_map = {"today": "day", "week": "week", "month": "month", "year": "year"}
    start_d, end_d = _range_bounds(period_range)
    effective_period = _infer_period_from_range(period_range) if (start_d and end_d) else period
    b_key = budget_key_map.get(effective_period or "")
    if b_key == "year":
        b_limit = _annual_budget_from_month(budgets)
    else:
        b_limit = _round2((budgets or {}).get(b_key)) if b_key else 0.0
    if b_key and b_limit > 0:
        usage = _pct(total, b_limit)
        budget_block = {
            "label": _budget_scope_label(b_key),
            "limit_cny": b_limit,
            "spent_cny": total,
            "remaining_cny": _round2(b_limit - total),
            "usage_pct": usage,
            "status": _budget_status(usage),
        }

    positive_rows = [r for r in (rows or []) if _round2(r.get("outflow_cny")) > 0]
    bars = []
    for row in positive_rows[:4]:
        amount = _round2(row.get("outflow_cny"))
        row_count = int(row.get("outflow_count") or 0)
        raw_id = str(row.get("group") or "uncategorized")
        label = str(row.get("group_name") or raw_id or "未分类")
        share = _pct(amount, total)
        followup = (
            f"帮我看看{period_label}「{label}」具体花了哪些"
            if group_kind == "category"
            else f"帮我查一下{period_label}在「{label}」的消费记录"
        )
        bars.append({
            "id": raw_id if group_kind == "category" else "",
            "label": label,
            "amount_cny": amount,
            "count": row_count,
            "share_pct": share,
            "kind": group_kind,
            "followup_question": followup,
        })

    if not footnote:
        if len(positive_rows) > 4:
            rest_rows = positive_rows[4:]
            rest_total = _round2(sum(_round2(r.get("outflow_cny")) for r in rest_rows))
            footnote = f"其余 {len(rest_rows)} 项合计 ¥{rest_total:,.2f}，点击分类条可查看明细"
        elif max_single > 0 and count > 1:
            footnote = f"本期最高单笔 ¥{_round2(max_single):,.2f} · 点击分类条可追问明细"
        elif count == 0:
            footnote = f"{period_label}暂无支出记录"

    return {
        "version": CARD_SCHEMA_VERSION,
        "type": "spending_overview",
        "title": f"{period_label}消费概况" if group_kind == "category" else f"{period_label}商户支出排行",
        "period_label": date_range_label or period_label,
        "metrics": metrics,
        "budget": budget_block,
        "bars": bars,
        "footnote": footnote,
    }


def build_budget_pace_card(
    *,
    period: str,
    period_label: str,
    period_range: dict | None,
    spent_cny: float,
    tx_count: int,
    max_single: float,
    rows: list[dict],
    budgets: dict,
    message: str,
    now_dt: datetime,
) -> dict:
    budget_key, limit_cny = _resolve_budget_scope(period, budgets or {}, message)
    budget_key = budget_key or "month"
    scope_label = _budget_scope_label(budget_key)
    spent = _round2(spent_cny)

    if limit_cny <= 0:
        return {
            "version": CARD_SCHEMA_VERSION,
            "type": "budget_pace",
            "title": f"{scope_label}状态",
            "period_label": period_label,
            "configured": False,
            "spent_cny": spent,
            "tx_count": int(tx_count or 0),
            "footnote": f"尚未配置{scope_label}，设置后可实时追踪消耗进度与日均可用额度。",
            "action": {
                "type": "open_modal",
                "target": "budgetModal",
                "label": "去设置预算",
            },
        }

    usage_pct = _pct(spent, limit_cny)
    remaining = _round2(limit_cny - spent)
    status = _budget_status(usage_pct)
    target_period = {"day": "today", "week": "week", "month": "month", "year": "year"}.get(budget_key, period)
    elapsed_days, total_days = _elapsed_and_total_days(target_period, period_range, now_dt)
    remaining_days = max(0, total_days - elapsed_days)

    metrics = [
        {"label": "已支出", "value": spent, "format": "currency", "tone": "default"},
        {
            "label": "已超支" if remaining < 0 else "剩余可用",
            "value": abs(remaining),
            "format": "currency",
            "tone": "danger" if remaining < 0 else "accent",
        },
    ]
    if total_days > 1:
        if remaining > 0 and remaining_days > 0:
            metrics.append({
                "label": f"余 {remaining_days} 天日均",
                "value": _round2(remaining / remaining_days),
                "format": "currency",
                "tone": "muted",
            })
        else:
            projected = _round2((spent / max(1, elapsed_days)) * total_days)
            metrics.append({
                "label": "按节奏预计",
                "value": projected,
                "format": "currency",
                "tone": "danger" if projected > limit_cny else "muted",
            })
    elif max_single > 0:
        metrics.append({
            "label": "最大单笔",
            "value": _round2(max_single),
            "format": "currency",
            "tone": "muted",
        })

    drivers = []
    for row in [r for r in (rows or []) if _round2(r.get("outflow_cny")) > 0][:3]:
        amount = _round2(row.get("outflow_cny"))
        cid = str(row.get("group") or "uncategorized")
        label = str(row.get("group_name") or cid or "未分类")
        drivers.append({
            "id": cid,
            "label": label,
            "amount_cny": amount,
            "share_pct": _pct(amount, limit_cny),
            "followup_question": f"帮我看看{period_label}「{label}」具体花了哪些",
        })

    return {
        "version": CARD_SCHEMA_VERSION,
        "type": "budget_pace",
        "title": f"{scope_label}进度",
        "period_label": _format_range_label(
            (period_range or {}).get("start"),
            (period_range or {}).get("end"),
            fallback=period_label,
        ) or period_label,
        "configured": True,
        "status": status,
        "usage_pct": usage_pct,
        "limit_cny": limit_cny,
        "spent_cny": spent,
        "remaining_cny": remaining,
        "metrics": metrics,
        "drivers": drivers,
        "footnote": (
            f"已超过{scope_label} ¥{abs(remaining):,.2f}，建议收紧非必要消费"
            if status == "over"
            else (
                f"预算余量偏紧（剩 ¥{remaining:,.2f}），留意接下来的大额支出"
                if status == "warning"
                else f"当前节奏可控，距{scope_label}上限还有 ¥{remaining:,.2f}"
            )
        ),
    }


def build_transaction_spotlight_card(
    *,
    title: str,
    period_label: str,
    transactions: list[dict],
    period_total_cny: float = 0.0,
    sort_by_amount: bool = False,
) -> dict | None:
    outflows = [
        tx for tx in (transactions or [])
        if tx.get("direction", "outflow") != "inflow" and _round2(tx.get("amount_cny", tx.get("amount"))) > 0
    ]
    if not outflows:
        return None

    ordered = (
        sorted(outflows, key=lambda item: _round2(item.get("amount_cny", item.get("amount"))), reverse=True)
        if sort_by_amount
        else outflows
    )
    total_matched = _round2(sum(_round2(tx.get("amount_cny", tx.get("amount"))) for tx in outflows))
    count = len(outflows)
    avg_cny = _round2(total_matched / count) if count else 0.0
    max_amount = max(_round2(tx.get("amount_cny", tx.get("amount"))) for tx in outflows)
    share_pct = _pct(total_matched, period_total_cny) if period_total_cny > 0 else None

    items = []
    top_marked = False
    for tx in ordered[:5]:
        amt = _round2(tx.get("amount_cny", tx.get("amount")))
        is_top = (not top_marked) and amt == max_amount and count > 1
        if is_top:
            top_marked = True
        items.append({
            "transaction_uid": str(tx.get("transaction_uid") or ""),
            "merchant": str(tx.get("merchant") or tx.get("thing") or tx.get("product") or "未识别商户"),
            "thing": str(tx.get("thing") or tx.get("product") or ""),
            "category": str(tx.get("category") or "uncategorized"),
            "category_name": str(tx.get("category_name") or "未分类"),
            "amount_cny": amt,
            "paid_at": str(tx.get("paid_at") or ""),
            "is_top": is_top,
        })

    return {
        "version": CARD_SCHEMA_VERSION,
        "type": "transaction_spotlight",
        "title": title,
        "period_label": f"Top {len(items)}" if sort_by_amount else period_label,
        "summary": {
            "total_cny": total_matched,
            "count": count,
            "avg_cny": avg_cny,
            "share_pct": share_pct,
        },
        "transactions": items,
        "footnote": (
            f"共匹配 {count} 笔，展示前 {len(items)} 笔 · 点击记录可查看原始账单凭证"
            if count > len(items)
            else "点击任意记录可查看原始账单截图与 OCR 依据"
        ),
    }


def build_period_comparison_card(
    *,
    current_label: str,
    previous_label: str,
    current_total: float,
    previous_total: float,
    current_count: int,
    previous_count: int,
    current_rows: list[dict],
    previous_rows: list[dict],
) -> dict | None:
    cur = _round2(current_total)
    prev = _round2(previous_total)
    if cur <= 0 and prev <= 0:
        return None
    delta_cny = _round2(cur - prev)
    delta_pct = round(((cur - prev) / prev) * 100.0, 1) if prev > 0 else None
    if abs(delta_cny) < 0.01:
        trend = "flat"
    elif delta_cny > 0:
        trend = "up"
    else:
        trend = "down"

    # 按分类聚合本期 vs 对比期变动幅度 Top 3
    cur_map = {
        str(r.get("group") or "uncategorized"): {
            "name": str(r.get("group_name") or r.get("group") or "未分类"),
            "amount": _round2(r.get("outflow_cny")),
        }
        for r in (current_rows or [])
    }
    prev_map = {
        str(r.get("group") or "uncategorized"): {
            "name": str(r.get("group_name") or r.get("group") or "未分类"),
            "amount": _round2(r.get("outflow_cny")),
        }
        for r in (previous_rows or [])
    }
    all_keys = set(cur_map) | set(prev_map)
    movers = []
    for cid in all_keys:
        c_amt = cur_map.get(cid, {}).get("amount", 0.0)
        p_amt = prev_map.get(cid, {}).get("amount", 0.0)
        if c_amt <= 0 and p_amt <= 0:
            continue
        name = cur_map.get(cid, {}).get("name") or prev_map.get(cid, {}).get("name") or "未分类"
        movers.append({
            "id": cid,
            "label": name,
            "current_cny": c_amt,
            "previous_cny": p_amt,
            "delta_cny": _round2(c_amt - p_amt),
        })
    movers.sort(key=lambda item: (abs(item["delta_cny"]), max(item["current_cny"], item["previous_cny"])), reverse=True)
    top_movers = movers[:3]
    max_bar = max((max(m["current_cny"], m["previous_cny"]) for m in top_movers), default=0.0)
    for m in top_movers:
        m["current_ratio"] = round(m["current_cny"] / max_bar, 4) if max_bar > 0 else 0.0
        m["previous_ratio"] = round(m["previous_cny"] / max_bar, 4) if max_bar > 0 else 0.0

    return {
        "version": CARD_SCHEMA_VERSION,
        "type": "period_comparison",
        "title": f"{current_label} vs {previous_label}",
        "period_label": "跨期对比",
        "trend": trend,
        "delta_cny": delta_cny,
        "delta_pct": delta_pct,
        "current": {"label": current_label, "total_cny": cur, "count": int(current_count or 0)},
        "previous": {"label": previous_label, "total_cny": prev, "count": int(previous_count or 0)},
        "movers": top_movers,
        "footnote": (
            f"较{previous_label}多花 ¥{abs(delta_cny):,.2f}"
            if trend == "up"
            else (f"较{previous_label}少花 ¥{abs(delta_cny):,.2f}" if trend == "down" else f"与{previous_label}基本持平")
        ),
    }


def build_rhythm_signals_card(
    *,
    period_label: str,
    time_rows: list[dict],
    lifestyle_features: dict | None,
) -> dict | None:
    features = lifestyle_features or {}
    short_map = {
        "早餐前（0-8点）": "早餐前",
        "白天（8-18点）": "白天",
        "晚间（18-22点）": "晚间",
        "深夜（22-24点）": "深夜",
        "早餐参考时段（5-10点）": "早餐",
        "午餐参考时段（10-15点）": "午餐",
        "下午（15-17点）": "下午",
        "晚餐参考时段（17-21点）": "晚餐",
        "夜间（21-次日5点）": "夜间",
    }

    slots = []
    if time_rows:
        order = ["早餐前（0-8点）", "白天（8-18点）", "晚间（18-22点）", "深夜（22-24点）"]
        row_by_name = {str(r.get("group") or ""): r for r in time_rows}
        total_cnt = sum(int(r.get("outflow_count") or 0) for r in time_rows)
        for key in order:
            r = row_by_name.get(key) or {}
            cnt = int(r.get("outflow_count") or 0)
            amt = _round2(r.get("outflow_cny"))
            slots.append({
                "label": key,
                "short_label": short_map.get(key, key),
                "count": cnt,
                "amount_cny": amt,
                "share_pct": _pct(cnt, total_cnt) if total_cnt > 0 else 0.0,
                "is_late": "深夜" in key or "夜间" in key,
            })
    elif features.get("payment_time_distribution"):
        for item in features.get("payment_time_distribution") or []:
            lbl = str(item.get("label") or "")
            slots.append({
                "label": lbl,
                "short_label": short_map.get(lbl, lbl[:3]),
                "count": int(item.get("count") or 0),
                "amount_cny": _round2(item.get("amount_cny")),
                "share_pct": _round2(item.get("count_share_percent")),
                "is_late": "夜间" in lbl,
            })

    total_slot_count = sum(s["count"] for s in slots)
    late_info = features.get("late_food_drink_payments") or {}
    food_signals = [
        {
            "label": str(sig.get("label") or ""),
            "count": int(sig.get("count") or 0),
            "amount_cny": _round2(sig.get("amount_cny")),
            "late_night_count": int(sig.get("late_night_count") or 0),
        }
        for sig in (features.get("food_type_signals") or [])[:4]
        if int(sig.get("count") or 0) > 0
    ]

    if total_slot_count <= 0 and not food_signals:
        return None

    max_count = max((s["count"] for s in slots), default=0)
    for s in slots:
        s["bar_ratio"] = round(s["count"] / max_count, 4) if max_count > 0 else 0.0

    return {
        "version": CARD_SCHEMA_VERSION,
        "type": "rhythm_signals",
        "title": f"{period_label}消费时段与节奏",
        "period_label": f"可信度：{features.get('sample_confidence') or '参考'}",
        "slots": slots,
        "late_night": {
            "count": int(late_info.get("count") or 0),
            "amount_cny": _round2(late_info.get("amount_cny")),
            "share_pct": _round2(late_info.get("count_share_percent")),
        },
        "signals": food_signals,
        "footnote": "基于付款时间与商户品类线索整理，供消费与作息节奏参考",
    }


def _should_suppress_cards(message: str, tool_trace: list[dict], drafts: list[dict]) -> bool:
    msg = (message or "").strip()
    if not msg:
        return True
    if any(token in msg for token in TEXT_ONLY_PATTERNS):
        return True
    has_query_tool = any(t.get("name") != "propose_transaction_draft" for t in (tool_trace or []))
    if drafts and not has_query_tool:
        return True
    return False


def _has_any(text: str, keywords: tuple[str, ...]) -> bool:
    lowered = (text or "").lower()
    return any(k.lower() in lowered for k in keywords)


def synthesize_chat_cards(
    *,
    message: str,
    period: str,
    orientation: dict,
    budgets: dict | None,
    tool_trace: list[dict] | None,
    drafts: list[dict] | None,
    now_dt: datetime,
    query_spending_summary: Callable[[dict], dict],
    search_transactions: Callable[[dict], dict],
    query_lifestyle_health_signals: Callable[[dict], dict],
) -> list[dict]:
    """根据本轮工具轨迹与权威上下文，合成最匹配的结构化信息卡片（默认 0-1 张）。"""
    trace = tool_trace or []
    if _should_suppress_cards(message, trace, drafts or []):
        return []

    budgets = budgets or {}
    period_label = str(orientation.get("current_period_label") or "本期")
    period_range = orientation.get("current_period_date_range") or {}
    cur_summary = orientation.get("current_period_summary") or {}

    # ---------------- 1. 优先消费工具调用轨迹（精确反映模型实际查过的跨期/明细/线索） ----------------
    summary_calls = [
        t for t in trace
        if t.get("name") == "query_spending_summary" and isinstance(t.get("result"), dict) and "error" not in t["result"]
    ]
    search_calls = [
        t for t in trace
        if t.get("name") == "search_transactions" and isinstance(t.get("result"), dict) and "error" not in t["result"]
    ]
    lifestyle_calls = [
        t for t in trace
        if t.get("name") == "query_lifestyle_health_signals" and isinstance(t.get("result"), dict) and "error" not in t["result"]
    ]

    # 统一预算卡对齐助手：保证分子（支出/分类）、分母（预算上限）、天数和标签严格来自同一个时间窗口
    def _build_aligned_budget_card(
        *,
        candidate_range: dict | None = None,
        candidate_label: str = "",
        candidate_total: dict | None = None,
        candidate_rows: list[dict] | None = None,
    ) -> dict:
        budget_key, _ = _resolve_budget_scope(period, budgets, message)
        budget_key = budget_key or "month"
        target_period = {"day": "today", "week": "week", "month": "month", "year": "year"}.get(budget_key, period)

        if candidate_range and _infer_period_from_range(candidate_range) == target_period:
            b_range = candidate_range
            b_label = candidate_label or _format_range_label(b_range.get("start"), b_range.get("end"), period_label)
            tot = candidate_total or {}
            b_spent = _round2(tot.get("total_outflow_cny"))
            b_cnt = int(tot.get("outflow_transaction_count") or 0)
            b_max = _round2(tot.get("max_single_outflow_cny"))
            b_rows = candidate_rows or []
        else:
            canon_range, canon_label = _canonical_budget_range(budget_key, now_dt)
            matched_trace = None
            for (r_s, r_e), r_d in by_range.items():
                if _ranges_match({"start": r_s, "end": r_e}, canon_range):
                    matched_trace = r_d
                    break
            if matched_trace is not None:
                b_range = canon_range
                b_label = canon_label
                tot = matched_trace.get("total") or {}
                b_rows = matched_trace.get("category_rows") or []
                if not b_rows:
                    fetched = query_spending_summary({
                        "start_date": b_range["start"],
                        "end_date": b_range["end"],
                        "group_by": "category",
                    })
                    if "error" not in fetched:
                        b_rows = fetched.get("rows") or []
                b_spent = _round2(tot.get("total_outflow_cny"))
                b_cnt = int(tot.get("outflow_transaction_count") or 0)
                b_max = _round2(tot.get("max_single_outflow_cny"))
            elif _ranges_match(period_range, canon_range):
                b_range = period_range
                b_label = period_label
                b_spent = _round2(cur_summary.get("total_outflow_cny"))
                b_cnt = int(cur_summary.get("outflow_transaction_count") or 0)
                b_max = _round2(cur_summary.get("max_single_outflow_cny"))
                b_rows = cur_summary.get("top_categories") or []
            else:
                b_range = canon_range
                b_label = canon_label
                fetched = query_spending_summary({
                    "start_date": b_range["start"],
                    "end_date": b_range["end"],
                    "group_by": "category",
                })
                f_tot = fetched.get("total") or {} if "error" not in fetched else {}
                b_spent = _round2(f_tot.get("total_outflow_cny"))
                b_cnt = int(f_tot.get("outflow_transaction_count") or 0)
                b_max = _round2(f_tot.get("max_single_outflow_cny"))
                b_rows = fetched.get("rows") or [] if "error" not in fetched else []

        return build_budget_pace_card(
            period=target_period,
            period_label=b_label,
            period_range=b_range,
            spent_cny=b_spent,
            tx_count=b_cnt,
            max_single=b_max,
            rows=b_rows,
            budgets=budgets,
            message=message,
            now_dt=now_dt,
        )

    # 1A. 跨周期对比：模型对两个不同时间区间调用了 query_spending_summary
    #     若属于预算追问且未表达对比意图，则不误判为对比卡，交由后续预算卡对齐逻辑处理
    by_range: dict[tuple[str, str], dict] = {}
    for call in summary_calls:
        args = call.get("args") or {}
        key = (str(args.get("start_date") or ""), str(args.get("end_date") or ""))
        if not key[0] or not key[1]:
            continue
        bucket = by_range.setdefault(key, {"args": args, "total": None, "category_rows": []})
        res = call["result"]
        bucket["total"] = res.get("total") or res.get("summary") or bucket["total"]
        if res.get("group_by") == "category":
            bucket["category_rows"] = res.get("rows") or []

    if len(by_range) >= 2 and (_has_any(message, COMPARISON_KEYWORDS) or not _has_any(message, BUDGET_KEYWORDS)):
        sorted_ranges = sorted(by_range.items(), key=lambda pair: pair[0][0])
        (prev_key, prev_data), (cur_key, cur_data) = sorted_ranges[-2], sorted_ranges[-1]
        if not cur_data["category_rows"]:
            fetched = query_spending_summary({"start_date": cur_key[0], "end_date": cur_key[1], "group_by": "category"})
            if "error" not in fetched:
                cur_data["category_rows"] = fetched.get("rows") or []
        if not prev_data["category_rows"]:
            fetched = query_spending_summary({"start_date": prev_key[0], "end_date": prev_key[1], "group_by": "category"})
            if "error" not in fetched:
                prev_data["category_rows"] = fetched.get("rows") or []
        cur_tot = cur_data["total"] or {}
        prev_tot = prev_data["total"] or {}
        card = build_period_comparison_card(
            current_label=_format_range_label(cur_key[0], cur_key[1], "本期"),
            previous_label=_format_range_label(prev_key[0], prev_key[1], "上期"),
            current_total=_round2(cur_tot.get("total_outflow_cny")),
            previous_total=_round2(prev_tot.get("total_outflow_cny")),
            current_count=int(cur_tot.get("outflow_transaction_count") or 0),
            previous_count=int(prev_tot.get("outflow_transaction_count") or 0),
            current_rows=cur_data["category_rows"],
            previous_rows=prev_data["category_rows"],
        )
        if card:
            return [card]

    # 1B. 生活节奏与时段工具
    time_slot_calls = [c for c in summary_calls if (c.get("args") or {}).get("group_by") == "time_slot"]
    if lifestyle_calls or time_slot_calls:
        target_range = (
            (lifestyle_calls[-1].get("args") if lifestyle_calls else time_slot_calls[-1].get("args")) or period_range
        )
        t_rows = (
            time_slot_calls[-1]["result"].get("rows") or []
            if time_slot_calls
            else (
                query_spending_summary({
                    "start_date": target_range.get("start_date") or period_range.get("start"),
                    "end_date": target_range.get("end_date") or period_range.get("end"),
                    "group_by": "time_slot",
                }).get("rows")
                or []
            )
        )
        lf = lifestyle_calls[-1]["result"].get("features") if lifestyle_calls else cur_summary.get("lifestyle_health_features")
        lbl = _format_range_label(
            target_range.get("start_date") or target_range.get("start"),
            target_range.get("end_date") or target_range.get("end"),
            period_label,
        )
        card = build_rhythm_signals_card(period_label=lbl, time_rows=t_rows, lifestyle_features=lf)
        if card:
            return [card]

    # 1C. 账单检索工具（具体消费明细/最大单笔/特定商户或分类）
    if search_calls:
        last_search = search_calls[-1]
        s_args = last_search.get("args") or {}
        txs = last_search["result"].get("transactions") or []
        if txs:
            kw = str(s_args.get("keyword") or "").strip()
            cat_id = str(s_args.get("category") or "").strip()
            s_start = str(s_args.get("start_date") or "")
            s_end = str(s_args.get("end_date") or "")
            lbl = _format_range_label(s_start, s_end, period_label)
            is_same_period = (not s_start and not s_end) or _ranges_match(
                {"start": s_start, "end": s_end},
                period_range,
            )
            if _has_any(message, LARGEST_KEYWORDS):
                card_title = f"{period_label if is_same_period else lbl}最大支出"
            elif kw:
                card_title = f"「{kw}」消费明细"
            elif cat_id:
                cat_name = txs[0].get("category_name") or cat_id
                card_title = f"「{cat_name}」消费明细"
            else:
                card_title = "账单明细"
            same_period_total = _round2(cur_summary.get("total_outflow_cny")) if is_same_period else 0.0
            card = build_transaction_spotlight_card(
                title=card_title,
                period_label=lbl,
                transactions=txs,
                period_total_cny=same_period_total,
                sort_by_amount=_has_any(message, LARGEST_KEYWORDS),
            )
            if card:
                return [card]

    # 1D. 单期汇总工具（如模型查了「上个月」或「按商户汇总」）
    if len(by_range) == 1:
        (r_start, r_end), r_data = next(iter(by_range.items()))
        tot = r_data["total"] or {}
        last_group = (summary_calls[-1].get("args") or {}).get("group_by")
        group_kind = "merchant" if last_group == "merchant" else "category"
        rows = summary_calls[-1]["result"].get("rows") or [] if last_group in {"category", "merchant"} else r_data["category_rows"]
        if not rows:
            fetched = query_spending_summary({"start_date": r_start, "end_date": r_end, "group_by": "category"})
            if "error" not in fetched:
                rows = fetched.get("rows") or []
        r_label = _format_range_label(r_start, r_end, period_label)
        if _has_any(message, BUDGET_KEYWORDS):
            return [
                _build_aligned_budget_card(
                    candidate_range={"start": r_start, "end": r_end},
                    candidate_label=r_label,
                    candidate_total=tot,
                    candidate_rows=rows,
                )
            ]
        return [
            build_spending_overview_card(
                period=_infer_period_from_range({"start": r_start, "end": r_end}) or "",
                period_label=r_label,
                period_range={"start": r_start, "end": r_end},
                total_outflow=_round2(tot.get("total_outflow_cny")),
                tx_count=int(tot.get("outflow_transaction_count") or 0),
                max_single=_round2(tot.get("max_single_outflow_cny")),
                rows=rows,
                budgets=budgets,
                now_dt=now_dt,
                group_kind=group_kind,
            )
        ]

    # ---------------- 2. 零工具快速通道（模型直接读 orientation 或 Demo 模式） ----------------
    # 2A. 预算与节奏类提问
    if _has_any(message, BUDGET_KEYWORDS):
        return [_build_aligned_budget_card()]

    # 2B. 跨期对比提问（Demo 模式或未触发工具时的快速对比兜底）
    if _has_any(message, COMPARISON_KEYWORDS) and period in {"today", "week", "month", "year"}:
        start_d = _parse_iso_date(period_range.get("start"))
        end_d = _parse_iso_date(period_range.get("end"))
        if start_d and end_d and end_d > start_d:
            span = (end_d - start_d).days
            if period == "year":
                prev_end = start_d
                prev_start = date(start_d.year - 1, 1, 1)
                prev_label = "去年"
            elif period == "month":
                prev_end = start_d
                prev_month_last = prev_end - timedelta(days=1)
                prev_start = prev_month_last.replace(day=1)
                prev_label = "上月"
            elif period == "week":
                prev_end = start_d
                prev_start = prev_end - timedelta(days=7)
                prev_label = "上周"
            else:
                prev_end = start_d
                prev_start = prev_end - timedelta(days=span)
                prev_label = "昨日"
            prev_grouped = query_spending_summary({
                "start_date": f"{prev_start.isoformat()}T00:00:00",
                "end_date": f"{prev_end.isoformat()}T00:00:00",
                "group_by": "category",
            })
            if "error" not in prev_grouped:
                prev_tot = prev_grouped.get("total") or {}
                card = build_period_comparison_card(
                    current_label=period_label,
                    previous_label=prev_label,
                    current_total=_round2(cur_summary.get("total_outflow_cny")),
                    previous_total=_round2(prev_tot.get("total_outflow_cny")),
                    current_count=int(cur_summary.get("outflow_transaction_count") or 0),
                    previous_count=int(prev_tot.get("outflow_transaction_count") or 0),
                    current_rows=cur_summary.get("top_categories") or [],
                    previous_rows=prev_grouped.get("rows") or [],
                )
                if card:
                    return [card]

    # 2C. 最大单笔 / 最高支出
    if _has_any(message, LARGEST_KEYWORDS):
        if period_range.get("start") and period_range.get("end"):
            res = search_transactions({
                "start_date": period_range["start"],
                "end_date": period_range["end"],
                "sort_by": "amount_desc",
                "limit": 5,
            })
            txs = res.get("transactions") or [] if "error" not in res else []
            card = build_transaction_spotlight_card(
                title=f"{period_label}最大支出",
                period_label=period_label,
                transactions=txs,
                period_total_cny=_round2(cur_summary.get("total_outflow_cny")),
                sort_by_amount=True,
            )
            if card:
                return [card]

    # 2D. 特定分类或商户查询（如「我今天外卖点得多吗？」）
    cat_id, kw, focus_label = _extract_category_or_keyword_focus(message, orientation)
    if (cat_id or kw) and (_has_any(message, DETAIL_KEYWORDS) or _has_any(message, OVERVIEW_KEYWORDS) or "多吗" in message or "多少" in message):
        query_args: dict = {"limit": 30}
        if period_range.get("start"):
            query_args["start_date"] = period_range["start"]
        if period_range.get("end"):
            query_args["end_date"] = period_range["end"]
        if cat_id:
            query_args["category"] = cat_id
        elif kw:
            query_args["keyword"] = kw
        res = search_transactions(query_args)
        txs = res.get("transactions") or [] if "error" not in res else []
        card = build_transaction_spotlight_card(
            title=f"{period_label}「{focus_label}」明细",
            period_label=period_label,
            transactions=txs,
            period_total_cny=_round2(cur_summary.get("total_outflow_cny")),
            sort_by_amount=False,
        )
        if card:
            return [card]

    # 2E. 生活节奏与时段提问
    if _has_any(message, RHYTHM_KEYWORDS):
        time_rows = cur_summary.get("time_distribution") or []
        lf = cur_summary.get("lifestyle_health_features") or {}
        if not lf and period_range.get("start") and period_range.get("end"):
            lf_res = query_lifestyle_health_signals({
                "start_date": period_range["start"],
                "end_date": period_range["end"],
            })
            if "error" not in lf_res:
                lf = lf_res.get("features") or {}
        card = build_rhythm_signals_card(
            period_label=period_label,
            time_rows=time_rows,
            lifestyle_features=lf,
        )
        if card:
            return [card]

    # 2F. 常规消费概况与消费分析
    if _has_any(message, OVERVIEW_KEYWORDS) or _has_any(message, DETAIL_KEYWORDS):
        return [
            build_spending_overview_card(
                period=period,
                period_label=period_label,
                period_range=period_range,
                total_outflow=_round2(cur_summary.get("total_outflow_cny")),
                tx_count=int(cur_summary.get("outflow_transaction_count") or 0),
                max_single=_round2(cur_summary.get("max_single_outflow_cny")),
                rows=cur_summary.get("top_categories") or [],
                budgets=budgets,
                now_dt=now_dt,
                group_kind="category",
            )
        ]

    return []
