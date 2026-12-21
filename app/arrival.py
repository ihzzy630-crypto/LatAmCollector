"""Arrival planning. No catalog writes or external requests."""
from __future__ import annotations

import calendar
import json
from bisect import bisect_right
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from functools import lru_cache
from math import ceil, floor, isfinite
from pathlib import Path
from statistics import mean, median
from threading import Lock

from . import database
from .apparel import BANDS, BR, fold, local_time, signature, variant_range
from .arrival_groups import FOOD_COVER, comparable
from .parser import shopee_counters, shopee_money
from .retail_volume import VOLUME
from .sales_history import VISIBLE_SAMPLE

LOCK = Lock()


def next_month(month):
    return (month.replace(day=28) + timedelta(days=4)).replace(day=1)


def daily_index(kind, day):
    series = VOLUME[kind].get(day.year, ())
    if day.month <= len(series):
        return series[day.month-1] / calendar.monthrange(day.year, day.month)[1]


@lru_cache(maxsize=4096)
def factors(kind, observed, target):
    """Match each rolling window with the same seasonal transition in prior years."""
    ratios = []
    for year in sorted(VOLUME[kind], reverse=True):
        base_year = year - int(target.month < observed.month)
        end = date(base_year, observed.month, min(observed.day, calendar.monthrange(base_year, observed.month)[1]))
        base = [daily_index(kind, end - timedelta(days=i)) for i in range(30)]
        arrival = daily_index(kind, date(year, target.month, 1))
        if arrival and all(base):
            ratios.append((year, arrival / mean(base)))
        if len(ratios) == 5:
            break
    return ratios


def quantile(values, frac=.5):
    if not values:
        return None
    values = sorted(values)
    i = (len(values)-1) * frac
    return round(values[floor(i)] + (values[ceil(i)]-values[floor(i)]) * (i-floor(i)), 3)


def original(row):
    """Only identify a legacy zero when the matching item explicitly supplied it."""
    try:
        node = json.loads(row["raw_json"] or "{}")
        data = node.get("item_data") or node.get("item_basic") or node
        if (str(data.get("shopid", data.get("shop_id"))) != row["shop_id"] or
                str(data.get("itemid", data.get("item_id"))) != row["item_id"]):
            return None, None
        rp = (data.get("item_card_display_price") or {}).get("price") or data.get("price") or data.get("price_min")
        price = float(data["price_brl"]) if "price_brl" in data else shopee_money(rp)
        sold = shopee_counters({"items": [node]}, node, data)[2]
        return price, sold
    except (ValueError, TypeError, AttributeError, OverflowError):
        return None, None


def prepare(row, samples, today):
    checked = local_time(row["price_checked_at"] or row["imported_at"])
    if not checked or not 0 <= (today - checked.date()).days < 30:
        return "stale"
    if variant_range(row["raw_json"]):
        return "variants"
    price = round(row["price"], 2)
    prev, raw_sold = original(row)
    changed = local_time(row["price_changed_at"])
    same = prev is not None and isfinite(prev) and abs(prev-price) < .005
    monthly, totals = {}, []
    for metric, value, sold in samples:
        stamp = local_time(value)
        if not stamp or stamp.date() > today:
            continue
        if metric == "monthly":
            # Do not associate an earlier price with a later rolling count.
            if changed and stamp < changed:
                continue
            if not same and not (stamp == checked or (changed and changed <= stamp <= checked)):
                continue
            key = stamp.strftime("%Y-%m")
            monthly[key] = max(monthly.get(key, (stamp, sold)), (stamp, sold))
        elif (today-stamp.date()).days < 30:
            totals.append((stamp, sold))
    if not same and not monthly:
        return "price"
    imported = local_time(row["imported_at"])
    if (not monthly and same and imported and imported.date() <= today and not changed
            and not row["monthly_sold_estimated"] and raw_sold == row["monthly_sold"]):
        monthly[imported.strftime("%Y-%m")] = (imported, raw_sold)
    at, units = max(monthly.values(), default=(None, None))
    totals.sort()
    decline = any(a[1] > b[1] for a, b in zip(totals, totals[1:]))
    lifetime = totals[-1][1] if totals else None
    if lifetime is None and not row["historical_sold_estimated"] and row["historical_sold"] > 0:
        lifetime = row["historical_sold"]
    conflict = units is not None and lifetime is not None and units > lifetime and (
        not totals or totals[-1][0].date() >= at.date())
    if decline or conflict or not at or (today-at.date()).days >= 30:
        units = None
    daily = None
    if not decline and len(totals) >= 2:
        span = (totals[-1][0] - totals[0][0]).total_seconds()/86400
        if span >= 1:
            daily = round((lifetime - totals[0][1])/span, 2)
    result = {key: row[key] for key in ("id", "title", "shop_id", "item_id", "image_url", "rating", "review_count")}
    return dict(**result, price=price, units=units, day=at.date() if at else None, lifetime=lifetime,
                daily=daily, conflict=conflict or decline, checked=checked.date(),
                history={k: v[1] for k, v in monthly.items()})


def mixed_pack(raw):
    """Reject alternate counts even if a single display price is shared by several options."""
    try:
        node = json.loads(raw or "{}")
        data = node.get("item_data") or node.get("item_basic") or node
        for obj in (node, data):
            if len(obj.get("models") or []) > 1:
                return True
            for tier in obj.get("tier_variations") or []:
                if len(tier.get("options") or []) > 1:
                    return True
        return False
    except (ValueError, TypeError, AttributeError):
        return True


def scan(db, today, home=False):
    stats = Counter()
    ids = {}
    for pid, title, price, shop, item in db.execute("""SELECT id,title,price,shop_id,item_id
            FROM products NOT INDEXED WHERE platform='shopee' AND price>0 AND price<40"""):
        stats["raw"] += 1
        if not (0 < round(price, 2) < 40 and shop.isdigit() and item.isdigit()):
            continue
        t = fold(title).strip()
        category = comparable(t, home)
        if category:
            ids[pid] = category
    rows = []
    keys = list(ids)
    for i in range(0, len(keys), 500):
        batch = keys[i:i+500]
        marks = ",".join("?" for _ in batch)
        samples = defaultdict(list)
        for pid, *sample in db.execute(f"""SELECT s.product_id,s.metric,s.observed_at,s.sold
                FROM product_sales_samples s WHERE s.product_id IN ({marks})
                AND s.estimated=0 AND {VISIBLE_SAMPLE}""", batch):
            samples[pid].append(sample)
        for row in db.execute(f"""SELECT id,title,price,shop_id,item_id,raw_json,image_url,rating,
                review_count,price_checked_at,price_changed_at,imported_at,monthly_sold,
                monthly_sold_estimated,historical_sold,historical_sold_estimated
                FROM products WHERE id IN ({marks})""", batch):
            kind, group = ids[row["id"]]
            if group == FOOD_COVER and mixed_pack(row["raw_json"]):
                continue
            entry = prepare(row, samples[row["id"]], today)
            if isinstance(entry, str):
                stats[entry] += 1
                continue
            entry.update(kind=kind, group=group, band=bisect_right(BANDS, entry["price"])-1)
            rows.append(entry)
            if entry["units"] is not None:
                stats[kind] += 1
                stats["ready"] += 1
                stats["zero"] += int(entry["units"] == 0)
                stats["paired"] += int(entry["daily"] is not None)
            stats["conflict"] += int(entry["conflict"])
    days = [r["day"] for r in rows if r["units"] is not None]
    info = dict(raw=0, ready=0, zero=0, paired=0, stale=0, price=0, 服装=0, 家用=0)
    info.update(stats)
    info.update(n=len(rows), first=min(days, default=None), last=max(days, default=None), as_of=today)
    return rows, info


@lru_cache(maxsize=2)
def cached(key, home):
    with database.connect() as db:
        db.execute("BEGIN")
        return scan(db, key[-1], home)


def revision():
    path = database.DB_PATH
    return str(path), signature(path), signature(Path(str(path)+"-wal")), datetime.now(BR).date()


def token(key):
    return str(hash(key))


def reference(shop, item, month):
    """Inspect one listing outside the eligible groups, including higher-priced comparisons."""
    from .sales_history import read_history
    with database.connect() as db:
        db.execute("BEGIN")
        row = db.execute("""SELECT * FROM products WHERE platform='shopee'
                            AND shop_id=? AND item_id=?""", (shop,item)).fetchone()
        if not row:
            return None
        history = read_history(db, row)
        review_count = db.execute("""SELECT COUNT(*) FROM reviews
            WHERE platform='shopee' AND shop_id=? AND item_id=?""", (shop,item)).fetchone()[0]
        last_change = db.execute("""SELECT previous_price,observed_at FROM product_price_history
            WHERE product_id=? AND previous_price IS NOT NULL ORDER BY observed_at DESC LIMIT 1""",
            (row["id"],)).fetchone()
    today = datetime.now(BR).date()
    def precise(metric):
        return max(((t, p["value"]) for p in history[metric] if not p["estimated"] and
                    (t := local_time(p["at"])) and t.date() <= today), default=(None, None))
    at, units = precise("monthly")
    seen, lifetime = precise("historical")
    checked = local_time(row["price_checked_at"] or row["imported_at"])
    change = local_time(last_change[1]) if last_change else None
    recent = at and (today-at.date()).days < 30
    consistent = not (seen and at and seen >= at and lifetime < units)
    rates = [median(v for _,v in factors("家用", at.date(), m)) for m in (month,next_month(month))] if recent and consistent else []
    return dict(id=row["id"], title=row["title"], shop_name=row["shop_name"], image_url=row["image_url"],
                product_url=f"https://shopee.com.br/product/{shop}/{item}", price=row["price"],
                checked=checked.date() if checked else None, changed=change.date() if change else None,
                previous=last_change[0] if change else None, units=units, lifetime=lifetime,
                day=at.date() if at else None, lifetime_day=seen.date() if seen else None, reviews=review_count,
                rates=rates, changed_after=bool(change and at and change>at))


def pair_summary(rows, months):
    known = [r for r in rows if r["units"] is not None]
    sellers = Counter()
    history = defaultdict(list)
    for r in rows:
        if not r["conflict"]:
            for m, n in r["history"].items():
                history[m].append(n)
    for r in known:
        sellers[r["shop_id"]] += r["units"]
    sold = sum(sellers.values())
    totals = [r["units"] for r in known]
    leader = sellers.most_common(1)[0][0] if sellers else None
    daily = [r["daily"] for r in known if r["daily"] is not None]
    # Round a half-cent median up to a displayable price within the band.
    prices = sorted(r["price"] for r in rows)
    result = dict(kind=rows[0]["kind"], group=rows[0]["group"], band=rows[0]["band"],
                  n=len(rows), k=len(known), shops=len(set(r["shop_id"] for r in rows)),
                  sell=sum(n > 0 for n in sellers.values()), price=round(median(prices)+1e-9, 2),
                  p50=quantile(totals), p75=quantile(totals, .75), pos50=quantile([n for n in totals if n]),
                  density=round(1000*len(known)/sold, 2) if sold else None,
                  cr=round(100*sum(n for _, n in sellers.most_common(5))/sold, 1) if sold else None,
                  paired=len(daily), daily=quantile(daily),
                  history=[[m, len(history[m]), quantile(history[m])] for m in sorted(history)[-24:]])
    forecasts = []
    for i, target in enumerate(months):
        scenarios = defaultdict(list)
        for row in known:
            for y, ratio in factors(row["kind"], row["day"], target):
                scenarios[y].append(row["units"] * ratio / 30)
        yearly = [quantile(v) for v in scenarios.values() if len(v) == len(known)]
        values = [r["forecast"][i] for r in known]
        forecasts.append(dict(p50=quantile(values), p75=quantile(values, .75),
                              without_top=quantile([r["forecast"][i] for r in known if r["shop_id"] != leader]),
                              low=min(yearly, default=None), high=max(yearly, default=None)))
    return dict(**result, months=forecasts)


def build(rows, info, month, home=False):
    months = [month, next_month(month)]
    groups, shops = defaultdict(list), defaultdict(list)
    for item in rows:
        r = item
        if item["units"] is not None:
            projections = [item["units"]/30 * median(v for _, v in factors(item["kind"], item["day"], m))
                           for m in months]
            r = dict(item, forecast=projections)
            shops[r["shop_id"]].append(r)
        groups[r["group"], r["band"]].append(r)
    summary = [pair_summary(items, months) for items in groups.values()]
    summary.sort(key=lambda g: (-min(v["p50"] or 0 for v in g["months"]), -g["k"], g["group"], g["band"]))
    def volume(items):
        return sum(r["units"] for r in items)
    peers = []
    for shop, items in sorted(shops.items(), key=lambda pair: -volume(pair[1])):
        units = volume(items)
        if len(items) < 2 or not units:
            continue
        peers.append(dict(shop=shop, n=len(items), units=units,
                          price=round(sum(r["price"]*r["units"] for r in items)/units, 2),
                          share=round(max(r["units"] for r in items)*100/units, 1),
                          daily=[round(sum(r["forecast"][i] for r in items), 3) for i in range(2)]))
        if len(peers) == 12:
            break
    ref = info["last"] or info["as_of"]
    bench = {kind: [[(y, round(v*100, 1)) for y, v in factors(kind, ref, m)] for m in months]
             for kind in (("家用",) if home else VOLUME)}
    cover = [[r["price"], r["units"], r["band"], r["day"]] for r in rows
             if r["group"] == FOOD_COVER and r["units"] is not None]
    return dict(info=dict(**info, shops=len(shops), multi=sum(len(s) > 1 for s in shops.values())),
                groups=summary, months=[str(m)[:7] for m in months], peers=peers, bands=BANDS,
                reference=ref, benchmark=bench, cover=sorted(cover))


@lru_cache(maxsize=2)
def aggregate(key, month, home):
    return build(*cached(key, home), month, home)


def report(month, refresh=False, group="", band=-1, shop="", page=1, query="", home=False):
    with LOCK:
        if refresh:
            cached.cache_clear()
            aggregate.cache_clear()
        key = revision()
        if not group and not shop:
            return dict(**aggregate(key, month, home), revision=token(key))
        rows, _ = cached(key, home)
    words = fold(query).split()
    items = [r for r in rows if r["units"] is not None and (
        (r["shop_id"] == shop if shop else r["group"] == group and r["band"] == band))
        and all(w in fold(r["title"]) for w in words)]
    items.sort(key=lambda r: (-r["units"], r["id"]))
    pages = max(1, ceil(len(items)/20))
    page = min(pages, page)
    with database.connect() as db:
        starred = {pid for pid, in db.execute("SELECT id FROM products WHERE platform='shopee' AND is_favorite=1")}
    part = [dict(**r, is_favorite=r["id"] in starred,
                 product_url=f"https://shopee.com.br/product/{r['shop_id']}/{r['item_id']}")
            for r in items[(page-1)*20:page*20]]
    return dict(items=part, total=len(items), page=page, pages=pages, revision=token(key))
