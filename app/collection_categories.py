from __future__ import annotations

import json
import re
import sqlite3
from typing import NamedTuple
from urllib.parse import unquote, urlparse

from .categories import CATEGORIES, SHOPEE_CATEGORY_IDS, label_key
from .discovery import public_storefront_page

SHOPEE_CATEGORY = re.compile(r"/(?:(?P<slug>[^/]+)-cat\.|category/)(?P<ids>\d+(?:\.\d+){0,7})$", re.I)
SHEIN_CATEGORY = re.compile(r"/(?P<slug>[^/]+)-c-(?P<ids>\d+)\.html$", re.I)
NAVIGATION = {"inicio", "home", "pagina inicial", "shopee", "shein", "shein brasil",
              "new in", "mais recente", "todos", "todas as categorias", "all categories"}
PATH_FIELDS = ("category_path", "categoryPath", "breadcrumbs", "categories",
               "category_name", "categoryName", "cat_name", "catName", "category")


class CollectionPath(NamedTuple):
    main_key: str
    sub_key: str
    main_label: str
    sub_label: str


def clean_label(value: str, title: str = "") -> str:
    name = " ".join(value.split())
    key = label_key(name) if len(name) <= 72 else ""
    return name if (key and key not in NAVIGATION and not key.isdecimal()
                    and key != label_key(title) and not re.search(r"[\[\]{}<>]", name)) else ""


def category_labels(raw: object, title: str = "", depth: int = 0) -> list[str]:
    if depth > 5:
        return []
    if isinstance(raw, str):
        return [label for part in re.split(r"[>»›|]", raw[:600]) if (label := clean_label(part, title))]
    if isinstance(raw, list):
        return [label for part in raw[:8] for label in category_labels(part, title, depth + 1)]
    if isinstance(raw, dict):
        for key in ("path", *PATH_FIELDS, "name", "label", "display_name"):
            if labels := category_labels(raw.get(key), title, depth + 1):
                return labels
    return []


def category_metadata(platform: str, raw_json: str | None, title: str) -> tuple[list[str], list[str]]:
    try:
        raw = json.loads(raw_json or "{}")
    except (ValueError, TypeError, RecursionError):
        return [], []
    if not isinstance(raw, dict):
        return [], []
    nodes = [raw.get(key) for key in ("item_data", "item_basic", "item_card_displayed_asset")] + [raw]
    nodes = [node for node in nodes if isinstance(node, dict)]
    paths = (category_labels(node.get(key), title) for node in nodes for key in PATH_FIELDS)
    ids = []
    if platform == "shopee":
        for node in nodes:
            category = node.get("global_cat")
            if isinstance(category, dict):
                category = category.get("catid")
            if isinstance(category, list) and 1 <= len(category) <= 8:
                candidate = [str(value) for value in category]
                if all(re.fullmatch(r"[0-9]{1,20}", value) for value in candidate):
                    ids = candidate
                    break
    return max(paths, key=len, default=[])[:8], ids


def category_page(platform: str, url: str) -> tuple[str, str] | None:
    if platform not in {"shopee", "shein"} or not public_storefront_page(url, platform):
        return None
    path = urlparse(url).path.rstrip("/")
    match = (SHOPEE_CATEGORY if platform == "shopee" else SHEIN_CATEGORY).fullmatch(path)
    if not match or len(match["ids"]) > 100:
        return None
    return match["ids"], clean_label(unquote(match["slug"] or "").replace("-", " "))


def collection_path(
    platform: str, title: str, raw_json: str | None, page_url: str = "", context: object = (),
    legacy_category: str = "",
) -> CollectionPath | None:
    labels, category_ids = category_metadata(platform, raw_json, title)
    if not labels and legacy_category not in CATEGORIES:
        labels = category_labels(legacy_category, title)
    current = category_page(platform, page_url)
    if current is None:
        if category_ids:
            names = labels if len(labels) == len(category_ids) else [
                SHOPEE_CATEGORY_IDS.get(category, f"类目 {category}") for category in category_ids
            ]
            return CollectionPath(f"{platform}:{category_ids[0]}", ".".join(category_ids) if len(category_ids) > 1 else "",
                                  names[0], " › ".join(names[1:]))
        if not labels:
            return None
        return CollectionPath(f"{platform}:name:{label_key(labels[0])}",
                              " › ".join(map(label_key, labels[1:])), labels[0], " › ".join(labels[1:]))
    ids, slug = current
    trail = {}
    if isinstance(context, list):
        for entry in context[:12]:
            if isinstance(entry, dict) and isinstance(entry.get("url"), str):
                category = category_page(platform, entry["url"])
                name = entry.get("name")
                if category and isinstance(name, str) and (label := clean_label(name, title)):
                    trail[category[0]] = label
    leaf = trail.pop(ids, "") or slug or f"类目 {ids.split('.')[-1]}"
    if platform == "shopee":
        segments = ids.split(".")
        main = segments[0]
        if len(segments) == 1:
            children = labels[1:] if labels and label_key(labels[0]) == label_key(leaf) else []
            return CollectionPath(f"{platform}:{main}", " › ".join(map(label_key, children)), leaf, " › ".join(children))
        root = trail.get(main) or (labels[0] if labels and label_key(labels[-1]) == label_key(leaf) and len(labels) > 1 else "")
        children = [trail.get(".".join(segments[:i]), f"类目 {segments[i - 1]}") for i in range(2, len(segments))]
        return CollectionPath(f"{platform}:{main}", ids, root or f"类目 {main}", " › ".join([*children, leaf]))
    if trail:
        main, root = next(iter(trail.items()))
        return CollectionPath(f"{platform}:{main}", ids, root, " › ".join([*list(trail.values())[1:], leaf]))
    if len(labels) > 1:
        return CollectionPath(f"{platform}:name:{label_key(labels[0])}", ids, labels[0], " › ".join(labels[1:]))
    return CollectionPath(f"{platform}:{ids}", "", leaf, "")


def save_collection_path(db: sqlite3.Connection, product_id: int, path: CollectionPath | None) -> None:
    if path is not None:
        db.execute(
            """INSERT INTO product_collection_paths(product_id, main_key, sub_key, main_label, sub_label)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT(product_id, main_key, sub_key) DO UPDATE SET
                main_label=CASE WHEN excluded.main_label LIKE '类目 %' THEN main_label ELSE excluded.main_label END,
                sub_label=CASE WHEN excluded.sub_label LIKE '%类目 %' AND sub_label NOT LIKE '%类目 %'
                    THEN sub_label ELSE excluded.sub_label END""",
            (product_id, *path),
        )


def collection_facets(db: sqlite3.Connection, catalog: str, where: str, values: list) -> list[dict]:
    rows = db.execute(
        f"""WITH matches AS (
                SELECT c.* FROM {catalog} AS p JOIN product_collection_paths c ON c.product_id=p.id WHERE {where}
            )
            SELECT main_key, '' AS sub_key, '' AS sub_label,
                COALESCE(MAX(CASE WHEN main_label NOT LIKE '类目 %' THEN main_label END), MAX(main_label)) AS label,
                COUNT(DISTINCT product_id) AS count
                FROM matches GROUP BY main_key
            UNION ALL SELECT main_key, sub_key,
                COALESCE(MAX(CASE WHEN sub_label NOT LIKE '%类目 %' THEN sub_label END), MAX(sub_label)), '', COUNT(*)
                FROM matches WHERE sub_key<>'' GROUP BY main_key, sub_key
            ORDER BY count DESC, main_key, sub_key""",
        values,
    ).fetchall()
    facets = {r["main_key"]: {"key": r["main_key"], "label": r["label"], "count": r["count"], "children": []}
              for r in rows if not r["sub_key"]}
    for row in rows:
        if row["sub_key"]:
            facets[row["main_key"]]["children"].append({
                "key": row["sub_key"], "label": row["sub_label"], "count": row["count"],
            })
    return list(facets.values())


def attach_collection_paths(
    db: sqlite3.Connection, items: list[dict], parent: str, child: str,
) -> None:
    if not items:
        return
    ids = {item["id"]: item for item in items}
    placeholders = ",".join("?" for _ in ids)
    for row in db.execute(
        f"""SELECT product_id, main_label, sub_label FROM product_collection_paths
            WHERE product_id IN ({placeholders})
            ORDER BY (main_key=? AND sub_key=?) DESC, (main_key=?) DESC, (sub_key<>'') DESC, main_label, sub_label""",
        [*ids, parent, child, parent],
    ):
        ids[row["product_id"]].setdefault("collection_path", [row["main_label"], *([row["sub_label"]] if row["sub_label"] else [])])
