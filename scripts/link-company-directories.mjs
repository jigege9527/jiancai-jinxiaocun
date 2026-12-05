import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { snapshot, backup } from './split-company-business.mjs';

const read=(data,bucket)=>data.records.filter(row=>row.bucket===bucket).map(row=>JSON.parse(row.body));
export function directoryLinks(snapshots){
  const stores=new Map(),companies={};
  for(const [account,data] of Object.entries(snapshots)){
    companies[account]=read(data,'companies').find(c=>c.code===account)?.id;
    if(!companies[account])throw new Error('公司身份不完整');
    for(const store of read(data,'legacy_store_mappings')){
      const previous=stores.get(store.name);
      stores.set(store.name,previous&&previous!==account?'ambiguous':account);
    }
  }
  const changes=[];
  for(const [source,data] of Object.entries(snapshots)){
    for(const party of read(data,'party_directory')){
      const target=stores.get(party.name);
      if(!party.roles?.includes('customer')||!target||target==='ambiguous'||source===target||party.company_id===companies[target])continue;
      const other=read(snapshots[target],'party_directory').find(p=>p.id===party.id||p.code===party.code||p.name===party.name);
      if(other&&JSON.stringify(other)!==JSON.stringify(party))throw new Error('客户档案已有不同版本，需核对：'+party.name);
      changes.push({source,target,party,company_id:companies[target],copy:!other});
    }
  }
  return changes;
}
export function linkCompanyDirectories(root,{apply=false}={}){
  const primary=path.join(root,'data','trial.sqlite'),secondary=path.join(root,'data','accounts','xcsm','trial.sqlite');
  if(!fs.existsSync(primary)||!fs.existsSync(secondary))throw new Error('公司账套不存在');
  const db=new DatabaseSync(primary,{readOnly:!apply});let active=false;
  try{
    db.exec('PRAGMA busy_timeout=5000');
    if(apply&&db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')throw new Error('请先关闭系统服务');
    db.prepare('ATTACH DATABASE ? AS xc').run(secondary);
    if(apply&&db.prepare('PRAGMA xc.journal_mode=DELETE').get().journal_mode!=='delete')throw new Error('请先关闭系统服务');
    if(apply){db.exec('PRAGMA synchronous=FULL; PRAGMA xc.synchronous=FULL; BEGIN IMMEDIATE');active=true;}
    const snapshots={gxsm:snapshot(db),xcsm:snapshot(db,'xc')},changes=directoryLinks(snapshots);
    const files={};
    if(apply&&changes.length){
      const at=new Date().toISOString(),schemas={gxsm:'main',xcsm:'xc'};
      for(const [account,value] of Object.entries(snapshots))files[account]=backup(value,path.join(root,'backups',...(account==='gxsm'?[]:[account])),account,at);
      for(const change of changes){
        const row={...change.party,company_id:change.company_id};
        for(const account of new Set([change.source,change.target]))db.prepare(`INSERT OR REPLACE INTO ${schemas[account]}.records VALUES ('party_directory',?,?)`).run(row.id,JSON.stringify(row));
      }
      for(const schema of ['main','xc']){
        const id=crypto.randomUUID();
        db.prepare(`INSERT INTO ${schema}.records VALUES ('audit',?,?)`).run(id,JSON.stringify({id,at,username:'本机关联',action:'按已确认项目关联客户档案',changes:changes.map(({source,target,party})=>({source,target,name:party.name})),backups:files}));
      }
    }
    if(active){db.exec('COMMIT');active=false;}
    return {applied:apply,changes:changes.map(({source,target,party})=>({source,target,id:party.id,name:party.name})),backups:files};
  }catch(error){if(active)db.exec('ROLLBACK');throw error;}
  finally{db.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  console.log(JSON.stringify(linkCompanyDirectories(root,{apply:process.argv.includes('--apply')})));
}
