from __future__ import annotations

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import database
from app.categories import CATEGORIES, classify_product
from app.main import app


class ClassificationTests(unittest.TestCase):
    def test_shein_titles_placeholders_and_breadcrumbs(self):
        candidates = (
            ("Gancho de Parede para Chaves e Bolsas", "[goods_name] | SHEIN Brasil", "家居百货"),
            ("Caixa Bento, utensílio e presente de Natal", "Início > New In", "厨房餐饮"),
            ("Luz de Projeção de Natal LED", "Início > Casa e cozinha", "节庆装饰"),
            ("Capas de Almofada Decorativas de Natal", "Capas de Almofada Decorativas de Natal", "节庆装饰"),
            ("Tapete de Banho Oval, ideal para cozinha", "Início > Casa e cozinha", "家居百货"),
            ("Kit 24 Canetas Marcadoras", "Início > Papelaria > Escrita e Correção", "文具办公"),
            ("Produto Variado", "[goods_name] | SHEIN Brasil", "未分类"),
        )
        for title, label, expected in candidates:
            with self.subTest(title=title):
                actual, _ = classify_product("shein", title, {"category_name": label})
                self.assertEqual(actual, expected)

    def test_shopee_source_category_overrides_a_generic_title(self):
        raw = {"item_data": {"global_cat": {"catid": [100636, 100715, 101191]}}}
        self.assertEqual(classify_product("shopee", "Kit azul em caixa", raw), ("五金工具", "platform"))
        self.assertEqual(classify_product("shein", "Kit azul em caixa", raw), ("未分类", "unknown"))


class CategoryApiTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(database, "DB_PATH", Path(directory) / "catalog.db"))
        database.initialize()
        with database.connect() as db:
            # Recreate the form of this table used before category metadata was added.
            db.execute("ALTER TABLE products DROP COLUMN category_origin")
            db.executemany(
                """INSERT INTO products(platform,item_id,shop_id,title,category,price,monthly_sold,
                                        image_url,raw_json,is_favorite,note,capture_count)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                [
                    ("shein", "111", "shein", "Caixa Bento", "Caixa Bento, presente de Natal", 46, 0,
                     "https://img.ltwebstatic.com/test.jpg", '{"category_name":"Início > New In"}', 1, "候选", 7),
                    ("shein", "222", "shein", "Cortina de porta de Natal", "Cortina de porta de Natal", 45, 0,
                     None, '{"categoryName":"Casa e cozinha"}', 0, "", 1),
                    ("shopee", "333", "444", "Kit 60 Canetas Marcadoras", "未分类", 39, 1200,
                     None, "{malformed", 0, "", 1),
                    ("shopee", "555", "444", "Lápis de cor", "未分类", 10, 10, None, "", 0, "", 1),
                ],
            )
        self.client = self.enterContext(TestClient(app))

    def test_on_demand_filters_preserve_totals_and_months(self):
        params = {"include_collection_paths": False, "facets_only": True, "min_price": 32}
        full = self.client.get("/api/products", params=params).json()
        self.assertIn("listing_months", full)
        self.assertEqual(sum(row["count"] for row in full["listing_months"]), 3)
        light = self.client.get("/api/products", params={**params, "include_listing_months": False}).json()
        self.assertEqual(light, {k: v for k, v in full.items() if k != "listing_months"})

    def test_location_only_options_keep_platform_scope(self):
        with database.connect() as db:
            db.execute("UPDATE products SET shop_location=CASE platform WHEN 'shein' THEN 'SP' ELSE 'RJ' END")
        for platform, expected in [("", ["RJ", "SP"]), ("shein", ["SP"]), ("shopee", ["RJ"])]:
            params = {"platform": platform, "locations_only": True}
            result = self.client.get("/api/product-options", params=params)
            self.assertEqual(result.json(), {"locations": expected})

    def test_dashboard_omits_raw_payload_only_on_compact_request(self):
        with database.connect() as db:
            db.execute("UPDATE products SET monthly_sold_delta=3 WHERE item_id='111'")
            db.execute("UPDATE products SET price_delta=-2 WHERE item_id='333'")
        full = self.client.get("/api/analytics").json()
        light = self.client.get("/api/analytics?compact=true").json()
        for key in ["categories", "sales_quality"]:
            self.assertEqual(full[key], light[key])
        self.assertEqual(len(light["movers"]), 2)
        for detail, card in zip(full["movers"], light["movers"]):
            self.assertIn("raw_json", detail)
            self.assertNotIn("raw_json", card)
            self.assertEqual(card, {k: detail[k] for k in card})
            self.assertIn("image_url", card)
            self.assertIn("monthly_sold_delta", card)

    def test_backfill_preserves_saved_product_fields_and_aligns_facets(self):
        response = self.client.get(
            "/api/products",
            params={"platform": "shein", "min_price": "40", "category": "厨房餐饮"},
        ).json()
        self.assertEqual(response["total"], 1)
        self.assertEqual(response["category_counts"], {"厨房餐饮": 1, "节庆装饰": 1})
        item = response["items"][0]
        self.assertEqual(item["category"], "厨房餐饮")
        self.assertEqual(item["category_origin"], "title")
        self.assertEqual((item["is_favorite"], item["note"], item["capture_count"]), (1, "候选", 7))
        self.assertTrue(item["image_url"].endswith("test.jpg"))
        options = self.client.get("/api/product-options?platform=shopee").json()
        self.assertEqual(options["category_counts"], {"文具办公": 2})
        self.assertTrue(all(label in CATEGORIES for label in options["categories"]))
        priced = self.client.get("/api/products?platform=shopee&min_price=32&min_sales=1000").json()
        self.assertEqual(priced["category_counts"], {"文具办公": 1})

    def test_manual_category_survives_capture_and_can_return_to_auto(self):
        url = "/api/products/1"
        self.assertEqual(self.client.patch(url, json={"category": "自定义长标题"}).status_code, 400)
        self.assertEqual(self.client.patch(url, json={"category": "收纳清洁"}).status_code, 200)
        payload = {
            "latam_collector": {"platform": "shein"},
            "data": {"products": [{"goods_id": 111, "goods_name": "Caixa Bento", "category_name": "Cozinha e jantar"}]},
        }
        self.assertEqual(self.client.post("/api/import/json", json=payload).status_code, 200)
        database.normalize_existing_categories()
        selected = self.client.get("/api/products?category=收纳清洁").json()["items"][0]
        self.assertEqual(selected["category_origin"], "manual")
        self.assertEqual(self.client.patch(url, json={"category": None}).status_code, 200)
        restored = self.client.get("/api/products?category=厨房餐饮").json()["items"][0]
        self.assertEqual(restored["category_origin"], "platform")
        self.assertEqual(restored["id"], selected["id"])
        self.assertEqual(restored["note"], "候选")
        self.assertIn("厨房餐饮", self.client.get("/api/export/products.csv").text)

    def test_upgrade_extracts_real_historical_breadcrumb_without_using_product_title(self):
        with database.connect() as db:
            db.execute("DROP TABLE product_collection_paths")
            db.execute("PRAGMA user_version=0")
            db.execute("UPDATE products SET raw_json=? WHERE id=1", (
                json.dumps({"breadcrumbs": "Início > Casa e cozinha > Utensílios de cozinha > Potes"}),
            ))
            db.execute("UPDATE products SET raw_json=? WHERE id=2", (
                json.dumps({"category_name": "Cortina de porta de Natal"}),
            ))
        database.initialize()
        database.initialize()
        data = self.client.get("/api/products?platform=shein").json()
        parent, = data["collection_paths"]
        self.assertEqual(parent["label"], "Casa e cozinha")
        child, = parent["children"]
        self.assertEqual((child["label"], child["count"]), ("Utensílios de cozinha › Potes", 1))
        matching = self.client.get("/api/products", params={
            "collection_parent": parent["key"], "collection_child": child["key"],
        }).json()
        [item] = matching["items"]
        self.assertEqual(item["collection_path"], [parent["label"], child["label"]])
        self.assertEqual((item["id"], item["is_favorite"], item["note"]), (1, 1, "候选"))

    def test_collection_siblings_are_distinct_and_share_one_product(self):
        base = "https://shopee.com.br/"
        for name, cat_id, items in (
            ("Cadernos", 99902, ["700", "701"]),
            ("Canetas", 99903, ["700"]),
        ):
            result = self.client.post("/api/capture", json={
                "source_url": base + "api/v4/search/search_items",
                "page_url": base + f"{name}-cat.99901.{cat_id}?sortBy=ctime",
                "category_context": [
                    {"url": base + "Papelaria-cat.99901", "name": "Papelaria"},
                    {"url": base + "Jardim-cat.32100", "name": "Jardim"},
                ],
                "payload": {"items": [
                    {"itemid": item, "shopid": 55, "name": f"Produto {item}", "price_brl": 43}
                    for item in items
                ]},
            })
            self.assertEqual(result.status_code, 200)
        data = self.client.get("/api/products?collection_parent=shopee:99901").json()
        self.assertEqual(data["total"], 2)
        [parent] = data["collection_paths"]
        self.assertEqual((parent["count"], parent["label"]), (2, "Papelaria"))
        self.assertEqual([(child["label"], child["count"]) for child in parent["children"]], [
            ("Cadernos", 2), ("Canetas", 1),
        ])
        data = self.client.get("/api/products?collection_parent=shopee:99901&collection_child=99901.99903").json()
        [product] = data["items"]
        self.assertEqual(product["collection_path"], ["Papelaria", "Canetas"])
        self.assertEqual(product["capture_count"], 1)

    def test_shein_captured_subcategory_uses_matching_platform_breadcrumb(self):
        base = "https://br.shein.com/"
        payload = {
            "source_url": base + "api/productlist/info/get",
            "page_url": base + "Cardigas-c-2219.html",
            "category_context": [
                {"url": "https://example.com/Other-c-32.html", "name": "Other"},
                {"url": base + "Roupas-Femininas-c-2030.html", "name": "Roupas Femininas"},
                {"url": base + "Cardigas-c-2219.html", "name": "Cardigãs"},
            ],
            "payload": {"data": {"products": [{"goods_id": "9911", "goods_name": "Cardigã vermelho", "sale_price": 44}]}},
        }
        self.assertEqual(self.client.post("/api/capture", json=payload).status_code, 200)
        items = self.client.get("/api/products?collection_parent=shein:2030&collection_child=2219").json()["items"]
        self.assertEqual([item["collection_path"] for item in items], [["Roupas Femininas", "Cardigãs"]])

    def test_id_only_inventory_is_hidden_until_named_and_reuses_names_across_filters(self):
        with database.connect() as db:
            db.executemany(
                """INSERT INTO products(item_id, shop_id, title, category, price, raw_json)
                   VALUES (?, '12', ?, '女装服装', ?, ?)""",
                [
                    ("5551", "Women's Plus Size Cardigan Blouse", 32,
                     '{"global_cat":{"catid":[100017,91001]}}'),
                    ("5552", "Camiseta feminina de algodão", 35,
                     '{"global_cat":{"catid":[100017,91002]}}'),
                ],
            )
            db.execute("PRAGMA user_version=0")
        database.initialize()
        filters = {"platform": "shopee", "category": "女装服装", "min_price": 31}
        before = self.client.get("/api/products", params=filters).json()
        self.assertEqual((before["collection_paths"], before["total"]), ([], 2))

        base = "https://shopee.com.br/"
        response = self.client.post("/api/capture", json={
            "source_url": base + "api/v4/search/search_items",
            "page_url": base + "Cardigas-cat.100017.91001",
            "category_context": [
                {"url": base + "Roupas-Femininas-cat.100017", "name": "Roupas Femininas"},
                {"url": base + "Cardigas-cat.100017.91001", "name": "Cardigãs"},
                {"url": base + "Camisetas-cat.100017.91002", "name": "Camisetas"},
            ],
            "payload": {"items": [{"itemid": 5553, "shopid": 12, "name": "Cardigã em oferta", "price_brl": 20}]},
        })
        self.assertEqual(response.status_code, 200)
        data = self.client.get("/api/products", params={**filters, "collection_parent": "shopee:100017",
                                                        "collection_child": "100017.91002"}).json()
        [parent] = data["collection_paths"]
        self.assertEqual((parent["label"], parent["named"], parent["count"]), ("Roupas Femininas", True, 2))
        self.assertEqual([(c["label"], c["named"]) for c in parent["children"]], [
            ("Cardigãs", True), ("Camisetas", True),
        ])
        [item] = data["items"]
        self.assertEqual(item["collection_path"], ["Roupas Femininas", "Camisetas"])
        self.assertTrue(item["collection_path_named"])

    def test_upgrade_hides_stale_title_labels_and_same_named_children_keep_separate_members(self):
        with database.connect() as db:
            db.execute("PRAGMA user_version=2")
            db.executemany(
                """INSERT INTO products(item_id,shop_id,title,category,raw_json)
                   VALUES (?, '12', ?, '家居百货', ?)""",
                [
                    ("8001", "Kit 4 Capa De Cadeira Malha com Elástico", '{"category_name":"Kit 4 Capa De Cadeira Malha"}'),
                    ("8002", "Capa de linho", '{"global_cat":{"catid":[8000,8002],"names":["Decoração","Capas"]}}'),
                    ("8003", "Capa de algodão", '{"global_cat":{"catid":[8000,8003],"names":["Decoração","Capas"]}}'),
                ],
            )
            product_id = db.execute("SELECT id FROM products WHERE item_id='8001'").fetchone()[0]
            db.execute("UPDATE products SET is_favorite=1,note='保留' WHERE id=?", (product_id,))
            db.execute("""INSERT INTO product_collection_paths(product_id,main_key,sub_key,main_label,sub_label)
                VALUES (?,'shopee:8000','8000.8001','Decoração','Kit 4 Capa De Cadeira Malha')""", (product_id,))
            db.execute("""INSERT INTO collection_category_labels(scope,label,from_page)
                VALUES ('shopee:8000.8001','Kit 4 Capa De Cadeira Malha',0)""")
            db.execute("ALTER TABLE collection_category_labels DROP COLUMN verified")
        database.initialize()
        data = self.client.get("/api/products?category=家居百货").json()
        [parent] = data["collection_paths"]
        self.assertEqual(parent["count"], 3)
        self.assertEqual([(c["key"], c["label"], c["count"]) for c in parent["children"]], [
            ("8000.8002", "Capas", 1), ("8000.8003", "Capas", 1),
        ])
        for key, item_id in [("8000.8002", "8002"), ("8000.8003", "8003")]:
            match = self.client.get("/api/products", params={"collection_parent": parent["key"], "collection_child": key}).json()
            self.assertEqual([item["item_id"] for item in match["items"]], [item_id])
        previous = next(item for item in data["items"] if item["item_id"] == "8001")
        self.assertEqual((previous["note"], previous["is_favorite"], previous["collection_path"]), ("保留", 1, ["Decoração"]))
