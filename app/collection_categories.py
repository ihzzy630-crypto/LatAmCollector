from __future__ import annotations

import json
import re
import sqlite3
from collections import Counter
from typing import NamedTuple
from urllib.parse import unquote, urlparse

from .categories import CATEGORIES, SHOPEE_CATEGORY_IDS, label_key
from .discovery import public_storefront_page

SHOPEE_CATEGORY = re.compile(r"/(?:(?P<slug>[^/]+)-cat\.|category/)(?P<ids>\d+(?:\.\d+){0,7})$", re.I)
SHEIN_CATEGORY = re.compile(r"/(?P<slug>[^/]+)-c-(?P<ids>\d+)\.html$", re.I)
NAVIGATION = {"inicio", "home", "pagina inicial", "shopee", "shein", "shein brasil",
              "new in", "mais recente", "todos", "todas as categorias", "all categories"}
PATH_FIELDS = ("category_path", "categoryPath", "breadcrumbs", "categories",
               "category_name", "categoryName", "cat_name", "catName", "category_names", "categoryNames",
               "category", "global_cat")
PRODUCT_TYPES = tuple((label, re.compile(rf"\b(?:{pattern})\b")) for label, pattern in (
    ("开衫", r"cardigas?|cardigans?|casaquinhos?"),
    ("连衣裙", r"vestidos?|dresses?"),
    ("T 恤", r"camisetas?|t shirts?|tees?"),
    ("衬衫", r"camisas?|shirts?"),
    ("针织衫", r"sueter(?:es)?|sweaters?|pullover(?:s)?|blusas? de trico"),
    ("外套", r"jaquetas?|casacos?|jackets?|coats?|blazers?"),
    ("短裙", r"saias?|skirts?"),
    ("牛仔裤", r"calcas? jeans|jeans"),
    ("长裤", r"calcas?|pants|trousers"),
    ("短裤", r"shorts?|bermudas?"),
    ("上衣", r"blusas?|blouses?|cropped(?:s)?|tops?"),
    ("连体裤", r"macac(?:ao|oes|aquinhos?)|jumpsuits?|rompers?"),
    ("睡衣", r"pijamas?|pajamas?|sleepwear"),
    ("内衣", r"lingerie|sutias?|calcinha(?:s)?|bras?"),
    ("笔记本", r"cadernos?|notebooks?"),
    ("笔和马克笔", r"canetas?|marcadores?|markers?|pens?"),
    ("床品", r"lencois?|lencol|edredons?|fronhas?|bedding"),
    ("锅具", r"panelas?|frigideiras?|cookware"),
    ("保鲜盒和饭盒", r"marmitas?|potes? hermeticos?|caixas? bento"),
    ("手提包", r"bolsas?|handbags?"),
    ("运动鞋", r"tenis|sneakers?"),
    ("耳机", r"fones? de ouvido|headphones?|earbuds?"),
    ("钻机和电动工具", r"furadeiras?|parafusadeiras?|drills?"),
))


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
        for key in ("path", *PATH_FIELDS, "name", "names", "label", "display_name", "display_names", "dname"):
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


def shopee_scopes(parent: str, child: str) -> list[str]:
    root = parent.removeprefix("shopee:")
    if not parent.startswith("shopee:") or not root.isdecimal() or not child.startswith(root + "."):
        return []
    segments = child.split(".")
    if not all(segment.isdecimal() for segment in segments):
        return []
    return ["shopee:" + ".".join(segments[:length]) for length in range(2, len(segments) + 1)]


def remember_label(db: sqlite3.Connection, scope: str, label: str, from_page: bool = False) -> None:
    identifier = scope.split(":")[-1].split(".")[-1]
    if (not label or "类目 " in label or
            (scope.startswith("shopee:") and label == SHOPEE_CATEGORY_IDS.get(identifier))):
        return
    db.execute(
        """INSERT INTO collection_category_labels(scope,label,from_page) VALUES(?,?,?)
           ON CONFLICT(scope) DO UPDATE SET label=excluded.label, from_page=excluded.from_page
           WHERE excluded.from_page >= from_page AND (excluded.label<>label OR excluded.from_page>from_page)""",
        (scope, label, from_page),
    )


def remember_path_labels(db: sqlite3.Connection, path: CollectionPath) -> None:
    remember_label(db, path.main_key, path.main_label)
    if not path.sub_key:
        return
    scopes = shopee_scopes(path.main_key, path.sub_key)
    labels = path.sub_label.split(" › ")
    if scopes and len(scopes) == len(labels):
        for scope, label in zip(scopes, labels):
            remember_label(db, scope, label)
    else:
        remember_label(db, path.main_key + "|" + path.sub_key, path.sub_label)


def remember_category_context(db: sqlite3.Connection, platform: str, page_url: str, context: object) -> None:
    current = category_page(platform, page_url)
    if current is None:
        return
    category_id, slug = current
    if platform == "shopee":
        remember_label(db, f"{platform}:{category_id}", slug)
        root = category_id.split(".")[0]
        for node in category_context_entries(platform, context):
            scope, name = node
            if scope.split(".")[0] == root:
                remember_label(db, f"{platform}:{scope}", name, from_page=True)


def category_context_entries(platform: str, context: object, title: str = ""):
    if isinstance(context, list):
        for entry in context[:64]:
            if isinstance(entry, dict) and isinstance(entry.get("url"), str):
                category = category_page(platform, entry["url"])
                name = entry.get("name")
                if category and isinstance(name, str) and (label := clean_label(name, title)):
                    yield category[0], label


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
    trail = dict(category_context_entries(platform, context, title))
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
        remember_path_labels(db, path)


def content_label(examples: list[dict], parent: bool) -> str:
    if parent:
        groups = Counter(row["category"] for row in examples if row["category"] not in ("", "未分类"))
        if groups:
            return " / ".join(label for label, _ in groups.most_common(2))
    types = Counter()
    for row in examples:
        text = label_key(row["title"][:150])
        candidates = [(match.start(), index, label) for index, (label, pattern) in enumerate(PRODUCT_TYPES)
                      if (match := pattern.search(text))]
        if candidates:
            types[min(candidates)[2]] += 1
    if types:
        return " / ".join(label for label, _ in types.most_common(2))
    title = " ".join(examples[0]["title"].split()) if examples else ""
    return (title[:36] + "…" if len(title) > 36 else title) or "待识别商品类目"


def collection_facets(db: sqlite3.Connection, catalog: str, where: str, values: list) -> list[dict]:
    names = dict(db.execute("SELECT scope, label FROM collection_category_labels"))
    rows = db.execute(
        f"""WITH matches AS (
                SELECT c.main_key, c.sub_key, p.id, p.title, p.category, p.monthly_sold
                    FROM {catalog} AS p JOIN product_collection_paths c ON c.product_id=p.id WHERE {where}
            ), memberships AS (
                SELECT DISTINCT main_key, '' AS sub_key, id, title, category, monthly_sold FROM matches
                UNION ALL SELECT * FROM matches WHERE sub_key<>''
            ), ranked AS (
                SELECT *, ROW_NUMBER() OVER (PARTITION BY main_key, sub_key ORDER BY monthly_sold DESC, id DESC) AS rank
                    FROM memberships
            )
            SELECT main_key, sub_key, COUNT(*) AS count,
                   JSON_GROUP_ARRAY(JSON_OBJECT('title', title, 'category', category)) FILTER (WHERE rank<=8) AS examples
                FROM ranked GROUP BY main_key, sub_key ORDER BY count DESC, main_key, sub_key""",
        values,
    ).fetchall()

    parents = {}
    children = []
    for row in rows:
        parent, child = row["main_key"], row["sub_key"]
        examples = json.loads(row["examples"])
        if child:
            scopes = shopee_scopes(parent, child)
            fragments = [names.get(scope, "") for scope in scopes]
            saved = names.get(parent + "|" + child, "")
            label = saved or " › ".join(fragment for fragment in fragments if fragment)
            named = bool(saved or (fragments and fragments[-1]))
        else:
            label = names.get(parent, "")
            named = bool(label)
        content = "" if named else content_label(examples, not child)
        if content and label:
            label += " › " + content
        elif content:
            label = content
        facet = {
            "key": child or parent, "label": label, "count": row["count"],
            "named": named, "examples": list(dict.fromkeys(row["title"] for row in examples))[:3],
        }
        if child:
            children.append((parent, facet))
        else:
            parents[parent] = {**facet, "children": []}
    for parent, child_facet in children:
        parents[parent]["children"].append(child_facet)
    return list(parents.values())


def attach_collection_paths(
    db: sqlite3.Connection, items: list[dict], parent: str, child: str, facets: list[dict] | None,
) -> None:
    if not items:
        return
    ids = {item["id"]: item for item in items}
    paths = {facet["key"]: (facet, {entry["key"]: entry for entry in facet["children"]}) for facet in facets or []}
    placeholders = ",".join("?" for _ in ids)
    for row in db.execute(
        f"""SELECT product_id, main_key, sub_key FROM product_collection_paths
            WHERE product_id IN ({placeholders})
            ORDER BY (main_key=? AND sub_key=?) DESC, (main_key=?) DESC, (sub_key<>'') DESC, main_label, sub_label""",
        [*ids, parent, child, parent],
    ):
        item = ids[row["product_id"]]
        if "collection_path_keys" in item:
            continue
        item["collection_path_keys"] = [row["main_key"], row["sub_key"]]
        if row["main_key"] not in paths:
            continue
        main, children = paths[row["main_key"]]
        sub = children.get(row["sub_key"])
        item["collection_path"] = [main["label"], *([sub["label"]] if sub else [])]
        item["collection_path_named"] = main["named"] and (sub is None or sub["named"])
