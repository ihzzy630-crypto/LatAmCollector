"""Read-only, on-demand analysis of observed Brazilian Shopee clothing listings."""
from __future__ import annotations

import json
import re
from bisect import bisect_right
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from statistics import mean, median
from threading import Lock
from unicodedata import normalize

from . import database
from .sales_history import VISIBLE_SAMPLE

BR = timezone(timedelta(hours=-3))
BANDS = (0, 15, 20, 25, 30, 35, 40)
# IBGE PMC, SIDRA 8882, Brazil, 7169 x 11046[56734] x 85[90673].
# Retail volume, unadjusted (2022=100). Frozen complete years, independent of Shopee.
IBGE = {
    2023: [79.49329, 71.15346, 81.88834, 86.9174, 99.9304, 101.51648, 95.76869, 90.17559, 82.35032, 85.85185, 101.17497, 168.1736],
    2024: [79.91317, 70.80555, 81.13085, 83.69689, 101.95159, 101.5333, 101.16036, 95.40884, 85.1987, 92.64887, 109.52358, 174.17234],
    2025: [81.86114, 76.88611, 81.95411, 90.09018, 108.78863, 107.86616, 99.69134, 95.96111, 83.87567, 90.52707, 105.21655, 169.99525],
}
# Match garment names, including listings outside the old title-based categories.
GROUPS = {
    "连衣裙": "vestido vestidinho vestidao",
    "背心": "regata regatinha regatao",
    "短上衣": "cropped crop top faixa-top bustie corset corselet",
    "T恤": "camiseta tshirt t-shirt babylook",
    "衬衫": "camisa camisete chemise",
    "上衣": "blusa blusinha bata tunica manga-longa",
    "短裤": "short shorts shortinho bermuda bermudinha skort",
    "长裤": "calca legging legin pantalona pantacourt calca-legging jogger",
    "半裙": "saia sainha mini-saia minissaia",
    "连体衣": "macacao macaquinho body bodie bodies",
    "外套": "jaqueta casaco casaquinho blazer sobretudo parka cardigan moletom blusao colete sueter kimono corta-vento",
    "内衣": "sutia calcinha cueca lingerie boxer bralette cinta",
    "睡衣": "pijama camisola robe babydoll",
    "泳装": "maio biquini bikini sunga",
}
NOUN = {term: group for group, names in GROUPS.items() for term in names.split()}
NOUN.update({"calcoes": "短裤", "macacoes": "连体衣", "soutien": "内衣", "blusoes": "外套"})
SKIP = re.compile(
    r"\b(?:cabide|organizador|organizador[ae]|saco|sacola|porta|gancho|suporte|arara|protetor|"
    r"capa|forma|forminha|cupcake|wrapper|papel|lembrancinha|convite|boneca|boneco|barbie|pet|"
    r"cachorro|cachorra|gato|canin[oa]|garrafa|caneca|bebe-reborn|tampa|adesiv[oa]|tapa|mamilo|"
    r"extensor|aplique|molde|patron|arquivo|digital|etiqueta|sapato|tenis|sandalia|bolsa|"
    r"pochete|cinto|laco-para|chaveiro|secador|prendedor|lavar|embalage[mn]|fantoche|peruca|"
    r"almofada|pan[oa]s? de prato|mesa|bolo|parede|cortina|cama|arvore|isqueiro|toalha|tapete|"
    r"tatuagem|conserto|costurar|fita|joia|barbeiro|varal|estampa digital|estampa dtf|"
    r"splash|creme|perfume|mist|hidratante|boia|inflavel|salva.vida|box|boxspring|colchao|"
    r"prancha|chapinha|aranha para|arvore|berco|meia.calca|cabelo|copo|limpeza|catraca|carga|"
    r"amarracao de carga|alca de sutia|lixeira|pano de|frasco|desodorante|cadeira)s?\b|\d+\s*ml\b"
)
PACK = re.compile(
    r"\b(?:kit|combo|conjunto|conjuntinho|pack|lote|dupla|duo|trio|atacado|pares|duzia|"
    r"leve \d+|compre \d+|pacote|multipack|duas|dois|tres|cinco|quatro)s?\b|"
    r"\b0*(?:[2-9]|\d{2,})\s*(?:pecas?|pcs?|p[cç]s?|un(?:id(?:ades?)?)?|x|pares|kits?)\b|"
    r"\b(?:de|com)\s+[2-9]\s*$|\+ *(?!size\b|plus\b|\d{2}\b)\w|"
    r"\b(?:baby ?doll|short ?doll|top ?doll|pijamas?|biquinis?|bikinis?)\b|"
    r"\b(?:shorts?|calcas?|saias?|blusas?|top|sutia)\s+(?:e|com)\s+(?:shorts?|calcas?|blusas?|regata|calcinha|top|saia)\b"
)
WORDS = re.compile(r"[a-z0-9]+(?:-[a-z]+)?")
MULTI = re.compile(r"\b(?:[2-9]|[1-9][0-9]+)\s*$")
LOCK = Lock()


def fold(value):
    return normalize("NFKD", value.lower()).encode("ascii", "ignore").decode()


def garment(title):
    text = fold(title)
    tokens = WORDS.findall(text)
    matches = [(i, group, word) for i, word in enumerate(tokens)
               if (group := NOUN.get(word) or NOUN.get(word.removesuffix("s")))]
    if not matches:
        return None
    pos, group, word = matches[0]
    if pos > 6 or SKIP.search(text) or (word == "top" and (pos > 3 or len(matches) > 1)):
        return None
    if PACK.search(text) or any(MULTI.search(text[:m.start()]) and m.group().endswith("s")
                                for m in WORDS.finditer(text) if m.group().removesuffix("s") in NOUN):
        return "multi"
    if group == "上衣" and len(matches) > 1 and matches[1][1] in ("背心", "短上衣"):
        group = matches[1][1]
    return group


def variant_range(raw):
    if not raw or not any(s in raw for s in ('"price_max"', '"max_price"', '"models"')):
        return False
    try:
        obj = json.loads(raw)
        data = obj.get("item_data") or obj.get("item_basic") or obj
        for info in (data, data.get("item_card_display_price") or {}):
            for lo, hi in (("price_min", "price_max"), ("min_price", "max_price")):
                if 0 < float(info.get(lo) or 0) < float(info.get(hi) or 0):
                    return True
        prices = {float(m["price"]) for m in data.get("models") or [] if m.get("price")}
        return len(prices) > 1
    except (ValueError, TypeError, AttributeError):
        return False


def local_time(value):
    try:
        ts = datetime.fromisoformat(value)
        return ts.replace(tzinfo=ts.tzinfo or timezone.utc).astimezone(BR)
    except (ValueError, TypeError, OverflowError):
        return None


def readings(item, samples, today):
    # A "monthly" reading is a rolling value. Never sum consecutive readings.
    monthly, totals = {}, []
    imported = local_time(item["imported_at"])
    legacy = item["monthly_sold"]
    if (imported and imported.date() <= today and not item["monthly_sold_estimated"]
            and (legacy > 0 or item["monthly_sold_text"] == "0")
            and not any(s[0] == "monthly" for s in samples)):
        monthly[imported.strftime("%Y-%m")] = (imported, legacy)
    for metric, at, sold in samples:
        stamp = local_time(at)
        if not stamp or stamp.date() > today:
            continue
        if metric == "monthly":
            month = stamp.strftime("%Y-%m")
            monthly[month] = max(monthly.get(month, (stamp, sold)), (stamp, sold))
        elif (today - stamp.date()).days < 30:
            totals.append((stamp, sold))
    latest = max(monthly.values(), default=None)
    item["history"] = {k: v for k, (_, v) in monthly.items()}
    item["month_date"] = latest[0].date().isoformat() if latest else None
    item["units"] = latest[1] if latest and (today - latest[0].date()).days < 30 else None
    item["hours"] = item["gain"] = item["daily"] = None
    item["declined"] = False
    if len(totals) >= 2:
        totals.sort()
        days = (totals[-1][0] - totals[0][0]).total_seconds() / 86400
        item["declined"] = any(b[1] < a[1] for a, b in zip(totals, totals[1:]))
        if days > 0 and not item["declined"]:
            item["hours"] = round(days * 24, 2)
            item["gain"] = totals[-1][1] - totals[0][1]
            if days >= 1:
                item["daily"] = round(item["gain"] / days, 2)
    item["start"] = totals[0][0].date().isoformat() if totals else None
    item["end"] = totals[-1][0].date().isoformat() if totals else None
    item["lifetime"] = totals[-1][1] if totals and not item["declined"] else None


def scan(db, today):
    by_id, exclusions = {}, Counter()
    for pid, title, price in db.execute("""SELECT id,title,price FROM products NOT INDEXED
        WHERE platform='shopee' AND price>0 AND price<40"""):
        kind = garment(title)
        if kind == "multi":
            exclusions["multi"] += 1
        elif kind and 0 < round(price, 2) < 40:
            by_id[pid] = kind
    items, keys = [], list(by_id)
    for i in range(0, len(keys), 500):
        chunk = keys[i:i+500]
        marks = ",".join("?" for _ in chunk)
        samples = defaultdict(list)
        for pid, *row in db.execute(f"""SELECT product_id,metric,observed_at,sold
              FROM product_sales_samples s WHERE product_id IN ({marks}) AND estimated=0
              AND {VISIBLE_SAMPLE}""", chunk):
            samples[pid].append(row)
        for row in db.execute(f"""SELECT id,title,shop_id,item_id,shop_name,price,price_checked_at,
                imported_at,monthly_sold,monthly_sold_text,monthly_sold_estimated,image_url,raw_json
                FROM products WHERE id IN ({marks})""", chunk):
            item = dict(row)
            if variant_range(item.pop("raw_json")):
                exclusions["variants"] += 1
                continue
            stamp = local_time(item["price_checked_at"] or item["imported_at"])
            if not stamp or not 0 <= (today - stamp.date()).days < 30:
                exclusions["old"] += 1
                continue
            item["price_date"] = stamp.date().isoformat()
            item["group"] = by_id[item["id"]]
            item["band"] = bisect_right(BANDS, round(item["price"], 2)) - 1
            item["search"] = set(WORDS.findall(fold(item["title"])))
            readings(item, samples[item["id"]], today)
            items.append(item)
    return items, exclusions


def signature(path):
    try:
        stat = path.stat()
        return stat.st_mtime_ns, stat.st_size
    except FileNotFoundError:
        return None


@lru_cache(maxsize=1)
def cached(path, db_stamp, wal_stamp, today):
    with database.connect() as db:
        db.execute("BEGIN")
        return scan(db, today)


def mid(values):
    return round(median(values), 2) if values else None


def summary(rows):
    sellers = Counter()
    known = [r for r in rows if r["units"] is not None]
    for r in known:
        sellers[r["shop_id"]] += r["units"]
    sold = sum(sellers.values())
    return dict(count=len(rows), shops=len({r["shop_id"] for r in rows}), selling_shops=len(sellers),
                known=len(known), price=mid([r["price"] for r in rows]),
                units=sold if known else None, typical=mid([r["units"] for r in known]),
                density=round(1000 * len(known) / sold, 2) if sold else None,
                top5=round(100 * sum(x for _, x in sellers.most_common(5)) / sold, 1) if sold else None,
                paired=sum(r["gain"] is not None for r in rows), comparable=sum(r["daily"] is not None for r in rows),
                daily=mid([r["daily"] for r in rows if r["daily"] is not None]),
                declined=sum(r["declined"] for r in rows))


def season(years):
    normalized = [[v * 100 / mean(year) for v in year] for year in years if len(year) == 12 and sum(year)]
    return [round(median(col), 1) for col in zip(*normalized)] if len(normalized) >= 2 else []


def trend(rows, today):
    # Compare the same listings in both years. Do not zero-fill missing months.
    previous = [f"{y}-{m:02d}" for y in (today.year - 2, today.year - 1) for m in range(1, 13)]
    series = defaultdict(list)
    cohort = []
    for row in rows:
        history = row["history"]
        for month, units in history.items():
            series[month].append(units)
        if all(k in history for k in previous):
            cohort.append(history)
    local = []
    if len(cohort) >= 10:
        totals = [sum(s[k] for s in cohort) for k in previous]
        local = season([totals[:12], totals[12:]])
    return dict(benchmark=season(IBGE.values()), national=IBGE,
                months=[dict(month=m, count=len(series[m]), typical=mid(series[m]))
                        for m in sorted(series)[-36:]], cohort=len(cohort), seasonal=local,
                years=[today.year-2, today.year-1])


def report(group="", band=-1, q="", order="units", page=1, refresh=False):
    path, today = database.DB_PATH, datetime.now(BR).date()
    with LOCK:
        if refresh:
            cached.cache_clear()
        items, excluded = cached(path, signature(path), signature(Path(str(path) + "-wal")), today)
    words = set(WORDS.findall(fold(q)))
    selected, groups, bands, pairs = [], defaultdict(list), defaultdict(list), defaultdict(list)
    for item in items:
        if q.strip() and (not words or not words <= item["search"]):
            continue
        if band == -1 or item["band"] == band:
            groups[item["group"]].append(item)
            if not group or item["group"] == group:
                selected.append(item)
                pairs[item["group"], item["band"]].append(item)
        if not group or item["group"] == group:
            bands[item["band"]].append(item)
    details = summary(selected)
    dates = [i["month_date"] for i in selected if i["units"] is not None]
    lifetime = [i["lifetime"] for i in selected if i["lifetime"] is not None]
    details.update(lifetime=mid(lifetime), lifetime_count=len(lifetime))
    details.update(first=min(dates, default=None), last=max(dates, default=None),
                   estimated=sum(i["units"] is None and bool(i["monthly_sold_estimated"]) for i in selected))
    selected.sort(key=lambda x: (x[order] is None, -(x[order] or 0), x["id"]))
    pages = max(1, (len(selected)+19)//20)
    page = min(page, pages)
    results = []
    part = selected[(page-1)*20:page*20]
    if part:
        with database.connect() as db:
            stars = {i for i, in db.execute("SELECT id FROM products WHERE is_favorite=1")}
        for row in part:
            data = {k: row[k] for k in ("id","title","shop_name","shop_id","image_url","price","price_date",
                       "group","units","month_date","daily","gain","hours","declined","start","end","lifetime")}
            if row["shop_id"].isdigit() and row["item_id"].isdigit():
                data["product_url"] = f"https://shopee.com.br/product/{row['shop_id']}/{row['item_id']}"
            data["is_favorite"] = row["id"] in stars
            results.append(data)
    shortlist = []
    for (name, idx), listings in pairs.items():
        block = summary(listings)
        if (block["known"] >= max(30, len(listings) / 2) and block["selling_shops"] >= 20
                and block["top5"] is not None and block["top5"] <= 35):
            shortlist.append(dict(group=name, band=idx, **block))
    shortlist.sort(key=lambda r: (-r["typical"], r["density"], r["top5"]))
    return dict(as_of=today.isoformat(), excluded=excluded, summary=details, trend=trend(selected, today),
                shortlist=shortlist[:3] if len(pairs)>1 else [],
                groups=[dict(name=g, **summary(r)) for g, r in groups.items()],
                bands=[dict(low=low, high=BANDS[i+1], **summary(bands[i])) for i,low in enumerate(BANDS[:-1])],
                items=results, page=page, pages=pages)
