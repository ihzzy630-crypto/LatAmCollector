"""Read local workbook caches and literal rates. Never execute formulas or store the file."""
import math
import re
from io import BytesIO
from zipfile import ZipFile

from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string


def _number(value):
    if type(value) in (float, int) and math.isfinite(value):
        return value


def _dual_row(i, values, formulas, label):
    """Keep BE (before loss and handling) separate from any platform fee."""
    warnings = []

    def number(col, *, zero=False):
        n = _number(values[col])
        if n is not None and (n > 0 or (zero and n == 0)):
            return n

    def factor(col, base, *, percent=True):
        # A price may be blank on one side. Only read the constant from an
        # explicit same-row multiplication, never run an expression from input.
        text = str(formulas[col]).replace("$", "").replace(" ", "").upper()
        match = re.fullmatch(rf"={base}{i}\*(\d*\.?\d+)(%?)", text)
        x, y = number(base), number(col, zero=True)
        ratio = y / x if x and y is not None else None
        if match:
            literal = float(match[1]) / (100 if match[2] else 1)
            if ratio is not None and not math.isclose(literal, ratio, abs_tol=1e-7):
                warnings.append(f"{col}{i} 费率与缓存不符，请重算")
            ratio = literal
        if ratio is not None and math.isfinite(ratio) and (0 <= ratio <= 1 if percent else ratio > 0):
            return round(ratio * (100 if percent else 1), 8)

    data = dict(kind="dual", row=i, label=label, unit=number("AN"), qty=number("AO"),
                rate=factor("AQ", "AP", percent=False), length=number("AV"), width=number("AW"),
                height=number("AX"), pack=number("AS"), cbm=number("BB", zero=True),
                inland=0 if values["AU"] in (None, "") and formulas["AU"] in (None, "") else number("AU", zero=True),
                warehouse=number("BH", zero=True), expectedLand=number("BE", zero=True), warnings=warnings)
    if data["qty"] and data["qty"] % 1:
        data["qty"] = None
    if data["pack"] and data["pack"] % 1:
        warnings.append("每箱包数按原表折算，实际装箱请核对")
    if any(data[k] is None for k in ("unit", "qty", "rate", "pack", "length", "width",
                                     "height", "cbm", "inland", "warehouse")):
        warnings.append("采购或箱规费用不完整")
    if data["expectedLand"] is None:
        warnings.append("到仓成本缓存缺失或异常")

    for kind, name, price, profit, tax, ads in (
        ("tk", "TK", "T", "U", "BJ", "BK"),
        ("shopee", "Shopee", "AB", "AC", "BP", "BQ"),
    ):
        p = number(price)
        fees = dict(ads=factor(ads, price), tax=factor(tax, price))
        if kind == "tk":
            fees["creator"] = factor("BL", price)
        # A blank price can still produce a negative cached "profit".
        expected = _number(values[profit]) if p is not None else None
        if p is None:
            warnings.append(f"{name} 未定价")
        elif expected is None or None in fees.values():
            warnings.append(f"{name} 缺费率或利润缓存")
        data[kind] = dict(price=p, expected=expected, **fees)
    return data


def _dual_costs(sheet, data):
    columns = "J L T U AB AC AN AO AP AQ AS AU AV AW AX BB BE BH BJ BK BL BP BQ".split()
    indices = [column_index_from_string(c) - 1 for c in columns]

    def rows(ws):
        for row in ws.iter_rows(min_row=2, max_col=indices[-1] + 1,
                                max_row=min(sheet.max_row or 5000, 5000), values_only=True):
            yield {col: row[idx] for col, idx in zip(columns, indices)}

    raw = load_workbook(BytesIO(data), data_only=False, read_only=True, keep_links=False)
    try:
        product = ""
        for i, (values, formulas) in enumerate(zip(rows(sheet), rows(raw[sheet.title])), 2):
            if not any(values[k] not in (None, "") for k in ("J", "L", "T", "AB", "AN")):
                product = ""
                continue
            # Adjacent pack-size variants often have a blank product name.
            product = values["J"] or (product if values["L"] else "")
            spec = values["L"] or ""
            name = " ".join(f"{product} {spec}".split())[:128]
            label = f"{sheet.title} · 第{i}行 · {name or '未命名商品'}"
            yield _dual_row(i, values, formulas, label)
    finally:
        raw.close()


def read_costs(data):
    with ZipFile(BytesIO(data)) as archive:
        if sum(i.file_size for i in archive.infolist()) > 40_000_000:
            raise ValueError("文件解压后过大")
    book = load_workbook(BytesIO(data), data_only=True, read_only=True, keep_links=False)
    items = []
    try:
        for sheet in book.worksheets:
            header = next(sheet.iter_rows(max_row=1, max_col=57, values_only=True), ())
            if not header:
                continue
            def heading(col):
                return str(header[column_index_from_string(col)-1] or "").strip().upper()

            if heading("T") == "TK定价" and heading("AB") in ("SP定价", "SHOPEE定价"):
                if "出厂单价" not in heading("AN") or "装箱" not in heading("AS") or heading("BE") != "到仓成本":
                    raise ValueError("双平台核算表列顺序不符")
                items.extend(_dual_costs(sheet, data))
        if items:
            return items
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
