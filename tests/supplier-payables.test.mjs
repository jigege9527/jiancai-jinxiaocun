import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { supplierPayables } from '../app/supplier-payables.mjs';
import { createApplication } from '../app/server.mjs';
import { createCompanySuite } from '../app/company-accounts.mjs';

const snapshot=(id,trades=[],entries=[])=>({account:{id,name:id,short_name:id},projects:[{id:'p',name:'共同项目'}],trades,entries});
const trade=(id,gross,extra={})=>({id,number:id,date:'2026-11-24',project_id:'p',party:'同一供应商',type:'purchase',gross,...extra});
test('supplier totals keep account-specific settlements even when document IDs collide',()=>{
  const data=[snapshot('gxsm',[trade('doc1','100')],[{id:'payment1',trade_id:'doc1',kind:'payment',amount:'20'}]),
    snapshot('xcsm',[trade('doc1','200')],[{id:'payment1',trade_id:'doc1',kind:'payment',amount:'50'}]),
    snapshot('ssjz',[trade('sale','999',{type:'sale'}),trade('small','0.1',{party:'小额供应商'}),trade('small2','0.2',{party:'小额供应商'})])];
  const report=supplierPayables(data);
  assert.equal(report.rows.find(r=>r.supplier==='同一供应商').payable,'230');
  assert.deepEqual(report.rows.find(r=>r.supplier==='同一供应商').breakdown.map(c=>c.payable),['80','150','0']);
  assert.equal(report.rows.find(r=>r.supplier==='小额供应商').payable,'0.3');assert.equal(report.totals.payable,'230.3');
  assert.equal(supplierPayables(data,{companies:'gxsm,xcsm',supplier:'同一'}).totals.payable,'230');
  assert.equal(supplierPayables(data,{companies:'gxsm'}).totals.payable,'80');
  assert.equal(supplierPayables(data,{project:'其他项目'}).rows.length,0);
  assert.equal(supplierPayables(data,{from:'2026-11-25'}).rows.length,0);
  assert.equal(supplierPayables(data,{to:'2026-11-24',number:'doc1'}).totals.payable,'230');
  assert.throws(()=>supplierPayables(data,{companies:'unknown'}),/有效的公司/);
  assert.throws(()=>supplierPayables(data,{from:'2026-02-30'}),/有效的单据日期/);
  assert.throws(()=>supplierPayables(data,{from:'2026-11-25',to:'2026-11-24'}),/开始日期/);
});

test('negative balances stay separate across companies and missing historical amounts remain unknown',()=>{
  const data=[snapshot('gxsm',[trade('positive','100'),trade('unknown','1',{party:'余额缺失供应商',historical:true,outstanding:null})]),
    snapshot('xcsm',[trade('credit','0',{historical:true,outstanding:'-50'})])];
  const report=supplierPayables(data);
  assert.equal(report.rows.find(r=>r.supplier==='同一供应商').payable,'100');
  assert.equal(report.rows.find(r=>r.supplier==='同一供应商').credit,'-50');
  assert.equal(report.totals.unknown,1);assert.equal(report.rows.find(r=>r.unknown).documents[0].balance,null);
  assert.equal(supplierPayables(data,{status:'credit'}).rows.length,1);
  assert.equal(supplierPayables(data,{status:'settled'}).rows.length,0);
  assert.equal(supplierPayables(data,{companies:'xcsm'}).rows.length,0);
  assert.equal(supplierPayables(data,{companies:'xcsm',status:'all'}).totals.credit,'-50');
});

test('receivable mode uses sales and receipts without netting payable amounts for the same party',()=>{
  const data=[snapshot('gxsm',[trade('buy','100'),trade('sell','500',{type:'sale'})],[{id:'r1',trade_id:'sell',kind:'receipt',amount:'100'}]),
    snapshot('xcsm',[trade('buy','200'),trade('sell','600',{type:'sale'})],[{id:'r1',trade_id:'sell',kind:'receipt',amount:'150'},{id:'void',trade_id:'sell',kind:'receipt',amount:'99',voided:true}])];
  const received=supplierPayables(data,{direction:'receivable',party:'同一'});
  assert.equal(received.direction,'receivable');assert.equal(received.totals.receivable,'850');assert.equal(received.totals.amount,'850');
  assert.equal(received.rows[0].customer,'同一供应商');assert.deepEqual(received.rows[0].breakdown.map(c=>c.receivable),['400','450']);
  assert.equal(received.rows[0].documents.length,2);assert.ok(received.rows[0].documents.every(d=>d.number==='sell'));
  assert.equal(supplierPayables(data).totals.payable,'300');
  assert.equal(supplierPayables(data,{direction:'receivable',companies:'xcsm',customer:'同一供应商'}).totals.amount,'450');
  assert.equal(supplierPayables(data,{direction:'receivable',from:'2026-11-25'}).rows.length,0);
  assert.throws(()=>supplierPayables(data,{direction:'both'}),/应收或应付/);
});

test('global payable API aggregates confirmed accounts while company finance views remain isolated',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-payables-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;let cookie='';
  const call=async(account,route,body,extra={})=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:base,Cookie:cookie,'X-JXC-Account':account,'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  try{
    assert.equal((await call('gxsm','payables-overview')).status,401);
    const user={username:'总览主管',password:'payables-overview-password'};await ok('gxsm','setup',user);await ok('xcsm','login',user);
    const saved={};
    for(const [account,amount,payment] of [['gxsm','100','20'],['xcsm','200','50'],['ssjz','300','0']]){
      const data=await ok(account,'bootstrap'),project=await ok(account,'projects',{name:'共同项目'}),category=await ok(account,'categories',{name:'材料'});
      const material=await ok(account,'materials',{project_id:project.id,category_id:category.id,code:'M',name:'材料',unit:'件'});
      await ok(account,'party-directory',{code:'S',name:'同一供应商',roles:['supplier'],category_ids:{}});
      const document=await ok(account,'documents',{type:'purchase',date:'2026-11-24',status:'posted',company_id:data.companies[0].id,project_id:project.id,party:'同一供应商',invoice_required:false,lines:[{material_id:material.id,quantity:'1',unit:'件',net_price:amount,tax_rate:'0'}]});
      if(payment!=='0')await ok(account,'finance-workspace',{kind:'payment',date:'2026-11-24',company_id:data.companies[0].id,project_id:project.id,party:'同一供应商',amount:payment,trade_id:document.id});
      saved[account]={company:data.companies[0].id,project:project.id,document,material};
    }
    const source=suite.applications.get('gxsm').db;
    const historical={id:'legacy',kind:'purchase',number:'LEGACY',date:'2026-10-01',party:'历史供应商',company_id:saved.gxsm.company,gross:'500',paid:'400',outstanding:'100',lines:[]};
    for(const row of [historical,{...historical,id:'pending',number:'PENDING',allocation_status:'pending',company_id:null,outstanding:'9999'},{...historical,id:'foreign',company_id:saved.xcsm.company,outstanding:'9999'}])source.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(row.id,row.kind,row.number,row.date,row.party,'项目',saved.gxsm.project,null,JSON.stringify(row));
    source.prepare('INSERT INTO finance VALUES (?,?)').run('old-payment',JSON.stringify({id:'old-payment',type:'财务-付款单',party:'历史供应商',amount:'-400',company_id:saved.gxsm.company}));
    const report=await ok('ssjz','payables-overview');
    assert.equal(report.rows.find(r=>r.supplier==='同一供应商').payable,'530');
    assert.deepEqual(report.rows.find(r=>r.supplier==='同一供应商').breakdown.map(r=>r.payable),['80','150','300']);
    assert.equal(report.rows.find(r=>r.supplier==='历史供应商').payable,'100');assert.equal(report.totals.payable,'630');
    assert.equal((await ok('gxsm','payables-overview?companies=gxsm,xcsm&supplier='+encodeURIComponent('同一供应商'))).totals.payable,'230');
    const local=await ok('ssjz','finance-workspace');assert.equal(local.trades.length,1);assert.ok(local.trades.every(t=>t.company_id===saved.ssjz.company));
    for(const [account,price,receipt] of [['gxsm','400','40'],['xcsm','500','50'],['ssjz','600','60']]){
      const data=saved[account];
      const sale=await ok(account,'documents',{type:'sale',date:'2026-11-24',status:'posted',company_id:data.company,project_id:data.project,party:'同一供应商',invoice_required:false,lines:[{material_id:data.material.id,quantity:'1',unit:'件',net_price:price,tax_rate:'0'}]});
      await ok(account,'finance-workspace',{kind:'receipt',date:'2026-11-24',company_id:data.company,project_id:data.project,party:'同一供应商',amount:receipt,trade_id:sale.id});
    }
    const oldSale={...historical,id:'legacy-sale',kind:'sale',number:'LEGACY-SALE',party:'历史客户',gross:'900',paid:'600',outstanding:'300'};
    source.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(oldSale.id,oldSale.kind,oldSale.number,oldSale.date,oldSale.party,'项目',saved.gxsm.project,null,JSON.stringify(oldSale));
    const receivable=await ok('gxsm','balances-overview?direction=receivable');
    assert.equal(receivable.totals.receivable,'1650');
    assert.equal(receivable.rows.find(r=>r.customer==='同一供应商').receivable,'1350');
    assert.deepEqual(receivable.rows.find(r=>r.customer==='同一供应商').breakdown.map(c=>c.receivable),['360','450','540']);
    assert.equal((await ok('xcsm','balances-overview?direction=receivable&companies=xcsm')).totals.amount,'450');
    assert.equal((await ok('ssjz','balances-overview?direction=payable')).totals.payable,'630');
    assert.equal((await ok('gxsm','balances-overview?direction=receivable&customer='+encodeURIComponent('历史客户'))).totals.amount,'300');
    assert.equal((await call('gxsm','balances-overview?direction=both')).status,400);
    assert.equal((await call('gxsm','balances-overview?direction=receivable',undefined,{Cookie:''})).status,401);
    assert.equal((await call('gxsm','payables-overview',undefined,{Cookie:''})).status,401);
    assert.equal((await call('gxsm','payables-overview?companies=bad')).status,400);
    assert.equal((await call('gxsm','payables-overview',{})).status,405);
  }finally{
    await new Promise(r=>server.close(r));suite.close();assert.ok(path.resolve(temporary).startsWith(path.join(os.tmpdir(),'jxc-payables-')));fs.rmSync(temporary,{recursive:true,force:true});
  }
});
