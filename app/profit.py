"""Read saved values only. Never execute workbook formulas or store the file."""
from io import BytesIO
from zipfile import ZipFile
from openpyxl import load_workbook


def read_costs(data):
    with ZipFile(BytesIO(data)) as archive:
        if sum(i.file_size for i in archive.infolist()) > 40_000_000:
            raise ValueError("文件解压后过大")
    book = load_workbook(BytesIO(data), data_only=True, read_only=True, keep_links=False)
    items = []
    try:
        for name in ("纺织品", "普货"):
            if name not in book.sheetnames:
                continue
            sheet = book[name]
            shift = int(name == "纺织品")
            if sheet["G1"].value != "定价" or sheet.cell(1, 20 + shift).value != "内陆运费":
                raise ValueError("列位置不符合模板")
            for i, row in enumerate(sheet.iter_rows(min_row=2, max_col=33, max_row=min(sheet.max_row or 5000, 5000), values_only=True), 2):
                price = row[6]
                if not isinstance(price, (float, int)) or price <= 0:
                    continue
                inland, cbm, sea, logistics, warehouse, service, *fees = row[19+shift:31+shift]
                rates = [round(x * 100 / price, 8) for x in fees]
                unit, qty, _, pack, length, width, height = row[10:17]
                # A few rows have a manually entered freight cost or omit platform commission.
                computed = length*width*height/1e6*.8*cbm*1.03/pack if pack and length and width and height else None
                override = sea if computed is None or abs(computed-sea) > 1e-6 else ""
                total = unit*qty*.8 + logistics + warehouse + service + sum(fees) + (0 if shift else inland)
                if fees[0] and abs(total - fees[0] - row[7]) < 1e-6:
                    rates[0] = 0
                items.append(dict(kind=name, label=f"{name} · 第{i}行 · {row[2] or ''} {row[3] or ''}",
                                  price=price, unit=unit, qty=qty, pack=pack, length=length, width=width,
                                  height=height, inland=inland, cbm=cbm, override=override,
                                  warehouse=warehouse, service=service, expected=row[7],
                                  **dict(zip(("platform","tax","loss","sfp","creator","ads"), rates))))
    finally:
        book.close()
    if not items:
        raise ValueError("没有定价记录")
    return items
