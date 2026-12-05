import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCompanySuite } from '../app/company-accounts.mjs';
import { createApplication } from '../app/server.mjs';

test('funds offset, refunds and reversals synchronize lease balances and finance atomically',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-funds-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backups'),seedPath:path.join(dir,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;let cookie='';
  const call=async(route,body)=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{'X-JXC-Account':'ssjz',Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];return {status:response.status,body:await response.json()};
  };
  const ok=async(route,body)=>{const result=await call(route,body);assert.equal(result.status,200,JSON.stringify(result.body));return result.body;};
  try{
    await ok('setup',{username:'测试',password:'test-password'});await ok('login',{username:'测试',password:'test-password'});
    const project=await ok('projects',{name:'机械项目'});
    const asset=await ok('machinery/assets',{project_id:project.id,date:'2026-11-01',code:'J1',name:'挖掘机'});
    const fuel=await ok('machinery/expenses',{asset_id:asset.id,date:'2026-11-02',expense_type:'fuel',quantity:'50',rate:'7.5',tax_rate:'13',account:'银行'});
    assert.equal(fuel.gross,'423.75');
    const expenseFinance=(await ok('finance-workspace')).entries.find(e=>e.machine_expense_id===fuel.id);
    assert.equal(expenseFinance.amount,'423.75');
    assert.equal((await call('finance-workspace',{id:expenseFinance.id,void:true})).status,400);
    await ok('machinery/expenses',{id:fuel.id,date:fuel.date,revision:fuel.revision,void:true});
    assert.equal((await ok('finance-workspace')).entries.some(e=>e.id===expenseFinance.id&&!e.voided),false);
    const rental=await ok('machinery/rentals',{asset_id:asset.id,date:'2026-11-01',start:'2026-11-01',party:'出租方',unit:'月',rate:'3000',tax_rate:'0',status:'active',billing_mode:'calendar'});
    const settlement=await ok('machinery/settlements',{date:'2026-11-30',from:'2026-11-01',to:'2026-11-30',rental_id:rental.id,status:'posted'});
    const source=await ok('machinery/funds',{date:'2026-11-01',rental_id:rental.id,operation:'deposit',amount:'1000',account:'银行'});
    const offset=await ok('machinery/funds',{date:'2026-11-30',source_id:source.id,settlement_id:settlement.id,operation:'offset',amount:'600'});
    assert.equal((await call('machinery/payments',{date:'2026-11-30',settlement_id:settlement.id,amount:'2401'})).status,400);
    const refund=await ok('machinery/funds',{date:'2026-11-30',source_id:source.id,operation:'refund',amount:'400'});
    const records=await ok('machinery');
    assert.equal(records.funds.find(f=>f.id===source.id).remaining,'0');
    assert.equal(records.settlements[0].balance,'2400');
    const finance=await ok('finance-workspace');
    assert.equal(finance.trades.find(t=>t.id==='machinery:'+settlement.id).balance,'2400');
    assert.equal((await call('machinery/funds',{date:'2026-11-30',source_id:source.id,operation:'refund',amount:'1'})).status,400);
    assert.equal((await call('machinery/funds',{id:source.id,revision:source.revision,date:source.date,void:true})).status,400);
    assert.equal((await call('finance-workspace',{id:'machine-fund:'+source.id,void:true})).status,400);
    await ok('machinery/funds',{id:refund.id,revision:refund.revision,date:refund.date,void:true});
    await ok('machinery/funds',{id:offset.id,revision:offset.revision,date:offset.date,void:true});
    assert.equal((await ok('machinery')).settlements[0].balance,'3000');
    await ok('machinery/funds',{id:source.id,revision:source.revision,date:source.date,void:true});
  }finally{await new Promise(r=>server.close(r));suite.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
