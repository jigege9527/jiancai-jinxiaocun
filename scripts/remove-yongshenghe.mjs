import fs from 'node:fs';import path from 'node:path';import {gzipSync,gunzipSync}from'node:zlib';import {DatabaseSync}from'node:sqlite';import assert from'node:assert/strict';
const target=new Set(['5edb6a8090184a0da3fee8726a47b279']);
const accounts=[['xcsm','data/accounts/xcsm/trial.sqlite']];
const tables=['records','catalog','archive','parties','finance'];
const stamp=new Date().toISOString().replace(/[:.]/g,'-');const plans=[];
for(const [account,file]of accounts){
 const db=new DatabaseSync(file);const snapshot=Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t).all()]));
 const records=snapshot.records.map(r=>({...r,value:JSON.parse(r.body)}));
 assert.equal(records.filter(r=>r.bucket==='projects'&&target.has(r.id)&&r.value.name.includes('永胜河')).length,1,'项目归属有变化');
 assert.ok(!records.some(r=>['documents','finance_entries','counts','transfer_drafts'].includes(r.bucket)&&target.has(r.value.project_id??r.value.source_project_id)),'发现新业务，需重新核对联动');
 assert.ok(!records.some(r=>r.bucket==='settings'&&['opening','transfer_ledger_v2'].includes(r.id)),'发现新增期初或调拨');
 const ledger=records.find(r=>r.bucket==='settings'&&r.id==='ledger')?.value;assert.ok(!ledger?.movements?.length,'发现新库存业务');
 const remove={};
 for(const table of tables)remove[table]=snapshot[table].filter(r=>{
   const value=JSON.parse(r.body);
   if(table==='records')return ['projects','materials','legacy_store_mappings'].includes(r.bucket)&&(target.has(value.project_id)||r.bucket==='projects'&&target.has(r.id));
   return target.has(r.project_id)||target.has(value.project_id);
 });
 plans.push({account,file,db,snapshot,remove});
}
try{
 console.log(JSON.stringify(plans.map(p=>({account:p.account,counts:Object.fromEntries(tables.map(t=>[t,p.remove[t].length]))}))));
 if(process.argv.includes('--apply')){
   // Retain native, restorable snapshots before either account is changed.
   for(const p of plans){
     const backupTables=structuredClone(p.snapshot);
     const primaryDb=new DatabaseSync('data/trial.sqlite',{readOnly:true});
     const primaryAuth=primaryDb.prepare("SELECT * FROM records WHERE bucket='settings' AND id='auth'").get();primaryDb.close();
     backupTables.records=backupTables.records.filter(r=>r.bucket!=='settings'||r.id!=='auth');
     if(!backupTables.records.some(r=>r.bucket==='settings'&&r.id==='auth')){assert.ok(primaryAuth);backupTables.records.push(primaryAuth);}
     const value={format:'JXC_TRIAL_BACKUP',version:1,created_at:new Date().toISOString(),account_id:p.account,tables:backupTables};
     fs.mkdirSync('backups',{recursive:true});p.backup=path.resolve('backups',`删除永胜河前-${p.account}-${stamp}.jxc-backup.gz`);
     const bytes=gzipSync(Buffer.from(JSON.stringify(value)));fs.writeFileSync(p.backup,bytes,{flag:'wx'});assert.ok(JSON.stringify(JSON.parse(gunzipSync(fs.readFileSync(p.backup))).tables)===JSON.stringify(backupTables),'备份校验失败');
   }
   for(const p of plans)p.db.exec('PRAGMA busy_timeout=10000;BEGIN IMMEDIATE');
   try{
     for(const p of plans){
       for(const table of tables){
         for(const row of p.remove[table]){if(table==='records')p.db.prepare('DELETE FROM records WHERE bucket=? AND id=?').run(row.bucket,row.id);else p.db.prepare('DELETE FROM '+table+' WHERE id=?').run(row.id);}
         const expected=p.snapshot[table].filter(r=>!p.remove[table].includes(r));
         const sort=rows=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
         assert.deepEqual(sort(p.db.prepare('SELECT * FROM '+table).all()),sort(expected),'非目标记录发生变化');
       }
       assert.equal(Object.values(p.db.prepare('PRAGMA quick_check').get())[0],'ok');
     }
     for(const p of plans)p.db.exec('COMMIT');
   }catch(error){for(const p of plans){try{p.db.exec('ROLLBACK');}catch{}}throw error;}
   const report=plans.map(p=>({account:p.account,backup:p.backup,deleted:Object.fromEntries(tables.map(t=>[t,p.remove[t].length]))}));
   fs.mkdirSync('test-output',{recursive:true});fs.writeFileSync('test-output/永胜河删除结果.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }
}finally{for(const p of plans)p.db.close();}


