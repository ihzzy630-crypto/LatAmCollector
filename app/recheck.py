"""Build public Shopee links from catalog IDs, without replaying API query strings."""
import re
from urllib.parse import parse_qs, urlsplit
from .database import connect


def plan():
    with connect() as db:
        count = db.execute("SELECT count(*) FROM products WHERE platform='shopee'").fetchone()[0]
        favorites = [f"/product/{shop}/{item}" for shop,item in db.execute(
            "SELECT shop_id,item_id FROM products WHERE is_favorite=1 AND platform='shopee' ORDER BY id")
            if shop.isdigit() and item.isdigit()]
        pages = {}
        if count > 100:
            for (url,) in db.execute("""SELECT source_url FROM capture_events WHERE source_type='SHOPEE 商品列表'
                    AND product_count>0 AND source_url LIKE '%/search_items?%' ORDER BY id DESC LIMIT 12000"""):
                if len(url)>4096:
                    continue
                q = parse_qs(urlsplit(url).query)
                cat, sort, offset, limit = [q.get(k, [""])[0] for k in ("match_id","by","newest","limit")]
                if not (re.fullmatch("[0-9]{4,16}",cat) and sort in ("ctime","sales","pop","relevancy")
                        and re.fullmatch("[0-9]{1,5}",offset) and limit in ("60","50","30","20")):
                    continue
                page, rest = divmod(int(offset), int(limit))
                if not rest and page < 100:
                    sort = "pop" if sort == "relevancy" else sort
                    pages[f"/Produtos-cat.{cat}?sortBy={sort}&page={page}"] = page
    return dict(total=count, days=3 if count>2880 else 1, favorites=favorites,
                pages=sorted(pages, key=pages.get))


def remaining(since: str, after: int = 0, limit: int = 100):
    with connect() as db:
        rows = db.execute("""SELECT id,shop_id,item_id FROM products p
            WHERE id>? AND platform='shopee' AND is_favorite=0
              AND NOT EXISTS (SELECT 1 FROM product_sales_observations o WHERE o.product_id=p.id AND last_at>=?)
              AND NOT EXISTS (SELECT 1 FROM product_monthly_observations o WHERE o.product_id=p.id AND last_at>=?)
            AND shop_id GLOB '[0-9]*' AND shop_id NOT GLOB '*[^0-9]*'
              AND item_id GLOB '[0-9]*' AND item_id NOT GLOB '*[^0-9]*'
            ORDER BY id LIMIT ?""", (after,since,since,max(1,min(limit,100)))).fetchall()
    return [{"id":i,"path":f"/product/{shop}/{item}"} for i,shop,item in rows if shop.isdigit() and item.isdigit()]


def event_source(url):
    """Keep only the four validated category parameters needed for a future public list."""
    parsed = urlsplit(url)
    base = f"https://{parsed.hostname}{parsed.path}"
    if not parsed.path.endswith("/search_items") or len(url) > 4096:
        return base
    q = parse_qs(parsed.query)
    cat, sort, offset, limit = [q.get(k, [""])[0] for k in ("match_id", "by", "newest", "limit")]
    if (re.fullmatch("[0-9]{4,16}", cat) and sort in ("ctime", "sales", "pop", "relevancy")
            and re.fullmatch("[0-9]{1,5}", offset) and limit in ("60", "50", "30", "20")
            and int(offset) % int(limit) == 0 and int(offset) < int(limit)*100):
        return f"{base}?match_id={cat}&by={sort}&newest={offset}&limit={limit}"
    return base
