from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse


SHOPEE_CARD_SOURCE = "/__latam_collector_dom__/listing"
DISCOVERY_DAYS = 7


def shopee_listing_source(page_url: str) -> str:
    page = urlparse(page_url)
    if page.scheme != "https" or page.netloc.lower() not in {"shopee.com.br", "www.shopee.com.br"}:
        return ""
    path = page.path.rstrip("/")
    params = parse_qs(page.query)
    if path == "/search" and params.get("keyword"):
        kind = "search"
    elif re.search(r"-cat\.\d+(?:\.\d+)*$", path, re.I) or re.fullmatch(r"/category/\d+(?:\.\d+)*", path):
        kind = "category"
    else:
        return ""
    return "newest" if params.get("sortBy") == ["ctime"] else kind


def window_start() -> str:
    return (datetime.now(timezone.utc) - timedelta(days=DISCOVERY_DAYS)).isoformat(timespec="microseconds")


def record_sale(
    db: sqlite3.Connection, product_id: int, stamp: str, sold: int, estimated: int,
) -> None:
    db.execute(
        """INSERT INTO product_sales_observations(
               product_id, observed_day, estimated, first_at, first_sold, last_at, last_sold
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(product_id, observed_day, estimated) DO UPDATE SET
               last_at=excluded.last_at, last_sold=excluded.last_sold""",
        (product_id, stamp[:10], estimated, stamp, sold, stamp, sold),
    )


# Compare compatible public counters. When both series have a pair, use the exact series.
GROWTH_CATALOG = """
WITH samples AS (
    SELECT product_id, estimated, first_at AS stamp, first_sold AS sold
      FROM product_sales_observations WHERE observed_day >= ? AND first_at >= ?
    UNION ALL
    SELECT product_id, estimated, last_at, last_sold
      FROM product_sales_observations WHERE observed_day >= ? AND last_at >= ? AND last_at > first_at
), series AS (
    SELECT product_id, estimated, stamp, sold,
           FIRST_VALUE(stamp) OVER earliest AS baseline_at,
           FIRST_VALUE(sold) OVER earliest AS baseline_sold,
           ROW_NUMBER() OVER (PARTITION BY product_id, estimated ORDER BY stamp DESC) AS latest
      FROM samples
      WINDOW earliest AS (PARTITION BY product_id, estimated ORDER BY stamp)
), comparisons AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY estimated) AS preference
      FROM series WHERE latest=1 AND baseline_at < stamp
)
SELECT p.*, g.sold - g.baseline_sold AS growth_delta, g.estimated AS growth_estimated,
       g.baseline_sold AS growth_from_sold, g.sold AS growth_to_sold,
       g.baseline_at AS growth_started_at, g.stamp AS growth_observed_at
  FROM products p JOIN comparisons g ON p.id=g.product_id
 WHERE g.preference=1 AND g.sold > g.baseline_sold
"""
