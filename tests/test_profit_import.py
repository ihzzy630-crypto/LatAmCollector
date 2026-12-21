"""Synthetic rows only. The real sourcing workbook must stay on the user's machine."""
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import MagicMock
from zipfile import ZipFile

from fastapi.testclient import TestClient
from openpyxl.utils import column_index_from_string

from app import main, profit


def preview(monkeypatch, headers, values, formulas=None, name="询价"):
    """Use the openpyxl read-only interface without committing a business file."""
    def book(*args, data_only, read_only, keep_links):
        assert read_only and not keep_links
        sheet = MagicMock(title=name, max_row=len(values)+1)
        sheet.__getitem__.return_value = SimpleNamespace(value=headers.get("G"))
        sheet.cell.return_value = SimpleNamespace(value=headers.get("T"))

        def rows(*, min_row=1, max_row, max_col, values_only):
            assert values_only
            source = [headers, *(values if data_only else formulas)]
            for fields in source[min_row-1:max_row]:
                row = [None] * max_col
                for col, value in fields.items():
                    row[column_index_from_string(col)-1] = value
                yield tuple(row)

        sheet.iter_rows = rows
        workbook = MagicMock(worksheets=[sheet], sheetnames=[name])
        workbook.__getitem__.return_value = sheet
        return workbook

    monkeypatch.setattr(profit, "load_workbook", book)
    stream = BytesIO()
    with ZipFile(stream, "w"):
        pass
    return TestClient(main.app).post("/api/profit/preview", content=stream.getvalue())


def test_dual_template_uses_row_values_and_preserves_variant_name(monkeypatch):
    headers = dict(T="TK定价", AB="SP定价", AN="出厂单价", AS="一箱装箱数量", BE="到仓成本")
    row = dict(J="示例", L="小号", D="private-contact", O="private-link", T=30, AB=20,
               U=2, AC=-1, AN=1, AO=2, AP=2, AQ=1.5, AS=80, AV=12, AW=30, AX=50,
               BB=1800, BE=2.45, BH=2.8, BJ=1.5, BK=3.6, BL=3, BP=1, BQ=3.8)
    variant = dict(row, J=None, L="大号", T=None, U=-6, AS=80/3, AU=1.2)
    data = preview(monkeypatch, headers, [row, variant], [
        dict(row, BK="=T2*12%"), dict(variant, BK="=$T$3*10%", BJ="=T3*5%", BL="=T3*0.1")
    ])
    assert data.status_code == 200 and "private-" not in data.text
    first, second = data.json()
    assert first["kind"] == "dual" and first["warnings"] == []
    assert (first["inland"], first["rate"], first["warehouse"]) == (0, .75, 2.8)
    assert first["tk"] == dict(price=30, expected=2, ads=12, creator=10, tax=5)
    assert first["shopee"] == dict(price=20, expected=-1, ads=19, tax=5)
    assert second["tk"] == dict(price=None, expected=None, ads=10, creator=10, tax=5)
    assert second["pack"] == 80/3 and second["inland"] == 1.2
    assert "第3行 · 示例 大号" in second["label"] and second["warnings"]


def test_dual_missing_cache_and_invalid_numbers_are_not_zero(monkeypatch):
    headers = dict(T="TK定价", AB="Shopee定价", AN="出厂单价", AS="装箱", BE="到仓成本")
    row = dict(J="示例", T=10, U="#DIV/0!", AB=0, AC=-9, AS="#DIV/0!", AO=1.5,
               AN=True, BH=-3, AV=float("nan"), AU=None)
    raw = dict(row, AQ="=AP2*0.75", AU="=A2", BK="=SUM(A2:B2)")
    data = preview(monkeypatch, headers, [row], [raw]).json()[0]
    assert data["rate"] == .75 and data["warnings"]
    assert data["tk"]["expected"] is data["tk"]["ads"] is None
    assert data["shopee"]["price"] is data["shopee"]["expected"] is None
    assert all(data[k] is None for k in ("qty", "unit", "pack", "warehouse", "length", "inland", "expectedLand"))
    assert preview(monkeypatch, dict(headers, BE="其他列"), [row], [raw]).status_code == 400


def test_legacy_template_remains_available(monkeypatch):
    row = dict(G=25, H=14.8, K=1, L=1, N=100, O=20, P=30, Q=40,
               T=0, U=1000, V=2, W=2, X=2, Y=4, Z=1, AA=1, AB=1, AC=1, AD=1, AE=1)
    old = preview(monkeypatch, {"G": "定价", "T": "内陆运费"}, [row], name="普货").json()[0]
    assert (old["kind"], old["price"], old["ads"], old["expected"]) == ("普货", 25, 4, 14.8)
