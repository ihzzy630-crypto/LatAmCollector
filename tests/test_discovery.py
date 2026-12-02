from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import database
from app.discovery import record_sale
from app.main import app


class DiscoveryTests(TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(database, "DB_PATH", folder / "test.db"))
        database.initialize()
        self.client = self.enterContext(TestClient(app))
        self.listing = "https://shopee.com.br/search?keyword=caneta&sortBy=ctime"

    def capture(self, items, *, cards=False, page=None, refresh=False):
        endpoint = "/__latam_collector_dom__/listing" if cards else "/api/v4/search/search_items"
        return self.client.post("/api/capture", json={
            "source_url": "https://shopee.com.br" + endpoint,
            "page_url": page or self.listing,
            "payload": {"items": items},
            "refresh_products": refresh,
        })

    def catalog(self, mode, **filters):
        response = self.client.get("/api/products", params={"discovery": mode, **filters})
        self.assertEqual(response.status_code, 200)
        return response.json()["items"]

    def test_new_discovery_deduplicates_and_does_not_relabel_existing_inventory(self):
        with database.connect() as db:
            db.execute("INSERT INTO products (shop_id, item_id, title, note) VALUES ('12', '440', 'Old pot', 'Keep')")
        items = [
            {"shopid": 12, "itemid": 440, "name": "Old pot"},
            {"shopid": 12, "itemid": 441, "name": "Caneta marque", "price": 9.5},
        ]
        first = self.capture(items).json()
        self.assertEqual(first["new_products"], 1)
        [discovered] = self.catalog("recent")
        self.assertEqual((discovered["item_id"], discovered["listing_source"], discovered["price"]), ("441", "newest", 9.5))
        second = self.capture(items, page="https://shopee.com.br/Papelaria-cat.11059939").json()
        self.assertEqual(second["new_products"], 0)
        [after] = self.catalog("recent")
        self.assertEqual(after["first_seen_at"], discovered["first_seen_at"])
        self.assertEqual(after["listing_source"], "newest")
        [original] = self.catalog("", q="Old pot")
        self.assertEqual(original["note"], "Keep")
        self.assertIsNone(original["first_seen_at"])

    def test_upgrade_marks_old_products_and_routine_capture_skips_their_updates(self):
        recorded = datetime.now(timezone.utc).isoformat(timespec="microseconds")
        with database.connect() as db:
            db.execute("ALTER TABLE products DROP COLUMN collection_status")
            db.execute(
                """INSERT INTO products
                   (shop_id, item_id, title, note, is_favorite, historical_sold, capture_count, first_seen_at)
                   VALUES ('12', '440', 'Old pot', 'Keep', 1, 4, 3, ?)""",
                (recorded,),
            )
        database.initialize()
        older = {"shopid": 12, "itemid": 440, "name": "Changed title", "historical_sold": 30}
        fresh = {**older, "shopid": 13, "name": "New pot"}
        result = self.capture([older, fresh]).json()
        self.assertEqual((result["new_products"], result["updated_products"], result["skipped_products"]), (1, 0, 1))
        [old] = self.catalog("", collection_status="existing")
        [new] = self.catalog("", collection_status="new")
        self.assertEqual((old["title"], old["note"], old["is_favorite"]), ("Old pot", "Keep", 1))
        self.assertEqual((old["historical_sold"], old["capture_count"], old["first_seen_at"]), (4, 3, recorded))
        self.assertEqual((new["shop_id"], new["title"], new["capture_count"]), ("13", "New pot", 1))
        self.assertEqual(self.capture([older, fresh]).json()["skipped_products"], 2)
        with database.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM product_sales_observations").fetchone()[0], 1)
        self.assertEqual(self.capture([older], refresh=True).json()["updated_products"], 1)
        database.initialize()
        [updated] = self.catalog("", collection_status="existing")
        self.assertEqual((updated["historical_sold"], updated["capture_count"], updated["note"]), (30, 4, "Keep"))
        self.assertEqual(self.catalog("", collection_status="new")[0]["id"], new["id"])

    def test_growth_comparison_counts_a_real_zero_and_survives_an_unchanged_capture(self):
        product = {"shopid": 12, "itemid": 441, "name": "Caneta", "historical_sold": 0, "monthly_sold": 3,
                   "item_rating": {"rating_star": 4.5, "rating_count": [2]}}
        self.capture([product])
        self.assertEqual(self.catalog("growth"), [])
        for _ in range(2):
            self.capture([{**product, "historical_sold": 28}], refresh=True)
        response = self.capture([{"shopid": 12, "itemid": 441, "name": "Caneta", "price": 9}], cards=True, refresh=True)
        self.assertEqual(response.status_code, 200)
        [growing] = self.catalog("growth", category="文具办公")
        self.assertEqual((growing["growth_from_sold"], growing["growth_to_sold"], growing["growth_delta"]), (0, 28, 28))
        self.assertEqual((growing["growth_estimated"], growing["rating"], growing["monthly_sold"]), (0, 4.5, 3))
        self.assertEqual(growing["historical_sold_delta"], 0)
        self.assertEqual(self.capture([product], cards=True, page="https://shopee.com.br/product/12/441").status_code, 400)

    def test_estimates_and_exact_counters_are_not_mixed_and_ambiguous_sales_are_ignored(self):
        baseline = {"shopid": 12, "itemid": 441, "name": "Caneta"}
        ambiguous = {**baseline, "itemid": 442}
        self.capture([{**baseline, "historical_sold": 15}, {**ambiguous, "sold": 2}])
        self.capture([{**baseline, "historical_sold_text": "100+ Vendidos"}, {**ambiguous, "sold": 99}], refresh=True)
        self.assertEqual(self.catalog("growth"), [])
        self.capture([{**baseline, "historical_sold_text": "200+ Vendidos"}], refresh=True)
        [band] = self.catalog("growth")
        self.assertEqual((band["growth_estimated"], band["growth_from_sold"], band["growth_to_sold"]), (1, 100, 200))
        self.capture([{**baseline, "historical_sold": 35}], refresh=True)
        [exact] = self.catalog("growth")
        self.assertEqual((exact["growth_estimated"], exact["growth_delta"]), (0, 20))

    def test_a_seven_day_window_does_not_use_an_expired_baseline(self):
        self.capture([{"shopid": 12, "itemid": 441, "name": "Caneta", "historical_sold": 15}])
        [product] = self.catalog("recent")
        stamp = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat(timespec="microseconds")
        with database.connect() as db:
            record_sale(db, product["id"], stamp, 2, 0)
        self.assertEqual(self.catalog("growth"), [])
