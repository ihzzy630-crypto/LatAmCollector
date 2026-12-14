from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from fastapi.testclient import TestClient
from app import database
from app.main import app


class AmazonTests(TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(database, "DB_PATH", folder / "test.db"))
        database.initialize()
        self.client = self.enterContext(TestClient(app))
        self.row = dict(asin="B012345678", title="Caneta azul", currency="BRL", price=35.90,
                        image="https://m.media-amazon.com/images/I/x.jpg", monthly=100, reviews=432, rating=4.6)
        self.data = dict(source_url="https://www.amazon.com.br/__leida__/amazon/public",
                         page_url="https://www.amazon.com.br/s?k=caneta",payload={"items":[self.row,self.row]})

    def test_capture(self):
        r = self.client.post("/api/capture", json=self.data)
        self.assertEqual(r.status_code,200,r.text)
        self.assertEqual(r.json()["new_products"],1)
        self.row.update(price=39.90, monthly=0, reviews=0)
        self.assertEqual(self.client.post("/api/capture",json=self.data).json()["new_products"],0)
        items = self.client.get("/api/products?platform=amazon_br&q=b012345678&compact=true").json()["items"]
        self.assertEqual(len(items),1)
        self.assertEqual((items[0]["price"],items[0]["monthly_sold"],items[0]["review_count"]),(39.90,100,432))

        url = f"/api/products/{items[0]['id']}/price-history"
        badges = self.client.get(url).json()["badges"]
        self.assertEqual([b["threshold"] for b in badges], [100])
        self.row.update(monthly=500)
        self.client.post("/api/capture",json=self.data)
        self.assertEqual([b["threshold"] for b in self.client.get(url).json()["badges"]], [500])

    def test_bsr(self):
        self.data["page_url"]="https://www.amazon.com.br/gp/bestsellers/fashion/17681969011"
        self.data["payload"]={"board":"Feminino","items":[dict(self.row,rank=1),dict(self.row,asin="B012345679",rank=2)]}
        self.assertEqual(self.client.post("/api/capture",json=self.data).status_code,200)
        self.data["page_url"]="https://www.amazon.com.br/gp/bestsellers/fashion"
        self.data["payload"]={"board":"Moda","items":[dict(self.row,rank=9)]}
        self.assertEqual(self.client.post("/api/capture",json=self.data).status_code,200)
        url="/api/products?platform=amazon_bsr:fashion/17681969011&sort_by=bsr&compact=true"
        data=self.client.get(url).json()
        self.assertEqual([i["bsr"][0]["position"] for i in data["items"]],[1,2])
        self.assertEqual(len(data["boards"]),2)
        self.assertEqual(data["items"][0]["monthly_sold"],100)
        self.data["page_url"]="https://www.amazon.com.br/gp/bestsellers/fashion/17681969011"
        self.data["payload"]={"board":"Feminino","items":[dict(self.row,asin="B012345670",rank=1)]}
        self.assertEqual(self.client.post("/api/capture",json=self.data).status_code,200)
        items=self.client.get(url).json()["items"]
        self.assertEqual([i["item_id"] for i in items], ["B012345670","B012345679"])
        self.data["payload"]["items"][0]["rank"]=0
        self.assertEqual(self.client.post("/api/capture",json=self.data).status_code,400)

    def test_invalid(self):
        for page in ["https://www.amazon.com.br/orders","https://amazon.com/s?k=x","https://amazon.com.br.fake.com/s"]:
            self.assertEqual(self.client.post("/api/capture",json={**self.data,"page_url":page}).status_code,400)
        self.row["currency"]="USD"
        self.assertEqual(self.client.post("/api/capture",json=self.data).status_code,400)
