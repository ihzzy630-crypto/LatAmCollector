"""Cache display-sized public product images beside the local catalog."""

import hashlib
import io
from pathlib import Path
import tempfile
import threading
import time
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

from . import database


MAX_SOURCE_BYTES = 12 * 1024 * 1024
MAX_CACHE_BYTES = 256 * 1024 * 1024
_downloads = threading.BoundedSemaphore(4)
_locks = [threading.Lock() for _ in range(64)]
_maintenance = threading.Lock()
_next_cleanup = 0.0


def supported_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        return (parsed.scheme == "https" and parsed.port in (None, 443) and not parsed.username
                and any(host.endswith("." + domain) or host == domain for domain in (
                    "susercontent.com", "shopeemobile.com", "ltwebstatic.com", "sheincdn.com", "m.media-amazon.com", "images-na.ssl-images-amazon.com",
                )))
    except ValueError:
        return False


def cache_key(url: str, size: int) -> str:
    return hashlib.sha256(f"v1:{size}:{url}".encode()).hexdigest()


class ImageRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, newurl):
        if not supported_url(newurl):
            raise ValueError("Image redirected outside its public CDN")
        return super().redirect_request(request, response, code, message, headers, newurl)


def download(url: str) -> bytes:
    if not supported_url(url):
        raise ValueError("Unsupported image CDN")
    request = Request(url, headers={"User-Agent": "Leida/0.10.35", "Accept": "image/*"})
    with build_opener(ImageRedirect()).open(request, timeout=8) as response:
        content = response.read(MAX_SOURCE_BYTES + 1)
    if len(content) > MAX_SOURCE_BYTES:
        raise ValueError("Image exceeds the thumbnail download limit")
    return content


def _trim_cache(root: Path) -> None:
    try:
        files = []
        for path in root.glob("*.webp"):
            try:
                files.append((path.stat(), path))
            except FileNotFoundError:
                pass
        total = sum(stat.st_size for stat, _ in files)
        for stat, path in sorted(files, key=lambda entry: entry[0].st_mtime):
            if total <= MAX_CACHE_BYTES:
                break
            path.unlink(missing_ok=True)
            total -= stat.st_size
    except OSError:
        # Cached images can always be regenerated if storage is temporarily unavailable.
        pass
    finally:
        _maintenance.release()


def thumbnail(url: str, size: int) -> bytes:
    global _next_cleanup
    if size not in (160, 224, 320, 480) or not supported_url(url):
        raise ValueError("Unsupported thumbnail request")
    root = database.DB_PATH.parent / "image_cache"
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
        _next_cleanup = time.monotonic() + 60
        threading.Thread(target=_trim_cache, args=(root,), daemon=True).start()
    return result
