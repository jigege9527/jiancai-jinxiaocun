"""Import the reviewed project and product mapping into the offline account."""
import argparse
import gzip
import hashlib
import json
import os
import re
import sqlite3
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path
from uuid import uuid4

from openpyxl import load_workbook


ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "reports" / "商品编号与项目归属核对.md"
PROJECT_NAMES = {
    "草海一标": "云南建投一公司草海一标段",
    "新运粮河": "云南建投一公司新运粮河项目",
    "永胜河": "昆明市西山区永胜河水环境治理工程",
    "农垦": "农垦物流园防火门工程",
    "中医院": "云南省中医院项目",
    "云大呈贡校区": "云南建投总承包云南大学呈贡校区项目",
    "武汉长投生态中心": "中建七局武汉长投生态中心项目",
    "斗南花卉小镇": "中建七局斗南花卉小镇项目",
}
CATEGORIES = {
    "CH1B-GC": "钢材", "CH1B-ssl": "砂石料", "YLHQTCL": "其他材料",
    "YLHSSL": "砂石料", "XYLHLXHG": "钢材", "ZYYLXCL": "零星材料",
    "永胜河": "项目直属", "NKWLY": "项目直属",
}
TABLES = ("records", "catalog", "archive", "parties", "finance")


def reviewed_mapping():
    report = REPORT.read_text(encoding="utf-8")
    section = report.split("## 管家婆门店与核算项目\n", 1)[1].split("\n## ", 1)[0]
    stores, group_project = {}, {}
    for line in section.splitlines():
        if not line.startswith(("| YHIC", "| YNKY", "| CSCEC")):
            continue
        code, name, project, groups = [cell.strip() for cell in line.split("|")[1:-1]]
        if code in stores or project not in PROJECT_NAMES:
            raise ValueError("门店或项目对应关系不正确")
        stores[code] = dict(code=code, name=name, project=project)
        if not groups.startswith("本批"):
            for group in groups.split("。", 1)[0].split("、"):
                if group in group_project:
                    raise ValueError("一个商品编号组对应多个项目")
                group_project[group] = project
    if len(stores) != 12 or len(group_project) != 13:
        raise ValueError("门店或商品编号组数量与核对表不符")
    detail = report.split("## 逐条编号", 1)[1]
    reviewed = {}
    for line in detail.splitlines():
        if line.startswith("| ") and not line.startswith("| 商品编号"):
            code, name, unit, *_ = [cell.strip() for cell in line.split("|")[1:-1]]
            if code in reviewed:
                raise ValueError(f"核对表有重复编号 {code}")
            reviewed[code] = (name, "" if unit == "—" else unit)
    return stores, group_project, reviewed


def source_products(source, reviewed):
    workbook = load_workbook(source, read_only=True, data_only=True)
    try:
        sheet = workbook["Sheet0"]
        sheet.reset_dimensions()
        rows = iter(enumerate(sheet.values, 1))
        header = next(row for _, row in rows if "商品编号" in row and "商品名称" in row)
        products = {}
        for row_number, row in rows:
            if not row or not isinstance(row[0], (int, float)):
                continue
            raw = dict(zip(header, row))
            code = str(raw["商品编号"]).strip()
            name = str(raw["商品名称"]).strip()
            unit = str(raw["单位"] or "").strip()
            if code in products or reviewed.get(code) != (name, unit) or raw["商品状态"] != "启用":
                raise ValueError(f"第 {row_number} 行与核对表不一致")
            products[code] = (row_number, name, unit, raw)
        if products.keys() != reviewed.keys() or len(products) != 1103:
            raise ValueError("源文件应与核对表的 1,103 个编号完全一致")
        return products
    finally:
        workbook.close()


def write_backup(db, directory, timestamp, prefix="项目商品导入前备份"):
    snapshot = {table: [dict(row) for row in db.execute(f"SELECT * FROM {table}")] for table in TABLES}
    data = json.dumps(dict(format="JXC_TRIAL_BACKUP", version=1, created_at=timestamp, tables=snapshot),
                      ensure_ascii=False).encode("utf-8")
    directory.mkdir(parents=True, exist_ok=True)
    filename = f"{prefix}-{timestamp.replace(':', '-')}-{uuid4().hex[:8]}.jxc-backup.gz"
    location = directory / filename
    with location.open("xb") as output:
        output.write(gzip.compress(data))
        output.flush()
        os.fsync(output.fileno())
    if gzip.decompress(location.read_bytes()) != data:
        raise IOError("导入前备份校验失败")
    return filename


def import_catalog(db, source, backup_dir=None):
    stores, group_project, reviewed = reviewed_mapping()
    products = source_products(source, reviewed)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    timestamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    db.row_factory = sqlite3.Row
    with db:
        db.execute("BEGIN IMMEDIATE")
        def records(bucket):
            return [json.loads(row["body"]) for row in db.execute("SELECT body FROM records WHERE bucket=?", (bucket,))]

        def insert(bucket, record):
            db.execute("INSERT INTO records VALUES (?,?,?)", (bucket, record["id"], json.dumps(record, ensure_ascii=False)))

        if not any(row.get("application") == "project-materials-trial" for row in records("settings")):
            raise ValueError("目标文件不是进销存账套")
        if any(row.get("sha256") == digest for row in records("catalog_imports")):
            raise ValueError("这份商品表已经导入")
        if any(row["name"] in PROJECT_NAMES.values() for row in records("projects")):
            raise ValueError("账套已有同名项目，请先核对，避免重复建档")
        if set(products).intersection(row["id"] for row in db.execute("SELECT id FROM catalog")):
            raise ValueError("账套已有相同商品编号")

        backup = write_backup(db, backup_dir, timestamp) if backup_dir else None
        projects = {alias: uuid4().hex for alias in PROJECT_NAMES}
        for alias, name in PROJECT_NAMES.items():
            legacy_stores = [{key: row[key] for key in ("code", "name")} for row in stores.values() if row["project"] == alias]
            remark = "\n".join(f'{row["code"]} {row["name"]}' for row in legacy_stores)
            insert("projects", dict(id=projects[alias], name=name, warehouse_id=uuid4().hex, warehouse_name="项目仓库",
                                    status="在建", active=True, remark=remark, legacy_stores=legacy_stores))
        for store in stores.values():
            insert("legacy_store_mappings", dict(id=store["code"], name=store["name"], project_id=projects[store["project"]]))

        categories = {row["name"]: row["id"] for row in records("categories")}
        counts = Counter()
        for code, (row_number, name, unit, raw) in products.items():
            group = re.sub(r"-\d+$", "", code)
            project_id = projects[group_project[group]]
            category = CATEGORIES.get(group, "待确认分类")
            if category not in categories:
                categories[category] = uuid4().hex
                insert("categories", dict(id=categories[category], name=category, active=True))
            pending_unit = not unit
            source_ref = dict(file=source.name, sha256=digest, sheet="Sheet0", row=row_number)
            raw = {key: value.isoformat() if isinstance(value, date) else value for key, value in raw.items()}
            catalog = dict(id=code, code=code, name=name, brand=str(raw.get("品牌") or ""), unit=unit,
                           purchase_price=None, preset_sale_price=None, source=source_ref, raw=raw,
                           project_id=project_id, category_id=categories[category])
            db.execute("INSERT INTO catalog VALUES (?,?)", (code, json.dumps(catalog, ensure_ascii=False)))
            insert("materials", dict(id=uuid4().hex, code=code, name=name, brand=catalog["brand"], spec="",
                                     unit=unit, units=[unit] if unit else [], unit_prices={}, active=not pending_unit,
                                     net_purchase="", net_sale="", purchase_tax="", sale_tax="",
                                     project_id=project_id, category_id=categories[category],
                                     source_subcategory="螺旋焊管" if group == "XYLHLXHG" else "",
                                     source=source_ref))
            counts["products"] += 1
            counts["missing_unit"] += pending_unit
            counts["category_pending"] += category == "待确认分类"
        result = dict(projects=len(projects), stores=len(stores), backup=backup, **counts)
        insert("catalog_imports", dict(id=digest, sha256=digest, at=timestamp, **result))
        insert("audit", dict(id=uuid4().hex, at=timestamp, username="本机导入", action="导入项目、门店对应关系及商品资料", **result))
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("--apply", action="store_true", help="write to the real account after backup")
    args = parser.parse_args()
    with sqlite3.connect(f"{(ROOT / 'data' / 'trial.sqlite').as_uri()}?mode={'rw' if args.apply else 'ro'}", uri=True) as db:
        if args.apply:
            print(json.dumps(import_catalog(db, args.source, ROOT / "backups"), ensure_ascii=False))
        else:
            with sqlite3.connect(":memory:") as trial:
                db.backup(trial)
                print(json.dumps(import_catalog(trial, args.source), ensure_ascii=False))
