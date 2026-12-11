from __future__ import annotations

import math
import sqlite3
from datetime import datetime, timezone

from .product_dates import BRAZIL_TIME


def observed_at(browser_time: object, received: datetime) -> str:
    if isinstance(browser_time, str):
        try:
            parsed = datetime.fromisoformat(browser_time.replace("Z", "+00:00"))
            if parsed.tzinfo is not None:
                received = min(parsed.astimezone(timezone.utc), received)
        except (ValueError, OverflowError):
            pass
    return received.isoformat(timespec="microseconds")


def usable_price(value: float | None) -> float | None:
    return value if value is not None and math.isfinite(value) and value > 0 else None


def record_price(
    db: sqlite3.Connection, product_id: int, existing: sqlite3.Row | dict | None,
    price: float | None, stamp: str, source: str,
) -> bool:
    if price is None:
        return False
    checked_at = existing["price_checked_at"] if existing is not None else None
    if checked_at and stamp <= checked_at:
        return False
    previous = usable_price(existing["price"]) if existing is not None else None
    changed = previous is not None and price != previous
    if checked_at and previous is not None:
        db.execute(
            """INSERT OR IGNORE INTO product_monthly_prices
                (product_id, month, low, high, latest_price, latest_at)
                VALUES (?, strftime('%Y-%m', substr(?, 1, 19), '-3 hours'), ?, ?, ?, ?)""",
            (product_id, checked_at, previous, previous, previous, checked_at),
        )
    month = datetime.fromisoformat(stamp).astimezone(BRAZIL_TIME).strftime("%Y-%m")
    db.execute(
        """INSERT INTO product_monthly_prices
            (product_id, month, low, high, latest_price, latest_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(product_id, month) DO UPDATE SET low=MIN(low, excluded.low), high=MAX(high, excluded.high),
                latest_price=excluded.latest_price, latest_at=excluded.latest_at""",
        (product_id, month, price, price, price, stamp),
    )
    if not checked_at or previous is None or changed:
        db.execute(
            """INSERT INTO product_price_history(product_id, price, previous_price, observed_at, source)
               VALUES (?, ?, ?, ?, ?)""",
            (product_id, price, previous if changed else None, stamp, source),
        )
    if changed:
        db.execute(
            """UPDATE products
                  SET price=?, price_delta=?, price_checked_at=?, price_changed_at=?,
                      last_changed_at=MAX(COALESCE(last_changed_at, ''), ?)
                WHERE id=?""",
            (price, round(price - previous, 2), stamp, stamp, stamp, product_id),
        )
    else:
        db.execute("UPDATE products SET price=?, price_checked_at=? WHERE id=?", (price, stamp, product_id))
    return changed


def monthly_price_history(db: sqlite3.Connection, product_id: int, product: sqlite3.Row) -> list[dict]:
    rows = db.execute(
        """WITH samples AS (
            SELECT month, low, high, latest_price, latest_at FROM product_monthly_prices WHERE product_id=:id
            UNION ALL
            SELECT strftime('%Y-%m', substr(observed_at, 1, 19), '-3 hours'), price, price, price, observed_at
                FROM product_price_history WHERE product_id=:id
            UNION ALL
            SELECT strftime('%Y-%m', substr(:checked, 1, 19), '-3 hours'), :price, :price, :price, :checked
                WHERE :price > 0 AND :checked IS NOT NULL
        ), ranked AS (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY month ORDER BY latest_at DESC) AS recency
                FROM samples WHERE month IS NOT NULL
        )
        SELECT month, MIN(low) AS low, MAX(high) AS high,
            MAX(CASE WHEN recency=1 THEN latest_price END) AS latest_price, MAX(latest_at) AS latest_at
            FROM ranked GROUP BY month ORDER BY month DESC""",
        {"id": product_id, "price": product["price"], "checked": product["price_checked_at"]},
    )
    return [dict(row) for row in rows]
