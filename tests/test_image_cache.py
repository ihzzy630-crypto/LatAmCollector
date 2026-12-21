import io
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from app import database, image_cache
from app.main import app


class ProductImageTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(database, "DB_PATH", Path(directory) / "catalog.db"))
        database.initialize()
        self.url = "https://down-br.img.susercontent.com/file/test-image"
        with database.connect() as db:
            db.execute("INSERT INTO products(id,platform,item_id,shop_id,title,image_url) VALUES(1,'shopee','1','1','Caneta',?)", (self.url,))
        output = io.BytesIO()
        Image.new("RGB", (1200, 800), "blue").save(output, "JPEG")
        self.download = self.enterContext(patch.object(image_cache, "download", return_value=output.getvalue()))
        self.client = self.enterContext(TestClient(app))

    def test_concurrent_requests_share_one_download_and_cache_display_size(self):
        with ThreadPoolExecutor(max_workers=4) as executor:
            results = list(executor.map(lambda _: image_cache.thumbnail(self.url, 480), range(4)))
        self.assertEqual(self.download.call_count, 1)
        self.assertEqual(len(set(results)), 1)
        with Image.open(io.BytesIO(results[0])) as image:
            self.assertEqual(image.format, "WEBP")
            self.assertEqual(image.size, (480, 320))
        self.assertEqual(image_cache.thumbnail(self.url, 480), results[0])
        self.assertEqual(self.download.call_count, 1)
        self.assertFalse(list(database.DB_PATH.parent.glob("image_cache/*.tmp")))

    def test_small_cards_reuse_previous_cache_and_request_smaller_new_images(self):
        image_cache.thumbnail(self.url, 480)
        response = self.client.get("/api/products/1/image?size=320")
        with Image.open(io.BytesIO(response.content)) as image:
            self.assertEqual(image.size, (320, 213))
        small = self.client.get("/api/products/1/image?size=224")
        with Image.open(io.BytesIO(small.content)) as image:
            self.assertEqual(image.size, (224, 149))
        compact = self.client.get("/api/products/1/image?size=160")
        with Image.open(io.BytesIO(compact.content)) as image:
            self.assertEqual(image.size, (160, 106))
        self.download.assert_called_once()
        image_cache.thumbnail(self.url + "-compact", 160)
        self.download.assert_called_with(self.url + "-compact@resize_w160_nl")
        image_cache.thumbnail(self.url + "-fresh", 320)
        self.download.assert_called_with(self.url + "-fresh@resize_w320_nl")

    def test_image_response_is_cacheable_and_new_image_invalidates_the_browser_cache(self):
        first = self.client.get("/api/products/1/image")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers["content-type"], "image/webp")
        self.assertIn("immutable", first.headers["cache-control"])
        etag = first.headers["etag"]
        self.assertEqual(self.client.get("/api/products/1/image", headers={"If-None-Match": etag}).status_code, 304)
        self.assertEqual(self.download.call_count, 1)
        with database.connect() as db:
            db.execute("UPDATE products SET image_url=? WHERE id=1", (self.url + "-new",))
        renewed = self.client.get("/api/products/1/image", headers={"If-None-Match": etag})
        self.assertEqual(renewed.status_code, 200)
        self.assertNotEqual(renewed.headers["etag"], etag)
        self.assertEqual(self.download.call_count, 2)

    def test_previews_are_optional_bounded_and_cache_only(self):
        import base64
        rows = [{"image_url":self.url}] + [{"image_url":self.url + "-missing"} for _ in range(19)] + [{"image_url":self.url}]
        image_cache.attach_previews(rows)
        self.download.assert_not_called()
        data = image_cache.thumbnail(self.url, 160)
        image_cache.attach_previews(rows)
        self.assertEqual(base64.b64decode(rows[0]["preview"]), data)
        self.assertNotIn("preview", rows[-1])
        self.assertNotIn("preview", rows[1])
        self.download.assert_called_once()
        url = "/api/products?compact=true&include_facets=false"
        self.assertNotIn("preview", self.client.get(url).json()["items"][0])
        self.assertIn("preview", self.client.get(url + "&previews=true").json()["items"][0])

    def test_small_images_hit_memory_without_file_access(self):
        expected = image_cache.thumbnail(self.url, 160)
        with patch.object(Path, "read_bytes", side_effect=AssertionError("disk read")):
            self.assertEqual(image_cache.thumbnail(self.url, 160), expected)
        self.download.assert_called_once()

    def test_listed_url_requires_exact_product_and_version(self):
        image_cache.remember_images([{"id": 1, "image_url": self.url}])
        with patch("app.main.connect", side_effect=AssertionError("database access")):
            response = self.client.get("/api/products/1/image", params={"size":160,"v":self.url})
            self.assertEqual(response.status_code, 200)
        self.assertIsNone(image_cache.listed_url(2, self.url))
        self.assertIsNone(image_cache.listed_url(1, self.url + "-fake"))
        image_cache.remember_images([{"id": 1, "image_url": self.url + "-new"}])
        self.assertIsNone(image_cache.listed_url(1, self.url))

    def test_warm_image_does_not_queue_behind_a_downloader(self):
        expected = image_cache.thumbnail(self.url, 480)
        with patch.object(image_cache, "_locks", []):
            self.assertEqual(image_cache.thumbnail(self.url, 480), expected)
        self.download.assert_called_once()

    def test_download_failure_falls_back_without_caching_a_broken_image(self):
        self.download.side_effect = OSError("CDN unavailable")
        failed = self.client.get("/api/products/1/image", follow_redirects=False)
        self.assertEqual(failed.status_code, 307)
        self.assertEqual(failed.headers["location"], self.url)
        self.assertEqual(failed.headers["cache-control"], "no-store")
        self.assertFalse(list(database.DB_PATH.parent.glob("image_cache/*.webp")))
        self.assertEqual(self.client.get("/api/products/999/image").status_code, 404)
        self.assertEqual(self.client.get("/api/products/1/image?size=9000").status_code, 422)

    def test_only_public_product_cdn_addresses_are_fetched(self):
        for url in ("https://img.ltwebstatic.com/example.jpg", "https://m.media-amazon.com/image", "https://127.0.0.1/image", "http://down-br.img.susercontent.com/file/x",
                    "https://susercontent.com.evil.example/image", "https://user:password@susercontent.com/image"):
            with self.subTest(url=url):
                self.assertFalse(image_cache.supported_url(url))
        for url in (self.url, "https://img.shopeemobile.com/example.jpg"):
            self.assertTrue(image_cache.supported_url(url))
