import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const tables=['records','catalog','archive','parties','finance'];
export function clearAccount(dbPath,backupDir){
  const db=new DatabaseSync(dbPath,{timeout:10000});
  let filename;
  try{
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    try{
      const integrity=db.prepare('PRAGMA quick_check').get();
      if(Object.values(integrity)[0]!=='ok')throw new Error('原账套完整性检查失败');
      const snapshot=Object.fromEntries(tables.map(name=>[name,db.prepare(`SELECT * FROM ${name}`).all()]));
      const settings=snapshot.records.filter(r=>r.bucket==='settings');
      const schema=settings.find(r=>r.id==='schema');
      if(!settings.some(r=>r.id==='auth')||!settings.some(r=>r.id==='initialized')||!schema||JSON.parse(schema.body).application!=='project-materials-trial')throw new Error('账套身份或主管账户不完整，已停止');
      const created_at=new Date().toISOString();
      const value={format:'JXC_TRIAL_BACKUP',version:1,created_at,tables:snapshot};
      const bytes=gzipSync(Buffer.from(JSON.stringify(value)));
      fs.mkdirSync(backupDir,{recursive:true});
      filename=`清空前完整备份-${created_at.replace(/[:.]/g,'-')}-${crypto.randomUUID().slice(0,8)}.jxc-backup.gz`;
      const dest=path.join(backupDir,filename);
      const fd=fs.openSync(dest,'wx');
      try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      const verified=JSON.parse(gunzipSync(fs.readFileSync(dest)).toString('utf8'));
      if(verified.format!==value.format||tables.some(name=>verified.tables[name].length!==snapshot[name].length))throw new Error('备份校验失败，已停止');
      for(const name of ['catalog','archive','parties','finance'])db.exec(`DELETE FROM ${name}`);
      db.prepare("DELETE FROM records WHERE bucket<>'settings' OR id NOT IN ('auth','schema','precision','initialized')").run();
      const save=db.prepare('INSERT INTO records(bucket,id,body) VALUES (?,?,?)');
      save.run('settings','last_backup',JSON.stringify({id:'last_backup',filename,at:created_at,success:true}));
      const auditId=crypto.randomUUID();
      save.run('audit',auditId,JSON.stringify({id:auditId,at:created_at,action:'清空账套',username:'本机操作',backup:filename}));
      if(tables.some(name=>name!=='records'&&db.prepare(`SELECT count(*) n FROM ${name}`).get().n!==0))throw new Error('清理后核对失败');
      db.exec('COMMIT');
      return {filename,counts:Object.fromEntries(tables.map(name=>[name,snapshot[name].length]))};
    }catch(error){db.exec('ROLLBACK');throw error;}
  }finally{db.close();}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  console.log(JSON.stringify(clearAccount(path.join(root,'data','trial.sqlite'),path.join(root,'backups'))));
}
