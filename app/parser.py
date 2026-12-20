from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from .categories import classify_product
from .product_dates import BRAZIL_TIME


def _number(value: Any, default: float = 0) -> float:
    if value is None or isinstance(value, bool):
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def sold_from_text(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).casefold().replace("\u00a0", " ")
    match = re.search(r"([0-9][0-9.,]*)\s*(milhões|milhoes|milhão|milhao|mil|mi|k|m)?", text)
    if not match:
        return 0
    raw = match.group(1)
    suffix = match.group(2) or ""
    if "," in raw and "." in raw:
        if raw.rfind(",") > raw.rfind("."):
            raw = raw.replace(".", "").replace(",", ".")
        else:
            raw = raw.replace(",", "")
    elif "," in raw:
        tail = raw.rsplit(",", 1)[1]
        raw = raw.replace(",", ".") if suffix and len(tail) <= 2 else raw.replace(",", "")
    elif "." in raw:
        tail = raw.rsplit(".", 1)[1]
        if not (suffix and len(tail) <= 2):
            raw = raw.replace(".", "")
    number = float(raw)
    if suffix in {"mil", "k"}:
        number *= 1_000
    elif suffix in {"mi", "m", "milhão", "milhao", "milhões", "milhoes"}:
        number *= 1_000_000
    return int(number)


def shopee_money(value: Any) -> float:
    """Shopee APIs normally use 1/100000 BRL, while imports may already be BRL."""
    number = _number(value)
    if abs(number) >= 100_000:
        number /= 100_000
    return round(number, 2)


def timestamp_text(value: Any) -> str | None:
    if isinstance(value, str) and not value.strip().isdigit():
        text = value.strip()
        try:
            return datetime.fromisoformat(text.replace("Z", "+00:00")).isoformat()
        except ValueError:
            return text[:40] or None
    try:
        number = int(value)
        if abs(number) > 10_000_000_000:
            number //= 1000
        return datetime.fromtimestamp(number, tz=BRAZIL_TIME).isoformat()
    except (TypeError, ValueError, OSError):
        return None


def image_url(value: Any) -> str | None:
    """Normalize the different image shapes returned by Shopee list/detail APIs."""
    if not value:
        return None
    if isinstance(value, (list, tuple)):
        for item in value:
            normalized = image_url(item)
            if normalized:
                return normalized
        return None
    if isinstance(value, dict):
        for key in (
            "url", "image_url", "imageUrl", "src", "origin_url", "originUrl",
            "image", "image_id", "imageId", "hash", "md5",
        ):
            if key in value:
                normalized = image_url(value.get(key))
                if normalized:
                    return normalized
        return None
    text = str(value).strip()
    if not text or text.startswith(("data:", "blob:")):
        return None
    if text.startswith("//"):
        return "https:" + text
    if re.match(r"^https?://", text, re.I):
        return text
    if text.startswith("/file/"):
        return "https://down-br.img.susercontent.com" + text
    if text.startswith("file/"):
        text = text[5:]
    return "https://down-br.img.susercontent.com/file/" + text.lstrip("/")


def shopee_product_image(node: dict[str, Any], data: dict[str, Any], asset: dict[str, Any]) -> str | None:
    candidates = (
        asset.get("image"), asset.get("images"), asset.get("image_url"),
        data.get("image"), data.get("images"), data.get("image_url"), data.get("imageUrl"),
        data.get("image_info"), data.get("imageInfo"), data.get("thumbnail"),
        node.get("image"), node.get("images"), node.get("image_url"), node.get("imageUrl"),
    )
    for candidate in candidates:
        normalized = image_url(candidate)
        if normalized:
            return normalized
    return None


def iter_product_nodes(payload: dict[str, Any]) -> Iterable[dict[str, Any]]:
    data = payload.get("data")
    if isinstance(data, dict) and isinstance(data.get("units"), list):
        for unit in data["units"]:
            if isinstance(unit, dict) and isinstance(unit.get("item"), dict):
                yield unit["item"]
    if isinstance(data, dict) and isinstance(data.get("item"), dict):
        yield data["item"]
    if isinstance(data, dict):
        for field in ("items", "products"):
            if isinstance(data.get(field), list):
                for node in data[field]:
                    if isinstance(node, dict):
                        yield node["item"] if isinstance(node.get("item"), dict) else node
        if data.get("itemid") is not None or data.get("item_id") is not None:
            yield data
    if isinstance(payload.get("item"), dict):
        yield payload["item"]
    if isinstance(payload.get("items"), list):
        for node in payload["items"]:
            if isinstance(node, dict):
                yield node["item"] if isinstance(node.get("item"), dict) else node


def first_sale_count(*values: Any) -> int | None:
    for value in values:
        number = _number(value, -1.0)
        if 0 <= number < 2**53 and number.is_integer():
            return int(number)
    return None


_MONTHLY_LABEL = re.compile(r"(?:/|por|per)\s*(?:m[êe]s|month)\b", re.I)
_SOLD_LABEL = re.compile(
    r"\s*(\d{1,11}(?:[.,]\d{1,3}){0,3})\s*(milh[ãõ](?:o|es)|mil|k|mi|m)?\s*(\+)?"
    r"\s*(?:vendid[oa](?:s|\(s\))?|sold)?\s*(?:(?:/|por|per)\s*(?:m[êe]s|month))?\s*", re.I,
)


def _sold_label(value):
    if not isinstance(value, str) or len(value) > 72:
        return None, None
    match = _SOLD_LABEL.fullmatch(value)
    if not match:
        return None, None
    digits, unit, plus = match.groups()
    if not unit and not plus and re.fullmatch(r"[0-9]+(?:[.,][0-9]{3})*", digits):
        return int(re.sub(r"[.,]", "", digits)), value
    return None, value


def shopee_counters(payload, node, data):
    """Read item-specific counters. Never transfer a detail summary to recommended items."""
    body = payload.get("data")
    detail = isinstance(body, dict) and (body.get("item") is node or body is node)
    review = body.get("product_review") if detail else None
    meta = body.get("product_meta") if detail else None
    if isinstance(meta, dict) and meta.get("hide_sold_count"):
        return None, None, None, None
    if not isinstance(review, dict) or review.get("display_global_sold"):
        review = {}
    info = data.get("item_card_display_sold_count") or node.get("item_card_display_sold_count")
    if not isinstance(info, dict):
        info = {}
    total = first_sale_count(info.get("historical_sold_count"), data.get("historical_sold"),
                             data.get("historical_sold_count"), review.get("historical_sold_count"))
    monthly = first_sale_count(info.get("monthly_sold_count"), info.get("local_monthly_sold_count"),
                               data.get("monthly_sold"), data.get("monthly_sold_count"),
                               review.get("monthly_sold_count"))
    total_label = monthly_label = None
    for kind, text in (
        ("historical", info.get("historical_sold_count_text")), ("historical", data.get("historical_sold_text")),
        ("monthly", info.get("monthly_sold_count_text")), ("monthly", info.get("local_monthly_sold_count_text")),
        ("monthly", data.get("monthly_sold_text")), ("historical", review.get("historical_sold_display")),
        ("monthly", review.get("monthly_sold_display")), ("display", info.get("display_sold_count_text")),
        ("display", review.get("sold_count_display")),
    ):
        exact, label = _sold_label(text)
        if not label:
            continue
        monthly_labelled = bool(_MONTHLY_LABEL.search(label))
        if kind == "historical" and monthly_labelled:
            continue
        if kind == "monthly" or monthly_labelled:
            monthly_label = monthly_label or label
            if monthly is None and exact is not None:
                monthly, monthly_label = exact, label
        else:
            total_label = total_label or label
            if total is None and exact is not None:
                total, total_label = exact, label
    return total, total_label, monthly, monthly_label


def parse_shopee_products(payload: dict[str, Any], *, metrics_only=False) -> list[dict[str, Any]]:
    products: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for node in iter_product_nodes(payload):
        data = node.get("item_data") or node.get("item_basic") or node
        if not isinstance(data, dict):
            continue
        asset = node.get("item_card_displayed_asset") or {}
        item_id = data.get("itemid") or data.get("item_id") or node.get("itemid")
        shop_id = data.get("shopid") or data.get("shop_id") or node.get("shopid")
        if item_id is None or shop_id is None:
            continue
        identity = (str(shop_id), str(item_id))
        if identity in seen:
            continue
        seen.add(identity)
        price_info = data.get("item_card_display_price") or {}
        rating_info = data.get("item_rating") or {}
        shop_info = data.get("shop_data") or {}
        title = str(asset.get("name") or data.get("name") or node.get("display_name") or "未命名商品")
        category, category_origin = ("","") if metrics_only else classify_product("shopee", title, node)
        raw_price = price_info.get("price") or (asset.get("display_price") or {}).get("price") or data.get("price") or data.get("price_min")
        historical_raw, historical_text, monthly_raw, monthly_text = shopee_counters(payload, node, data)
        comparable_history = historical_raw is not None or bool(historical_text)
        historical = int(_number(historical_raw)) if historical_raw is not None else sold_from_text(historical_text)
        monthly = int(_number(monthly_raw)) if monthly_raw is not None else sold_from_text(monthly_text)
        counts = rating_info.get("rating_count") or []
        review_count = int(_number(counts[0])) if counts else 0
        created_at = timestamp_text(data.get("ctime"))
        products.append(
            {
                "platform": "shopee",
                "item_id": str(item_id),
                "shop_id": str(shop_id),
                "title": title,
                "category": category,
                "category_origin": category_origin,
                "price": round(_number(data["price_brl"]), 2) if "price_brl" in data else shopee_money(raw_price),
                "historical_sold": historical,
                "monthly_sold": monthly,
                "historical_sold_text": historical_text,
                "monthly_sold_text": monthly_text,
                "historical_sold_estimated": int(historical_raw is None and bool(historical_text)),
                "monthly_sold_estimated": int(monthly_raw is None and bool(monthly_text)),
                "_historical_available": comparable_history,
                "_historical_observation": comparable_history,
                "_monthly_available": monthly_raw is not None or bool(monthly_text),
                "rating": round(_number(rating_info.get("rating_star")), 3),
                "review_count": review_count,
                "created_at": created_at,
                "shop_name": shop_info.get("shop_name") or data.get("shop_name"),
                "shop_location": shop_info.get("shop_location") or asset.get("shop_location"),
                "product_url": f"https://shopee.com.br/product/{shop_id}/{item_id}",
                "image_url": None if metrics_only else shopee_product_image(node, data, asset),
                "raw_json": "" if metrics_only else json.dumps(node, ensure_ascii=False),
            }
        )
    return products


def parse_shopee_reviews(payload: dict[str, Any]) -> list[dict[str, Any]]:
    data = payload.get("data") or {}
    ratings = data.get("ratings") if isinstance(data, dict) else None
    if not isinstance(ratings, list):
        return []
    reviews = []
    for item in ratings:
        if not isinstance(item, dict):
            continue
        review_id = item.get("cmtid") or item.get("rating_id") or item.get("orderid")
        if review_id is None:
            continue
        media_count = len(item.get("images") or []) + len(item.get("videos") or [])
        product_items = item.get("product_items") or []
        variant = ""
        if product_items and isinstance(product_items[0], dict):
            variant = str(product_items[0].get("model_name") or "")
        reviews.append(
            {
                "platform": "shopee",
                "review_id": str(review_id),
                "item_id": str(item.get("itemid") or ""),
                "shop_id": str(item.get("shopid") or ""),
                "rating": int(_number(item.get("rating_star"))),
                "comment": str(item.get("comment") or ""),
                "variant": variant,
                "review_time": timestamp_text(item.get("ctime")),
                "likes": int(_number(item.get("like_count"))),
                "media_count": media_count,
            }
        )
    return reviews


def parse_products(payload: dict[str, Any], platform: str = "shopee") -> list[dict[str, Any]]:
    if platform != "shopee":
        raise ValueError("Only Shopee products are supported")
    return parse_shopee_products(payload)


def parse_reviews(payload: dict[str, Any], platform: str = "shopee") -> list[dict[str, Any]]:
    if platform != "shopee":
        raise ValueError("Only Shopee reviews are supported")
    return parse_shopee_reviews(payload)
