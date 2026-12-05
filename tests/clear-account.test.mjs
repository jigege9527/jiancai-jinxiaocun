import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../app/server.mjs';
import { clearAccount } from '../scripts/clear-account.mjs';

test('clearing backs up complete data and preserves account and initialization',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-clear-'));
  try{
    const dataDir=path.join(dir,'data'),backupDir=path.join(dir,'backup');
    const app=createApplication({root:process.cwd(),dataDir,backupDir,seedPath:path.join(dir,'none')});
    const db=app.db;
    db.prepare('INSERT INTO records VALUES (?,?,?)').run('settings','auth',JSON.stringify({id:'auth',username:'测试'}));
    db.prepare('INSERT INTO records VALUES (?,?,?)').run('documents','doc1',JSON.stringify({id:'doc1'}));
    db.prepare('INSERT INTO catalog VALUES (?,?)').run('m1','{}');app.close();
    const result=clearAccount(path.join(dataDir,'trial.sqlite'),backupDir);
    const backup=JSON.parse(gunzipSync(fs.readFileSync(path.join(backupDir,result.filename))));
    assert.equal(backup.format,'JXC_TRIAL_BACKUP');assert.ok(backup.tables.records.some(r=>r.bucket==='documents'&&r.id==='doc1'));assert.equal(backup.tables.catalog.length,1);
    const check=new DatabaseSync(path.join(dataDir,'trial.sqlite'));
    assert.equal(check.prepare('SELECT count(*) n FROM catalog').get().n,0);
    assert.equal(check.prepare("SELECT count(*) n FROM records WHERE bucket='documents'").get().n,0);
    assert.equal(check.prepare("SELECT count(*) n FROM records WHERE bucket='companies'").get().n,0);
    assert.equal(check.prepare("SELECT count(*) n FROM records WHERE bucket='settings' AND id IN ('auth','initialized')").get().n,2);check.close();
    const reopened=createApplication({root:process.cwd(),dataDir,backupDir,seedPath:path.join(dir,'none')});
    assert.equal(reopened.db.prepare("SELECT count(*) n FROM records WHERE bucket='projects'").get().n,0);reopened.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
