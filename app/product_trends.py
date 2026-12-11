from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from itertools import groupby


def attach_product_trends(db: sqlite3.Connection, items: list[dict]) -> None:
    if not items:
        return
    remaining = {item["id"]: item for item in items}
    placeholders = ",".join("?" for _ in remaining)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).date().isoformat()
    sales = db.execute(
        f"""WITH observations AS (
                SELECT product_id, estimated, first_sold AS value, first_at AS stamp
                    FROM product_sales_observations WHERE observed_day>=? AND product_id IN ({placeholders})
                UNION ALL
                SELECT product_id, estimated, last_sold, last_at FROM product_sales_observations
                    WHERE observed_day>=? AND product_id IN ({placeholders}) AND last_at>first_at
            ), recent AS (
                SELECT *, ROW_NUMBER() OVER(PARTITION BY product_id, estimated ORDER BY stamp DESC) AS recency
                    FROM observations
            )
            SELECT * FROM recent WHERE recency<=14 ORDER BY product_id, estimated, stamp""",
        [cutoff, *remaining, cutoff, *remaining],
    )
    for (product_id, estimated), series in groupby(sales, key=lambda row: (row["product_id"], row["estimated"])):
        points = [[row["stamp"], row["value"]] for row in series]
        if len(points) >= 2 and product_id in remaining:
            remaining.pop(product_id)["trend"] = {"kind": "sold_estimated" if estimated else "sold", "points": points}
    if not remaining:
        return
    placeholders = ",".join("?" for _ in remaining)
    prices = db.execute(
        f"""WITH observations AS (
                SELECT product_id, price, observed_at AS stamp FROM product_price_history
                    WHERE product_id IN ({placeholders})
                UNION SELECT product_id, latest_price, latest_at FROM product_monthly_prices
                    WHERE product_id IN ({placeholders})
                UNION SELECT id, price, price_checked_at FROM products
                    WHERE id IN ({placeholders}) AND price>0 AND price_checked_at IS NOT NULL
            ), recent AS (
                SELECT *, ROW_NUMBER() OVER(PARTITION BY product_id ORDER BY stamp DESC) AS recency
                    FROM observations
            )
            SELECT * FROM recent WHERE recency<=14 ORDER BY product_id, stamp""",
        [*remaining, *remaining, *remaining],
    )
    for product_id, series in groupby(prices, key=lambda row: row["product_id"]):
        points = [[row["stamp"], row["price"]] for row in series]
        if len(points) >= 2:
            remaining[product_id]["trend"] = {"kind": "price", "points": points}
