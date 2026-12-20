from app.parser import parse_products, sold_from_text


def test_portuguese_sold_text():
    assert sold_from_text("100mil+ Vendido(s)") == 100_000
    assert sold_from_text("1,2mil Vendido/Mês") == 1_200
    assert sold_from_text("1.2k sold") == 1_200
    assert sold_from_text("100.000 Vendido(s)") == 100_000
    assert sold_from_text(None) == 0


def test_minimal_product():
    payload = {
        "items": [{
            "item_data": {
                "itemid": 123,
                "shopid": 456,
                "ctime": 1711062000,
                "item_card_display_price": {"price": 10260000},
                "item_card_display_sold_count": {"historical_sold_count_text": "2mil+ Vendido(s)"},
                "item_rating": {"rating_star": 4.8, "rating_count": [99]},
            },
            "item_card_displayed_asset": {"name": "Parafusadeira 21V"},
        }]
    }
    item = parse_products(payload)[0]
    assert item["price"] == 102.60
    assert item["historical_sold"] == 2_000
    assert item["category"] == "五金工具"
    assert item["created_at"].startswith("2024-")
    assert item["historical_sold_estimated"] == 1


def test_product_detail_payload():
    payload = {
        "data": {
            "itemid": 11,
            "shopid": 22,
            "name": "Kit Ferramentas",
            "price": 4490000,
            "historical_sold": 3200,
            "monthly_sold": 850,
            "ctime": 1733500000,
            "item_rating": {"rating_star": 4.7, "rating_count": [250]},
        }
    }
    item = parse_products(payload)[0]
    assert item["price"] == 44.9
    assert item["historical_sold"] == 3200
    assert item["monthly_sold"] == 850
    assert item["historical_sold_estimated"] == 0


def test_shopee_image_shapes_and_item_basic():
    payload = {
        "data": {
            "items": [{
                "item_basic": {
                    "itemid": 9988,
                    "shopid": 7766,
                    "name": "Produto com imagem",
                    "price": 3290000,
                    "images": [{"md5": "br-11134207-example"}],
                }
            }]
        }
    }
    item = parse_products(payload, "shopee")[0]
    assert item["image_url"] == "https://down-br.img.susercontent.com/file/br-11134207-example"

    payload["data"]["items"][0]["item_basic"]["images"] = ["https://example.com/product.jpg"]
    item = parse_products(payload, "shopee")[0]
    assert item["image_url"] == "https://example.com/product.jpg"
