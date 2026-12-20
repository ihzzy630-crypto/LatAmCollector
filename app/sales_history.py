"""Keep individual Shopee readings alongside the small daily discovery index."""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .discovery import record_counter
from .parser import parse_shopee_products

METRICS = {"historical": "product_sales_observations", "monthly": "product_monthly_observations"}

# One page can report the same sale in a response and in two DOM redraws.
# Keep the raw observations. Only hide redundant page copies close to a matching
# response. Two separate network captures, even in one second, remain distinct.
VISIBLE_SAMPLE = """(s.source<>'card' OR NOT EXISTS (
    SELECT 1 FROM product_sales_samples n
    WHERE n.product_id=s.product_id AND n.metric=s.metric AND n.source IN ('list','detail')
    AND n.observed_at>=strftime('%Y-%m-%dT%H:%M:%S',s.observed_at,'-5 seconds')
    AND n.observed_at<strftime('%Y-%m-%dT%H:%M:%S',s.observed_at,'+6 seconds')
    AND abs(julianday(n.observed_at)-julianday(s.observed_at))*86400<5.0001
    AND (n.estimated<s.estimated OR (n.estimated=s.estimated AND n.sold=s.sold))
))"""


def initialize_samples(db):
    # Create and seed in one transaction. Never manufacture intermediate readings.
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_sales_samples'").fetchone():
        return
    db.execute("""CREATE TABLE product_sales_samples (
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        metric TEXT NOT NULL CHECK(metric IN ('historical','monthly')),
        observed_at TEXT NOT NULL, sold INTEGER NOT NULL CHECK(sold>=0),
        estimated INTEGER NOT NULL CHECK(estimated IN (0,1)), source TEXT NOT NULL,
        PRIMARY KEY(product_id,metric,observed_at)
    ) WITHOUT ROWID""")
    for metric, table in METRICS.items():
        for side in ("first", "last"):
            db.execute(f"""INSERT OR IGNORE INTO product_sales_samples
                SELECT product_id, ?, {side}_at, {side}_sold, estimated, 'legacy'
                FROM {table} WHERE {side}_sold>=0 AND {side}_at IS NOT NULL
                ORDER BY estimated""", (metric,))
        # Older releases updated daily observations, but skipped updating the product card.
        stale = db.execute(f"""SELECT p.id FROM products p JOIN product_sales_samples s ON s.product_id=p.id
            WHERE s.metric=? AND p.platform='shopee' AND s.sold<>p.{metric}_sold
            AND (substr(s.observed_at,1,19)>replace(substr(p.imported_at,1,19),' ','T')
                 OR p.{metric}_sold_estimated=1)
            AND NOT EXISTS (SELECT 1 FROM product_sales_samples n WHERE n.product_id=p.id
                AND n.metric=s.metric AND n.observed_at>s.observed_at)""", (metric,)).fetchall()
        for row in stale:
            update_card(db, row[0], metric)


def saved_counters(product):
    """Verify legacy values against the exact shop and item in the preserved listing."""
    try:
        raw = json.loads(product["raw_json"])
        item = parse_shopee_products({"items": [raw]})[0]
        if (item["shop_id"], item["item_id"]) != (product["shop_id"], product["item_id"]):
            return {}
        at = datetime.fromisoformat(product["imported_at"])
        at = at.replace(tzinfo=at.tzinfo or timezone.utc).astimezone(timezone.utc).isoformat(timespec="microseconds")
        if product["first_seen_at"] and product["first_seen_at"][:19] == at[:19]:
            at = product["first_seen_at"]
    except (ValueError, TypeError, IndexError, AttributeError, OverflowError, KeyError):
        return {}
    result = {}
    for metric, flag in (("historical", "_historical_observation"), ("monthly", "_monthly_available")):
        if item[flag] and item[metric + "_sold"] == product[metric + "_sold"]:
            result[metric] = dict(at=at, value=item[metric + "_sold"],
                                  estimated=bool(item[metric + "_sold_estimated"]), legacy=True, source="legacy")
    return result


def preserve_saved(db, product):
    # Called before overwriting the only raw record held by older installations.
    if not product["raw_json"] or not product["imported_at"]:
        return
    pid = product["id"]
    earliest = {metric: db.execute(
        "SELECT MIN(observed_at) FROM product_sales_samples WHERE product_id=? AND metric=?", (pid, metric)
    ).fetchone()[0] for metric in METRICS}
    if all(at and at[:19] <= product["imported_at"][:19].replace(" ", "T") for at in earliest.values()):
        return
    for metric, point in saved_counters(product).items():
        if not earliest[metric] or point["at"][:19] < earliest[metric][:19]:
            db.execute("INSERT OR IGNORE INTO product_sales_samples VALUES (?,?,?,?,?,?)",
                       (pid, metric, point["at"], point["value"], int(point["estimated"]), "legacy"))
            record_counter(db, pid, point["at"], point["value"], int(point["estimated"]), monthly=metric == "monthly")


def update_card(db, pid, metric):
    # Order by observation time, not network arrival time. A late response can change
    # the previous reading and its delta without becoming the latest reading.
    # Keep the last precise value on the card if the detail page now only
    # shows a tier. The history still shows the tier and its actual timestamp.
    for estimated in (0, 1):
        rows = db.execute(f"""SELECT observed_at, sold FROM product_sales_samples s
            WHERE product_id=? AND metric=? AND estimated=? AND {VISIBLE_SAMPLE}
            ORDER BY observed_at DESC LIMIT 2""", (pid, metric, estimated)).fetchall()
        if rows:
            break
    else:
        return
    at, value = rows[0]
    delta = value - rows[1][1] if len(rows) == 2 else 0
    column = metric + "_sold"
    db.execute(f"""UPDATE products SET {column}=?, {column}_estimated=?, {column}_delta=?,
                {column}_text=CASE WHEN ?=0 AND ?=0 THEN '0'
                    WHEN {column}=? AND {column}_estimated=? THEN {column}_text END,
                last_changed_at=CASE WHEN ?<>0 AND (last_changed_at IS NULL OR last_changed_at<?)
                    THEN ? ELSE last_changed_at END
                WHERE id=? AND ({column}<>? OR {column}_estimated<>? OR {column}_delta<>?
                    OR ({column}=0 AND {column}_text IS NULL))""",
               (value, estimated, delta, value, estimated, value, estimated, delta, at, at, pid, value, estimated, delta))


def record_samples(db, pid, stamp, counters, source):
    for metric, value, estimated in counters:
        # An exact network reading wins if both sources supplied the same event.
        saved = db.execute("""INSERT INTO product_sales_samples VALUES (?,?,?,?,?,?)
            ON CONFLICT(product_id,metric,observed_at) DO UPDATE SET
            sold=excluded.sold, estimated=excluded.estimated, source=excluded.source
            WHERE excluded.estimated < estimated OR (source='legacy' AND excluded.estimated=estimated)""",
            (pid, metric, stamp, value, estimated, source))
        if saved.rowcount:
            record_counter(db, pid, stamp, value, estimated, monthly=metric == "monthly")
        update_card(db, pid, metric)


def read_history(db, product):
    series = {metric: [] for metric in METRICS}
    for metric, at, value, estimated, source in db.execute(
        f"""SELECT metric,observed_at,sold,estimated,source FROM product_sales_samples s
           WHERE product_id=? AND {VISIBLE_SAMPLE} ORDER BY metric,observed_at""", (product["id"],)
    ):
        series[metric].append(dict(at=at, value=value, estimated=bool(estimated), source=source,
                                   legacy=source == "legacy"))
    for metric, point in saved_counters(product).items():
        if not db.execute("""SELECT 1 FROM product_sales_samples WHERE product_id=? AND metric=?
                              AND substr(observed_at,1,19)<=? LIMIT 1""",
                          (product["id"], metric, point["at"][:19])).fetchone():
            series[metric].insert(0, point)
    for points in series.values():
        previous = {}
        for point in points:
            other = previous.get(point["estimated"])
            point["delta"] = point["value"] - other["value"] if other else None
            point["compared_at"] = other["at"] if other else None
            previous[point["estimated"]] = point
    return series
