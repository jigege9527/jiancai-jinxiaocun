import fs from 'node:fs';import path from 'node:path';import {gzipSync,gunzipSync}from'node:zlib';import{DatabaseSync}from'node:sqlite';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{validateHistoryEdit,historyDocumentSummary}from'../app/history-document.mjs';import{tradeBalances}from'../app/finance.mjs';import{dec,str}from'../app/core.mjs';
const db=new DatabaseSync('data/trial.sqlite');db.exec('PRAGMA busy_timeout=10000');
const tables=['records','catalog','archive','parties','finance'];const key='3fb86d3929fd:PXX-20240620-00018';const projectId='1a532e89dc51425caa0f635f7d5cf83a';
const snapshot=Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t).all()]));
const raw=db.prepare('SELECT * FROM archive WHERE id=?').get(key);assert.equal(raw.project_id,projectId);const original=JSON.parse(raw.body);assert.equal(original.company_id,'company_gxsm');
assert.ok(!db.prepare('SELECT id FROM records WHERE bucket=? AND id=?').get('history_document_edits',key),'已存在修改，停止重复操作');
assert.equal(dec(original.gross),dec('2104343.29'));assert.equal(dec(original.paid),dec('1375000'));assert.equal(dec(original.outstanding),dec('729343.29'));
const deduction=str(dec(original.gross)-dec('2026466.18'));assert.equal(dec(deduction),dec('77877.11'));
const note='甲方结算审减：原结算金额 2,104,343.29 元，甲方审减 77,877.11 元，最终结算 2,026,466.18 元。按用户确认以最终结算为准；已收款 1,375,000.00 元不变，未收余额 651,466.18 元。';
const input={...original,project_id:projectId,gross:'2026466.18',outstanding:'651466.18',lines:[...original.lines,{code:'',name:'甲方审减（结算调整）',spec:'以最终结算金额为准',unit:'',quantity:'0',net_price:null,tax_rate:null,net:null,tax:null,gross:'-'+deduction,remark:note}]};
const changes=validateHistoryEdit(input,{...original,project_id:projectId},()=>true,m=>{throw Error(m);});
assert.equal(changes.lines.length,original.lines.length+1);assert.equal(changes.lines.reduce((s,l)=>s+dec(l.gross||'0'),0n),dec(changes.gross));assert.equal(dec(changes.gross)-dec(changes.paid),dec(changes.outstanding));
const at=new Date().toISOString();const edit={...changes,id:key,revision:1,updated_at:at,settlement_adjustment:{reason:'甲方审减',original_gross:original.gross,deduction,final_gross:changes.gross,confirmed_at:at,basis:'用户确认甲方审减，以最终结算为准'}};
const pRow=db.prepare('SELECT * FROM records WHERE bucket=? AND id=?').get('projects',projectId);const p=JSON.parse(pRow.body);const project={...p,remark:(p.remark?p.remark+'\n':'')+note};
const balance=tradeBalances([{...historyDocumentSummary({...original,...edit,kind:'sale',project_id:projectId}),type:'sale',historical:true}],[])[0];assert.equal(dec(balance.balance),dec('651466.18'));
const stamp=at.replace(/[:.]/g,'-');const backup=path.resolve('backups',`农垦甲方审减前-gxsm-${stamp}.jxc-backup.gz`);fs.writeFileSync(backup,gzipSync(Buffer.from(JSON.stringify({tables:snapshot}))),{flag:'wx'});assert.deepEqual(JSON.parse(gunzipSync(fs.readFileSync(backup))).tables,JSON.parse(JSON.stringify(snapshot)));
if(process.argv.includes('--apply')){
 db.exec('BEGIN IMMEDIATE');try{
 assert.equal(db.prepare('SELECT body FROM archive WHERE id=?').get(key).body,raw.body);
 const put=db.prepare('INSERT OR REPLACE INTO records(bucket,id,body) VALUES(?,?,?)');put.run('history_document_edits',key,JSON.stringify(edit));put.run('projects',projectId,JSON.stringify(project));
 const audit={id:randomUUID(),at,action:'历史结算甲方审减',username:'用户授权调整',document_id:key,number:original.number,project_id:projectId,company_id:original.company_id,before:{gross:original.gross,paid:original.paid,outstanding:original.outstanding},after:{gross:edit.gross,paid:edit.paid,outstanding:edit.outstanding},deduction,remark:note,backup};put.run('audit',audit.id,JSON.stringify(audit));
 for(const t of tables.filter(t=>t!=='records'))assert.deepEqual(db.prepare('SELECT * FROM '+t).all(),snapshot[t],'原始资料被修改');
 const other=rows=>rows.filter(r=>!(['history_document_edits'].includes(r.bucket)&&r.id===key)&&!(r.bucket==='projects'&&r.id===projectId)&&r.bucket!=='audit');assert.deepEqual(other(db.prepare('SELECT * FROM records').all()),other(snapshot.records));
 assert.equal(Object.values(db.prepare('PRAGMA quick_check').get())[0],'ok');db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
}
const result={applied:process.argv.includes('--apply'),number:original.number,original:original.gross,deduction,final:edit.gross,paid:edit.paid,outstanding:balance.balance,backup};fs.writeFileSync('test-output/农垦甲方审减调整结果.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));db.close();
