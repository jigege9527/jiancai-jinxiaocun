import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { buildCompanyAllocation } from '../app/company-allocation.mjs';

const tables=['records','catalog','archive','parties','finance'];
export const snapshot=(db,schema='main')=>Object.fromEntries(tables.map(table=>[table,db.prepare(`SELECT * FROM ${schema}.${table} ORDER BY ${table==='records'?'bucket,id':'id'}`).all()]));
export function backup(value,directory,account,at){
  fs.mkdirSync(directory,{recursive:true});
  const filename=`业务归属拆分前备份-${account}-${at.replace(/[:.]/g,'-')}-${crypto.randomUUID().slice(0,8)}.jxc-backup.gz`;
  const bytes=gzipSync(Buffer.from(JSON.stringify({format:'JXC_TRIAL_BACKUP',version:1,created_at:at,account_id:account,tables:value})));
  const location=path.join(directory,filename),fd=fs.openSync(location,'wx');
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const checked=JSON.parse(gunzipSync(fs.readFileSync(location)));
  if(JSON.stringify(checked.tables)!==JSON.stringify(value))throw new Error('备份校验失败');
  return filename;
}
export function splitCompanyBusiness(root,{apply=false,cloudMixedToGx=false,beforeCommit}={}){
  const sourceFile=path.join(root,'data','trial.sqlite'),targetFile=path.join(root,'data','accounts','xcsm','trial.sqlite');
  if(!fs.existsSync(sourceFile)||!fs.existsSync(targetFile))throw new Error('请先建立三家公司账套');
  if(!apply){
    const source=new DatabaseSync(sourceFile,{readOnly:true}),target=new DatabaseSync(targetFile,{readOnly:true});
    try{return buildCompanyAllocation(snapshot(source),snapshot(target),{cloudMixedToGx});}
    finally{source.close();target.close();}
  }
  const db=new DatabaseSync(sourceFile);
  let inTransaction=false;
  try{
    db.exec('PRAGMA busy_timeout=5000');
    // Rollback journals allow one atomic commit across both databases on this disk.
    if(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')throw new Error('请先停止本机系统服务');
    db.prepare('ATTACH DATABASE ? AS xc').run(targetFile);
    if(db.prepare('PRAGMA xc.journal_mode=DELETE').get().journal_mode!=='delete')throw new Error('请先停止本机系统服务');
    db.exec('PRAGMA synchronous=FULL; PRAGMA xc.synchronous=FULL; BEGIN IMMEDIATE');inTransaction=true;
    for(const schema of ['main','xc'])if(Object.values(db.prepare(`PRAGMA ${schema}.quick_check`).get())[0]!=='ok')throw new Error('账套完整性检查失败');
    const original=snapshot(db),originalTarget=snapshot(db,'xc');
    const plan=buildCompanyAllocation(original,originalTarget,{cloudMixedToGx});
    if(plan.already_applied){db.exec('ROLLBACK');inTransaction=false;return plan;}
    const at=new Date().toISOString();
    const backups={gxsm:backup(original,path.join(root,'backups'),'gxsm',at),xcsm:backup(originalTarget,path.join(root,'backups','xcsm'),'xcsm',at)};
    for(const [schema,account,value] of [['main','gxsm',plan.source],['xc','xcsm',plan.target]]){
      value.records=value.records.filter(r=>r.bucket!=='settings'||r.id!=='last_backup');
      value.records.push({bucket:'settings',id:'last_backup',body:JSON.stringify({id:'last_backup',filename:backups[account],at,success:true})});
      const audit={id:crypto.randomUUID(),at,action:'按用户确认拆分商贸业务',username:'本机迁移',migration_id:plan.summary.migration_id,
        account_id:account,backups,counts:plan.summary.accounts[account],pending_finance:account==='gxsm'?plan.summary.pending_finance:0};
      value.records.push({bucket:'audit',id:audit.id,body:JSON.stringify(audit)});
      for(const table of tables){
        const columns=db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map(c=>c.name);
        db.exec(`DELETE FROM ${schema}.${table}`);
        const insert=db.prepare(`INSERT INTO ${schema}.${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
        for(const row of value[table])insert.run(...columns.map(c=>row[c]??null));
      }
      if(Object.values(db.prepare(`PRAGMA ${schema}.quick_check`).get())[0]!=='ok')throw new Error('拆分后完整性检查失败');
    }
    beforeCommit?.(db);
    db.exec('COMMIT');inTransaction=false;
    return {...plan,backups};
  }catch(error){if(inTransaction)db.exec('ROLLBACK');throw error;}
  finally{db.close();}
}

export function allocationReport(result){
  const table=(headers,rows)=>'| '+headers.join(' | ')+' |\n| '+headers.map(()=> '---').join(' | ')+' |\n'+rows.map(r=>'| '+r.join(' | ')+' |').join('\n');
  const name={gxsm:'云南亘旭商贸',xcsm:'云南雄程商贸'};
  return [
    '# 商贸业务归属拆分结果',
    '',
    '用户确认：雄程 1、4、5、7、13、14；亘旭 2、3、6、8、9、10、11、12。7 张云大混合编号单据整单（含红油漆）归亘旭。原单号、明细、金额和文件来源均保留。署舜不变。',
    '',
    table(['公司','项目数','材料数','采购单','销售单','已确认财务单','暂存待确认财务单'],Object.entries(result.summary.accounts).map(([code,s])=>[name[code],s.projects,s.materials,s.purchase,s.sale,s.confirmed_finance,s.finance-s.confirmed_finance])),
    '',
    '共享项目按各自材料和业务分别保留；同一供应商与两家公司均有业务时，其联系资料分别建档。待确认财务单据暂存亘旭并明确标记，不视为已确认属于亘旭。未重建历史库存或期初余额。',
    '',
    '## 拆分前备份',
    ...Object.entries(result.backups||{}).map(([code,file])=>'- '+name[code]+'：'+file),
    '',
    '## 财务归属待确认明细',
    '',
    table(['单号','日期','类型','结算单位','原始金额'],(result.pendingFinance||[]).map(r=>[r.number,r.date,r.type,r.party||'未填写',r.amount??'—'])),
    '',
  ].join('\n');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  const apply=process.argv.includes('--apply');
  const result=splitCompanyBusiness(root,{apply,cloudMixedToGx:process.argv.includes('--cloud-mixed-to-gx')});
  if(apply&&!result.already_applied)fs.writeFileSync(path.join(root,'reports','商贸业务拆分结果-2026-11-19.md'),allocationReport(result));
  console.log(JSON.stringify({mode:apply?'apply':'preview',already_applied:result.already_applied,summary:result.summary,backups:result.backups}));
}
