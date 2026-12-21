"""Cache display-sized public product images beside the local catalog."""

import base64
import hashlib
import io
from pathlib import Path
import tempfile
import threading
import time
from urllib.parse import urlparse
from functools import lru_cache
from collections import OrderedDict
import httpx

from . import database


MAX_SOURCE_BYTES = 12 * 1024 * 1024
MAX_CACHE_BYTES = 256 * 1024 * 1024
_downloads = threading.BoundedSemaphore(6)
_locks = [threading.Lock() for _ in range(64)]
_maintenance = threading.Lock()
_next_cleanup = 0.0


def supported_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        return (parsed.scheme == "https" and parsed.port in (None, 443) and not parsed.username
                and any(host.endswith("." + domain) or host == domain for domain in (
                    "susercontent.com", "shopeemobile.com",
                )))
    except ValueError:
        return False


def cache_key(url: str, size: int) -> str:
    return hashlib.sha256(f"v1:{size}:{url}".encode()).hexdigest()


# Only use URLs returned by the catalog. The browser version is a lookup
# hint, never an arbitrary download target.
_recent = OrderedDict()
_recent_lock = threading.Lock()


def remember_images(items):
    with _recent_lock:
        for item in items:
            if item.get("image_url"):
                key = (database.DB_PATH, item["id"])
                _recent[key] = item["image_url"]
                _recent.move_to_end(key)
        while len(_recent) > 2048:
            _recent.popitem(last=False)


def listed_url(product_id, version):
    with _recent_lock:
        url = _recent.get((database.DB_PATH, product_id))
    return url if url == version else None


_client = httpx.Client(timeout=5, limits=httpx.Limits(max_connections=6, max_keepalive_connections=6,
                                                      keepalive_expiry=30),
                       headers={"User-Agent": "Leida/0.10.47", "Accept": "image/*"})


def download(url: str) -> bytes:
    try:
        for _ in range(4):
            if not supported_url(url):
                raise ValueError("Unsupported image CDN")
            with _client.stream("GET", url, follow_redirects=False) as response:
                if response.is_redirect and response.next_request:
                    url = str(response.next_request.url)
                    continue
                response.raise_for_status()
                content = bytearray()
                for chunk in response.iter_bytes(65536):
                    if len(content) + len(chunk) > MAX_SOURCE_BYTES:
                        raise ValueError("Image exceeds the thumbnail download limit")
                    content.extend(chunk)
                return bytes(content)
    except httpx.HTTPError as error:
        raise OSError("Image download failed") from error
    raise ValueError("Too many image redirects")


def _trim_cache(root: Path) -> None:
    try:
        files = []
        for path in root.glob("*.webp"):
            try:
                files.append((path.stat(), path))
            except FileNotFoundError:
                pass
        total = sum(stat.st_size for stat, _ in files)
        if total <= MAX_CACHE_BYTES:
            return
        for stat, path in sorted(files, key=lambda entry: entry[0].st_mtime):
            if total <= MAX_CACHE_BYTES * 0.9:
                break
            path.unlink(missing_ok=True)
            total -= stat.st_size
    except OSError:
        # Cached images can always be regenerated if storage is temporarily unavailable.
        pass
    finally:
        _maintenance.release()


def thumbnail(url: str, size: int) -> bytes:
    if size not in (160, 224, 320, 480) or not supported_url(url):
        raise ValueError("Unsupported thumbnail request")
    root = database.DB_PATH.parent / "image_cache"
    return (_small if size == 160 else _load)(root, url, size)


@lru_cache(maxsize=512)
def _small(root, url, size):
    return _load(root, url, size)


def _load(root, url, size):
    global _next_cleanup
    key = cache_key(url, size)
    path = root / (key + ".webp")
    # A complete file is published by atomic replacement. Hits need no lock
    # and must not queue behind unrelated CDN downloads on the same stripe.
    try:
        return path.read_bytes()
    except FileNotFoundError:
        pass
    with _locks[int(key[:8], 16) % len(_locks)]:
        try:
            return path.read_bytes()
        except FileNotFoundError:
            pass
        if not _downloads.acquire(timeout=8):
            raise TimeoutError("Image downloads are busy")
        try:
            parsed = urlparse(url)
            # Reuse thumbnails from earlier installations without another CDN request.
            content = None
            for larger in (224, 320, 480):
                if larger <= size:
                    continue
                try:
                    content = (root / (cache_key(url, larger) + ".webp")).read_bytes()
                    break
                except FileNotFoundError:
                    pass
            if content is None:
                source = url
                if parsed.hostname.endswith(".susercontent.com") and parsed.path.startswith("/file/"):
                    source = parsed._replace(path=parsed.path.split("@", 1)[0] + f"@resize_w{size}_nl").geturl()
                content = download(source)
            from PIL import Image, ImageOps

            try:
                with Image.open(io.BytesIO(content)) as image:
                    if image.width * image.height > 24_000_000:
                        raise ValueError("Image dimensions exceed the thumbnail limit")
                    image = ImageOps.exif_transpose(image)
                    image.thumbnail((size, size), Image.Resampling.LANCZOS)
                    image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                    output = io.BytesIO()
                    if size == 160:
                        image.save(output, "WEBP", quality=65, method=2)
                    else:
                        image.save(output, "WEBP", quality=82, method=4)
            except Image.DecompressionBombError as error:
                raise ValueError("Image dimensions exceed the thumbnail limit") from error
            result = output.getvalue()
            root.mkdir(parents=True, exist_ok=True)
            temp_path = None
            try:
                with tempfile.NamedTemporaryFile(dir=root, suffix=".tmp", delete=False) as temporary:
                    temp_path = Path(temporary.name)
                    temporary.write(result)
                temp_path.replace(path)
            finally:
                if temp_path is not None:
                    temp_path.unlink(missing_ok=True)
        finally:
            _downloads.release()
    if time.monotonic() >= _next_cleanup and _maintenance.acquire(blocking=False):
        _next_cleanup = time.monotonic() + 900
        threading.Thread(target=_trim_cache, args=(root,), daemon=True).start()
    return result

@lru_cache(maxsize=512)
def _preview(path):
    with path.open("rb") as f:
        data = f.read(24 * 1024 + 1)
    if (len(data) > 24 * 1024 or data[:4] != b"RIFF" or data[8:12] != b"WEBP"
            or int.from_bytes(data[4:8], "little") + 8 != len(data)):
        raise ValueError("Invalid or oversized preview")
    return base64.b64encode(data).decode("ascii")


def attach_previews(items):
    """Batch first-screen disk hits only. Never start network work on the list request."""
    root = database.DB_PATH.parent / "image_cache"
    deadline = time.monotonic() + 0.012
    remaining = 128 * 1024
    for item in items[:20]:
        if time.monotonic() >= deadline or remaining <= 0:
            break
        url = item.get("image_url")
        if not url or not supported_url(url):
            continue
        path = root / (cache_key(url, 160) + ".webp")
        try:
            encoded = _preview(path)
        except (OSError, ValueError):
            continue
        if len(encoded) <= remaining:
            item["preview"] = encoded
            remaining -= len(encoded)
