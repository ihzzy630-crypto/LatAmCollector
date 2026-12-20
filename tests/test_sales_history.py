import json

import pytest
from fastapi.testclient import TestClient

from app import database, main
from app.parser import parse_shopee_products


@pytest.fixture
def client(tmp_path, monkeypatch):
    for module in (database, main):
        monkeypatch.setattr(module, "DB_PATH", tmp_path / "sales.db")
    with TestClient(main.app) as app:
        yield app


def observe(client, minute, counters, refresh=False, item=987654321):
    response = client.post("/api/capture", json={
        "source_url": "https://shopee.com.br/api/v4/search/search_items?keyword=produto",
        "page_url": "https://shopee.com.br/search?keyword=produto",
        "captured_at": f"2025-12-12T18:{minute:02d}:40Z",
        "payload": {"items": [{"item_data": {"itemid": item, "shopid": 12, "name": "Produto",
                                              "item_card_display_sold_count": counters}}]},
        "refresh_products": refresh,
    })
    assert response.status_code == 200
    return response.json()


def test_intraday_retries_partial_counters_out_of_order_and_card(client):
    for minute, qty, monthly in ((1, 0, 12), (3, 9, 10), (3, 9, 10), (2, 5, 12), (4, 11, None)):
        observe(client, minute, {"historical_sold_count": qty, "monthly_sold_count": monthly},
                refresh=minute == 2)
    observe(client, 5, {})
    history = client.get("/api/products/1/sales-history").json()
    assert [(p["value"], p["delta"]) for p in history["historical"]] == [(0,None),(5,5),(9,4),(11,2)]
    assert [(p["value"], p["delta"]) for p in history["monthly"]] == [(12,None),(12,0),(10,-2)]
    with database.connect() as db:
        p = db.execute("SELECT * FROM products").fetchone()
        assert p["historical_sold"] == 11 and p["monthly_sold"] == 10
        assert p["historical_sold_delta"] == 2
        assert db.execute("SELECT count(*) FROM product_sales_observations").fetchone()[0] == 1
        assert db.execute("SELECT source_url FROM capture_events LIMIT 1").fetchone()[0].endswith("search_items")
    for query in ("987654321", "https://shopee.com.br/product/12/987654321?abc=1",
                  "https://shopee.com.br/Produto-i.12.987654321"):
        assert client.get("/api/products", params={"q":query, "discovery":"all"}).json()["total"] == 1
    assert client.get("/api/products", params={"q":"https://shopee.com.br/product/14/987654321"}).json()["total"] == 0
    assert client.get("/api/products/999/sales-history").status_code == 404


def test_legacy_raw_identity_and_same_day_upgrade(client):
    raw = json.dumps({"itemid": 987654321, "shopid": 12, "historical_sold": 81, "monthly_sold": 17})
    with database.connect() as db:
        for item in ("987654321", "222222222"):
            db.execute("""INSERT INTO products(shop_id,item_id,title,historical_sold,monthly_sold,raw_json,imported_at)
                VALUES('12',?,'Produto',81,17,?,'2025-12-12 18:00:00')""", (item, raw))
        db.execute("DROP TABLE product_sales_samples")
        db.execute("""INSERT INTO product_sales_observations VALUES
            (1,'2025-12-12',0,'2025-12-12T18:00:00.000000+00:00',81,'2025-12-12T18:01:00.000000+00:00',83)""")
    database.initialize()
    database.initialize()
    assert client.get("/api/products/2/sales-history").json() == {"historical": [], "monthly": []}
    before = client.get("/api/products/1/sales-history").json()
    assert [p["value"] for p in before["historical"]] == [81,83]
    assert before["monthly"][0]["legacy"]
    observe(client, 2, {"historical_sold_count": 89, "monthly_sold_count": 20})
    observe(client, 3, {"historical_sold_count_text": "100+ sold"})
    after = client.get("/api/products/1/sales-history").json()
    assert [p["value"] for p in after["historical"]] == [81,83,89,100]
    assert after["historical"][-1]["delta"] is None
    assert after["monthly"][-1]["delta"] == 3


def test_real_detail_redraw_between_precise_list_readings(client):
    observe(client, 1, {"historical_sold_count": 1693, "monthly_sold_count": 137})
    # A page redraw either side of a detail response repeats its rounded tier.
    for sec, source in ((36, "card"), (38, "detail"), (39, "card")):
        item = {"shopid": 12, "itemid": 987654321, "name": "Produto"}
        if source == "detail":
            url = "/api/v4/pdp/get_pc"
            payload = {"data": {"item": item, "product_review": {
                "historical_sold_display": "1mil+", "sold_count_display": "1mil+"}}}
        else:
            url = "/__latam_collector_dom__/products"
            payload = {"items": [{**item, "historical_sold_text": "1mil+ Vendidos"}]}
        result = client.post("/api/capture", json={
            "source_url": "https://shopee.com.br" + url,
            "page_url": "https://shopee.com.br/product/12/987654321",
            "captured_at": f"2025-12-12T18:02:{sec}Z", "payload": payload, "refresh_products": True,
        })
        assert result.status_code == 200, result.text
    with database.connect() as db:
        p = db.execute("SELECT * FROM products").fetchone()
        assert (p["historical_sold"], p["monthly_sold"]) == (1693, 137)
    observe(client, 3, {"historical_sold_count": 1738, "monthly_sold_count": 110})
    observe(client, 4, {}, refresh=True)
    readings = client.get("/api/products/1/sales-history").json()
    assert [(p["value"],p["delta"]) for p in readings["historical"]] == [(1693,None),(1000,None),(1738,45)]
    assert readings["historical"][1]["source"] == "detail"
    assert readings["historical"][2]["compared_at"] == readings["historical"][0]["at"]
    assert readings["monthly"][-1]["delta"] == -27
    with database.connect() as db:
        p = db.execute("SELECT * FROM products").fetchone()
        assert (p["historical_sold_delta"], p["monthly_sold_delta"]) == (45, -27)
        assert db.execute("SELECT count(*) FROM product_sales_samples").fetchone()[0] == 7


def test_repeated_exact_values_and_true_zero(client):
    for minute in (1, 2):
        observe(client, minute, {"historical_sold_count": 0, "monthly_sold_count": 0})
    card = client.get("/api/products", params={"discovery":"all","q":"987654321"}).json()["items"][0]
    for metric in ("historical", "monthly"):
        assert card[metric+"_sold_quality"] == "精确"
        points = client.get("/api/products/1/sales-history").json()[metric]
        assert [(p["value"],p["delta"]) for p in points] == [(0,None),(0,0)]


def test_detail_and_listing_counters_separate_and_missing_not_zero():
    data = {"item":{"shop_id":1,"item_id":3}, "product_review": {
            "historical_sold_display":"1.234 vendidos", "sold_count_display":"89 Sold/Month"}}
    row = parse_shopee_products({"data":data})[0]
    assert (row["historical_sold"], row["monthly_sold"], row["historical_sold_estimated"]) == (1234,89,0)
    data["product_meta"] = {"hide_sold_count":True}
    row = parse_shopee_products({"data":data})[0]
    assert not row["_historical_observation"] and not row["_monthly_available"]
    for value in (None, True, -4, "n/a", "300 a 400"):
        p = parse_shopee_products({"items":[{"shopid":1,"itemid":3,"sold":99,
              "item_card_display_sold_count":{"historical_sold_count_text":value}}]})[0]
        assert not p["_historical_observation"]


def test_recheck_keeps_every_reading_and_only_public_list_parameters(client):
    observe(client, 1, {"historical_sold_count": 100, "monthly_sold_count": 18})
    for minute, quantity, monthly in ((2, 110, 17), (3, 115, 17), (4, 128, 20)):
        result = client.post("/api/capture", json={
            "source_url": ("https://shopee.com.br/api/v4/search/search_items"
                           "?match_id=11061742&by=sales&newest=60&limit=60&keyword=discard"),
            "page_url": "https://shopee.com.br/Produtos-cat.11061742",
            "captured_at": f"2025-12-12T18:0{minute}:40Z", "recheck": True,
            "payload": {"items": [
                {"shopid": 12, "itemid": 987654321, "name": "Do not change", "historical_sold": quantity,
                 "monthly_sold": monthly},
                {"shopid": 12, "itemid": 123456789, "name": "Ignore", "historical_sold": 80},
            ]},
        })
        assert result.status_code == 200 and result.json()["checked"] == 1
    history = client.get("/api/products/1/sales-history").json()
    assert [p["delta"] for p in history["historical"]] == [None,10,5,13]
    assert [p["delta"] for p in history["monthly"]] == [None,-1,0,3]
    with database.connect() as db:
        cards = db.execute("SELECT title,historical_sold,monthly_sold FROM products").fetchall()
        assert [tuple(r) for r in cards] == [("Produto",128,20)]
        stored = db.execute("SELECT source_url FROM capture_events ORDER BY id DESC LIMIT 1").fetchone()[0]
        assert stored.endswith("?match_id=11061742&by=sales&newest=60&limit=60")
