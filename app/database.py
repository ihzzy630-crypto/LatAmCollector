from __future__ import annotations

import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path

from .categories import classify_stored_product
from .collection_categories import collection_path, save_collection_path
from .product_dates import listing_time
from .review_keywords import review_terms


def app_directory() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


DATA_DIR = app_directory() / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "latam_collector.db"


@contextmanager
def connect():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.create_function("listing_time", 1, listing_time, deterministic=True)
    conn.create_function(
        "review_has_keyword", 2, lambda comment, keyword: keyword in review_terms(comment or ""), deterministic=True,
    )
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def initialize() -> None:
    with connect() as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                platform TEXT NOT NULL DEFAULT 'shopee',
                item_id TEXT NOT NULL,
                shop_id TEXT NOT NULL,
                title TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT '未分类',
                category_origin TEXT NOT NULL DEFAULT '',
                price REAL NOT NULL DEFAULT 0,
                historical_sold INTEGER NOT NULL DEFAULT 0,
                monthly_sold INTEGER NOT NULL DEFAULT 0,
                historical_sold_text TEXT,
                monthly_sold_text TEXT,
                historical_sold_estimated INTEGER NOT NULL DEFAULT 1,
                monthly_sold_estimated INTEGER NOT NULL DEFAULT 1,
                historical_sold_delta INTEGER NOT NULL DEFAULT 0,
                monthly_sold_delta INTEGER NOT NULL DEFAULT 0,
                price_delta REAL NOT NULL DEFAULT 0,
                price_checked_at TEXT,
                price_changed_at TEXT,
                rating REAL NOT NULL DEFAULT 0,
                review_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT,
                shop_name TEXT,
                shop_location TEXT,
                product_url TEXT,
                image_url TEXT,
                raw_json TEXT,
                capture_count INTEGER NOT NULL DEFAULT 1,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                note TEXT NOT NULL DEFAULT '',
                collection_status TEXT NOT NULL DEFAULT 'existing',
                first_seen_at TEXT,
                listing_source TEXT NOT NULL DEFAULT '',
                dom_only INTEGER NOT NULL DEFAULT 0,
                last_changed_at TEXT,
                imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(platform, shop_id, item_id)
            );

            CREATE TABLE IF NOT EXISTS amazon_bsr (
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                board TEXT NOT NULL, label TEXT NOT NULL,
                position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 100),
                observed_at TEXT NOT NULL,
                PRIMARY KEY(product_id,board)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS amazon_board_order ON amazon_bsr(board,position);
            CREATE TABLE IF NOT EXISTS amazon_monthly_badges (
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                observed_day TEXT NOT NULL,
                observed_at TEXT NOT NULL,
                threshold INTEGER NOT NULL CHECK(threshold>0),
                PRIMARY KEY(product_id, observed_day)
            );

            CREATE TABLE IF NOT EXISTS product_monthly_observations (
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                observed_day TEXT NOT NULL,
                estimated INTEGER NOT NULL,
                first_at TEXT NOT NULL,
                first_sold INTEGER NOT NULL,
                last_at TEXT NOT NULL,
                last_sold INTEGER NOT NULL,
                PRIMARY KEY(product_id, observed_day, estimated)
            );
            CREATE TABLE IF NOT EXISTS product_sales_observations (
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                observed_day TEXT NOT NULL,
                estimated INTEGER NOT NULL,
                first_at TEXT NOT NULL,
                first_sold INTEGER NOT NULL,
                last_at TEXT NOT NULL,
                last_sold INTEGER NOT NULL,
                PRIMARY KEY(product_id, observed_day, estimated)
            );
            CREATE INDEX IF NOT EXISTS idx_product_sales_observation_day
                ON product_sales_observations(observed_day);

            CREATE TABLE IF NOT EXISTS product_collection_paths (
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                main_key TEXT NOT NULL,
                sub_key TEXT NOT NULL,
                main_label TEXT NOT NULL,
                sub_label TEXT NOT NULL,
                PRIMARY KEY(product_id, main_key, sub_key)
            );
            CREATE INDEX IF NOT EXISTS idx_product_collection_parent
                ON product_collection_paths(main_key, sub_key, product_id);
            CREATE TABLE IF NOT EXISTS collection_category_labels (
                scope TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                from_page INTEGER NOT NULL,
                verified INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS product_price_history (
                id INTEGER PRIMARY KEY,
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                price REAL NOT NULL,
                previous_price REAL,
                observed_at TEXT NOT NULL,
                source TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_product_price_history
                ON product_price_history(product_id, observed_at DESC, id DESC);

            CREATE TABLE IF NOT EXISTS product_monthly_prices (
                product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                month TEXT NOT NULL,
                low REAL NOT NULL,
                high REAL NOT NULL,
                latest_price REAL NOT NULL,
                latest_at TEXT NOT NULL,
                PRIMARY KEY(product_id, month)
            );

            CREATE TABLE IF NOT EXISTS reviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                platform TEXT NOT NULL DEFAULT 'shopee',
                review_id TEXT NOT NULL,
                item_id TEXT NOT NULL,
                shop_id TEXT NOT NULL,
                rating INTEGER NOT NULL DEFAULT 0,
                comment TEXT,
                variant TEXT,
                review_time TEXT,
                likes INTEGER NOT NULL DEFAULT 0,
                media_count INTEGER NOT NULL DEFAULT 0,
                imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(platform, review_id)
            );

            CREATE TABLE IF NOT EXISTS review_translations (
                review_id INTEGER PRIMARY KEY REFERENCES reviews(id) ON DELETE CASCADE,
                source_text TEXT NOT NULL,
                translated_text TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS review_keyword_translations (
                source_text TEXT PRIMARY KEY,
                translated_text TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                platform TEXT NOT NULL,
                task_type TEXT NOT NULL,
                schedule TEXT,
                status TEXT NOT NULL DEFAULT '待配置',
                config_json TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                level TEXT NOT NULL DEFAULT 'INFO',
                source TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS capture_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_type TEXT NOT NULL,
                source_url TEXT,
                product_count INTEGER NOT NULL DEFAULT 0,
                review_count INTEGER NOT NULL DEFAULT 0,
                new_product_count INTEGER NOT NULL DEFAULT 0,
                new_review_count INTEGER NOT NULL DEFAULT 0,
                captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_products_filter
                ON products(platform, category, price, historical_sold, created_at);
            CREATE INDEX IF NOT EXISTS idx_products_monthly
                ON products(monthly_sold, rating, review_count);
            CREATE INDEX IF NOT EXISTS idx_products_item ON products(platform, item_id);
            CREATE INDEX IF NOT EXISTS idx_reviews_date ON reviews(review_time);
            CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(platform, shop_id, item_id, review_time);
            CREATE INDEX IF NOT EXISTS idx_capture_events_date ON capture_events(captured_at);
            """
        )

        # Existing installations are upgraded in place so the user's local data is kept.
        existing = {row[1] for row in db.execute("PRAGMA table_info(products)").fetchall()}
        migrations = {
            "category_origin": "TEXT NOT NULL DEFAULT ''",
            "historical_sold_estimated": "INTEGER NOT NULL DEFAULT 1",
            "monthly_sold_estimated": "INTEGER NOT NULL DEFAULT 1",
            "historical_sold_delta": "INTEGER NOT NULL DEFAULT 0",
            "monthly_sold_delta": "INTEGER NOT NULL DEFAULT 0",
            "price_delta": "REAL NOT NULL DEFAULT 0",
            "price_checked_at": "TEXT",
            "price_changed_at": "TEXT",
            "capture_count": "INTEGER NOT NULL DEFAULT 1",
            "is_favorite": "INTEGER NOT NULL DEFAULT 0",
            "note": "TEXT NOT NULL DEFAULT ''",
            "collection_status": "TEXT NOT NULL DEFAULT 'existing'",
            "first_seen_at": "TEXT",
            "listing_source": "TEXT NOT NULL DEFAULT ''",
            "dom_only": "INTEGER NOT NULL DEFAULT 0",
            "last_changed_at": "TEXT",
        }
        for column, definition in migrations.items():
            if column not in existing:
                db.execute(f"ALTER TABLE products ADD COLUMN {column} {definition}")
        db.execute("CREATE INDEX IF NOT EXISTS idx_products_first_seen ON products(first_seen_at)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_products_price_changed ON products(price_changed_at DESC)")
        # Cover the radar counts and dashboard aggregates without reading raw product payloads.
        # Create these only after legacy databases have received the columns above.
        db.execute("""CREATE INDEX IF NOT EXISTS idx_products_radar
                      ON products(monthly_sold, id, price, category, created_at, monthly_sold_estimated)""")
        db.execute("CREATE INDEX IF NOT EXISTS idx_products_favorites ON products(id) WHERE is_favorite=1")
        db.execute("""CREATE INDEX IF NOT EXISTS idx_products_movers ON products(last_changed_at DESC)
                      WHERE monthly_sold_delta<>0 OR historical_sold_delta<>0 OR price_delta<>0""")
        db.execute("""CREATE INDEX IF NOT EXISTS idx_products_locations ON products(shop_location)
                      WHERE shop_location IS NOT NULL AND shop_location<>''""")
        if not db.in_transaction:
            db.execute("BEGIN IMMEDIATE")
        version = db.execute("PRAGMA user_version").fetchone()[0]
        labels = {row[1] for row in db.execute("PRAGMA table_info(collection_category_labels)")}
        if "verified" not in labels:
            db.execute("ALTER TABLE collection_category_labels ADD COLUMN verified INTEGER NOT NULL DEFAULT 0")
        if version < 3:
            db.execute("UPDATE collection_category_labels SET verified=1 WHERE from_page=1")
            rows = db.execute("SELECT id, platform, title, raw_json FROM products WHERE raw_json<>''")
            for row in rows:
                save_collection_path(db, row["id"], collection_path(row["platform"], row["title"], row["raw_json"]))
            db.execute("PRAGMA user_version = 3")


def normalize_existing_categories() -> None:
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        last_id = 0
        updated = 0
        while True:
            rows = db.execute(
                """SELECT id, platform, title, category, raw_json FROM products
                   WHERE category_origin='' AND id>? ORDER BY id LIMIT 100""",
                (last_id,),
            ).fetchall()
            if not rows:
                break
            db.executemany(
                "UPDATE products SET category=?, category_origin=? WHERE id=?",
                [(*classify_stored_product(row, reuse_old_category=True), row["id"]) for row in rows],
            )
            updated += len(rows)
            last_id = rows[-1]["id"]
        if updated:
            db.execute(
                "INSERT INTO logs(source, message) VALUES (?, ?)",
                ("产品分类", f"已更新 {updated} 条历史商品的品类"),
            )


def add_log(source: str, message: str, level: str = "INFO") -> None:
    with connect() as db:
        db.execute(
            "INSERT INTO logs(level, source, message) VALUES (?, ?, ?)",
            (level, source, message),
        )

