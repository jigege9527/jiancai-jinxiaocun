import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import { importPartyDirectory } from '../app/party-directory.mjs';

const dbPath = process.argv[2];
if (!dbPath) throw new Error('请明确指定目标账套文件');
if (!statSync(dbPath).isFile()) throw new Error('目标账套文件不存在');
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const db = new DatabaseSync(dbPath, { open: false });
try {
  db.open();
  const schema = db.prepare("SELECT body FROM records WHERE bucket='settings' AND id='schema'").get();
  if (!schema || JSON.parse(schema.body).application !== 'project-materials-trial') throw new Error('目标文件不是进销存账套');
  console.log(JSON.stringify(importPartyDirectory(db, rows)));
} finally {
  if (db.isOpen) db.close();
}
