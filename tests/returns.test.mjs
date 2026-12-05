import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { replay, dec } from '../app/core.mjs';
import { prepareReturn, returnAvailability, attachReturnCredits } from '../app/returns.mjs';
import { tradeBalances, validateFinance } from '../app/finance.mjs';
import { createApplication } from '../app/server.mjs';
import { createCompanySuite } from '../app/company-accounts.mjs';
import { renderPrintDocument } from '../app/public/print.js';

const material={id:'m',project_id:'p',unit:'件'};
const original=(type,seq,quantity,net,extra={})=>({id:'d'+seq,number:'D'+seq,type,status:'posted',sequence:seq,posted_sequence:seq,date:'2026-11-20',
  company_id:'c',project_id:'p',warehouse_id:'w',party:'往来单位',team:'一班',location:'一层',gross:net,
  lines:[{line_id:'line'+seq,material_id:'m',name:'测试材料',quantity,factor:'1',unit:'件',net_price:'0',net,tax:'0',gross:net}],...extra});
const returned=(source,documents,quantity,extra={})=>prepareReturn({type:source.type+'_return',return_original_id:source.id,date:'2026-11-24',reason:'剩余退回',status:'posted',
  lines:[{return_line_id:source.lines[0].line_id,quantity}],...extra},{documents,username:'测试'});

test('returns restore original outgoing cost instead of selling price, recalculate with upstream prices, and conserve rounded totals',()=>{
  const purchase=original('purchase',1,'10','100'),sale=original('sale',2,'3','99'),issue=original('issue',3,'2','0');
  let documents=[purchase,sale,issue];
  const first=returned(sale,documents,'1');documents.push(first);
  const rest=returned(sale,documents,'2');documents.push(rest);
  const issueReturn=returned(issue,documents,'1');documents.push(issueReturn);
  let ledger=replay(documents,[material]);
  assert.equal(ledger.movements.find(row=>row.document_id===first.id).known_cost,'10');
  assert.equal(ledger.stocks[0].quantity,'9');assert.equal(ledger.stocks[0].cost,'90');
  purchase.lines[0].net='200';ledger=replay(documents,[material]);
  assert.equal(ledger.stocks[0].cost,'180');
  assert.equal(ledger.movements.find(row=>row.document_id===first.id).known_cost,'20');
  const tiny=original('purchase',1,'3','0.00000002');tiny.lines[0].factor='0.33333333';
  const parts=[tiny];for(let n=0;n<3;n++)parts.push(returned(tiny,parts,'1'));
  assert.equal(parts.slice(1).reduce((sum,doc)=>sum+dec(doc.gross),0n),dec(tiny.gross));
  assert.equal(replay(parts,[material]).stocks[0].quantity,'0');
  assert.equal(replay(parts,[material]).stocks[0].cost,'0');
  assert.throws(()=>returned(tiny,parts,'1'),/累计不能超过/);
  assert.equal(returnAvailability(tiny,parts)[0].available,'0');
});

test('pending original cost blocks returns and removing its backfill cannot silently introduce zero cost',()=>{
  const sale=original('sale',1,'3','60'),purchase=original('purchase',2,'3','30');
  const back=returned(sale,[sale,purchase],'1');
  assert.equal(replay([sale,purchase,back],[material]).stocks[0].cost,'10');
  assert.throws(()=>replay([sale,{...purchase,status:'deleted'},back],[material]),/成本待核算/);
  assert.throws(()=>replay([sale,{...back,posted_sequence:0}],[material]),/已过账原单/);
});

test('return credits and real refunds settle independently for purchase and sale',()=>{
  for(const type of ['purchase','sale']){
    const source=original(type,1,'10','100'),back=returned(source,[source],'4');
    const trades=attachReturnCredits([source],[source,back]);
    const payment={id:'paid',kind:type==='purchase'?'payment':'receipt',amount:'100',date:'2026-11-24',company_id:'c',project_id:'p',party:source.party,trade_id:source.id};
    assert.equal(tradeBalances(trades,[payment])[0].balance,'-40');
    const refund={...payment,id:'refund',kind:type+'_refund',amount:'40',return_id:back.id};
    const fail=message=>{throw new Error(message);};
    validateFinance([payment,refund],trades,fail);
    assert.equal(tradeBalances(trades,[payment,refund])[0].balance,'0');
    assert.throws(()=>validateFinance([payment,{...refund,amount:'41'}],trades,fail),/超过关联退货单/);
    assert.throws(()=>validateFinance([refund],trades,fail),/超过该原单/);
    assert.throws(()=>validateFinance([payment,refund],attachReturnCredits([source],[source]),fail),/有效的退货单/);
    const html=renderPrintDocument(back,{companies:[{id:'c',name:'测试公司'}],projects:[{id:'p',name:'项目'}],materials:[material]});
    assert.match(html,/关联原单：D1/);assert.match(html,/退回原因：剩余退回/);
  }
});

test('return APIs protect quantities, scope, source edits, refunds and recycle atomically',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-returns-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
  const server=http.createServer(suite.handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;let cookie='';
  const call=async(route,body,account='gxsm')=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:base,'Content-Type':'application/json',Cookie:cookie,'X-JXC-Account':account},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  const invalid=async(...args)=>{const r=await call(...args);assert.equal(r.status,400,JSON.stringify(r.body));return r.body;};
  try{
    assert.equal((await call('returns')).status,401);
    await ok('setup',{username:'退回测试',password:'returns-test-password'});await ok('login',{username:'退回测试',password:'returns-test-password'});
    const project=await ok('projects',{name:'退回测试项目'}),category=await ok('categories',{name:'测试分类'});
    const item=await ok('materials',{project_id:project.id,category_id:category.id,code:'R1',name:'测试钢材',unit:'件'});
    const document=async(type,quantity,price,party)=>ok('documents',{type,date:'2026-11-20',project_id:project.id,status:'posted',party,invoice_required:false,team:'一班',location:'一层',lines:[{material_id:item.id,quantity,unit:'件',net_price:price,tax_rate:'13'}]});
    const purchase=await document('purchase','10','100','供应商'),sale=await document('sale','4','200','客户'),issue=await document('issue','2','0','');
    const finance=(source,kind,amount,extra={})=>({kind,amount,company_id:source.company_id,project_id:source.project_id,party:source.party,date:'2026-11-24',trade_id:source.id,...extra});
    const paid=await ok('finance-workspace',finance(purchase,'payment','1130'));
    const received=await ok('finance-workspace',finance(sale,'receipt','904'));
    const input=(source,quantity,status='posted')=>({type:source.type+'_return',return_original_id:source.id,status,date:'2026-11-24',reason:'剩余退回',lines:[{return_line_id:source.lines[0].line_id,quantity}]});
    const initial=await ok('ledger');assert.equal(initial.stocks[0].quantity,'4');
    const draft=await ok('returns',input(sale,'2','draft'));
    assert.deepEqual((await ok('ledger')).movements,initial.movements);
    await invalid('documents',{...sale,remark:'不能修改已关联原单'});
    await invalid('documents/'+sale.id+'/delete',{});
    await invalid('returns',{...input(sale,'1'),date:'2026-11-19'});
    await invalid('returns',{...input(sale,'1'),date:'2026-02-30'});
    await invalid('returns',input(sale,'5'));
    await invalid('returns',input(sale,'1'),'xcsm');
    assert.deepEqual(await ok('returns/sources?type=sale',undefined,'xcsm'),[]);
    const back=await ok('returns',{...draft,status:'posted'});
    await invalid('returns',{...draft,status:'posted'});
    assert.equal((await ok('ledger')).stocks[0].quantity,'6');
    assert.equal((await ok('finance-workspace')).trades.find(doc=>doc.id===sale.id).balance,'-452');
    const refund=await ok('finance-workspace',finance(sale,'sale_refund','452',{return_id:back.id}));
    await invalid('finance-workspace',finance(sale,'sale_refund','1',{return_id:back.id}));
    await invalid('documents/'+back.id+'/delete',{});
    await invalid('finance-workspace',{id:received.id,revision:received.revision,void:true});
    assert.equal((await ok('finance-workspace')).trades.find(doc=>doc.id===sale.id).balance,'0');
    const backIssue=await ok('returns',input(issue,'1'));
    const consumption=await ok('consumption');assert.equal(consumption.rows[0].quantity,'1');assert.equal(consumption.total_cost,'100');
    const backPurchase=await ok('returns',input(purchase,'1'));
    assert.equal((await ok('finance-workspace')).trades.find(doc=>doc.id===purchase.id).balance,'-113');
    await ok('finance-workspace',finance(purchase,'purchase_refund','113',{return_id:backPurchase.id}));
    await invalid('finance-workspace',{id:paid.id,revision:paid.revision,void:true});
    await invalid('finance-workspace',finance(purchase,'payment','1'));
    assert.equal((await ok('ledger')).stocks[0].quantity,'6');
    const second=await ok('returns',input(sale,'2'));
    await ok('documents/'+second.id+'/delete',{});assert.equal((await ok('ledger')).stocks[0].quantity,'6');
    await ok('documents/'+second.id+'/restore',{});assert.equal((await ok('ledger')).stocks[0].quantity,'8');
    await ok('documents/'+second.id+'/delete',{});
    const substitute=await ok('returns',input(sale,'2'));
    const snapshot=await ok('ledger');await invalid('documents/'+second.id+'/restore',{});assert.deepEqual(await ok('ledger'),snapshot);
    await invalid('documents/'+back.id+'/reverse',{});await invalid('documents/'+back.id+'/copy',{});
    const batch=await ok('print/batches',{items:[{id:back.id},{id:backIssue.id},{id:backPurchase.id}]});assert.equal(batch.count,3);assert.ok(batch.batch);
    const rows=await ok('documents');assert.ok(rows.some(row=>row.id===substitute.id));
    assert.equal((await ok('returns/sources?type=sale'))[0].lines[0].available,'0');
    const pending=await document('sale','99','10','客户2');
    const before=await ok('ledger');await invalid('returns',input(pending,'1'));assert.deepEqual(await ok('ledger'),before);
    const draftIssue=await ok('returns',input(issue,'1','draft'));
    const operation={operation:'post',request_id:randomUUID(),items:[{id:draftIssue.id,status:draftIssue.status,updated_at:draftIssue.updated_at}]};
    await ok('documents/batch',operation);assert.equal((await ok('returns')).find(row=>row.id===draftIssue.id).status,'posted');
    await ok('finance-workspace',{id:refund.id,revision:refund.revision,void:true});
    await ok('documents/'+back.id+'/delete',{});
    assert.equal((await ok('finance-workspace')).trades.find(doc=>doc.id===sale.id).balance,'-452');
  }finally{
    await new Promise(resolve=>server.close(resolve));suite.close();
    if(path.dirname(temporary)===os.tmpdir()&&path.basename(temporary).startsWith('jxc-returns-'))fs.rmSync(temporary,{recursive:true,force:true});
  }
});
