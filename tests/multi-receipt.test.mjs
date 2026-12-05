import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import {createApplication} from '../app/server.mjs';
for(const [docType,kind]of [['sale','receipt'],['purchase','payment']])test(kind+' allocates across documents and supports edit and void',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-receipts-'));const app=createApplication({dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backups'),seedPath:path.join(dir,'none')});const server=http.createServer(app.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;let cookie='';
 const call=async(route,body)=>{const r=await fetch(base+'/api/v1/'+route,{method:body?'POST':'GET',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,body:await r.json()};};
 try{
  await call('setup',{username:'测试',password:'test-password',company:'公司'});await call('login',{username:'测试',password:'test-password'});const company=(await call('bootstrap')).body.companies[0].id;
  const m=(await call('materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'M',name:'材料',unit:'吨'})).body;
  const sales=[];for(const price of ['100','200'])sales.push((await call('documents',{company_id:company,project_id:'proj_xylh',type:docType,status:'posted',date:'2026-11-01',party:'客户',invoice_required:false,lines:[{material_id:m.id,quantity:'1',unit:'吨',net_price:price,tax_rate:'0'}]})).body);
  const receipt=await call('finance-workspace',{kind,company_id:company,project_id:'proj_xylh',date:'2026-11-02',party:'客户',amount:'250',auto_allocate:true});assert.equal(receipt.status,200,JSON.stringify(receipt.body));assert.deepEqual(receipt.body.allocations.map(a=>a.amount),['100','150']);
  let workspace=(await call('finance-workspace')).body;assert.deepEqual(workspace.trades.map(t=>t.balance).sort(),['0','50']);
  const edited=await call('finance-workspace',{...receipt.body,amount:'200',allocations:[{trade_id:sales[0].id,amount:'100'},{trade_id:sales[1].id,amount:'100'}]});assert.equal(edited.status,200,JSON.stringify(edited.body));
  workspace=(await call('finance-workspace')).body;assert.deepEqual(workspace.trades.map(t=>t.balance).sort(),['0','100']);
  assert.equal((await call('finance-workspace',{...edited.body,allocations:[{trade_id:sales[0].id,amount:'200'}]})).status,400);
  assert.equal((await call('finance-workspace',{id:edited.body.id,revision:edited.body.revision,void:true})).status,200);
  workspace=(await call('finance-workspace')).body;assert.deepEqual(workspace.trades.map(t=>t.balance).sort(),['100','200']);
 }finally{await new Promise(r=>server.close(r));app.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
