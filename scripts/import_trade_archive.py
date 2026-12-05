"""Import the two reviewed 管家婆 exports as historical purchase and sale records."""
import argparse
import json
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal
from uuid import uuid4

from build_trial_seed import transaction_archive
from import_project_catalog import ROOT, write_backup


EXPORTS = {
    "purchase": ("采购单据查询-2026-10-21-142437.xlsx", 152, 1090, ("6372180.21", "4373780.53", "1998399.68")),
    "sale": ("销售单据查询-2026-10-21-142703.xlsx", 789, 2088, ("11588813.74", "5723142.76", "5865670.98")),
}
SALE_STORE_ALIASES = {
    "新运粮河分洪工程砂石料水泥": "西山区新运粮河分洪工程砂石料",
    "云南省国家中医疫病防治中心项目": "云南省中医院项目零星材料",
    "高原特色农副产品现代物流园（二期)工程": "农垦物流园防火门工程",
}
STORE_CATEGORIES = {
    "西山区草海一标段钢材": "钢材",
    "西山区草海一标段砂石料": "砂石料",
    "西山区新运粮河分洪工程砂石料": "砂石料",
    "新运粮河分洪工程其他耗材": "其他材料",
    "云南省中医院项目零星材料": "零星材料",
    "农垦物流园防火门工程": "项目直属",
}


def read_exports():
    reviewed = json.loads((ROOT / "seed" / "history.json").read_text(encoding="utf-8"))
    source_hashes = {row["file"]: row["sha256"] for row in reviewed["sources"]}
    docs, sources = [], []
    for kind, (filename, count, line_count, totals) in EXPORTS.items():
        rows, source = transaction_archive(kind, filename)
        if source["sha256"] != source_hashes.get(filename):
            raise ValueError(f"源表已变更，请重新核对：{filename}")
        if len(rows) != count or len({row["number"] for row in rows}) != count or sum(len(row["lines"]) for row in rows) != line_count:
            raise ValueError(f"单号或行数与已经核对的结果不一致：{filename}")
        actual = tuple(sum(Decimal(row[field]) for row in rows) for field in ("gross", "paid", "outstanding"))
        if actual != tuple(map(Decimal, totals)):
            raise ValueError(f"金额与已经核对的结果不一致：{filename}")
        docs.extend(rows)
        sources.append(source)
    return docs, sources


def import_archive(db, docs, sources, backup_dir=None):
    timestamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    db.row_factory = sqlite3.Row
    with db:
        db.execute("BEGIN IMMEDIATE")

        def records(bucket):
            return [json.loads(row["body"]) for row in db.execute("SELECT body FROM records WHERE bucket=?", (bucket,))]

        settings = {row["id"]: row for row in records("settings")}
        if settings.get("schema", {}).get("application") != "project-materials-trial":
            raise ValueError("目标文件不是进销存账套")
        projects = {row["id"] for row in records("projects")}
        stores = {row["name"]: row for row in records("legacy_store_mappings")}
        categories = {row["name"]: row["id"] for row in records("categories")}
        parties = {row["name"]: row for row in records("party_directory")}
        materials = {row["code"]: row for row in records("materials")}
        existing = {(row["kind"], row["number"]): row["id"] for row in db.execute("SELECT id,kind,number FROM archive")}
        pending, counts = [], Counter()
        for doc in docs:
            kind = doc["kind"]
            raw_store = doc["source_store"] if kind == "purchase" else doc["source_group"]
            store_name = SALE_STORE_ALIASES.get(raw_store, raw_store) if kind == "sale" else raw_store
            store = stores.get(store_name)
            if not store or store["project_id"] not in projects:
                raise ValueError(f"单据 {doc['number']} 无法对应核算项目")
            party = parties.get(doc["party"])
            if not party or ("supplier" if kind == "purchase" else "customer") not in party["roles"]:
                raise ValueError(f"单据 {doc['number']} 无法对应往来单位")
            key = (kind, doc["number"])
            if key in existing:
                if existing[key] != doc["id"]:
                    raise ValueError(f"已有相同单号的其他历史记录：{doc['number']}")
                counts["skipped"] += 1
                continue
            project_id = store["project_id"]
            for line in doc["lines"]:
                material = materials.get(line["code"])
                if not material:
                    raise ValueError(f"单据 {doc['number']} 无法对应材料编号 {line['code']}")
                counts["missing_unit"] += not line["unit"]
                if material["project_id"] != project_id:
                    if line["code"] != "YLHQTCL-034" or store["id"] != "YHIC8-云大-001":
                        raise ValueError(f"单据 {doc['number']} 出现未核对的跨项目商品 {line['code']}")
                    counts["cross_project"] += 1
            data = {**doc, "party_id": party["id"], "legacy_store_code": store["id"], "legacy_store_name": store["name"]}
            category_id = categories.get(STORE_CATEGORIES.get(store_name))
            pending.append((doc["id"], kind, doc["number"], doc["date"], doc["party"], doc["source_group"], project_id,
                            category_id, json.dumps(data, ensure_ascii=False)))
            counts[kind] += 1
            counts["lines"] += len(doc["lines"])

        result = dict(counts)
        if not pending:
            return result
        result["backup"] = write_backup(db, backup_dir, timestamp, "购销历史档案导入前备份") if backup_dir else None
        db.executemany("INSERT INTO archive(id,kind,number,date,party,source_group,project_id,category_id,body) VALUES (?,?,?,?,?,?,?,?,?)", pending)
        previous = settings.get("sources", {}).get("items", [])
        known = {item["sha256"] for item in previous}
        source_setting = dict(id="sources", items=previous + [item for item in sources if item["sha256"] not in known], loaded_at=timestamp)
        db.execute("INSERT OR REPLACE INTO records VALUES (?,?,?)", ("settings", "sources", json.dumps(source_setting, ensure_ascii=False)))
        audit = dict(id=uuid4().hex, at=timestamp, username="本机导入", action="导入购销历史档案", **result)
        db.execute("INSERT INTO records VALUES (?,?,?)", ("audit", audit["id"], json.dumps(audit, ensure_ascii=False)))
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="write after backing up the account")
    args = parser.parse_args()
    docs, sources = read_exports()
    uri = (ROOT / "data" / "trial.sqlite").as_uri()
    with sqlite3.connect(uri + ("?mode=rw" if args.apply else "?mode=ro"), uri=True) as db:
        if args.apply:
            result = import_archive(db, docs, sources, ROOT / "backups")
        else:
            with sqlite3.connect(":memory:") as trial:
                db.backup(trial)
                result = import_archive(trial, docs, sources)
                assert import_archive(trial, docs, sources) == {"skipped": len(docs)}
        print(json.dumps(result, ensure_ascii=False))
