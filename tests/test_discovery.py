from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import database
from app.discovery import PAGE_PRODUCT_SOURCE, record_sale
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
            self.assertEqual(db.execute("SELECT COUNT(*) FROM product_sales_observations").fetchone()[0], 2)
        self.assertEqual(self.capture([older], refresh=True).json()["updated_products"], 1)
        database.initialize()
        [updated] = self.catalog("", collection_status="existing")
        self.assertEqual((updated["historical_sold"], updated["capture_count"], updated["note"]), (30, 4, "Keep"))
        self.assertEqual(self.catalog("", collection_status="new")[0]["id"], new["id"])

    def test_pdp_sold_display_is_not_monthly_or_recommendations(self):
        from app.parser import parse_shopee_products
        review = {"historical_sold_display":"223 vendidos", "global_sold_display":"800"}
        data = {"item":{"shop_id":13,"item_id":442,"name":"Caneta"}, "product_review":review,
                "items":[{"shopid":13,"itemid":443,"name":"Other"}]}
        def parse():
            return parse_shopee_products({"data":data})
        item, other = parse()
        self.assertEqual((item["historical_sold"],item["historical_sold_estimated"]),(223,0))
        self.assertFalse(item["_monthly_available"] or other["_historical_observation"])
        review["historical_sold_display"]="1mil+"
        self.assertEqual(parse()[0]["historical_sold_estimated"],1)
        review["historical_sold_display"]="65 sold/month"
        self.assertFalse(parse()[0]["_historical_observation"])
        review.update(historical_sold_display="223",display_global_sold=True)
        self.assertFalse(parse()[0]["_historical_observation"])

    def test_recheck_single_page_and_extension_path(self):
        self.capture([{"shopid":12,"itemid":i,"name":"Pen"} for i in (411,412)])
        result=self.client.get("/api/recheck/remaining",params={"since":"2025-01-01","limit":1}).json()
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["path"],"/product/12/411")
        self.assertTrue(Path(self.client.get("/api/system").json()["extension_dir"],"manifest.json").is_file())

    def test_recheck_updates_only_matching_saved_metrics(self):
        self.capture([{"shopid":12,"itemid":441,"name":"Caneta","historical_sold":30,"monthly_sold":15}])
        start = "2025-01-01T00:00:00Z"
        def auto(total,stamp):
            return self.client.post("/api/capture", json={"source_url":"https://shopee.com.br/api/v4/search/search_items?by=sales&match_id=11061742&limit=60&newest=60",
                "recheck":True, "captured_at":stamp, "page_url":self.listing,
                "payload":{"items":[{"shopid":12,"itemid":441,"name":"Wrong","historical_sold":total},
                                    {"shopid":12,"itemid":555,"name":"New"}]}}).json()
        self.assertEqual(auto(45,datetime.now(timezone.utc).isoformat())["checked"],1)
        auto(33,start)
        [item]=self.catalog("")
        self.assertEqual((item["title"],item["monthly_sold"],item["historical_sold"]),("Caneta",15,45))
        self.assertEqual(self.client.get("/api/recheck/remaining",params={"since":start}).json(),[])
        self.assertEqual(self.client.get("/api/recheck/plan").json()["days"],1)
        self.assertEqual(self.client.get("/api/extension-status").json()["products"],1)

    def test_only_shopee_response_counters_in_probe(self):
        from app.sales_probe import inspect_sales
        sample = inspect_sales({"data":{"items":[{"historical_sold":213,"monthly_sold":70,
                               "sales_text":"private", "name":"private"}]}})
        self.assertEqual(sample["fields"]["data.items[].monthly_sold"],70)
        self.assertEqual(sample["dated_candidates"],[])
        self.assertNotIn("private", str(sample))
        self.assertEqual(inspect_sales({"series":[{"date":"2025-01-01","sold":0}]})["dated_candidates"], ["series[]"])
        self.assertEqual(self.client.get("/api/shopee/sales-probe").status_code,200)

    def test_sales_history_handles_skips_and_late_responses(self):
        def capture(day, fields):
            return self.client.post("/api/capture",json={
                "source_url":"https://shopee.com.br/api/v4/search/search_items", "page_url":self.listing,
                "captured_at":f"2025-05-{day:02d}T10:00:00Z",
                "payload":{"items":[{"item_data":{"shopid":13,"itemid":442,"name":"Caneta",
                    "item_card_display_sold_count":fields}}]}
            }).json()
        capture(1, {"historical_sold_count":0,"monthly_sold_count":0})
        latest = capture(5, {"historical_sold_count":100,"monthly_sold_count":12})
        self.assertEqual(latest["skipped_products"],1)
        self.assertEqual(latest["sales_counts"],dict(historical=1,monthly=1))
        capture(5, {"historical_sold_count":100,"monthly_sold_count":12})
        capture(3, {"historical_sold_count_text":"50+"})
        capture(6,{})
        item=self.catalog("")[0]
        result=self.client.get(f"/api/products/{item['id']}/sales-history").json()
        self.assertEqual([p["value"] for p in result["monthly"]],[0,12])
        self.assertEqual([p["value"] for p in result["historical"]],[0,50,100])
        self.assertTrue(result["historical"][1]["estimated"])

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

    def test_automatic_capture_keeps_unique_shopee_items_and_richer_listing_data(self):
        item = {"shopid": 12, "itemid": 441, "name": "Caneta", "price": 27}
        capture = {
            "source_url": "https://shopee.com.br" + PAGE_PRODUCT_SOURCE,
            "page_url": "https://shopee.com.br/deals",
            "captured_at": (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),
            "payload": {"items": [item]},
        }
        result = self.client.post("/api/capture", json=capture)
        self.assertEqual(result.json()["new_products"], 1)
        [first] = self.catalog("recent")
        self.assertEqual((first["listing_source"], first["price"]), ("browse", 27))

        api_item = {**item, "price": 25, "historical_sold": 60, "monthly_sold": 6}
        self.assertEqual(self.capture([api_item]).json()["updated_products"], 1)
        capture["page_url"] = "https://shopee.com.br/shop/12"
        capture["refresh_products"] = True
        self.assertEqual(self.client.post("/api/capture", json=capture).json()["skipped_products"], 1)
        [saved] = self.catalog("recent")
        self.assertEqual((saved["id"], saved["price"], saved["historical_sold"], saved["monthly_sold"]),
                         (first["id"], 25, 60, 6))
        for url in ("https://br.shein.com/", "https://shopee.com.br/checkout", "https://shopee.com.br/%6cogin"):
            self.assertEqual(self.client.post("/api/capture", json={**capture, "page_url": url}).status_code, 400)

    def test_shein_card_and_detail_response_share_one_product_across_mall_id_changes(self):
        site = "https://br.shein.com"
        first = {
            "source_url": site + PAGE_PRODUCT_SOURCE,
            "page_url": site + "/whats-new",
            "captured_at": (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),
            "payload": {"data": {"products": [{"goods_id": "441", "goods_name": "Camisa", "sale_price": 39.5}]}}
        }
        self.assertEqual(self.client.post("/api/capture", json=first).json()["new_products"], 1)
        [product] = self.catalog("recent")
        self.client.patch(f"/api/products/{product['id']}", json={"note": "Keep", "is_favorite": True})
        with database.connect() as db:
            db.execute(
                """INSERT INTO reviews(platform, item_id, shop_id, review_id, rating)
                   VALUES ('shein', '441', 'shein', 'review-from-card', 4)"""
            )
        detail = {
            "source_url": site + "/api/productinfo/productdetail/get",
            "page_url": site + "/Camisa-p-441.html",
            "payload": {"data": {"goods_id": "441", "goods_name": "Camisa", "sale_price": 35, "mall_code": "store-5",
                                 "product_url": site + "/Camisa-p-441.html"}},
        }
        self.assertEqual(self.client.post("/api/capture", json=detail).json()["updated_products"], 1)
        self.assertEqual(self.client.post("/api/capture", json=first).json()["skipped_products"], 1)
        [after] = self.catalog("recent")
        self.assertEqual((after["id"], after["price"], after["note"], after["is_favorite"], after["shop_id"]),
                         (product["id"], 35, "Keep", 1, "store-5"))
        reviews = self.client.get("/api/reviews", params={"product_id": after["id"], "all_years": True}).json()
        self.assertEqual([review["review_id"] for review in reviews["items"]], ["review-from-card"])

    def test_price_sync_updates_older_inventory_without_recollecting_other_fields(self):
        with database.connect() as db:
            db.execute(
                """INSERT INTO products(shop_id,item_id,title,price,monthly_sold,note,is_favorite,capture_count)
                   VALUES('12','441','Caneta',42,6,'Keep',1,4)"""
            )
        start = datetime.now(timezone.utc) - timedelta(minutes=5)
        stamp = lambda minutes: (start + timedelta(minutes=minutes)).isoformat(timespec="microseconds")
        payload = {
            "source_url": "https://shopee.com.br" + PAGE_PRODUCT_SOURCE,
            "page_url": "https://shopee.com.br/shop/12",
            "captured_at": stamp(1),
            "payload": {"items": [{"shopid": 12, "itemid": 441, "name": "New title", "price_brl": 37.9, "monthly_sold": 80}]},
        }
        result = self.client.post("/api/capture", json=payload).json()
        self.assertEqual((result["skipped_products"], result["updated_products"], result["price_changes"]), (1, 0, 1))
        for price, when in ((37.9, 2), (49, 0), (None, 3), (0, 3)):
            payload["captured_at"] = stamp(when)
            payload["payload"]["items"][0]["price_brl"] = price
            self.assertEqual(self.client.post("/api/capture", json=payload).json()["price_changes"], 0)
        [saved] = self.catalog("price")
        self.assertEqual((saved["price"], saved["price_delta"], saved["price_checked_at"], saved["price_changed_at"]),
                         (37.9, -4.1, stamp(2), stamp(1)))
        self.assertEqual((saved["title"], saved["monthly_sold"], saved["note"], saved["is_favorite"], saved["capture_count"]),
                         ("Caneta", 6, "Keep", 1, 4))
        history = self.client.get(f"/api/products/{saved['id']}/price-history").json()["history"]
        self.assertEqual(history, [{"price": 37.9, "previous_price": 42, "observed_at": stamp(1), "source": "card"}])

    def test_shein_price_history_starts_with_the_first_observed_price_then_records_increases(self):
        site = "https://br.shein.com"
        payload = {
            "source_url": site + "/api/productlist/info/get",
            "page_url": site + "/whats-new",
            "payload": {"data": {"products": [{"goods_id": "5501", "goods_name": "Camisa"}]}},
        }
        self.assertEqual(self.client.post("/api/capture", json=payload).json()["new_products"], 1)
        product = payload["payload"]["data"]["products"][0]
        for price, expected in (("R$ 42,90", 0), ("R$ 49,90", 1), ("R$ 49,90", 0)):
            product["sale_price"] = price
            self.assertEqual(self.client.post("/api/capture", json=payload).json()["price_changes"], expected)
        [saved] = self.catalog("price", platform="shein")
        self.assertEqual((saved["price"], saved["price_delta"], saved["capture_count"]), (49.9, 7, 1))
        result = self.client.get(f"/api/products/{saved['id']}/price-history").json()
        self.assertEqual([(p["price"], p["previous_price"]) for p in result["history"]], [(49.9, 42.9), (42.9, None)])

    def test_listing_months_compare_filtered_inventory_and_use_brazilian_dates(self):
        with database.connect() as db:
            db.executemany(
                "INSERT INTO products(shop_id, item_id, title, created_at) VALUES ('12', ?, ?, ?)",
                [
                    ("1", "Caneta precise", "2026-01-01T02:59:59+00:00"),
                    ("2", "Caneta date only", "2026-01-01"),
                    ("3", "Caneta unknown", "invalid"),
                    ("4", "Different product", "2026-02-01"),
                ],
            )
        result = self.client.get("/api/products", params={
            "q": "Caneta", "years": "2025,2026", "months": "2025-12,2026-01", "sort_by": "newest",
        }).json()
        self.assertEqual([item["listed_at_brazil"] for item in result["items"]], [
            "2026-01-01", "2025-12-31T23:59:59",
        ])
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["listing_months"], [
            {"month": "2026-01", "count": 1}, {"month": "2025-12", "count": 1}, {"month": None, "count": 1},
        ])
        december = self.catalog("", years="2025", months="2025-12")
        self.assertEqual([item["item_id"] for item in december], ["1"])

    def test_monthly_prices_preserve_old_evidence_and_record_unchanged_prices(self):
        with database.connect() as db:
            product_id = db.execute(
                """INSERT INTO products(shop_id, item_id, title, price, price_checked_at)
                    VALUES ('12', '99', 'Caneta', 42, '2025-10-20T12:00:00.000000+00:00')"""
            ).lastrowid
            db.execute(
                """INSERT INTO product_price_history(product_id, price, observed_at, source)
                    VALUES (?, 37, '2025-10-01T18:00:00.000000+00:00', 'detail')""", (product_id,),
            )
        path = f"/api/products/{product_id}/price-history"
        self.assertEqual(self.client.get(path).json()["months"][0]["latest_price"], 42)
        payload = {
            "source_url": "https://shopee.com.br" + PAGE_PRODUCT_SOURCE,
            "page_url": "https://shopee.com.br/shop/12",
            "payload": {"items": [{"shopid": 12, "itemid": 99, "name": "Caneta"}]},
        }
        for when, price in [
            ("2026-01-01T02:59:59.999999+00:00", 42),
            ("2026-01-01T03:00:00.000000+00:00", 42),
            ("2026-01-12T12:00:00.000000+00:00", 35),
            ("2026-01-15T12:00:00.000000+00:00", 48),
            ("2026-01-28T12:00:00.000000+00:00", 48),
            ("2026-01-18T12:00:00.000000+00:00", 100),
            ("2026-02-01T12:00:00.000000+00:00", 0),
        ]:
            payload["captured_at"] = when
            payload["payload"]["items"][0]["price_brl"] = price
            self.assertEqual(self.client.post("/api/capture", json=payload).status_code, 200)
        result = self.client.get(path, params={"limit": 1}).json()
        self.assertEqual(len(result["history"]), 1)
        self.assertEqual([(m["month"], m["low"], m["high"], m["latest_price"]) for m in result["months"]], [
            ("2026-01", 35, 48, 48), ("2025-12", 42, 42, 42), ("2025-10", 37, 42, 42),
        ])
        self.assertEqual(result["months"][0]["latest_at"], "2026-01-28T12:00:00.000000+00:00")

    def test_compact_pages_combine_year_and_month_and_load_trends_on_demand(self):
        with database.connect() as db:
            db.executemany(
                """INSERT INTO products(shop_id,item_id,title,created_at,category,raw_json)
                    VALUES ('12',?,?,?,'女装服装',?)""",
                [
                    (str(item), f"Product {item}", stamp, "{}")
                    for item, stamp in [(1, "2026-05-12"), (2, "2025-06-10"), (3, "2025-05-10"), (4, None)]
                ],
            )
            db.execute("""INSERT INTO product_collection_paths(product_id,main_key,sub_key,main_label,sub_label)
                VALUES(2,'shopee:17','17.21','Roupas femininas','Cardigãs')""")
            db.executemany(
                "INSERT INTO product_price_history(product_id,price,observed_at,source) VALUES (2,?,?,'list')",
                [(12, "2025-06-10T12:00:00+00:00"), (15, "2025-07-10T12:00:00+00:00")],
            )
        params = {"compact": True, "listing_periods": "2026,2025-06", "sort_by": "newest"}
        data = self.client.get("/api/products", params=params).json()
        facets = self.client.get("/api/products", params={**params, "facets_only": True}).json()
        self.assertEqual(facets, {key: data[key] for key in
                         ("category_groups", "category_counts", "listing_months", "collection_paths")})
        self.assertEqual([row["item_id"] for row in data["items"]], ["1", "2"])
        self.assertEqual([row["month"] for row in data["listing_months"]], ["2026-05", "2025-06", "2025-05", None])
        self.assertNotIn("raw_json", data["items"][1])
        self.assertNotIn("trend", data["items"][1])
        page = self.client.get("/api/products", params={**params, "include_facets": False, "page_size": 1, "page": 2}).json()
        [item] = page["items"]
        self.assertEqual(item["collection_path_keys"], ["shopee:17", "17.21"])
        self.assertNotIn("listing_months", page)
        trend = self.client.get("/api/products/2/trend").json()["trend"]
        self.assertEqual((trend["kind"], [point[1] for point in trend["points"]]), ("price", [12, 15]))
        self.assertEqual(self.client.get("/api/products/999/trend").status_code, 404)
        unknown = self.client.get("/api/products?listing_periods=unknown").json()
        self.assertEqual([row["item_id"] for row in unknown["items"]], ["4"])
