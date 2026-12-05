"""Read-only profiling of a 管家婆 purchase export; never posts business entries."""

import argparse
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import warnings

import openpyxl


def clean(value):
    return value.strip() if isinstance(value, str) else value


def number(value):
    if value is None or value == "":
        return None
    try:
        return Decimal(str(value).replace(",", ""))
    except InvalidOperation:
        return None


def total(values):
    return sum((value for value in values if value is not None), Decimal(0))


def read_rows(path):
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style")
        book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        result = []
        for sheet in book:
            declared = sheet.calculate_dimension()
            sheet.reset_dimensions()
            result.append((sheet.title, declared, list(sheet.values)))
        return result
    finally:
        book.close()


def profile(path, master=None):
    sheets = read_rows(path)
    if len(sheets) != 1:
        raise ValueError("Expected one export sheet; inspect additional sheets separately")
    sheet, declared, rows = sheets[0]
    header_index = next(i for i, row in enumerate(rows)
                        if len(row) >= 34 and row[0] == "行号"
                        and row[2] == "单据编号" and row[14] == "商品名称")
    headers = list(rows[header_index])
    expected = {11: "采购金额", 12: "已付款金额", 13: "待付款金额",
                22: "数量", 23: "单位", 29: "折后含税金额",
                30: "商品税率(%)", 31: "税额", 32: "折后不含税单价",
                33: "折后不含税金额"}
    for index, label in expected.items():
        if headers[index] != label:
            raise ValueError(f"Unexpected column {index + 1}: {headers[index]!r}")
    documents = []
    current = None
    orphan_rows = []
    unknown_rows = []
    footer = None
    for row_number, original in enumerate(rows[header_index + 1:], header_index + 2):
        row = [clean(value) for value in original]
        if not any(value is not None and value != "" for value in row):
            continue
        if str(row[0] or "").startswith("合计"):
            footer = row + [None] * max(0, len(headers) - len(row))
            continue
        row += [None] * max(0, len(headers) - len(row))
        if row[2]:
            current = {"source_row": row_number, "number": str(row[2]),
                       "date": str(row[1]), "status": row[3], "type": row[5],
                       "supplier": row[6], "store": row[7], "creator": row[8],
                       "warehouse": row[9], "header_quantity": number(row[10]),
                       "gross": number(row[11]), "paid": number(row[12]),
                       "unpaid": number(row[13]), "lines": []}
            documents.append(current)
        if row[14] or row[15]:
            line = {"source_row": row_number, "name": row[14], "code": row[15],
                    "unit": row[23], "quantity": number(row[22]),
                    "gross_unit_price": number(row[28]), "gross": number(row[29]),
                    "tax_rate_percent": number(row[30]), "tax": number(row[31]),
                    "net_unit_price": number(row[32]), "net": number(row[33]),
                    "discount": number(row[26]), "allocated_discount": number(row[27]),
                    "post_discount": number(row[34]), "remark": row[35],
                    "production_date": row[17], "expiry_date": row[19],
                    "batch": row[20]}
            if current is None:
                orphan_rows.append(row_number)
            else:
                current["lines"].append(line)
        else:
            unknown_rows.append(row_number)

    lines = [line for document in documents for line in document["lines"]]
    duplicates = {key: count for key, count in Counter(d["number"] for d in documents).items()
                  if count > 1}
    gross_mismatches = []
    payment_mismatches = []
    for document in documents:
        gross = total(line["gross"] for line in document["lines"])
        if document["gross"] is None or abs(gross - document["gross"]) > Decimal("0.01"):
            gross_mismatches.append({"number": document["number"],
                                     "source_row": document["source_row"],
                                     "header": document["gross"], "detail": gross})
        if all(document[key] is not None for key in ("gross", "paid", "unpaid")):
            difference = document["paid"] + document["unpaid"] - document["gross"]
            if abs(difference) > Decimal("0.01"):
                payment_mismatches.append({"number": document["number"],
                                           "source_row": document["source_row"],
                                           "gross": document["gross"],
                                           "paid": document["paid"],
                                           "unpaid": document["unpaid"], "difference": difference})
    tax_identity = [line["source_row"] for line in lines
                    if all(line[key] is not None for key in ("gross", "net", "tax"))
                    and abs(line["net"] + line["tax"] - line["gross"]) > Decimal("0.01")]
    zero_internal = [line for line in lines if line["quantity"] not in (None, 0)
                     and line["gross"] == 0 and line["net"] == 0]
    warehouse_profiles = defaultdict(lambda: {"documents": 0, "lines": 0,
                                              "gross": Decimal(0), "stores": set()})
    for document in documents:
        group = warehouse_profiles[str(document["warehouse"] or "")]
        group["documents"] += 1
        group["lines"] += len(document["lines"])
        group["gross"] += document["gross"] or Decimal(0)
        group["stores"].add(str(document["store"] or ""))
    mapping = [{"source_warehouse": key, **value, "stores": sorted(value["stores"])}
               for key, value in warehouse_profiles.items()]
    known_codes = set()
    if master:
        for _, _, master_rows in read_rows(master):
            h = next((i for i, row in enumerate(master_rows)
                      if len(row) > 2 and row[1] == "商品编号" and row[2] == "商品名称"), None)
            if h is not None:
                known_codes.update(str(row[1]) for row in master_rows[h + 1:]
                                   if len(row) > 2 and isinstance(row[0], (int, float)) and row[1])
    exported_codes = {str(line["code"]) for line in lines if line["code"]}
    missing_codes = sorted(exported_codes - known_codes) if master else None
    missing_master_samples = []
    if missing_codes:
        seen = set()
        for line in lines:
            if str(line["code"]) in missing_codes and line["code"] not in seen:
                missing_master_samples.append({"code": line["code"], "name": line["name"],
                                                "unit": line["unit"], "source_row": line["source_row"]})
                seen.add(line["code"])
    summary = {
        "source": str(path.resolve()), "source_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "source_bytes": path.stat().st_size, "sheet": sheet, "declared_range": declared,
        "actual_rows": len(rows), "header_row": header_index + 1, "columns": len(headers),
        "filters": [list(rows[i]) for i in range(1, header_index)
                    if rows[i] and rows[i][0] not in (None, "主表信息")],
        "document_count": len(documents), "line_count": len(lines),
        "date_min": min(d["date"] for d in documents),
        "date_max": max(d["date"] for d in documents),
        "types": dict(Counter(d["type"] for d in documents)),
        "statuses": dict(Counter(d["status"] for d in documents)),
        "supplier_count": len({d["supplier"] for d in documents}),
        "warehouse_count": len(warehouse_profiles),
        "unique_material_codes": len(exported_codes),
        "units": dict(Counter(str(line["unit"] or "(空)") for line in lines)),
        "tax_rates_percent": dict(Counter(str(line["tax_rate_percent"]) for line in lines)),
        "totals": {"document_gross": total(d["gross"] for d in documents),
                   "document_paid": total(d["paid"] for d in documents),
                   "document_unpaid": total(d["unpaid"] for d in documents),
                   "detail_gross": total(line["gross"] for line in lines),
                   "detail_net": total(line["net"] for line in lines),
                   "detail_tax": total(line["tax"] for line in lines)},
        "footer": {"gross": number(footer[29]), "net": number(footer[33]),
                   "tax": number(footer[31])} if footer else None,
        "duplicate_document_numbers": duplicates, "orphan_rows": orphan_rows,
        "unknown_rows": unknown_rows, "document_gross_mismatches": gross_mismatches,
        "document_payment_mismatches": payment_mismatches,
        "line_tax_identity_mismatch_rows": tax_identity,
        "missing_unit_rows": [line["source_row"] for line in lines if not line["unit"]],
        "missing_material_code_rows": [line["source_row"] for line in lines if not line["code"]],
        "missing_numeric_fields": {key: [line["source_row"] for line in lines if line[key] is None]
                                   for key in ("quantity", "net_unit_price", "gross", "net", "tax", "tax_rate_percent")},
        "negative_quantity_or_amount_rows": [line["source_row"] for line in lines
            if any(line[key] is not None and line[key] < 0 for key in ("quantity", "gross", "net"))],
        "internal_zero_amount_lines": len(zero_internal),
        "internal_zero_amount_document_count": sum(any(line in zero_internal for line in d["lines"])
                                                   for d in documents),
        "internal_zero_amount_policy": "用户确认系公司内部账务材料：保留原值，不报异常、不补价，与正常有价采购比价分开",
        "discounted_rows": [line["source_row"] for line in lines
                            if line["discount"] not in (None, 1)
                            or line["allocated_discount"] not in (None, 0)],
        "warehouse_project_mapping_candidates": mapping,
        "master_source": str(master.resolve()) if master else None,
        "master_code_count": len(known_codes) if master else None,
        "master_missing_codes": missing_codes,
        "master_missing_code_samples": missing_master_samples,
        "example_document": documents[0] if documents else None,
    }
    if footer:
        summary["footer_reconciled"] = all(summary["totals"]["detail_" + key] == summary["footer"][key]
                                              for key in ("gross", "net", "tax"))
    return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("--master", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = profile(args.source, args.master)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
