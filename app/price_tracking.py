from __future__ import annotations

import math
import sqlite3
from datetime import datetime, timezone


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
