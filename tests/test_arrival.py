from datetime import date, datetime, timedelta, timezone
from statistics import median

import pytest
from fastapi.testclient import TestClient

from app import arrival, database, main


@pytest.fixture
def client(tmp_path, monkeypatch):
    for module in (database, main):
        monkeypatch.setattr(module, "DB_PATH", tmp_path / "arrival.db")
    with TestClient(main.app) as client:
        yield client


API = "/api/radar/arrival?month=2027-03"
URL = "https://shopee.com.br/api/v4/search/search_items"


def test_washer_material_is_not_inferred_from_finish():
    from app.arrival_groups import classify
    base = "capa maquina de lavar "
    for words, expected in (
        ("impermeavel flanelada com ziper", "洗衣机防护罩"),
        ("pvc abertura superior", "洗衣机罩 · PVC配方待核上开门"),
        ("abertura superior pvc poliester", "洗衣机罩 · PVC+涤纶上开门"),
        ("vinil luxo abertura superior", "洗衣机罩 · Vinil上开门"),
        ("100% pvc abertura superior", "洗衣机罩 · 100% PVC上开门"),
        ("100% pvc com ziper", "洗衣机罩 · 100% PVC开口待核"),
        ("pvc tnt abertura superior", "洗衣机罩 · PVC+无纺布上开门"),
    ):
        assert classify(base+words) == ("家用", expected)
    for words in ("louca", "silicone", "frontal pvc", "adesivo", "painel"):
        assert classify(base+words) is None


def item(pid, name="Regata feminina", price=28, units=150, **other):
    row = dict(itemid=pid, shopid=pid+300, name=name, price=price*100000)
    if units is not None:
        row["monthly_sold"] = units
    return dict(item_data=dict(row, **other))


def test_season_for_moving_months():
    for kind in ("服装", "家用"):
        for m in range(1, 13):
            for observed in (date(2026,12,31), date(2028,2,29), date(2027,m,1)):
                periods = arrival.factors(kind, observed, date(2029,m,1))
                assert 4 <= len(periods) <= 5
                assert all(0 < x < 5 for _, x in periods)
    ratios = arrival.factors("家用",date(2026,12,12),date(2027,3,1))
    assert round(median(x for _,x in ratios)*100,1) == 73.1


def test_empty_and_invalid(client):
    assert client.get("/api/radar/arrival?month=2027-12").json()["months"] == ["2027-12","2028-01"]
    assert client.get(API).json()["groups"] == []
    for bad in ("2027-13", "2027-00", "0000-01", "202712", "9999-12"):
        assert client.get("/api/radar/arrival?month="+bad).status_code == 422
    for bad in ("&group=x", "&shop=abc", "&band=6", "&page=0"):
        assert client.get(API+bad).status_code == 422


def test_one_bag_and_home_scope(client):
    cover = "Kit com 100 Unidades de Tampa De Plástico descartável para alimento"
    items = [item(1, cover, price=11.9, units=99),
             item(2, price=11.9, units=500, shopid=301),
             item(3, "100 Touquinhas Saco Plástico p/cobrir alimentos",price=9.99,units=0),
             item(4, "Tampas plásticas descartáveis para alimentos 100 peças",price=13,units=37,shopid=301),
             item(5, cover,price=10,price_min=1000000,price_max=1100000),
             item(6, cover,price=40,units=10),
             item(7, cover,price=12,tier_variations=[{"options":["100","200"]}]),
             item(8, cover,price=12,models=[{"price":1200000},{"price":1200000}])]
    variants = [cover.replace("100",count) for count in ("200","100 a 300","300/100","100/200/300","2 x 100","100%")]
    variants += ["Touca de banho de plástico descartável para cabelo cozinha 100",
                 "100 toucas TNT descartáveis hospitalar para alimentos",
                 "Kit 100 tampas de silicone elásticas para alimentos",
                 "Kit 100 tampas elásticas reutilizáveis para alimentos",
                 "Kit 1000 Tampas descartáveis de plástico para alimentos"]
    main.import_payload({"items":items+[item(n,v,price=12,units=10000) for n,v in enumerate(variants,30)]},source_url=URL)
    mixed=client.get(API).json()
    assert mixed["info"]["服装"]==1
    data=client.get(API+"&home=true").json()
    assert data["info"]["服装"]==0 and data["info"]["ready"]==3
    assert set(data["benchmark"])=={"家用"}
    assert len(data["groups"])==1 and data["groups"][0]["k"]==3
    assert [r[:3] for r in data["cover"]]==[[9.99,0,0],[11.9,99,0],[13,37,0]]
    assert len(data["peers"])==1 and data["peers"][0]["units"]==136
    detail=client.get(API+"&home=true&shop=301").json()
    assert [r["units"] for r in detail["items"]]==[99,37]
    assert client.get(API+"&home=true&group=背心&band=0").json()["total"]==0
    assert client.get(API).json()["info"]["服装"]==1


def test_price_scope_zero_and_details(client):
    main.import_payload({"items":[item(1), item(2,units=0), item(3,units=None),
        item(4,units=None,monthly_sold_text="1mil+"),
        item(5,price=40), item(6,price=0), item(7,price=39.99),
        item(8,"Capa para máquina de lavar",price=25),
        item(9,"Kit 2 regatas femininas"), item(10,"Regata de natal"), item(11,"Regata infantil"),
        item(12,price_min=2800000,price_max=3300000),item(13,"Guarda-chuva automático",price=33)]},
        source_url=URL)
    data = client.get(API).json()
    assert data["info"]["服装"] == 3 and data["info"]["家用"] == 2
    assert data["info"]["zero"] == 1
    groups = {(g["group"],g["band"]):g for g in data["groups"]}
    a = groups["背心",3]
    assert (a["n"],a["k"],a["p50"],a["sell"]) == (4,2,75,1)
    assert ("洗衣机防护罩",3) in groups and ("自动雨伞",4) in groups and ("背心",5) in groups
    result = client.get(API+"&group=背心&band=3&q=feminina").json()
    assert [r["units"] for r in result["items"]] == [150,0]
    assert all("raw_json" not in r for r in result["items"])


def test_recapture_recomputes_keeps_history_and_drops_mismatch(client):
    now = datetime.now(timezone.utc)-timedelta(minutes=2)
    def capture(n, monthly, total, price=28):
        main.import_payload({"items":[item(1,units=monthly,historical_sold=total,price=price)]},
                            source_url=URL,skip_existing=True,
                            browser_time=(now-timedelta(days=n)).isoformat())
    capture(3,100,800)
    before = client.get(API).json()
    assert before["groups"][0]["p50"] == 100
    capture(2,180,820)
    capture(0,160,860)
    data = client.get(API).json()
    assert data["revision"] != before["revision"]
    g = data["groups"][0]
    assert g["p50"] == 160 and g["daily"] == 20 and g["history"][-1][-1]==160
    assert data["info"]["paired"] == 1
    assert len(client.get("/api/products/1/sales-history").json()["monthly"]) == 3
    main.import_payload({"items":[item(1,price=35,units=None)]},source_url=URL,skip_existing=True)
    assert client.get(API).json()["info"]["ready"] == 0
    main.import_payload({"items":[item(1,price=35,units=70)]},source_url=URL,skip_existing=True)
    assert client.get(API).json()["groups"][0]["p50"] == 70
    main.import_payload({"items":[item(1,price=35,units=70,historical_sold=500)]},source_url=URL,skip_existing=True)
    assert client.get(API).json()["info"]["ready"] == 0


def test_stale_and_tiers_never_count(client):
    captured = datetime.now(timezone.utc)-timedelta(days=32)
    main.import_payload({"items":[item(1),item(2,units=None,monthly_sold_text="2mil+")]},
                        source_url=URL,browser_time=captured.isoformat())
    assert client.get(API).json()["info"]["ready"] == 0


def test_expensive_comparison_is_not_in_portfolio(client):
    main.import_payload({"items":[item(101,"Capa maquina de lavar transparente",price=57.90,
                                      units=2512,historical_sold=13781)]},source_url=URL)
    main.import_payload({"items":[item(101,price=52.90,units=None)]},source_url=URL,skip_existing=True)
    result = client.get(API+"&shop=401&item=101").json()
    assert (result["price"],result["previous"],result["units"]) == (52.9,57.9,2512)
    assert result["changed_after"] and len(result["rates"])==2
    assert client.get(API).json()["info"]["ready"] == 0
    assert "raw_json" not in result
    assert client.get(API+"&item=101").status_code == 422
    assert client.get(API+"&shop=402&item=101").status_code == 404
