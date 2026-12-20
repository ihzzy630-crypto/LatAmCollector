import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import database
from app.main import app


class ReviewScopeTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(database, "DB_PATH", Path(directory) / "catalog.db"))
        database.initialize()
        with database.connect() as db:
            db.executemany(
                "INSERT INTO products(id, platform, item_id, shop_id, title) VALUES(?, ?, ?, ?, ?)",
                [(1, "shopee", "42", "11", "Caneta"), (2, "shopee", "42", "12", "Caderno"),
                 (3, "shein", "42", "11", "Bolsa")],
            )
            db.executemany(
                """INSERT INTO reviews(review_id, platform, item_id, shop_id, rating, comment, review_time, media_count)
                   VALUES(?, ?, ?, ?, ?, ?, ?, ?)""",
                [("first", "shopee", "42", "11", 5, "Ótima qualidade", "2024-03-31", 1),
                 ("second", "shopee", "42", "11", 2, "Material frágil", "2026-01-02", 0),
                 ("third", "shopee", "42", "11", 0, "Sem nota", None, 0),
                 ("other-shop", "shopee", "42", "12", 4, "Outra loja", "2026-01-01", 0),
                 ("other-platform", "shein", "42", "11", 4, "Outra plataforma", "2026-01-01", 0)],
            )
            db.execute("UPDATE products SET is_favorite=1 WHERE id=1")
        self.client = self.enterContext(TestClient(app))

    def test_product_link_limits_reviews_and_charts_to_the_same_platform_and_shop(self):
        params = {"product_id": 1, "all_years": True}
        product = self.client.get("/api/products/1").json()
        self.assertEqual(product["title"], "Caneta")
        self.assertEqual(self.client.get("/api/products/999").status_code, 404)
        reviews = self.client.get("/api/reviews", params=params).json()
        self.assertEqual({r["review_id"] for r in reviews["items"]}, {"first", "second", "third"})
        self.assertEqual({r["product_id"] for r in reviews["items"]}, {1})
        stats = self.client.get("/api/review-insights", params=params).json()
        self.assertEqual((stats["total"], stats["with_media"], stats["stars"]["5"]), (3, 1, 1))
        self.assertEqual(stats["sentiments"]["负向"], 1)

    def test_product_picker_only_lists_favorites_and_supports_search(self):
        with database.connect() as db:
            db.execute("UPDATE products SET image_url=?, shop_name=? WHERE id=1", ("https://example.com/pen.jpg", "Papelaria"))
            db.execute("INSERT INTO products(id, platform, item_id, shop_id, title) VALUES(4, 'shein', '99', '11', 'Sem comentarios')")
        listing = self.client.get("/api/review-products").json()
        self.assertEqual(listing["total"], 1)
        self.assertEqual(listing["items"][0]["id"], 1)
        self.assertEqual({p["id"]: p["local_review_count"] for p in listing["items"]}, {1: 3})
        for query in ("Caneta", "Papelaria"):
            with self.subTest(query=query):
                result = self.client.get("/api/review-products", params={"q": query}).json()
                self.assertEqual(result["total"], 1)
                self.assertEqual(result["items"][0]["image_url"], "https://example.com/pen.jpg")
        self.assertEqual(self.client.get("/api/review-products", params={"q": "missing"}).json()["total"], 0)
        self.assertEqual(self.client.get("/api/review-products", params={"page": 999}).json()["page"], 1)

    def test_review_picker_preserves_order_across_pages_with_and_without_reviews(self):
        with database.connect() as db:
            db.executemany(
                "INSERT INTO products(id,platform,shop_id,item_id,title) VALUES(?, 'shopee','test',?,'Sample')",
                [(n, str(n)) for n in range(4, 74)],
            )
            db.executemany(
                "INSERT INTO reviews(review_id,platform,shop_id,item_id) VALUES(?, 'shopee','test',?)",
                [(str(n), str(n)) for n in range(4, 35)],
            )
            db.execute("UPDATE products SET is_favorite=1 WHERE id BETWEEN 4 AND 73")
        pages = [self.client.get("/api/review-products", params={"page": p}).json() for p in (1, 2, 3)]
        items = [item for page in pages for item in page["items"]]
        self.assertEqual([item["id"] for item in items], [1, *range(34, 3, -1), *range(73, 34, -1)])
        self.assertEqual([item["local_review_count"] for item in items], [3] + [1] * 31 + [0] * 39)
        self.assertTrue(all(page["total"] == 71 and page["pages"] == 3 for page in pages))

    def test_review_total_includes_undated_and_older_reviews(self):
        stats = self.client.get("/api/stats").json()
        self.assertEqual(stats["reviews"], 1)
        self.assertEqual(stats["review_total"], 3)

    def test_charts_and_list_apply_the_same_filters_and_legacy_year_defaults(self):
        params = {"product_id": 1, "sentiment": "positive", "topic": "质量做工", "has_media": "1"}
        for route in ("/api/reviews", "/api/review-insights"):
            with self.subTest(route=route):
                self.assertEqual(self.client.get(route, params=params).json()["total"], 0)
                filtered = self.client.get(route, params={**params, "all_years": True}).json()
                self.assertEqual(filtered["total"], 1)

    def test_compact_radar_skips_unused_collection_paths_and_keeps_score_order(self):
        from app.main import enrich_product

        with database.connect() as db:
            db.executemany(
                """INSERT INTO products(platform,item_id,shop_id,title,price,monthly_sold,historical_sold,rating,created_at)
                   VALUES('shopee',?,'test',?,?,?,?,?,?)""",
                [(str(index), f"Product {index}", 10 + index, index % 11 * 70, index * 60,
                  3 + index % 3, "2026-01-01") for index in range(100)],
            )
            expected = [enrich_product(dict(row)) for row in db.execute("SELECT * FROM products WHERE platform='shopee'")]
        for direction in ("asc", "desc"):
            ordered = sorted(expected, key=lambda item: (item["opportunity_score"], item["monthly_sold"], item["id"]), reverse=direction == "desc")
            params = {"compact": True, "include_collection_paths": False, "sort_by": "opportunity", "sort_dir": direction, "page_size": 30}
            first = self.client.get("/api/products", params=params).json()
            second = self.client.get("/api/products", params={**params, "page": 2}).json()
            self.assertEqual([item["id"] for item in first["items"] + second["items"]], [item["id"] for item in ordered[:60]])
            self.assertNotIn("collection_paths", first)
            self.assertIn("category_counts", first)
            self.assertIn("listing_months", first)
