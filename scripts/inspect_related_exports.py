"""Read-only sales, finance and counterpart profiling against purchase metadata."""

from collections import Counter, defaultdict
from decimal import Decimal
import hashlib
import json
from pathlib import Path

from inspect_purchase_export import number, read_rows, total


def source_rows(path, header_label):
    sheets = read_rows(path)
    if len(sheets) != 1:
        raise ValueError("Unexpected additional sheets")
    sheet, declared, rows = sheets[0]
    header = next(i for i, row in enumerate(rows)
                  if len(row) > 1 and row[0] == "行号" and row[1] == header_label)
    return rows, header, {
        "source": str(path.resolve()), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "sheet": sheet, "declared": declared, "header_row": header + 1,
        "row_count": len(rows), "columns": list(rows[header]),
    }


def sales_profile(path):
    rows, header, report = source_rows(path, "录单时间")
    docs = []
    current = None
    orphan_rows = []
    for row_num, source in enumerate(rows[header + 1:], header + 2):
        row = list(source) + [None] * max(0, 30 - len(source))
        if str(row[0] or "").startswith("合计"):
            report["footer"] = {"gross": number(row[24]), "net": number(row[28]), "tax": number(row[26])}
            continue
        if row[2]:
            current = {"row": row_num, "number": row[2], "date": row[1], "status": row[3],
                       "type": row[4], "buyer": row[5], "settlement": row[6],
                       "shipping": number(row[8]), "gross": number(row[9]),
                       "received": number(row[10]), "unreceived": number(row[11]), "lines": []}
            docs.append(current)
        if row[12] or row[13]:
            line = {"row": row_num, "name": row[12], "code": row[13], "spec": row[14],
                    "quantity": number(row[19]), "unit": row[20], "gross": number(row[24]),
                    "net": number(row[28]), "tax": number(row[26]),
                    "net_price": number(row[27]), "rate_percent": number(row[25])}
            if current is None:
                orphan_rows.append(row_num)
            else:
                current["lines"].append(line)
    lines = [line for doc in docs for line in doc["lines"]]
    gross_differences = []
    settlement_differences = []
    groups = defaultdict(lambda: {"documents": 0, "gross": Decimal(0), "received": Decimal(0),
                                   "unreceived": Decimal(0)})
    for doc in docs:
        gross = total(line["gross"] for line in doc["lines"])
        difference = gross + (doc["shipping"] or 0) - doc["gross"]
        if abs(difference) > Decimal("0.01"):
            gross_differences.append({"number": doc["number"], "row": doc["row"], "difference": difference})
        difference = doc["received"] + doc["unreceived"] - doc["gross"]
        if abs(difference) > Decimal("0.01"):
            settlement_differences.append({"number": doc["number"], "row": doc["row"], "difference": difference})
        group = groups[doc["settlement"]]
        group["documents"] += 1
        for key in ("gross", "received", "unreceived"):
            group[key] += doc[key]
    report.update({
        "documents": len(docs), "lines": len(lines), "orphan_rows": orphan_rows,
        "date_min": min(doc["date"] for doc in docs), "date_max": max(doc["date"] for doc in docs),
        "types": dict(Counter(doc["type"] for doc in docs)),
        "duplicate_numbers": {key: count for key, count in Counter(doc["number"] for doc in docs).items() if count > 1},
        "totals": {key: total(doc[key] for doc in docs) for key in ("gross", "received", "unreceived", "shipping")},
        "detail_totals": {key: total(line[key] for line in lines) for key in ("gross", "net", "tax")},
        "gross_differences": gross_differences, "settlement_differences": settlement_differences,
        "missing_unit_rows": [line["row"] for line in lines if not line["unit"]],
        "missing_spec_rows": [line["row"] for line in lines if not line["spec"]],
        "buyer_not_settlement": [{"number": doc["number"], "buyer": doc["buyer"], "settlement": doc["settlement"]}
                                 for doc in docs if doc["buyer"] != doc["settlement"]],
        "tax_identity_mismatch_rows": [line["row"] for line in lines
                                       if abs(line["net"] + line["tax"] - line["gross"]) > Decimal("0.01")],
        "settlement_groups": dict(groups),
        "codes": sorted({line["code"] for line in lines if line["code"]}),
    })
    report["footer_reconciled"] = all(report["detail_totals"][key] == report["footer"][key]
                                      for key in ("gross", "net", "tax"))
    return report


def finance_profile(path):
    rows, header, report = source_rows(path, "结算单位")
    data = []
    footer = None
    for row_num, source in enumerate(rows[header + 1:], header + 2):
        row = list(source) + [None] * max(0, 11 - len(source))
        if str(row[0] or "").startswith("合计"):
            footer = {"amount": number(row[7]), "assigned": number(row[9]), "unassigned": number(row[10])}
        elif isinstance(row[0], (float, int)) and row[4]:
            data.append({"row": row_num, "unit": row[1], "type": row[2], "business_type": row[3],
                         "number": row[4], "date": row[5], "amount": number(row[7]),
                         "source_breakdown": row[8], "assigned": number(row[9]), "unassigned": number(row[10])})
    grouped = defaultdict(lambda: {"documents": 0, "amount": Decimal(0)})
    for entry in data:
        grouped[entry["type"]]["documents"] += 1
        grouped[entry["type"]]["amount"] += entry["amount"]
    report.update({"documents": len(data), "types": dict(grouped),
                   "business_types": dict(Counter(row["business_type"] for row in data)),
                   "date_min": min(row["date"] for row in data), "date_max": max(row["date"] for row in data),
                   "negative_amounts": [row for row in data if row["amount"] < 0],
                   "unassigned_rows": [row for row in data if row["unassigned"] not in (None, 0)],
                   "footer": footer, "data": data})
    report["totals"] = {key: total(row[key] for row in data) for key in ("amount", "assigned", "unassigned")}
    report["footer_reconciled"] = report["totals"] == footer
    report["allocation_identity_differences"] = [row for row in data
        if row["assigned"] is not None and row["unassigned"] is not None
        and abs(row["assigned"] + row["unassigned"] - row["amount"]) > Decimal("0.01")]
    return report


def parties_profile(path):
    rows, header, report = source_rows(path, "单位编号")
    data = []
    for row_num, row in enumerate(rows[header + 1:], header + 2):
        if len(row) >= 9 and isinstance(row[0], (int, float)) and row[1]:
            data.append({"row": row_num, "code": row[1], "name": row[2], "type": row[3], "status": row[4],
                         "payable": number(row[5]), "receivable": number(row[6]),
                         "advance_received": number(row[7]), "advance_paid": number(row[8])})
    report.update({"parties": len(data), "types": dict(Counter(row["type"] for row in data)),
                   "totals": {key: total(row[key] for row in data)
                              for key in ("payable", "receivable", "advance_received", "advance_paid")},
                   "duplicate_codes": {key: count for key, count in Counter(row["code"] for row in data).items() if count > 1},
                   "data": data})
    return report


def main():
    folder = Path(r"C:\Users\猛货\Desktop\进销存")
    report = {
        "sales": sales_profile(folder / "销售单据查询-2026-10-21-142703.xlsx"),
        "finance": finance_profile(folder / "财务单据查询-2026-10-21-142956.xlsx"),
        "parties": parties_profile(folder / "客户供应商-2026-10-21-142911.xlsx"),
    }
    parties = {row["name"]: row for row in report["parties"]["data"]}
    report["sales_vs_current_receivables"] = []
    for name, group in report["sales"]["settlement_groups"].items():
        party = parties.get(name)
        actual = party["receivable"] if party else None
        report["sales_vs_current_receivables"].append({"name": name,
            "sales_unreceived": group["unreceived"], "current_party_receivable": actual,
            "difference": group["unreceived"] - actual if actual is not None else None})
    purchase_source = json.loads(Path("reports/采购导出核查-2026-10-21.json").read_text(encoding="utf-8"))
    purchase_path = Path(purchase_source["source"])
    if hashlib.sha256(purchase_path.read_bytes()).hexdigest() != purchase_source["source_sha256"]:
        raise ValueError("Purchase source changed since previous inspection")
    purchase_rows, purchase_header, _ = source_rows(purchase_path, "录单时间")
    supplier_unpaid = defaultdict(lambda: Decimal(0))
    for row in purchase_rows[purchase_header + 1:]:
        if len(row) > 13 and row[2] and isinstance(row[0], (int, float)):
            supplier_unpaid[row[6]] += number(row[13])
    report["purchase_vs_current_payables"] = []
    names = set(supplier_unpaid) | {row["name"] for row in report["parties"]["data"] if row["payable"] != 0}
    for name in sorted(names):
        party = parties.get(name)
        actual = party["payable"] if party else None
        source_amount = supplier_unpaid.get(name, Decimal(0))
        report["purchase_vs_current_payables"].append({"name": name,
            "purchase_unpaid": source_amount, "current_party_payable": actual,
            "difference": source_amount - actual if actual is not None else None})
    output = Path("reports/关联导出核查-2026-10-21.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    compact = {}
    for key in ("sales", "finance", "parties"):
        compact[key] = {}
        for name, value in report[key].items():
            if name in ("data", "codes", "columns", "settlement_groups"):
                continue
            compact[key][name] = {"count": len(value)} if isinstance(value, list) else value
    compact["receivable_reconciliation_differences"] = [row for row in report["sales_vs_current_receivables"]
        if row["difference"] is None or row["difference"] != 0]
    compact["payable_reconciliation_differences"] = [row for row in report["purchase_vs_current_payables"]
        if row["difference"] is None or row["difference"] != 0]
    print(json.dumps(compact, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
