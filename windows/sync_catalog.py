"""Exchange catalog snapshots through a user-selected private folder."""
from contextlib import closing
from datetime import datetime
from pathlib import Path
import shutil
import sqlite3
import tempfile
import uuid
import zipfile


TABLES = ("products", "reviews", "product_price_history", "product_monthly_prices",
          "product_sales_observations", "product_collection_paths", "collection_category_labels",
          "review_translations", "review_keyword_translations")


def export_catalog(catalog, target):
    with tempfile.TemporaryDirectory() as temp:
        snapshot = Path(temp) / "catalog.db"
        with closing(sqlite3.connect(catalog.as_uri() + "?mode=ro", uri=True)) as db:
            db.execute("ATTACH DATABASE ? AS outgoing", (str(snapshot),))
            with db:
                db.execute("BEGIN")
                for table in TABLES:
                    db.execute(f"CREATE TABLE outgoing.{table} AS SELECT * FROM main.{table}")
        part = target.with_suffix("." + uuid.uuid4().hex + ".tmp")
        try:
            with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED, compresslevel=2) as archive:
                archive.write(snapshot, "catalog.db")
            part.replace(target)
        finally:
            part.unlink(missing_ok=True)


def merge(db):
    for table in TABLES:
        local = {row[1] for row in db.execute(f"PRAGMA main.table_info({table})")}
        remote = {row[1] for row in db.execute(f"PRAGMA incoming.table_info({table})")}
        if not local or local != remote:
            raise ValueError(f"{table} 结构不同，请先将两端升级至同一版本。")
    for table, keys in (("products", "platform,shop_id,item_id"), ("reviews", "platform,review_id")):
        columns = [row[1] for row in db.execute(f"PRAGMA main.table_info({table})") if row[1] != "id"]
        skip = set(keys.split(",")) | {"note", "is_favorite", "category", "category_origin",
               "first_seen_at", "price", "price_checked_at", "price_changed_at", "price_delta",
               "collection_status", "capture_count"}
        updates = [f"{name}=excluded.{name}" for name in columns if name not in skip]
        names = ",".join(columns)
        db.execute(f"""INSERT INTO main.{table} ({names}) SELECT {names} FROM incoming.{table} WHERE platform='shopee'
            ON CONFLICT({keys}) DO UPDATE SET {','.join(updates)}
            WHERE excluded.imported_at > {table}.imported_at""")
    db.execute("""CREATE TEMP TABLE mapping AS SELECT s.id AS old_id, p.id AS new_id
                  FROM incoming.products s JOIN main.products p USING(platform,shop_id,item_id)
                  WHERE s.platform='shopee'""")
    db.execute("CREATE UNIQUE INDEX temp.mapping_old ON mapping(old_id)")
    db.execute("""UPDATE main.products AS p SET
        is_favorite=max(p.is_favorite,s.is_favorite),
        note=CASE WHEN p.note='' THEN s.note ELSE p.note END,
        category=CASE WHEN p.category_origin!='manual' AND s.category_origin='manual' THEN s.category ELSE p.category END,
        category_origin=CASE WHEN s.category_origin='manual' THEN 'manual' ELSE p.category_origin END,
        first_seen_at=coalesce(min(p.first_seen_at,s.first_seen_at),p.first_seen_at,s.first_seen_at),
        capture_count=max(p.capture_count,s.capture_count)
        FROM incoming.products s JOIN mapping m ON m.old_id=s.id WHERE p.id=m.new_id AND
        (s.is_favorite>p.is_favorite OR (p.note='' AND s.note!='') OR
         (p.category_origin!='manual' AND s.category_origin='manual') OR
         s.first_seen_at<coalesce(p.first_seen_at,'9999') OR s.capture_count>p.capture_count)""")
    db.execute("""UPDATE main.products AS p SET price=s.price,price_checked_at=s.price_checked_at,
        price_changed_at=s.price_changed_at,price_delta=s.price_delta
        FROM incoming.products s JOIN mapping m ON m.old_id=s.id
        WHERE p.id=m.new_id AND s.price_checked_at>coalesce(p.price_checked_at,'')""")
    db.execute("""INSERT INTO main.product_price_history(product_id,price,previous_price,observed_at,source)
        SELECT m.new_id,h.price,h.previous_price,h.observed_at,h.source
        FROM incoming.product_price_history h JOIN mapping m ON m.old_id=h.product_id
        WHERE NOT EXISTS (SELECT 1 FROM main.product_price_history x WHERE x.product_id=m.new_id
        AND x.observed_at=h.observed_at AND x.price=h.price AND x.source=h.source)""")
    db.execute("""INSERT INTO main.product_monthly_prices
        SELECT new_id,month,low,high,latest_price,latest_at FROM incoming.product_monthly_prices
        JOIN mapping ON old_id=product_id WHERE true ON CONFLICT(product_id,month) DO UPDATE SET
        low=min(low,excluded.low),high=max(high,excluded.high),
        latest_price=CASE WHEN excluded.latest_at>latest_at THEN excluded.latest_price ELSE latest_price END,
        latest_at=max(latest_at,excluded.latest_at)""")
    db.execute("""INSERT INTO main.product_sales_observations
        SELECT new_id,observed_day,estimated,first_at,first_sold,last_at,last_sold
        FROM incoming.product_sales_observations JOIN mapping ON old_id=product_id WHERE true
        ON CONFLICT(product_id,observed_day,estimated) DO UPDATE SET
        first_sold=CASE WHEN excluded.first_at<first_at THEN excluded.first_sold ELSE first_sold END,
        last_sold=CASE WHEN excluded.last_at>last_at THEN excluded.last_sold ELSE last_sold END,
        first_at=min(first_at,excluded.first_at),last_at=max(last_at,excluded.last_at)""")
    db.execute("""INSERT OR IGNORE INTO main.product_collection_paths
        SELECT new_id,main_key,sub_key,main_label,sub_label FROM incoming.product_collection_paths
        JOIN mapping ON old_id=product_id""")
    db.execute("""INSERT OR IGNORE INTO main.review_translations
        SELECT r.id,t.source_text,t.translated_text FROM incoming.review_translations t
        JOIN incoming.reviews s ON s.id=t.review_id
        JOIN main.reviews r ON r.platform=s.platform AND r.review_id=s.review_id
        WHERE r.comment=t.source_text""")
    for table in ("collection_category_labels", "review_keyword_translations"):
        names = ",".join(row[1] for row in db.execute(f"PRAGMA main.table_info({table})"))
        db.execute(f"INSERT OR IGNORE INTO main.{table} ({names}) SELECT {names} FROM incoming.{table}")
    if db.execute("PRAGMA main.foreign_key_check").fetchone():
        raise ValueError("关联检查失败，已回滚。")


def import_catalog(catalog, package, *, automatic=False):
    with tempfile.TemporaryDirectory() as temp:
        snapshot = Path(temp) / "catalog.db"
        with zipfile.ZipFile(package) as archive, archive.open("catalog.db") as data, snapshot.open("wb") as out:
            shutil.copyfileobj(data, out)
        with closing(sqlite3.connect(catalog.as_uri() + "?mode=rw", uri=True, timeout=30)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("ATTACH DATABASE ? AS incoming", (snapshot.as_uri() + "?mode=ro&immutable=1",))
            if db.execute("PRAGMA incoming.quick_check").fetchone() != ("ok",):
                raise ValueError("同步包不完整")
            backup = catalog.parent / "sync-backups"
            backup.mkdir(exist_ok=True)
            name = datetime.now().strftime("%Y%m%d-%H%M%S-%f.db")
            with closing(sqlite3.connect(backup / name)) as copy:
                db.backup(copy)
            if automatic:
                (backup / name).replace(backup / "before-auto-sync.db")
            with db:
                db.execute("BEGIN IMMEDIATE")
                merge(db)
            return db.execute("SELECT count(*) FROM products").fetchone()[0]


def main():
    from tkinter import Tk, filedialog, messagebox
    root = Tk()
    root.withdraw()
    catalog = Path(r"D:\gpt专用文件\LatAmCollector\data\latam_collector.db")
    if not catalog.is_file():
        path = filedialog.askopenfilename(title="选择本机 Leida 商品库", filetypes=[("Leida", "latam_collector.db")])
        if not path:
            return
        catalog = Path(path)
    folder = filedialog.askdirectory(title="选择两台电脑共用的私人同步文件夹或 U 盘")
    if not folder:
        return
    folder = Path(folder).resolve()
    if any((p / ".git").exists() for p in (folder, *folder.parents)) or folder.is_relative_to(catalog.parent):
        raise ValueError("请选择源码仓库和运行数据库以外的私人文件夹。")
    identity = catalog.parent / "sync-device.txt"
    if not identity.exists():
        identity.write_text(uuid.uuid4().hex, encoding="ascii")
    device = identity.read_text(encoding="ascii").strip()
    target = folder / f"Leida-{uuid.UUID(device).hex}.leida"
    others = [path for path in folder.glob("Leida-*.leida") if path != target]
    if len(others) > 1:
        raise ValueError("发现多个来源。请选择只含两台电脑同步包的专用文件夹。")
    if not messagebox.askokcancel("同步 Leida", f"本机库：{catalog}\n私人目录：{folder}\n"
            f"将合并 {len(others)} 个对端数据包并导出本机商品、评论和历史。请确认目录可信、私有，采集已暂停。"):
        return
    if others:
        count = import_catalog(catalog, others[0])
        print(f"合并完成，本机共 {count} 件商品。")
    print("正在压缩本机商品数据，请勿关闭窗口。")
    export_catalog(catalog, target)
    messagebox.showinfo("同步完成", f"已写入 {target.name}。请等待网盘上传完成后，在另一台电脑运行同步。")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        from tkinter import messagebox
        messagebox.showerror("未完成同步", str(error))
        raise
