import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import crypto from 'node:crypto';
import {buildReport,reportCsv} from '../app/reports.mjs';
import {amount,replay} from '../app/core.mjs';import {prepareReturn} from '../app/returns.mjs';
import {createApplication} from '../app/server.mjs';import {createCompanySuite} from '../app/company-accounts.mjs';
import {renderPrintDocument} from '../app/public/print.js';

function fixture(){
  const projects=[{id:'p',name:'新项目',business_scope:'current',warehouse_id:'w',warehouse_name:'项目仓库'},{id:'old',name:'历史项目',warehouse_id:'old-w'}];
  const materials=[{id:'m',project_id:'p',code:'M1',name:'钢材',spec:'20号',unit:'吨',category_id:'cat'}];
  const documents=[];
  const add=(type,quantity,price,date,extra={})=>{
    const sequence=documents.length+1,sums=amount(quantity,price,type==='issue'?'0':'13');
    const doc={id:'d'+sequence,number:'D'+sequence,sequence,posted_sequence:sequence,type,status:'posted',date,company_id:'c',project_id:'p',warehouse_id:'w',party:type==='purchase'?'供应商全称':'客户全称',team:'一班',location:'一层',...sums,
      lines:[{line_id:'l'+sequence,material_id:'m',code:'M1',name:'钢材',spec:'20号',category_id:'cat',quantity,factor:'1',main_unit:'吨',unit:'吨',price_unit:'吨',pricing_factor:'1',pricing_quantity:quantity,net_price:price,tax_rate:type==='issue'?'0':'13',...sums}],...extra};documents.push(doc);return doc;
  };
  const purchase=add('purchase','10','100','2026-11-01'),sale=add('sale','4','200','2026-11-02'),issue=add('issue','2','0','2026-11-03');
  const back=(source,quantity,date)=>{const row=prepareReturn({type:source.type+'_return',return_original_id:source.id,status:'posted',date,reason:'剩余退回',lines:[{return_line_id:source.lines[0].line_id,quantity}]},{documents,username:'测试'});documents.push(row);return row;};
  back(sale,'1','2026-11-04');back(purchase,'2','2026-11-05');back(issue,'1','2026-11-06');
  return {projects,materials,documents,history:[],entries:[],trades:[],machinery:[],ledger:replay(documents,materials),add};
}

test('purchase, sales, stock and project reports conserve returns, costs and period balances without mixing units',()=>{
  const f=fixture();
  const purchase=buildReport('purchase',f),sales=buildReport('sales',f),stock=buildReport('stock',f),projects=buildReport('projects',f);
  assert.equal(purchase.rows.length,1);assert.equal(purchase.rows[0].quantity,'8');assert.equal(purchase.rows[0].net,'800');assert.equal(purchase.rows[0].tax,'104');assert.equal(purchase.rows[0].gross,'904');
  assert.equal(sales.rows[0].quantity,'3');assert.equal(sales.rows[0].net,'600');assert.equal(sales.rows[0].known_cost,'300');assert.equal(sales.rows[0].profit,'300');assert.equal(sales.rows[0].profit_rate,'50');
  assert.equal(stock.rows[0].closing_quantity,'4');assert.equal(stock.rows[0].closing_cost,'400');assert.equal(projects.rows[0].issue_cost,'100');assert.equal(projects.rows[0].profit,'300');
  const period=buildReport('stock',f,{from:'2026-11-03',to:'2026-11-05'}).rows[0];
  assert.equal(period.opening_quantity,'6');assert.equal(period.in_quantity,'1');assert.equal(period.out_quantity,'4');assert.equal(period.closing_quantity,'3');assert.equal(period.closing_cost,'300');
  assert.equal(buildReport('purchase',f,{party:'不存在'}).rows.length,0);
  assert.equal(buildReport('sales',f,{material:'不存在'}).rows.length,0);
  assert.throws(()=>buildReport('stock',f,{from:'2026-11-05',to:'2026-11-01'}),/开始日期/);
  assert.throws(()=>buildReport('purchase',f,{from:'2026-02-30'}),/有效的报表日期/);
  assert.throws(()=>buildReport('stock',f,{source:'history'}),/仅统计本系统/);
  const piece={...f.materials[0],id:'m2',code:'M2',name:'螺栓',unit:'件'};f.materials.push(piece);
  f.add('purchase','2','20','2026-11-08',{lines:[{line_id:'piece',material_id:'m2',code:'M2',name:'螺栓',main_unit:'件',unit:'件',quantity:'2',factor:'1',net:'40',tax:'0',gross:'40'}]});
  assert.deepEqual(new Set(buildReport('purchase',f).rows.map(row=>row.unit)),new Set(['吨','件']));
  assert.ok(!buildReport('purchase',f).metrics.some(metric=>metric.key==='quantity'));
});

test('missing cost keeps gross profit unknown, and current cost backfill updates reports',()=>{
  const f=fixture();f.documents=[];
  const sale={...fixture().documents[1],id:'short',sequence:1,posted_sequence:1,lines:[{...fixture().documents[1].lines[0],quantity:'2',net:'400',gross:'452'}]};
  const purchase={...fixture().documents[0],id:'fill1',sequence:2,posted_sequence:2,lines:[{...fixture().documents[0].lines[0],quantity:'1',net:'100'}]};
  f.documents=[sale,purchase];f.ledger=replay(f.documents,f.materials);
  let report=buildReport('sales',f);assert.equal(report.rows[0].profit,null);assert.equal(report.rows[0].known_cost,'100');assert.equal(report.rows[0].pending_quantity,'1');assert.equal(report.rows[0].cost_state,'待核算');assert.equal(report.metrics.find(row=>row.key==='profit').value,null);
  assert.equal(buildReport('stock',f).rows[0].cost_state,'待核算');
  f.documents.push({...purchase,id:'fill2',sequence:3,posted_sequence:3});f.ledger=replay(f.documents,f.materials);
  report=buildReport('sales',f);assert.equal(report.rows[0].known_cost,'200');assert.equal(report.rows[0].profit,'200');assert.equal(report.rows[0].cost_state,'已核算');
});

test('history stays separate, missing values poison totals, and customer prices keep full names and independent units',()=>{
  const f=fixture();f.history=[{id:'old1',kind:'purchase',type:'采购入库',number:'H1',date:'2026-10-01',project_id:'old',company_id:'c',party:'老供应商全称',lines:[{code:'H1',name:'旧材料',unit:'件',quantity:'.5',net:'+45.123456789',tax:null,gross:'50'}]}];
  assert.equal(buildReport('purchase',f).rows.length,1);
  const history=buildReport('purchase',f,{source:'history',scope:'all'});assert.equal(history.rows[0].net,'45.12345679');assert.equal(history.rows[0].tax,null);assert.equal(history.rows[0].source_label,'历史导入');
  assert.equal(buildReport('purchase',f,{source:'all',scope:'all'}).rows.length,2);
  assert.equal(buildReport('purchase',f,{source:'all',scope:'all'}).metrics.find(row=>row.key==='tax')?.value,undefined);
  f.add('sale','1','0','2026-11-07');
  const quote=f.add('sale','10','2000','2026-11-08',{party:'另一客户完整公司名'});Object.assign(quote.lines[0],{unit:'根',price_unit:'吨',factor:'0.02',pricing_factor:'0.02'});
  let prices=buildReport('sale-prices',f);assert.equal(prices.rows.length,2);assert.equal(prices.rows.find(row=>row.party==='客户全称').net_price,'200');assert.equal(prices.rows.find(row=>row.party==='另一客户完整公司名').price_unit,'吨');assert.equal(prices.rows.find(row=>row.party==='另一客户完整公司名').unit,'根');
  prices=buildReport('sale-prices',f,{include_zero:'1'});assert.equal(prices.rows.find(row=>row.party==='客户全称').net_price,'0');
  assert.equal(buildReport('sale-prices',f,{latest:'0',include_zero:'1'}).rows.length,3);
  assert.throws(()=>buildReport('purchase',f,{source:'history',scope:'all'},{history:false,profit:false}),/材料岗位/);
  assert.throws(()=>buildReport('sales',f,{}, {history:true,profit:false}),/没有销售毛利/);
  const csv=reportCsv({columns:[{key:'name',label:'材料'},{key:'cost',label:'金额'}],rows:[{name:' =SUM(A1)',cost:null}]});assert.ok(csv.includes("' =SUM(A1)"));assert.ok(!csv.includes('null'));
});

test('project summaries show authorized current balances and independent mechanical and cash expense fields',()=>{
  const f=fixture();f.trades=[{id:'receivable',type:'sale',gross:'600',date:'2026-11-02',project_id:'p',company_id:'c',party:'客户全称'},{id:'mechanic',type:'machinery',gross:'226',date:'2026-11-10',project_id:'p',party:'出租方'}];
  f.entries=[{id:'receipt',kind:'receipt',amount:'100',trade_id:'receivable',project_id:'p',date:'2026-11-12',party:'客户全称'},{id:'advance',kind:'advance_payment',amount:'20',project_id:'p',date:'2026-11-12',party:'供货方'},{id:'expense',kind:'expense',amount:'9',project_id:'p',date:'2026-11-12',party:'运费对象'}];
  f.machinery=[{id:'mechanic',status:'posted',gross:'226',date:'2026-11-10',project_id:'p',party:'出租方'}];
  const report=buildReport('projects',f);assert.equal(report.rows[0].receivable,'500');assert.equal(report.rows[0].payable,'226');assert.equal(report.rows[0].advance_paid,'20');assert.equal(report.rows[0].expense,'9');assert.equal(report.rows[0].machinery,'226');assert.equal(report.rows[0].profit,'300');
  const restricted=buildReport('projects',f,{}, {history:false,profit:true,finance:false,machinery:false});assert.ok(!restricted.columns.some(column=>['expense','payable','receivable','machinery'].includes(column.key)));assert.equal(restricted.rows[0].expense,undefined);
});

test('report APIs and exports respect role, company, project and preview session boundaries and never write business tables',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-reports-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,cookies={};
  const call=async(who,route,body,account='gxsm')=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:base,Cookie:cookies[who]||'','X-JXC-Account':account,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookies[who]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,body:response.headers.get('content-type')?.includes('json')?await response.json():await response.text()};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  const reject=async(status,...args)=>assert.equal((await call(...args)).status,status);
  const db=suite.applications.get('gxsm').db;
  const digest=()=>crypto.createHash('sha256').update(JSON.stringify(['records','archive','finance','parties','catalog'].map(table=>db.prepare(`SELECT * FROM ${table} ORDER BY ${table==='records'?'bucket,id':'id'}`).all()))).digest('hex');
  try{
    await reject(401,'guest','reports/purchase');
    await ok('admin','setup',{username:'管理员',password:'reports-admin-test'});await ok('admin','login',{username:'管理员',password:'reports-admin-test'});
    const projects=[];
    for(const code of ['A','B']){
      const project=await ok('admin','projects',{name:code+'新项目'}),category=await ok('admin','categories',{name:code+'分类'}),material=await ok('admin','materials',{code,name:code+'钢材',unit:'吨',project_id:project.id,category_id:category.id});projects.push(project);
      await ok('admin','documents',{type:'purchase',date:'2026-11-24',project_id:project.id,party:code+'供应商',status:'posted',invoice_required:false,lines:[{material_id:material.id,unit:'吨',quantity:'10',net_price:'100',tax_rate:'0'}]});
    }
    await ok('admin','users',{username:'报表材料员',password:'reports-clerk-test',role:'clerk',permissions:['view','reports','print','export'],grants:[{account_id:'gxsm',projects:[projects[0].id]}]});
    await ok('clerk','login',{username:'报表材料员',password:'reports-clerk-test'});await ok('admin','bootstrap');const before=digest();
    for(const kind of ['purchase','sales','stock','projects','sale-prices'])await ok('admin','reports/'+kind);
    const own=await ok('clerk','reports/purchase');assert.equal(own.rows.length,1);assert.equal(own.rows[0].name,'A钢材');
    await reject(403,'clerk','reports/sales');await reject(403,'clerk','reports/projects');await reject(403,'clerk','reports/purchase?scope=all');await reject(403,'clerk','reports/purchase?source=history');await reject(403,'clerk','reports/purchase',undefined,'xcsm');
    assert.equal((await ok('clerk','reports/purchase?project='+projects[1].id)).rows.length,0);
    const exported=await ok('clerk','reports/purchase/export');assert.ok(exported.includes('A钢材'));assert.ok(!exported.includes('B钢材'));
    const preview=await ok('admin','report-previews',{kind:'purchase',filters:{}});const report=await ok('admin','report-previews/'+preview.id);assert.equal(report.rows.length,2);assert.equal(report.report_snapshot,true);
    await reject(400,'clerk','report-previews/'+preview.id);await reject(403,'clerk','report-previews',{kind:'sales',filters:{}});
    const ownPreview=await ok('clerk','report-previews',{kind:'stock',filters:{}});assert.equal((await ok('clerk','report-previews/'+ownPreview.id)).rows.length,1);
    const html=renderPrintDocument(report,{companies:[{id:report.company_id,name:'测试公司'}],projects,precision:{amount:2}});assert.match(html,/商品采购统计/);assert.match(html,/A钢材/);
    const hidden=renderPrintDocument(report,{companies:[],projects,precision:{amount:2}},{money:false});assert.ok(!hidden.includes('不含税净额</th>'));
    assert.equal(digest(),before);
  }finally{await new Promise(r=>server.close(r));suite.close();assert.equal(path.dirname(temporary),os.tmpdir());assert.ok(path.basename(temporary).startsWith('jxc-reports-'));fs.rmSync(temporary,{recursive:true,force:true});}
});
