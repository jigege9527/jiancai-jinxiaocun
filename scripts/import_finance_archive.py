"""Load the previously extracted financial export after verifying its source."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import sqlite3
from uuid import uuid4

from import_project_catalog import ROOT, write_backup


def import_finance(db, source, backup_dir=None):
    extracted = json.loads((ROOT / "seed" / "history.json").read_text(encoding="utf-8"))
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    ref = next((item for item in extracted["sources"] if item["sha256"] == digest), None)
    docs = [doc for doc in extracted["finance"] if doc["source"]["sha256"] == digest]
    if not ref or len(docs) != 130 or len({doc["id"] for doc in docs}) != len(docs):
        raise ValueError("财务源表与已核对的 130 张单据不一致")
    db.row_factory = sqlite3.Row
    with db:
        db.execute("BEGIN IMMEDIATE")
        schema = db.execute("SELECT body FROM records WHERE bucket='settings' AND id='schema'").fetchone()
        if not schema or json.loads(schema["body"]).get("application") != "project-materials-trial":
            raise ValueError("目标文件不是进销存账套")
        originals = {row["id"]: json.loads(row["body"]) for row in db.execute("SELECT id,body FROM finance")}
        other_numbers = {row["number"] for row in originals.values()}
        pending = []
        for doc in docs:
            old = originals.get(doc["id"])
            if old == doc:
                continue
            if old or doc["number"] in other_numbers:
                raise ValueError(f"财务单号已存在且内容不同：{doc['number']}")
            pending.append(doc)
        if not pending:
            return {"inserted": 0, "matched": len(docs)}
        timestamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        backup = write_backup(db, backup_dir, timestamp, "财务历史导入前备份") if backup_dir else None
        db.executemany("INSERT INTO finance VALUES (?,?)", [(doc["id"], json.dumps(doc, ensure_ascii=False)) for doc in pending])
        entry = db.execute("SELECT body FROM records WHERE bucket='settings' AND id='sources'").fetchone()
        sources = json.loads(entry["body"])["items"] if entry else []
        if not any(item["sha256"] == digest for item in sources):
            sources.append(ref)
        setting = dict(id="sources", items=sources, loaded_at=timestamp)
        db.execute("INSERT OR REPLACE INTO records VALUES ('settings','sources',?)", (json.dumps(setting, ensure_ascii=False),))
        audit = dict(id=uuid4().hex, at=timestamp, username="本机导入", action="导入历史财务单据", count=len(pending), backup=backup)
        db.execute("INSERT INTO records VALUES ('audit',?,?)", (audit["id"], json.dumps(audit, ensure_ascii=False)))
        return {"inserted": len(pending), "matched": len(docs), "backup": backup}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=type(ROOT))
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with sqlite3.connect((ROOT / "data" / "trial.sqlite").as_uri() + ("?mode=rw" if args.apply else "?mode=ro"), uri=True) as db:
        if args.apply:
            result = import_finance(db, args.source, ROOT / "backups")
        else:
            with sqlite3.connect(":memory:") as trial:
                db.backup(trial)
                result = import_finance(trial, args.source)
                assert import_finance(trial, args.source)["inserted"] == 0
        print(json.dumps(result, ensure_ascii=False))
