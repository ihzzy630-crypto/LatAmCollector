import json
from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app import apparel as a, main, database


@pytest.fixture
def client(tmp_path, monkeypatch):
    for module in (main, database):
        monkeypatch.setattr(module, "DB_PATH", tmp_path / "catalog.db")
    with TestClient(main.app) as session:
        yield session


def test_classifier():
    assert a.garment("Blusa Regata Feminina Alça Larga") == "背心"
    assert a.garment("Vestido midi feminino") == "连衣裙"
    assert a.garment("Calça jeans masculina 44") == "长裤"
    assert a.garment("Camiseta infantil algodão") == "T恤"
    for title in ("Saia box", "Kit 2 camisetas", "3 Blusas", "Camiseta + Calça",
                  "Colete boia infantil", "Body splash feminino", "Cabide para vestido",
                  "Saia para mini cupcake", "Conjunto de moletom", "Pijama com short",
                  "Saco organizador para blusa", "VESTIDO PARA BONECA", "Short Doll"):
        assert a.garment(title) in (None, "multi"), title


def insert(db, i, price, units=0, title="Calça jeans", shop="12", estimated=0, platform="shopee", raw=None):
    db.execute("""INSERT INTO products(id,item_id,shop_id,platform,title,price,monthly_sold,
        monthly_sold_estimated,raw_json) VALUES(?,?,?,?,?,?,?,?,?)""",
        (i,str(200+i),shop,platform,title,price,units,estimated,json.dumps(raw)))


def test_price_boundaries_missing_zero_tiers_favorites(client):
    with database.connect() as db:
        for i, price in enumerate([0, -1, 40, 40.01, 39.99, 15, 14.99], 1):
            insert(db, i, price, 100 if i==5 else 0)
        insert(db,8,20,1000,estimated=1,shop="18")
        insert(db,9,28,100,platform="other")
        insert(db,10,29,80,title="Kit com 2 camisetas")
        insert(db,11,29,80,raw={"item_basic":{"price_min":2000000,"price_max":5000000}})
        db.execute("UPDATE products SET monthly_sold_text='0' WHERE id=6")
    api = "/api/radar/apparel"
    r = client.get(api).json()
    s = r["summary"]
    assert (s["count"],s["shops"],s["known"],s["estimated"]) == (4,2,2,1)
    assert (s["typical"],s["units"],s["density"],s["top5"]) == (50,100,20,100)
    assert [x["count"] for x in r["bands"]] == [1,1,1,0,0,1]
    assert r["excluded"]["multi"] == r["excluded"]["variants"] == 1
    assert client.get(api+"?q=calca&band=5").json()["items"][0]["id"] == 5
    assert client.get(api+"?band=1").json()["summary"]["density"] is None
    assert client.get(api+"?band=6").status_code == 422
    assert client.get(api+"?q=%25").json()["summary"]["count"] == 0
    assert client.get(api+"?order=raw_json").status_code == 422
    assert client.patch("/api/products/5",json={"is_favorite":True}).is_success
    assert client.get(api).json()["items"][0]["is_favorite"]
    with database.connect() as db:
        db.execute("UPDATE products SET price=40 WHERE id=5")
    assert client.get(api).json()["summary"]["count"] == 3


def test_monotone_comparable_intervals_and_monthly_timing(client):
    now = datetime.now(a.BR)
    with database.connect() as db:
        for i in range(1,5):
            insert(db,i,25,300,shop=str(i))
        for pid, metric, values in [(1,"historical",[3,8,13]),(2,"historical",[8,4,100]),
                                    (3,"historical",[2,6]),(1,"monthly",[600,900,400])]:
            for j, value in enumerate(reversed(values)):
                stamp = now - timedelta(hours=(6 if pid==3 else 24)*j)
                db.execute("INSERT INTO product_sales_samples VALUES(?,?,?,?,0,'list')",
                           (pid,metric,stamp.isoformat(),value))
        db.execute("INSERT INTO product_sales_samples VALUES(4,'historical',?,10000,1,'legacy')",
                   (now.isoformat(),))
    r=client.get("/api/radar/apparel?order=daily").json()
    assert r["summary"]["units"] == 1300
    assert r["summary"]["comparable"] == r["summary"]["declined"] == 1
    assert r["summary"]["paired"] == 2 and r["summary"]["daily"] == 5
    assert r["items"][0]["gain"] == 10
    assert r["items"][1]["gain"] is None and r["items"][1]["lifetime"] is None
    assert r["items"][2]["daily"] is None and r["items"][2]["gain"] == 4
    row=dict(imported_at=None,monthly_sold=0,monthly_sold_estimated=1)
    a.readings(row,[("monthly","2025-01-01T02:05:00Z",90),("monthly","2025-01-01T01:00:00Z",20)],date(2025,4,1))
    assert row["history"]=={"2024-12":90} and row["units"] is None


def test_fixed_cohort_and_independent_benchmark():
    history={f"{y}-{m:02d}":(2 if m==8 else 1)*y for y in (2024,2025) for m in range(1,13)}
    rows=[{"history":history} for _ in range(10)]
    r=a.trend(rows,date(2026,12,20))
    assert r["cohort"]==10 and r["seasonal"][7]==184.6
    assert r["benchmark"][11]==176.3
    rows[0]={"history":dict(list(history.items())[1:])}
    r=a.trend(rows,date(2026,12,20))
    assert r["cohort"]==9 and not r["seasonal"] and r["months"][0]["count"]==9


def test_shortlist_concentration_and_pagination(client):
    with database.connect() as db:
        for i in range(1,70):
            insert(db,i,20 if i<36 else 30,100,shop=str(i) if i<36 else "1")
    data = client.get("/api/radar/apparel?page=2").json()
    assert data["pages"]==4 and len(data["items"])==20
    assert len(data["shortlist"])==1 and data["shortlist"][0]["band"]==2
    assert data["bands"][4]["top5"]==100
