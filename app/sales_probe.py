"""Short-lived structural summary of normal Shopee product responses."""
import re
from collections import deque
from datetime import datetime, timezone

recent = deque(maxlen=12)
_COUNTER = re.compile(r"(?:^|_)(?:sold|sales|sale_count|sold_count)(?:_|$)")
_DATE = {"day", "date", "timestamp", "time", "stat_date", "sales_date", "month", "period", "ds"}
_KEY = re.compile(r"[a-z][a-z_]{0,60}")


def inspect_sales(payload):
    # Sample repeated structures, never store raw payloads, URLs or free text.
    stack = [(payload, "", 0)]
    fields, dated = {}, set()
    budget = 5000
    while stack and budget > 0:
        node, path, depth = stack.pop()
        if depth > 14:
            continue
        if isinstance(node, list):
            stack.extend((item, path+"[]", depth+1) for item in node[:3])
            continue
        if not isinstance(node, dict):
            continue
        for k, v in node.items():
            budget -= 1
            if budget <= 0:
                break
            if not _KEY.fullmatch(k):
                continue
            name = path+"."+k if path else k
            if _COUNTER.search(k) and v is not None and len(fields) < 48:
                numeric = type(v) is int and 0 <= v < 10**12
                display = (path == "data.product_review" and k in {"historical_sold_display", "sold_count_display"}
                           and isinstance(v, str) and len(v) <= 45
                           and re.fullmatch(r"(?:[\d\s.,+/]|sold|vendidos?|mês|month|por|mil|mi|k|m)+", v, re.I))
                fields.setdefault(name, v if numeric or display or (type(v) is bool and path in {"data.product_review","data.product_meta"}) else type(v).__name__)
                if numeric and "[]" in path and _DATE.intersection(node):
                    dated.add(path)
            if isinstance(v, (list, dict)):
                stack.append((v, name, depth+1))
    return dict(fields=fields, dated_candidates=sorted(dated), limited=budget<=0)


def record(path, payload, counts=None, products=0):
    if path in {"/__latam_collector_dom__/listing", "/__latam_collector_dom__/products"} or re.fullmatch(
        r"/api/v\d+/(?:pdp/get_pc|item/get|search/search_items|recommend/recommend_v\d+)/?", path
    ):
        recent.appendleft(dict(at=datetime.now(timezone.utc).isoformat(), path=path, counts=counts,
                              products=products, **inspect_sales(payload)))
