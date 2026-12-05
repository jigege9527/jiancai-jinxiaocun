"""Create an offline, source-linked history archive; no inventory or financial posting."""
import hashlib
import json
from pathlib import Path

from inspect_purchase_export import read_rows, number


ROOT = Path(r"C:\Users\猛货\Desktop\进销存")


def money(value):
    parsed = number(value)
    return str(parsed) if parsed is not None else None


def read_export(filename, match):
    path = ROOT / filename
    sheets = read_rows(path)
    if len(sheets) != 1:
        raise ValueError("Expected one worksheet")
    sheet, _, rows = sheets[0]
    header = next(i for i, row in enumerate(rows) if match(row))
    return rows, header, {"file": filename, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "sheet": sheet}


def transaction_archive(kind, filename):
    rows, header, source = read_export(filename, lambda r: len(r) > 2 and r[0] == "行号" and r[2] == "单据编号")
    labels = rows[header]
    split = 14 if kind == "purchase" else 12
    docs = []
    current = None
    for rownum, original in enumerate(rows[header + 1:], header + 2):
        row = list(original) + [None] * max(0, len(labels) - len(original))
        if not row or str(row[0] or "").startswith("合计"):
            continue
        if row[2]:
            current = {"id": source["sha256"][:12] + ":" + row[2], "kind": kind,
                       "number": row[2], "date": row[1], "type": row[5] if kind == "purchase" else row[4],
                       "party": row[6], "buyer": row[6] if kind == "purchase" else row[5],
                       "source_group": row[9] if kind == "purchase" else row[6],
                       "source_store": row[7] if kind == "purchase" else None,
                       "gross": money(row[11] if kind == "purchase" else row[9]),
                       "paid": money(row[12] if kind == "purchase" else row[10]),
                       "outstanding": money(row[13] if kind == "purchase" else row[11]),
                       "source": {**source, "row": rownum},
                       "raw": dict(zip(labels[:split], row[:split])), "lines": []}
            docs.append(current)
        if row[split] or row[split + 1]:
            if current is None:
                raise ValueError(f"Orphan row {rownum}")
            if kind == "purchase":
                line = {"name": row[14], "code": row[15], "spec": None,
                        "quantity": money(row[22]), "unit": row[23], "net_price": money(row[32]),
                        "tax_rate": money(row[30]), "net": money(row[33]),
                        "tax": money(row[31]), "gross": money(row[29])}
            else:
                line = {"name": row[12], "code": row[13], "spec": row[14],
                        "quantity": money(row[19]), "unit": row[20], "net_price": money(row[27]),
                        "tax_rate": money(row[25]), "net": money(row[28]),
                        "tax": money(row[26]), "gross": money(row[24])}
            line.update({"source_row": rownum, "raw": dict(zip(labels[split:], row[split:]))})
            current["lines"].append(line)
    return docs, source


def main():
    rows, header, source = read_export("商品信息-2026-10-20-114729.xlsx",
        lambda r: len(r) > 2 and r[0] == "行号" and r[1] == "商品编号")
    catalog = []
    for rownum, row in enumerate(rows[header + 1:], header + 2):
        if len(row) < 13 or not isinstance(row[0], (int, float)):
            continue
        catalog.append({"id": str(row[1]), "code": row[1], "name": row[2], "brand": row[3],
                        "unit": row[4], "purchase_price": money(row[6]),
                        "last_purchase_price": money(row[7]), "last_sale_price": money(row[8]),
                        "retail_price": money(row[9]), "preset_sale_price": money(row[10]),
                        "source": {**source, "row": rownum}, "raw": dict(zip(rows[header], row))})
    purchase, purchase_source = transaction_archive("purchase", "采购单据查询-2026-10-21-142437.xlsx")
    sales, sales_source = transaction_archive("sale", "销售单据查询-2026-10-21-142703.xlsx")
    rows, header, party_source = read_export("客户供应商-2026-10-21-142911.xlsx",
        lambda r: len(r) > 1 and r[0] == "行号" and r[1] == "单位编号")
    parties = []
    for rownum, row in enumerate(rows[header + 1:], header + 2):
        if len(row) < 9 or not isinstance(row[0], (int, float)):
            continue
        parties.append({"id": str(row[1]), "code": row[1], "name": row[2], "type": row[3],
                        "payable": money(row[5]), "receivable": money(row[6]),
                        "advance_received": money(row[7]), "advance_paid": money(row[8]),
                        "source": {**party_source, "row": rownum}, "raw": dict(zip(rows[header], row))})
    rows, header, finance_source = read_export("财务单据查询-2026-10-21-142956.xlsx",
        lambda r: len(r) > 1 and r[0] == "行号" and r[1] == "结算单位")
    finances = []
    for rownum, row in enumerate(rows[header + 1:], header + 2):
        if len(row) < 11 or not isinstance(row[0], (int, float)):
            continue
        finances.append({"id": finance_source["sha256"][:12] + ":" + row[4], "party": row[1],
                         "type": row[2], "business_type": row[3], "number": row[4], "date": row[5],
                         "amount": money(row[7]), "assigned": money(row[9]), "unassigned": money(row[10]),
                         "source": {**finance_source, "row": rownum}, "raw": dict(zip(rows[header], row))})
    seed = {"version": 1, "catalog": catalog, "history": purchase + sales,
            "parties": parties, "finance": finances,
            "sources": [source, purchase_source, sales_source, party_source, finance_source]}
    output = Path("seed/history.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(seed, ensure_ascii=False, default=str), encoding="utf-8")
    print(json.dumps({"catalog": len(catalog), "purchase": len(purchase), "sale": len(sales),
                      "parties": len(parties), "finance": len(finances), "bytes": output.stat().st_size}, ensure_ascii=False))


if __name__ == "__main__":
    main()
