from __future__ import annotations

import csv
import io
import json
import math
import os
import re
import shutil
import sqlite3
import socket
import sys
import threading
import time
import webbrowser
from datetime import date, datetime, timezone
from http.client import HTTPConnection, HTTPException as HTTPClientError
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlparse

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import image_cache, review_translation, sales_probe, recheck, sales_history as sales
from .categories import CATEGORY_GROUPS, CATEGORY_ORIGIN_RANK, CATEGORIES, classify_stored_product
from .collection_categories import (
    attach_collection_paths, collection_facets, collection_path, remember_category_context, save_collection_path,
)
from .database import DB_PATH, add_log, connect, initialize, normalize_existing_categories
from .discovery import (
    GROWTH_CATALOG, PAGE_PRODUCT_SOURCE, SHOPEE_CARD_SOURCE, STOREFRONT_HOSTS,
    public_storefront_page, shopee_listing_source, window_start,
)
from .parser import parse_products, parse_reviews, parse_shopee_products
from .price_tracking import monthly_price_history, observed_at, record_price, usable_price
from .product_dates import listing_time
from .product_trends import attach_product_trends
from .review_capture import reconcile_review_identity, review_target


PLATFORM_HOST = "127.0.0.1"
PLATFORM_PORT = 8765
PLATFORM_URL = f"http://{PLATFORM_HOST}:{PLATFORM_PORT}"
APP_VERSION = "0.10.49"


def resource_path(relative: str) -> Path:
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
    return root / relative


def ensure_extension_files() -> None:
    """Expose bundled Chrome extension files next to a frozen EXE."""
    source = resource_path("chrome_extension")
    if not source.exists():
        return
    if getattr(sys, "frozen", False):
        target = Path(sys.executable).resolve().parent / "chrome_extension"
        bundled_version = extension_version(source)
        installed_version = extension_version(target)
        if installed_version > bundled_version:
            return
        if installed_version == bundled_version and all(
            (target / file.relative_to(source)).is_file() for file in source.rglob("*") if file.is_file()
        ):
            return
        shutil.copytree(source, target, dirs_exist_ok=True)


def extension_version(folder: Path) -> tuple[int, ...]:
    try:
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        return tuple(int(part) for part in manifest["version"].split("."))
    except (AttributeError, KeyError, OSError, TypeError, ValueError):
        return ()


def backfill_shopee_images() -> int:
    """Recover thumbnails from stored raw JSON without deleting or reimporting user data."""
    updated = 0
    with connect() as db:
        rows = db.execute(
            """SELECT id, raw_json FROM products
               WHERE platform='shopee' AND (image_url IS NULL OR image_url='')
                 AND raw_json IS NOT NULL AND raw_json<>''"""
        ).fetchall()
        for row in rows:
            try:
                raw = json.loads(row["raw_json"])
                parsed = parse_products({"items": [raw]}, "shopee")
                thumbnail = parsed[0].get("image_url") if parsed else None
            except (json.JSONDecodeError, TypeError, ValueError):
                thumbnail = None
            if thumbnail:
                db.execute("UPDATE products SET image_url=? WHERE id=?", (thumbnail, row["id"]))
                updated += 1
    return updated


app = FastAPI(title="Leida", docs_url=None, redoc_url=None)
app.mount("/static", StaticFiles(directory=resource_path("static")), name="static")


@app.on_event("startup")
def startup() -> None:
    initialize()
    normalize_existing_categories()
    recovered = backfill_shopee_images()
    if recovered:
        add_log("Shopee 图片", f"已从历史原始数据补回 {recovered} 张商品图片")
    ensure_extension_files()


@app.get("/", response_class=HTMLResponse)
def home():
    return FileResponse(resource_path("static/index.html"))


@app.get("/api/stats")
def stats():
    with connect() as db:
        product_count = db.execute("SELECT COUNT(*) FROM products WHERE platform='shopee'").fetchone()[0]
        review_total = db.execute("""SELECT COUNT(*) FROM reviews r WHERE r.platform='shopee'
            AND EXISTS (SELECT 1 FROM products p WHERE p.platform='shopee' AND p.is_favorite=1
                        AND p.shop_id=r.shop_id AND p.item_id=r.item_id)""").fetchone()[0]
        review_count = db.execute(
            """SELECT COUNT(*) FROM reviews
               WHERE platform='shopee' AND CAST(substr(review_time,1,4) AS INTEGER) BETWEEN 2025 AND 2026
                 AND EXISTS (SELECT 1 FROM products p WHERE p.platform='shopee' AND p.is_favorite=1
                             AND p.shop_id=reviews.shop_id AND p.item_id=reviews.item_id)"""
        ).fetchone()[0]
        qualified = db.execute(
            """SELECT COUNT(*) FROM products INDEXED BY idx_products_dashboard_fast
               WHERE platform='shopee' AND price >= 32 AND monthly_sold >= 1000
                 AND substr(created_at, 1, 4) IN ('2024','2025','2026')"""
        ).fetchone()[0]
        favorites = db.execute("""SELECT COUNT(*) FROM products INDEXED BY idx_products_favorites
            WHERE platform='shopee' AND is_favorite=1""").fetchone()[0]
    return {
        "products": product_count,
        "reviews": review_count,
        "review_total": review_total,
        "qualified": qualified,
        "favorites": favorites,
    }


@app.get("/api/radar/arrival/revision")
def arrival_version():
    from . import arrival
    return {"revision": arrival.token(arrival.revision())}


@app.get("/api/radar/arrival")
def arrival_report(month: str, refresh: bool = False, group: str = Query("", max_length=60),
                   band: int = Query(-1, ge=-1, le=5), shop: str = Query("", max_length=30),
                   page: int = Query(1, ge=1), q: str = Query("", max_length=80),
                   item: str = Query("", max_length=30), home: bool = False):
    from . import arrival
    try:
        target = date.fromisoformat(month + "-01")
        if str(target)[:7] != month or not 2000 <= target.year <= 2100:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "请选择有效的到港月份") from None
    if (group and (shop or band < 0)) or (shop and not shop.isdigit()):
        raise HTTPException(422, "请选择细类与价格带或店铺")
    if item:
        if not item.isdigit() or not shop:
            raise HTTPException(422, "请填写商品和店铺编号")
        ref = arrival.reference(shop, item, target)
        if ref is None:
            raise HTTPException(404, "本机未采集该商品，先用助手打开商品页再刷新")
        return ref
    return arrival.report(target, refresh, group, band, shop, page, q, home)


@app.get("/api/radar/apparel")
def apparel_report(group: str = "", band: int = -1, q: str = Query("", max_length=80),
                   order: str = "units", page: int = Query(1, ge=1), refresh: bool = False):
    from . import apparel
    if (group and group not in apparel.GROUPS) or band not in range(-1, len(apparel.BANDS)-1):
        raise HTTPException(422, "请选择有效的服装品类和价格带")
    if order not in ("units", "daily", "gain"):
        raise HTTPException(422, "请选择有效的排序")
    return apparel.report(group, band, q, order, page, refresh)


def product_query(params: dict[str, Any]) -> tuple[str, list[Any]]:
    where = ["platform='shopee'"]
    values: list[Any] = []
    mapping = {
        "category": "category = ?",
        "collection_status": "collection_status = ?",
    }
    for key, clause in mapping.items():
        if params.get(key):
            where.append(clause)
            values.append(params[key])
    if params.get("collection_parent"):
        sub_scope = " AND c.sub_key=?" if params.get("collection_child") else ""
        where.append(f"""EXISTS (SELECT 1 FROM product_collection_paths c
                                 WHERE c.product_id=id AND c.main_key=?{sub_scope})""")
        values.append(params["collection_parent"])
        if sub_scope:
            values.append(params["collection_child"])
    raw_years = str(params.get("years") or params.get("year") or "")
    years = [value.strip() for value in raw_years.split(",")
             if len(value.strip()) == 4 and value.strip().isdigit()]
    if years:
        where.append("(substr(listing_time(created_at), 1, 4) IN (" + ",".join("?" for _ in years) +
                     ") OR listing_time(created_at) IS NULL)")
        values.extend(years)
    months = sorted({month for month in str(params.get("months") or "").split(",")
                     if re.fullmatch(r"[0-9]{4}-(?:0[1-9]|1[0-2])", month)})
    if months:
        where.append("substr(listing_time(created_at), 1, 7) IN (" + ",".join("?" for _ in months) + ")")
        values.extend(months)
    periods = set(str(params.get("listing_periods") or "").split(","))
    period_filters = []
    for size, pattern in [(4, r"[0-9]{4}"), (7, r"[0-9]{4}-(?:0[1-9]|1[0-2])")]:
        matching = sorted(period for period in periods if re.fullmatch(pattern, period))
        if matching:
            placeholders = ",".join("?" for _ in matching)
            period_filters.append(f"substr(listing_time(created_at), 1, {size}) IN ({placeholders})")
            values.extend(matching)
    if "unknown" in periods:
        period_filters.append("listing_time(created_at) IS NULL")
    if period_filters:
        where.append("(" + " OR ".join(period_filters) + ")")
    if params.get("min_price") not in (None, ""):
        where.append("price >= ?")
        values.append(float(params["min_price"]))
    if params.get("max_price") not in (None, ""):
        where.append("price <= ?")
        values.append(float(params["max_price"]))
    sales_metric = str(params.get("sales_metric") or "monthly")
    sales_column = "historical_sold" if sales_metric == "historical" else "monthly_sold"
    if params.get("min_sales") not in (None, ""):
        where.append(f"{sales_column} >= ?")
        values.append(int(params["min_sales"]))
    if params.get("max_sales") not in (None, ""):
        where.append(f"{sales_column} <= ?")
        values.append(int(params["max_sales"]))
    if params.get("min_rating") not in (None, ""):
        where.append("rating >= ?")
        values.append(float(params["min_rating"]))
    if params.get("min_reviews") not in (None, ""):
        where.append("review_count >= ?")
        values.append(int(params["min_reviews"]))
    if params.get("min_growth") not in (None, ""):
        growth_column = "historical_sold_delta" if sales_metric == "historical" else "monthly_sold_delta"
        where.append(f"{growth_column} >= ?")
        values.append(int(params["min_growth"]))
    quality = str(params.get("sales_quality") or "")
    quality_column = "historical_sold_estimated" if sales_metric == "historical" else "monthly_sold_estimated"
    if quality == "exact":
        where.append(f"{quality_column} = 0 AND {sales_column} > 0")
    elif quality == "estimated":
        where.append(f"{quality_column} = 1")
    if str(params.get("favorite") or "") == "1":
        where.append("is_favorite = 1")
    image_state = str(params.get("image_state") or "")
    if image_state == "with":
        where.append("image_url IS NOT NULL AND image_url <> ''")
    elif image_state == "missing":
        where.append("(image_url IS NULL OR image_url = '')")
    if params.get("location"):
        where.append("shop_location LIKE ?")
        values.append("%" + str(params["location"]) + "%")
    if params.get("q"):
        q = str(params["q"]).strip()
        # Full Shopee URLs identify the seller as well. Ignore tracking parameters.
        link = re.fullmatch(r"https://(?:www\.)?shopee\.com\.br/(?:product/(\d+)/(\d+)|[^/?#]+-i\.(\d+)\.(\d+))/?(?:[?#].*)?", q, re.I)
        if link:
            where.append("platform='shopee' AND shop_id=? AND item_id=?")
            values.extend([link[1] or link[3], link[2] or link[4]])
        elif re.fullmatch(r"\d{8,20}", q):
            where.append("item_id=?")
            values.append(q)
        else:
            where.append("(title LIKE ? OR shop_name LIKE ? OR item_id = ?)")
            values.extend(["%" + q + "%", "%" + q + "%", q.upper()])
    if params.get("discovered_since"):
        where.append("first_seen_at >= ?")
        values.append(params["discovered_since"])
    if params.get("discovery") == "price":
        where.append("price_changed_at IS NOT NULL")
    return " AND ".join(where), values


def category_counts(
    db: sqlite3.Connection, where: str, values: list[Any], catalog: str = "products",
) -> dict[str, int]:
    rows = db.execute(f"SELECT category, COUNT(*) FROM {catalog} WHERE {where} GROUP BY category", values)
    return {category: count for category, count in rows if category in CATEGORIES}


def product_age_days(created_at: Any) -> int | None:
    if not created_at:
        return None
    try:
        created = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        return max(0, (datetime.now(timezone.utc) - created.astimezone(timezone.utc)).days)
    except (TypeError, ValueError):
        return None


def product_score(monthly: int, historical: int, rating: float, created_at: Any, price: float) -> float:
    monthly = max(0, int(monthly or 0))
    historical = max(0, int(historical or 0))
    rating = max(0.0, float(rating or 0))
    age_days = product_age_days(created_at)
    demand = min(35.0, math.log10(monthly + 1) * 11.66)
    proof = min(15.0, math.log10(historical + 1) * 3.0)
    rating_score = min(20.0, max(0.0, (rating - 3.0) * 10.0))
    if age_days is None:
        recency = 0.0
    elif age_days <= 365:
        recency = 20.0
    elif age_days <= 730:
        recency = 12.0
    else:
        recency = 6.0
    price = float(price or 0)
    price_fit = 10.0 if 32 <= price <= 300 else 5.0 if price > 0 else 0.0
    return round(min(100.0, demand + proof + rating_score + recency + price_fit), 1)


def enrich_product(item: dict[str, Any]) -> dict[str, Any]:
    monthly = max(0, int(item.get("monthly_sold") or 0))
    historical = max(0, int(item.get("historical_sold") or 0))
    age_days = product_age_days(item.get("created_at"))
    item["listed_at_brazil"] = listing_time(item.get("created_at"))
    item["opportunity_score"] = product_score(monthly, historical, item.get("rating"), item.get("created_at"), item.get("price"))
    item["age_days"] = age_days
    if monthly >= 1000 and age_days is not None and age_days <= 730:
        item["lifecycle"] = "新品热卖"
    elif monthly >= 1000:
        item["lifecycle"] = "稳定热卖"
    elif historical >= 1000 and monthly < 100:
        item["lifecycle"] = "热度回落"
    else:
        item["lifecycle"] = "继续观察"
    item["historical_sold_quality"] = "估算" if item.get("historical_sold_estimated") else ("精确" if historical or item.get("historical_sold_text") == "0" else "未知")
    item["monthly_sold_quality"] = "估算" if item.get("monthly_sold_estimated") else ("精确" if monthly or item.get("monthly_sold_text") == "0" else "未知")
    return item


PRODUCT_SUMMARY_COLUMNS = """
    id, platform, item_id, title, category, category_origin, price, price_delta, rating,
    historical_sold, historical_sold_text, historical_sold_estimated, historical_sold_delta,
    monthly_sold, monthly_sold_text, monthly_sold_estimated, monthly_sold_delta, review_count,
    created_at, shop_name, shop_location, product_url, image_url, capture_count, is_favorite, note,
    collection_status, first_seen_at, listing_source
"""


@app.get("/api/products")
def products(
    platform: str = "",
    category: str = "",
    year: str = "",
    years: str = "",
    months: str = "",
    listing_periods: str = "",
    min_price: str = "",
    max_price: str = "",
    sales_metric: str = "monthly",
    min_sales: str = "",
    max_sales: str = "",
    min_growth: str = "",
    min_rating: str = "",
    min_reviews: str = "",
    sales_quality: str = "",
    favorite: str = "",
    image_state: str = "",
    collection_status: str = "",
    collection_parent: str = "",
    collection_child: str = "",
    location: str = "",
    q: str = "",
    discovery: str = "",
    sort_by: str = "",
    sort_dir: str = "desc",
    page: int = 1,
    page_size: int = 50,
    compact: bool = False,
    previews: bool = False,
    include_facets: bool = True,
    include_collection_paths: bool = True,
    facets_only: bool = False,
    include_listing_months: bool = True,
):
    page = max(page, 1)
    page_size = min(max(page_size, 1), 200)
    sort_by = sort_by or {"growth": "discovery_growth", "recent": "first_seen", "price": "price_changed"}.get(discovery, "monthly_sold")
    cutoff = window_start()
    params = {**locals(), "discovered_since": cutoff if discovery == "recent" else ""}
    where, values = product_query(params)
    facet_where, facet_values = product_query({**params, "category": ""})
    listing_where, listing_values = product_query({**params, "months": "", "listing_periods": ""})
    collection_where, collection_values = product_query({**params, "collection_parent": "", "collection_child": ""})
    catalog = "products"
    columns = PRODUCT_SUMMARY_COLUMNS if compact else "*"
    if discovery == "growth":
        catalog = f"({GROWTH_CATALOG})"
        if compact:
            columns += ", growth_delta, growth_estimated, growth_from_sold, growth_to_sold, growth_started_at, growth_observed_at"
        bounds = [cutoff[:10], cutoff] * 2
        values = bounds + values
        facet_values = bounds + facet_values
        listing_values = bounds + listing_values
        collection_values = bounds + collection_values
    sort_columns = {
        "historical_sold": "historical_sold",
        "monthly_sold": "monthly_sold",
        "growth": "monthly_sold_delta" if sales_metric != "historical" else "historical_sold_delta",
        "price": "price",
        "rating": "rating",
        "reviews": "review_count",
        "newest": "listing_time(created_at)",
        "updated": "imported_at",
        "first_seen": "first_seen_at",
        "price_changed": "price_changed_at",
    }
    direction = "ASC" if sort_dir.lower() == "asc" else "DESC"
    # Pin a covering index only when all predicates fit. Advanced filters
    # retain their own plans (notably the partial index on favorites).
    simple_search = "(title LIKE ?" in where and discovery in ("", "all") and not any((
        years, year, months, listing_periods, min_growth, min_rating, min_reviews,
        sales_quality, favorite, image_state, collection_status, collection_parent, location,
        sales_metric == "historical",
    ))
    scan = "products INDEXED BY idx_products_search" if simple_search else catalog
    facets = {}
    paths = None
    with connect() as db:
        db.execute("BEGIN")
        if include_facets or facets_only:
            if include_collection_paths:
                paths = collection_facets(db, catalog, collection_where, collection_values)
            facets = {
                "category_groups": CATEGORY_GROUPS, "category_counts": category_counts(db, facet_where, facet_values, scan),
            }
            if include_listing_months:
                listings = db.execute(
                    f"""SELECT substr(listing_time(created_at), 1, 7) AS month, COUNT(*) AS count
                        FROM {catalog} WHERE {listing_where} GROUP BY month ORDER BY month DESC""",
                    listing_values,
                )
                facets["listing_months"] = [dict(row) for row in listings]
            if include_collection_paths:
                facets["collection_paths"] = paths
            if facets_only:
                return facets
        total = db.execute(f"SELECT COUNT(*) FROM {scan} WHERE {where}", values).fetchone()[0]
        page = min(page, max(1, (total + page_size - 1) // page_size))
        if sort_by == "opportunity":
            db.create_function("product_score", 5, product_score)
            order = f"product_score(monthly_sold,historical_sold,rating,created_at,price) {direction}, monthly_sold {direction}, id {direction}"
        else:
            if sort_by == "discovery_growth" and discovery == "growth":
                order = f"growth_estimated ASC, growth_delta {direction}, growth_observed_at DESC"
            else:
                order_column = sort_columns.get(sort_by, "monthly_sold")
                order = f"{order_column} {direction}"
            order += ", id DESC"
        page_args = values + [page_size, (page - 1) * page_size]
        if simple_search and sort_by in ("monthly_sold", "price"):
            # Only fetch the selected page from the wide table. IN does not
            # preserve the inner order, so repeat the deterministic sort.
            sql = f"""SELECT {columns} FROM products WHERE id IN (
                      SELECT id FROM {scan} WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?
                      ) ORDER BY {order}"""
        else:
            sql = f"SELECT {columns} FROM {catalog} WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?"
        rows = db.execute(sql, page_args).fetchall() if total else []
        items = [enrich_product(dict(row)) for row in rows]
        image_cache.remember_images(items)
        if include_collection_paths:
            attach_collection_paths(db, items, collection_parent, collection_child, paths)
        if not compact:
            attach_product_trends(db, items)
    if previews and compact:
        image_cache.attach_previews(items)
    return {"total": total, "page": page, "page_size": page_size, "items": items, **facets}


@app.get("/api/products/{product_id}/trend")
def product_trend(product_id: int):
    item: dict[str, Any] = {"id": product_id}
    with connect() as db:
        if db.execute("SELECT 1 FROM products WHERE id=? AND platform='shopee'", (product_id,)).fetchone() is None:
            raise HTTPException(404, "商品不存在")
        attach_product_trends(db, [item])
    return {"trend": item.get("trend")}


@app.get("/api/product-options")
def product_options(platform: str = "", locations_only: bool = False):
    where, values = product_query({"platform": platform})
    with connect() as db:
        locations = [row[0] for row in db.execute(
            f"""SELECT DISTINCT shop_location FROM products
                WHERE {where} AND shop_location IS NOT NULL AND shop_location<>''
                ORDER BY shop_location LIMIT 100""", values,
        )]
        if locations_only:
            return {"locations": locations}
        counts = category_counts(db, where, values)
        platforms = ["shopee"]
    return {
        "categories": [category for category in CATEGORIES if category in counts],
        "category_groups": CATEGORY_GROUPS, "category_counts": counts,
        "locations": locations, "platforms": platforms,
    }


@app.get("/api/products/{product_id}")
def product_detail(product_id: int):
    with connect() as db:
        row = db.execute(
            """SELECT id, platform, item_id, shop_id, title, category, shop_name, image_url, product_url
               FROM products WHERE id=? AND platform='shopee'""",
            (product_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(404, "商品不存在")
    return dict(row)


@app.get("/api/products/{product_id}/image")
def product_thumbnail(product_id: int, request: Request, size: int = 480):
    if size not in (160, 224, 320, 480):
        raise HTTPException(422, "Unsupported thumbnail size")
    url = image_cache.listed_url(product_id, request.query_params.get("v"))
    if not url:
        with connect() as db:
            row = db.execute("SELECT image_url FROM products WHERE id=? AND platform='shopee'", (product_id,)).fetchone()
        if row is None or not row[0]:
            raise HTTPException(404, "商品图片不存在")
        url = row[0]
    if not image_cache.supported_url(url):
        if urlparse(url).scheme not in ("https", "http"):
            raise HTTPException(404, "商品图片不可用")
        return RedirectResponse(url, headers={"Cache-Control": "no-store"})
    etag = '"' + image_cache.cache_key(url, size) + '"'
    headers = {"Cache-Control": "private, max-age=31536000, immutable", "ETag": etag}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    try:
        content = image_cache.thumbnail(url, size)
    except (OSError, ValueError):
        return RedirectResponse(url, headers={"Cache-Control": "no-store"})
    return Response(content, media_type="image/webp", headers=headers)


@app.get("/api/products/{product_id}/sales-history")
def sales_history(product_id: int):
    with connect() as db:
        db.execute("BEGIN")
        product = db.execute(
            """SELECT id,shop_id,item_id,historical_sold,monthly_sold,imported_at,first_seen_at,raw_json
               FROM products WHERE id=? AND platform='shopee'""", (product_id,),
        ).fetchone()
        if not product:
            raise HTTPException(404, "找不到 Shopee 商品")
        return sales.read_history(db, product)


@app.get("/api/products/{product_id}/price-history")
def price_history(product_id: int, limit: int = 60):
    with connect() as db:
        db.execute("BEGIN")
        product = db.execute(
            "SELECT platform, price, price_delta, price_checked_at, price_changed_at FROM products WHERE id=? AND platform='shopee'", (product_id,),
        ).fetchone()
        if product is None:
            raise HTTPException(404, "商品不存在")
        rows = db.execute(
            """SELECT price, previous_price, observed_at, source FROM product_price_history
                WHERE product_id=? ORDER BY observed_at DESC, id DESC LIMIT ?""",
            (product_id, min(max(limit, 1), 200)),
        ).fetchall()
        months = monthly_price_history(db, product_id, product)
    return {**dict(product), "history": [dict(row) for row in rows], "months": months}


@app.patch("/api/products/{product_id}")
async def update_product(product_id: int, request: Request):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "商品更新必须是 JSON 对象")
    updates: list[str] = []
    values: list[Any] = []
    if "is_favorite" in body:
        updates.append("is_favorite=?")
        values.append(1 if body["is_favorite"] else 0)
    if "note" in body:
        updates.append("note=?")
        values.append(str(body["note"])[:2000])
    if not updates and "category" not in body:
        raise HTTPException(400, "没有可更新的内容")
    with connect() as db:
        if "category" in body:
            chosen_category = body["category"]
            if chosen_category is None:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute(
                    "SELECT platform, title, raw_json FROM products WHERE id=? AND platform='shopee'", (product_id,),
                ).fetchone()
                if row is None:
                    raise HTTPException(404, "商品不存在")
                chosen_category, origin = classify_stored_product(row)
            elif isinstance(chosen_category, str) and chosen_category in CATEGORIES:
                origin = "manual"
            else:
                raise HTTPException(400, "请选择品类列表中的选项")
            updates.extend(("category=?", "category_origin=?"))
            values.extend((chosen_category, origin))
        values.append(product_id)
        cur = db.execute("UPDATE products SET " + ",".join(updates) + " WHERE id=? AND platform='shopee'", values)
        if cur.rowcount == 0:
            raise HTTPException(404, "商品不存在")
    return {"ok": True}


REVIEW_TOPICS = {
    "物流时效": ("entrega", "chegou", "prazo", "demor", "rápido", "rapido"),
    "质量做工": ("qualidade", "material", "resistente", "durável", "duravel", "quebrou", "defeito"),
    "包装破损": ("embalagem", "amassado", "quebrado", "danificado", "avariado"),
    "尺寸规格": ("tamanho", "pequeno", "grande", "medida", "serviu", "apertado"),
    "性价比": ("preço", "preco", "custo", "vale a pena", "barato", "caro"),
    "商品一致": ("igual", "foto", "descrição", "descricao", "diferente", "anúncio", "anuncio"),
}


def review_sentiment(rating: int) -> str:
    if not 1 <= rating <= 5:
        return "未评分"
    if rating >= 4:
        return "正向"
    if rating == 3:
        return "中性"
    return "负向"


def review_topics(comment: Any) -> list[str]:
    lowered = str(comment or "").casefold()
    return [name for name, words in REVIEW_TOPICS.items() if any(word in lowered for word in words)]


def enrich_review(item: dict[str, Any]) -> dict[str, Any]:
    item["sentiment"] = review_sentiment(int(item.get("rating") or 0))
    item["topics"] = review_topics(item.get("comment"))
    return item


def review_query(
    platform: str = "",
    year_from: int = 2025,
    year_to: int = 2026,
    min_rating: int = 0,
    max_rating: int = 5,
    q: str = "",
    item_id: str = "",
    has_media: str = "",
    sentiment: str = "",
    topic: str = "",
    product_id: int | None = None,
    all_years: bool = False,
    keyword: str = "",
) -> tuple[str, list[Any]]:
    where = ["r.platform='shopee'", "r.rating BETWEEN ? AND ?"]
    values: list[Any] = [min_rating, max_rating]
    if not all_years:
        where.append("CAST(substr(r.review_time,1,4) AS INTEGER) BETWEEN ? AND ?")
        values.extend((year_from, year_to))
    if product_id is not None:
        where.append(
            """(r.platform, r.shop_id, r.item_id) =
               (SELECT platform, shop_id, item_id FROM products WHERE id=? AND is_favorite=1 AND platform='shopee')"""
        )
        values.append(product_id)
    else:
        where.append("""EXISTS (SELECT 1 FROM products p WHERE p.platform='shopee' AND p.is_favorite=1
                        AND p.shop_id=r.shop_id AND p.item_id=r.item_id)""")
    if q:
        where.append("r.comment LIKE ?")
        values.append("%" + q + "%")
    if keyword:
        where.append("review_has_keyword(r.comment, ?)")
        values.append(keyword)
    if item_id:
        where.append("r.item_id = ?")
        values.append(item_id)
    if has_media == "1":
        where.append("r.media_count > 0")
    elif has_media == "0":
        where.append("r.media_count = 0")
    if sentiment == "positive":
        where.append("r.rating >= 4")
    elif sentiment == "neutral":
        where.append("r.rating = 3")
    elif sentiment == "negative":
        where.append("r.rating BETWEEN 1 AND 2")
    if topic in REVIEW_TOPICS:
        topic_parts = []
        for word in REVIEW_TOPICS[topic]:
            topic_parts.append("LOWER(r.comment) LIKE ?")
            values.append("%" + word + "%")
        where.append("(" + " OR ".join(topic_parts) + ")")
    return " AND ".join(where), values


@app.get("/api/review-products")
def review_products(page: int = 1, q: str = ""):
    page_size = 30
    query = q.strip()
    where = " WHERE p.platform='shopee' AND p.is_favorite=1"
    if query:
        where += " AND (p.title LIKE ? OR p.shop_name LIKE ?)"
    values = [f"%{query}%"] * 2 if query else []
    with connect() as db:
        db.execute("BEGIN")
        total = db.execute(
            "SELECT COUNT(*) FROM products p INDEXED BY idx_products_favorites" + where, values,
        ).fetchone()[0]
        pages = max(1, (total + page_size - 1) // page_size)
        page = max(1, min(page, pages))
        offset = (page - 1) * page_size
        items = db.execute(
            f"""SELECT p.id, p.title, p.platform, p.image_url, p.shop_name, p.price,
                       p.monthly_sold, p.monthly_sold_text, p.monthly_sold_estimated,
                       CASE WHEN p.monthly_sold_estimated THEN '估算'
                            WHEN p.monthly_sold>0 OR p.monthly_sold_text='0' THEN '精确'
                            ELSE '未知' END AS monthly_sold_quality,
                       (SELECT COUNT(*) FROM reviews r WHERE r.platform='shopee'
                        AND r.shop_id=p.shop_id AND r.item_id=p.item_id) AS local_review_count
                FROM products p INDEXED BY idx_products_favorites {where}
                ORDER BY local_review_count DESC, p.id DESC LIMIT ? OFFSET ?""",
            values + [page_size, offset],
        ).fetchall()
    return {"items": [dict(item) for item in items], "page": page, "pages": pages, "total": total}


@app.get("/api/reviews")
def reviews(
    filters: Annotated[tuple[str, list[Any]], Depends(review_query)],
    page: int = 1,
    page_size: int = 50,
):
    clause, values = filters
    page_size = min(max(page_size, 1), 200)
    page = max(page, 1)
    with connect() as db:
        db.execute("BEGIN")
        total = db.execute("SELECT COUNT(*) FROM reviews r WHERE " + clause, values).fetchone()[0]
        page = min(page, max(1, (total + page_size - 1) // page_size))
        rows = db.execute(
            """SELECT r.*, p.id AS product_id, p.title, t.translated_text AS translation FROM reviews r
               LEFT JOIN products p ON p.platform=r.platform AND p.item_id=r.item_id AND p.shop_id=r.shop_id
               LEFT JOIN review_translations t ON t.review_id=r.id AND t.source_text=r.comment
               WHERE """ + clause + " ORDER BY r.review_time DESC, r.id DESC LIMIT ? OFFSET ?",
            values + [page_size, (page - 1) * page_size],
        ).fetchall()
    return {"total": total, "page": page, "page_size": page_size, "items": [enrich_review(dict(row)) for row in rows]}


@app.get("/api/review-insights")
def review_insights(filters: Annotated[tuple[str, list[Any]], Depends(review_query)]):
    where, values = filters
    with connect() as db:
        rows = db.execute(
            """SELECT r.rating, r.comment, r.media_count FROM reviews r
               WHERE """ + where,
            values,
        ).fetchall()
    sentiments = {"正向": 0, "中性": 0, "负向": 0}
    stars = {str(i): 0 for i in range(1, 6)}
    topics = {name: 0 for name in REVIEW_TOPICS}
    with_text = media = 0
    for row in rows:
        rating = int(row["rating"] or 0)
        if 1 <= rating <= 5:
            sentiments[review_sentiment(rating)] += 1
            stars[str(rating)] += 1
        comment = row["comment"] or ""
        if comment.strip():
            with_text += 1
        if int(row["media_count"] or 0) > 0:
            media += 1
        for topic_name in review_topics(comment):
            topics[topic_name] += 1
    return {
        "total": len(rows),
        "with_text": with_text,
        "with_media": media,
        "sentiments": sentiments,
        "stars": stars,
        "topics": topics,
        "note": "情绪按星级计算；主题按葡萄牙语关键词归类。",
    }


@app.get("/api/review-keywords")
def all_review_keywords():
    return {"keywords": review_translation.keywords()}


@app.get("/api/products/{product_id}/review-keywords")
def product_review_keywords(product_id: int):
    product_detail(product_id)
    return {"keywords": review_translation.keywords(product_id)}


@app.get("/api/products/{product_id}/review-translation")
def review_translation_status(product_id: int):
    product_detail(product_id)
    return review_translation.status(product_id)


@app.post("/api/products/{product_id}/review-translation")
def translate_product_reviews(product_id: int, request: Request):
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise HTTPException(415, "翻译请求须使用 JSON")
    product_detail(product_id)
    review_translation.enqueue(product_id)
    return review_translation.status(product_id)


def import_payload(
    payload: dict[str, Any], source: str = "数据导入", source_url: str = "", *,
    page_url: str = "", rechecking: bool = False, skip_existing: bool = False, browser_time: object = None, category_context: object = None,
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise HTTPException(400, "JSON 顶层必须是对象")
    host = (urlparse(source_url).hostname or "").lower() if source_url else ""
    if source_url and not (host == "shopee.com.br" or host.endswith(".shopee.com.br")):
        raise HTTPException(400, "只支持 Shopee 巴西站数据")
    metadata = payload.get("latam_collector")
    declared_platform = str(metadata.get("platform") or "").lower() if isinstance(metadata, dict) else ""
    if declared_platform and declared_platform != "shopee":
        raise HTTPException(400, "只支持 Shopee 巴西站数据")
    platform = "shopee"
    if rechecking:
        products_found = parse_shopee_products(payload, metrics_only=True)
        reviews_found = []
    else:
        products_found = parse_products(payload, platform)
        reviews_found = parse_reviews(payload, platform)
    listing_source = shopee_listing_source(page_url)
    source_path = urlparse(source_url).path
    card_observation = source_path in {SHOPEE_CARD_SOURCE, PAGE_PRODUCT_SOURCE}
    if source_path == PAGE_PRODUCT_SOURCE and not listing_source:
        listing_source = "browse"
    lowered_source_path = source_path.lower()
    is_review_source = "get_ratings" in lowered_source_path
    is_detail_source = any(marker in lowered_source_path for marker in (
        "item/get", "pdp/get_pc",
    ))
    price_source = "import"
    if source_url:
        price_source = "card" if card_observation else "detail" if is_detail_source else "list"
    new_products = updated_products = skipped_products = 0
    new_reviews = updated_reviews = 0
    price_changes = 0
    checked = 0
    sales_counts = {"historical": 0, "monthly": 0}
    saved_review_ids: set[str] = set()
    batch = None
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        remember_category_context(db, platform, page_url, category_context)
        received = datetime.now(timezone.utc)
        captured_at = received.isoformat(timespec="microseconds")
        price_stamp = observed_at(browser_time, received)
        existing_columns = "id, dom_only, price, price_checked_at" if skip_existing else "*"
        if skip_existing:
            existing_columns += ", shop_id, item_id, historical_sold, monthly_sold, imported_at, first_seen_at, raw_json"
        for p in products_found:
            path = None if rechecking else collection_path(platform, p["title"], p["raw_json"], page_url, category_context)
            counters = []
            comparable = p.pop("_historical_observation", False)
            if not is_review_source:
                for metric, available in (("historical", comparable), ("monthly", p.get("_monthly_available"))):
                    if available:
                        counters.append((metric, p[metric+"_sold"], p[metric+"_sold_estimated"]))
                        sales_counts[metric] += 1
            price = None if is_review_source else usable_price(p["price"])
            existing = db.execute(
                f"SELECT {existing_columns} FROM products WHERE platform='shopee' AND shop_id=? AND item_id=?",
                (p["shop_id"], p["item_id"]),
            ).fetchone()
            if rechecking and not existing:
                continue
            if existing and (counters or not skip_existing):
                sales.preserve_saved(db, existing)
            if existing and skip_existing:
                if rechecking or card_observation or not existing["dom_only"]:
                    if not rechecking:
                        save_collection_path(db, existing["id"], path)
                    price_changes += record_price(db, existing["id"], existing, price, price_stamp, price_source)
                    checked += int(rechecking and bool(counters))
                    sales.record_samples(db, existing["id"], price_stamp, counters, price_source)
                    skipped_products += 1
                    continue
                existing = db.execute("SELECT * FROM products WHERE id=?", (existing["id"],)).fetchone()
            historical_available = p.pop("_historical_available", False)
            monthly_available = p.pop("_monthly_available", False)
            p.update(first_seen_at=captured_at, listing_source=listing_source, dom_only=int(card_observation), price=price or 0)
            if existing:
                existing = dict(existing)
                p["shop_id"] = existing["shop_id"]
                if CATEGORY_ORIGIN_RANK.get(existing["category_origin"], 0) > CATEGORY_ORIGIN_RANK[p["category_origin"]]:
                    p["category"] = existing["category"]
                    p["category_origin"] = existing["category_origin"]
                if not historical_available or not comparable:
                    p["historical_sold"] = existing["historical_sold"]
                    p["historical_sold_text"] = existing["historical_sold_text"]
                    p["historical_sold_estimated"] = existing["historical_sold_estimated"]
                if not monthly_available:
                    p["monthly_sold"] = existing["monthly_sold"]
                    p["monthly_sold_text"] = existing["monthly_sold_text"]
                    p["monthly_sold_estimated"] = existing["monthly_sold_estimated"]
                if not p["created_at"]:
                    p["created_at"] = existing["created_at"]
                if p["title"] == "未命名商品":
                    p["title"] = existing["title"]
                for nullable in ("shop_name", "shop_location", "product_url", "image_url"):
                    if not p.get(nullable):
                        p[nullable] = existing[nullable]
                if card_observation:
                    p["rating"] = existing["rating"] or p["rating"]
                    p["review_count"] = existing["review_count"] or p["review_count"]
                    p["dom_only"] = existing["dom_only"]
                    p["raw_json"] = existing["raw_json"] or p["raw_json"]
                elif existing["dom_only"]:
                    p["rating"] = p["rating"] or existing["rating"]
                    p["review_count"] = p["review_count"] or existing["review_count"]
                p["historical_sold_delta"] = int(p["historical_sold"] or 0) - int(existing["historical_sold"] or 0)
                p["monthly_sold_delta"] = int(p["monthly_sold"] or 0) - int(existing["monthly_sold"] or 0)
                p["capture_count"] = int(existing["capture_count"] or 0) + 1
                changed = any((p["historical_sold_delta"], p["monthly_sold_delta"]))
                p["last_changed_at"] = captured_at if changed else existing["last_changed_at"]
                # Only comparable sales samples may change these values.
                p["last_changed_at"] = existing["last_changed_at"]
                for metric in sales.METRICS:
                    for suffix in ("", "_estimated", "_text", "_delta"):
                        key = metric + "_sold" + suffix
                        p[key] = existing[key]
                updated_products += 1
            else:
                p.update({
                    "historical_sold_delta": 0,
                    "monthly_sold_delta": 0,
                    "capture_count": 1,
                    "last_changed_at": None,
                })
                new_products += 1
            saved = db.execute(
                """INSERT INTO products(
                    platform,item_id,shop_id,title,category,category_origin,price,historical_sold,monthly_sold,
                    historical_sold_text,monthly_sold_text,historical_sold_estimated,monthly_sold_estimated,
                    historical_sold_delta,monthly_sold_delta,rating,review_count,created_at,
                    shop_name,shop_location,product_url,image_url,raw_json,capture_count,last_changed_at,
                    first_seen_at,listing_source,collection_status,dom_only
                ) VALUES (
                    :platform,:item_id,:shop_id,:title,:category,:category_origin,:price,:historical_sold,:monthly_sold,
                    :historical_sold_text,:monthly_sold_text,:historical_sold_estimated,:monthly_sold_estimated,
                    :historical_sold_delta,:monthly_sold_delta,:rating,:review_count,:created_at,
                    :shop_name,:shop_location,:product_url,:image_url,:raw_json,:capture_count,:last_changed_at,
                    :first_seen_at,:listing_source,'new',:dom_only
                ) ON CONFLICT(platform,shop_id,item_id) DO UPDATE SET
                    title=excluded.title, category=excluded.category,
                    category_origin=excluded.category_origin,
                    historical_sold=excluded.historical_sold, monthly_sold=excluded.monthly_sold,
                    historical_sold_text=excluded.historical_sold_text,
                    monthly_sold_text=excluded.monthly_sold_text,
                    historical_sold_estimated=excluded.historical_sold_estimated,
                    monthly_sold_estimated=excluded.monthly_sold_estimated,
                    historical_sold_delta=excluded.historical_sold_delta,
                    monthly_sold_delta=excluded.monthly_sold_delta,
                    capture_count=excluded.capture_count, last_changed_at=excluded.last_changed_at,
                    rating=excluded.rating,
                    review_count=excluded.review_count, created_at=excluded.created_at,
                    listing_source=CASE WHEN products.listing_source='' THEN excluded.listing_source ELSE products.listing_source END,
                    shop_name=excluded.shop_name, shop_location=excluded.shop_location,
                    product_url=excluded.product_url, image_url=excluded.image_url,
                    raw_json=excluded.raw_json, dom_only=excluded.dom_only, imported_at=CURRENT_TIMESTAMP
                    RETURNING id""",
                p,
            ).fetchone()
            price_changes += record_price(db, saved["id"], existing, price, price_stamp, price_source)
            save_collection_path(db, saved["id"], path)
            sales.record_samples(db, saved["id"], price_stamp, counters, price_source)
        target = review_target(db, source_url, page_url, payload) if reviews_found and page_url else None
        for r in reviews_found:
            matches_target = target is not None and target.attach(r)
            previous = db.execute(
                "SELECT item_id, shop_id FROM reviews WHERE platform=? AND review_id=?",
                (r["platform"], r["review_id"]),
            ).fetchone()
            if not reconcile_review_identity(r, previous):
                continue
            if previous:
                updated_reviews += 1
            else:
                new_reviews += 1
            db.execute(
                """INSERT INTO reviews(platform,review_id,item_id,shop_id,rating,comment,variant,review_time,likes,media_count)
                   VALUES (:platform,:review_id,:item_id,:shop_id,:rating,:comment,:variant,:review_time,:likes,:media_count)
                   ON CONFLICT(platform,review_id) DO UPDATE SET
                   item_id=excluded.item_id,shop_id=excluded.shop_id,
                   rating=excluded.rating,comment=excluded.comment,variant=excluded.variant,
                   review_time=excluded.review_time,likes=excluded.likes,media_count=excluded.media_count""",
                r,
            )
            if matches_target and (r["shop_id"], r["item_id"]) == (target.shop_id, target.item_id):
                saved_review_ids.add(r["review_id"])
        if target and saved_review_ids:
            paging = payload.get("data")
            last_page = isinstance(paging, dict) and (
                paging.get("has_more") is False or paging.get("no_more") is True or paging.get("nomore") is True
            )
            batch = {"platform": target.platform, "shop_id": target.shop_id, "item_id": target.item_id,
                     "ids": sorted(saved_review_ids), "last_page": last_page}
        source_type = f"{platform.upper()} 评论" if is_review_source else (
            f"{platform.upper()} 商品详情" if is_detail_source else f"{platform.upper()} 商品列表"
        )
        db.execute(
            """INSERT INTO capture_events(
                   source_type,source_url,product_count,review_count,new_product_count,new_review_count
               ) VALUES(?,?,?,?,?,?)""",
            (source_type if source_url else source,
             recheck.event_source(source_url) if source_url and platform == "shopee" else source_url,
             len(products_found), new_reviews + updated_reviews, new_products, new_reviews),
        )
        message = (
            f"识别商品 {len(products_found)} 条（新增 {new_products}、更新 {updated_products}、已采集跳过 {skipped_products}），"
            f"价格变动 {price_changes} 条，评论 {new_reviews + updated_reviews} 条（新增 {new_reviews}、更新 {updated_reviews}）"
        )
        if platform == "shopee" and not is_review_source:
            message += f"，累计销量 {sales_counts['historical']} 件商品、近月销量 {sales_counts['monthly']} 件商品"
        db.execute("INSERT INTO logs(source,message) VALUES (?,?)",(source,message))
    return {
        "ok": True,
        "checked": checked,
        "message": message,
        "products": len(products_found),
        "reviews": new_reviews + updated_reviews,
        "new_products": new_products,
        "updated_products": updated_products,
        "skipped_products": skipped_products,
        "sales_counts": sales_counts if platform == "shopee" and not is_review_source else None,
        "price_changes": price_changes,
        "new_reviews": new_reviews,
        "updated_reviews": updated_reviews,
        "review_batch": batch,
    }


@app.post("/api/profit/preview")
async def preview_costs(request: Request):
    from starlette.concurrency import run_in_threadpool
    from .profit import read_costs
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 8_000_000:
            raise HTTPException(413, "请使用 8 MB 以内的核算表")
        data.extend(chunk)
    try:
        return await run_in_threadpool(read_costs, data)
    except Exception as exc:
        raise HTTPException(400, "请保留双平台核算表或旧保本模板的列顺序，在 Excel 中重算保存后导入") from exc


@app.post("/api/import/json")
async def import_json(request: Request):
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(400, "文件不是有效的 JSON") from exc
    return import_payload(payload)


CAPTURE_URL_MARKERS = ("search_items", "recommend_v2", "get_ratings", "item/get", "pdp/get_pc")


@app.post("/api/capture")
async def capture_from_chrome(request: Request):
    try:
        body = await request.json()
    except Exception as exc:
        raise HTTPException(400, "无效的采集数据") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "无效的采集数据")
    source_url = str(body.get("source_url") or "")
    payload = body.get("payload")
    try:
        parsed_url = urlparse(source_url)
    except ValueError as exc:
        raise HTTPException(400, "采集来源地址无效") from exc
    host = (parsed_url.hostname or "").lower()
    platform = "shopee"
    if parsed_url.scheme != "https" or not (host == "shopee.com.br" or host.endswith(".shopee.com.br")):
        raise HTTPException(403, "只接受 Shopee 巴西站公开商品数据")
    page_url = str(body.get("page_url") or "")
    if parsed_url.path == SHOPEE_CARD_SOURCE:
        if host not in {"shopee.com.br", "www.shopee.com.br"} or not shopee_listing_source(page_url):
            raise HTTPException(400, "Shopee 商品卡片必须来自公开的分类或搜索页")
    elif parsed_url.path == PAGE_PRODUCT_SOURCE:
        if parsed_url.netloc.lower() not in STOREFRONT_HOSTS[platform] or not public_storefront_page(page_url, platform):
            raise HTTPException(400, "自动商品识别必须来自同平台的公开页面")
    elif not any(marker in source_url.lower() for marker in CAPTURE_URL_MARKERS):
        raise HTTPException(400, "不是已支持的数据接口")
    if not isinstance(payload, dict):
        raise HTTPException(400, "响应内容不是 JSON 对象")
    refresh_products = body.get("refresh_products") is True and parsed_url.path != PAGE_PRODUCT_SOURCE
    rechecking = body.get("recheck") is True
    if rechecking:
        refresh_products = False
    result = import_payload(
        payload, f"Chrome采集助手/{platform}", source_url, page_url=page_url, rechecking=rechecking, skip_existing=not refresh_products,
        browser_time=body.get("captured_at"), category_context=body.get("category_context"),
    )
    if not rechecking:
        sales_probe.record(parsed_url.path, payload, result["sales_counts"], result["products"])
    result["refresh_products"] = refresh_products
    result["platform"] = platform
    result["source_url"] = source_url
    return result


app.get("/api/recheck/plan")(recheck.plan)
app.get("/api/recheck/remaining")(recheck.remaining)


@app.get("/api/extension-status")
def extension_status():
    with connect() as db:
        row = db.execute("""SELECT (SELECT COUNT(*) FROM products WHERE platform='shopee'),
                          (SELECT COUNT(*) FROM reviews WHERE platform='shopee')""").fetchone()
    return {"products":row[0], "review_total":row[1]}


@app.get("/api/shopee/sales-probe")
def sales_probe_status():
    return {"samples": list(sales_probe.recent.copy())}


@app.get("/api/analytics")
def analytics(compact: bool = False):
    with connect() as db:
        categories = [dict(row) for row in db.execute(
            """SELECT category, COUNT(*) product_count,
                      ROUND(AVG(price),2) avg_price,
                      SUM(monthly_sold) monthly_sales
               FROM products WHERE platform='shopee' GROUP BY category ORDER BY monthly_sales DESC"""
        ).fetchall()]
        quality = dict(db.execute(
            """SELECT
                 SUM(CASE WHEN monthly_sold_estimated=0 AND monthly_sold>0 THEN 1 ELSE 0 END) exact_count,
                 SUM(CASE WHEN monthly_sold_estimated=1 AND monthly_sold>0 THEN 1 ELSE 0 END) estimated_count,
                 SUM(CASE WHEN monthly_sold<=0 THEN 1 ELSE 0 END) missing_count
               FROM products WHERE platform='shopee'"""
        ).fetchone())
        fields = ("id, title, image_url, product_url, monthly_sold, monthly_sold_delta, "
                  "historical_sold_delta, price_delta, last_changed_at, imported_at") if compact else "*"
        movers = [dict(row) if compact else enrich_product(dict(row)) for row in db.execute(
            f"""SELECT {fields} FROM products INDEXED BY idx_products_movers
               WHERE platform='shopee' AND (monthly_sold_delta<>0 OR historical_sold_delta<>0 OR price_delta<>0)
               ORDER BY last_changed_at DESC, ABS(monthly_sold_delta) DESC, ABS(historical_sold_delta) DESC LIMIT 8"""
        ).fetchall()]
    return {"categories": categories, "sales_quality": quality, "movers": movers}


@app.get("/api/logs")
def logs(limit: int = 100):
    with connect() as db:
        rows = db.execute("SELECT * FROM logs ORDER BY id DESC LIMIT ?", (min(limit, 500),)).fetchall()
    return [dict(row) for row in rows]


def safe_cell(value: Any) -> Any:
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@"):
        return "'" + value
    return value


def export_rows(kind: str) -> tuple[list[str], list[dict[str, Any]]]:
    if kind == "reviews":
        columns = ["platform", "review_id", "item_id", "shop_id", "rating", "comment", "variant", "review_time", "likes", "media_count"]
        query = (
            "SELECT " + ",".join("r." + column for column in columns) +
            ",t.translated_text AS comment_zh FROM reviews r " + review_translation.TRANSLATION_JOIN +
            " WHERE r.platform='shopee' ORDER BY r.review_time DESC"
        )
        columns.append("comment_zh")
    else:
        columns = [
            "platform", "item_id", "shop_id", "title", "category", "price", "price_delta", "price_checked_at", "price_changed_at",
            "historical_sold", "historical_sold_text", "historical_sold_estimated", "historical_sold_delta",
            "monthly_sold", "monthly_sold_text", "monthly_sold_estimated", "monthly_sold_delta",
            "rating", "review_count", "created_at", "shop_name", "shop_location", "capture_count",
            "is_favorite", "note", "last_changed_at", "imported_at", "product_url", "image_url",
        ]
        query = "SELECT " + ",".join(columns) + " FROM products WHERE platform='shopee' ORDER BY historical_sold DESC"
    with connect() as db:
        rows = [dict(row) for row in db.execute(query).fetchall()]
    return columns, rows


@app.get("/api/export/{kind}.csv")
def export_csv(kind: str):
    if kind not in {"products", "reviews"}:
        raise HTTPException(404)
    columns, rows = export_rows(kind)
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=columns)
    writer.writeheader()
    for row in rows:
        writer.writerow({k: safe_cell(v) for k, v in row.items()})
    data = "\ufeff" + buffer.getvalue()
    headers = {"Content-Disposition": f'attachment; filename="{kind}.csv"'}
    return Response(data.encode("utf-8"), media_type="text/csv; charset=utf-8", headers=headers)


@app.get("/api/export/{kind}.xlsx")
def export_xlsx(kind: str):
    if kind not in {"products", "reviews"}:
        raise HTTPException(404)
    columns, rows = export_rows(kind)
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = "商品" if kind == "products" else "评论"
    ws.append(columns)
    for row in rows:
        ws.append([safe_cell(row.get(column)) for column in columns])
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    output = io.BytesIO()
    wb.save(output)
    headers = {"Content-Disposition": f'attachment; filename="{kind}.xlsx"'}
    return StreamingResponse(io.BytesIO(output.getvalue()), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", headers=headers)


@app.get("/api/system")
def system_info():
    return {
        "version": APP_VERSION,
        "build": "shopee-arrival",
        "database": str(DB_PATH),
        "extension_dir": str((Path(sys.executable).parent if getattr(sys, "frozen", False) else resource_path("")) / "chrome_extension"),
        "connectors": {"shopee": "Chrome 助手采集", "mercadolivre": "利润模板待补充"},
        "features": ["家用到货选品与全店压力测试", "单包保本与费用分摊", "Shopee 列表批量采集", "销量与价格历史", "收藏商品评论", "Shopee 与 TK 利润核算", "导入导出与日志"],
    }


def use_running_platform(open_browser: bool) -> None:
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        connection = HTTPConnection(PLATFORM_HOST, PLATFORM_PORT, timeout=0.5)
        try:
            connection.request("GET", "/api/system")
            response = connection.getresponse()
            if response.status != 200:
                break
            details = json.loads(response.read(65536))
        except (HTTPClientError, OSError, UnicodeError, ValueError):
            time.sleep(0.25)
            continue
        finally:
            connection.close()
        if not isinstance(details, dict) or not isinstance(details.get("database"), str) or not details.get("connectors"):
            break
        if Path(details["database"]).resolve() != DB_PATH.resolve():
            raise RuntimeError("另一套 Leida 正在运行。请关闭该服务，或使用它的安装目录。")
        if open_browser:
            webbrowser.open(PLATFORM_URL)
        return
    raise RuntimeError(f"本地端口 {PLATFORM_PORT} 已被占用，请关闭占用该端口的程序后重试。")


def run(open_browser: bool = True) -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if os.name != "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind((PLATFORM_HOST, PLATFORM_PORT))
        except OSError:
            use_running_platform(open_browser)
            return

        server = uvicorn.Server(uvicorn.Config(app, host=PLATFORM_HOST, port=PLATFORM_PORT, log_level="warning"))
        pid_file = DB_PATH.parent / "server.pid"
        pid = str(os.getpid())
        pid_file.write_text(pid, encoding="ascii")

        def open_when_ready() -> None:
            while not server.started and not server.should_exit:
                time.sleep(0.1)
            if server.started and not server.should_exit:
                webbrowser.open(PLATFORM_URL)

        if open_browser:
            threading.Thread(target=open_when_ready, daemon=True).start()
        try:
            server.run(sockets=[listener])
            if not server.started:
                raise RuntimeError("本地服务没有完成启动。")
        finally:
            try:
                if pid_file.read_text(encoding="ascii").strip() == pid:
                    pid_file.unlink()
            except OSError:
                pass

