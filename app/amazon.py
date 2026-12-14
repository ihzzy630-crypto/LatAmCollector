"""Public Amazon listings. Each enabled marketplace owns its ASIN namespace."""
import json
import math
import re
from urllib.parse import urlparse

from .categories import classify_product

MARKETS = {"amazon_br": ("www.amazon.com.br", "BRL")}
SOURCE = "/__leida__/amazon/public"


def marketplace(url):
    try:
        parsed = urlparse(url)
        for key, (host, _) in MARKETS.items():
            if parsed.scheme == "https" and parsed.netloc.lower() in (host, host.removeprefix("www.")):
                return key
    except ValueError:
        pass
    return None


def board_key(page):
    match = re.fullmatch(r"/gp/bestsellers/([a-zA-Z0-9_-]+(?:/\d+)?)/?", urlparse(page).path)
    return match[1] if match and marketplace(page) else ""


def valid_capture(source, page, payload):
    site = marketplace(source)
    if not site or marketplace(page) != site or urlparse(source).path != SOURCE:
        return False
    path = urlparse(page).path
    detail = re.fullmatch(r"/(?:[^/]+/)?(?:dp|gp/product)/([A-Z0-9]{10})(?:/.*)?", path)
    rows = payload.get("items") if isinstance(payload, dict) else None
    if board_key(page):
        return (isinstance(rows, list) and 0 < len(rows) <= 100 and
                all(isinstance(row, dict) and type(row.get("rank")) is int and
                    1 <= row["rank"] <= 100 for row in rows))
    return (isinstance(rows, list) and 0 < len(rows) <= 200 and
            (path.rstrip("/") == "/s" or bool(detail and len(rows) == 1 and
             isinstance(rows[0], dict) and rows[0].get("asin") == detail[1])))


def number(value, maximum):
    return value if type(value) in (int, float) and 0 < value <= maximum and math.isfinite(value) else 0


def parse(payload, site):
    host, currency = MARKETS[site]
    results = {}
    for row in payload.get("items", []):
        if not isinstance(row, dict) or row.get("currency") != currency:
            continue
        asin = row.get("asin")
        title = row.get("title")
        if not isinstance(asin, str) or not re.fullmatch("[A-Z0-9]{10}", asin) or not isinstance(title, str) or not title.strip():
            continue
        title = title.strip()[:500]
        image = row.get("image")
        if not isinstance(image, str) or not re.match(r"https://(?:m\.media-amazon\.com|images-na\.ssl-images-amazon\.com)/images/I/", image):
            image = None
        monthly = int(number(row.get("monthly"), 100000000))
        category, origin = classify_product(site, title)
        results[asin] = dict(
            platform=site, shop_id=site, item_id=asin, title=title, category=category, category_origin=origin,
            shop_name=None, shop_location=None, created_at=None, price=number(row.get("price"), 10000000),
            product_url=f"https://{host}/dp/{asin}", image_url=image,
            historical_sold=0, historical_sold_text="", historical_sold_estimated=0,
            monthly_sold=monthly, monthly_sold_text=f"{monthly}+" if monthly else "",
            monthly_sold_estimated=int(bool(monthly)), _monthly_available=bool(monthly),
            rating=number(row.get("rating"), 5), review_count=int(number(row.get("reviews"), 100000000)),
            raw_json=json.dumps({"asin": asin, "currency": currency}),
        )
    return list(results.values())
