import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApplication } from '../app/server.mjs';
import { createCompanySuite } from '../app/company-accounts.mjs';
import { linkCompanyDirectories } from '../scripts/link-company-directories.mjs';
import { DatabaseSync } from 'node:sqlite';

test('company queries, balances, direct details and printing exclude foreign and unassigned records',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-visible-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const call=async(route,body,account='gxsm')=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:base,'X-JXC-Account':account,Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  const db=suite.applications.get('gxsm').db;
  const put=(bucket,value)=>db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(bucket,value.id,JSON.stringify(value));
  try{
    const credentials={username:'查询测试主管',password:'company-visibility-password'};
    await ok('setup',credentials);await ok('login',credentials);
    const initial=await ok('bootstrap'),company=initial.companies[0].id;
    fs.writeFileSync(path.join(temporary,'data','workspace-preferences.json'),JSON.stringify({historical_allocation:{mode:'preserve',effective_date:'2026-11-24'}}));
    for(const account of ['gxsm','xcsm','ssjz'])assert.equal((await ok('bootstrap',undefined,account)).history_policy.mode,'preserve');
    const project=await ok('projects',{name:'本公司项目'}),category=await ok('categories',{name:'本公司材料分类'});
    const material=await ok('materials',{code:'OWN-M',name:'本公司材料',unit:'件',project_id:project.id,category_id:category.id});
    const ownParty=await ok('party-directory',{code:'NEW-S',name:'本公司新建供应商',roles:['supplier'],category_ids:{}});
    const purchase=await ok('documents',{type:'purchase',date:'2026-11-20',project_id:project.id,party:ownParty.name,status:'posted',invoice_required:false,lines:[{material_id:material.id,quantity:'3',unit:'件',net_price:'10',tax_rate:'0'}]});
    assert.equal(purchase.company_id,company);assert.equal(material.company_id,company);assert.equal(ownParty.company_id,company);
    const expense=await ok('finance-workspace',{kind:'expense',date:'2026-11-24',project_id:project.id,party:ownParty.name,amount:'2'});
    assert.equal(expense.company_id,company);
    assert.equal((await call('materials',{code:'NO-CATEGORY',name:'缺分类',unit:'件',project_id:project.id})).status,400);
    put('settings',{id:'company_business_split',pending_finance:1,summary:{accounts:{gxsm:{materials:1},xcsm:{secret_total:9999}}}});
    put('companies',{id:'foreign-company',name:'其他公司',code:'xcsm'});
    put('projects',{id:'foreign-project',name:'其他公司项目',company_id:'foreign-company'});
    put('materials',{id:'foreign-material',name:'其他公司材料',code:'FOREIGN',project_id:'foreign-project',category_id:'foreign-category',company_id:'foreign-company',unit:'件'});
    put('categories',{id:'foreign-category',name:'其他公司材料分类',company_id:'foreign-company'});
    assert.equal((await call('materials',{code:'WRONG-CATEGORY',name:'错误分类',unit:'件',project_id:project.id,category_id:'foreign-category'})).status,400);
    put('categories',{id:'unused-category',name:'未关联的旧分类'});
    put('party_directory',{id:'legacy-used',name:'已关联旧供应商',code:'LEGACY-USED',roles:['supplier'],category_ids:{}});
    put('party_directory',{id:'legacy-unused',name:'未关联旧供应商',code:'LEGACY-UNUSED',roles:['supplier'],category_ids:{supplier:'unused-party-cat'}});
    put('party_directory',{id:'foreign-party',name:'其他公司客户',code:'FOREIGN-PARTY',company_id:'foreign-company',roles:['customer'],category_ids:{}});
    put('party_categories',{id:'unused-party-cat',role:'supplier',name:'未关联旧单位分类'});
    put('documents',{id:'foreign-local',number:'FOREIGN-LOCAL',company_id:'foreign-company',type:'purchase',status:'posted',date:'2026-11-20',gross:'9999',sequence:999,lines:[]});
    put('finance_entries',{id:'foreign-entry',number:'FOREIGN-ENTRY',kind:'expense',amount:'9999',company_id:'foreign-company',date:'2026-11-20',party:'其他公司客户'});
    db.prepare('INSERT INTO catalog VALUES (?,?)').run('foreign-catalog',JSON.stringify({id:'foreign-catalog',code:'FOREIGN',company_id:'foreign-company'}));
    const historical={id:'own-history',number:'OWN-HISTORY',kind:'sale',date:'2026-11-20',party:'已关联旧供应商',company_id:company,gross:'20',outstanding:'20',lines:[]};
    const foreign={...historical,id:'foreign-history',number:'FOREIGN-HISTORY',company_id:'foreign-company',gross:'8888',outstanding:'8888'};
    for(const doc of [historical,foreign])db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(doc.id,doc.kind,doc.number,doc.date,doc.party,'原项目',project.id,category.id,JSON.stringify(doc));
    for(const doc of [
      {id:'pending-finance',number:'PENDING',allocation_status:'pending',company_id:null,amount:'111',party:'未关联旧供应商'},
      {id:'foreign-finance',number:'FOREIGN-FINANCE',company_id:'foreign-company',amount:'9999',party:'其他公司客户'},
      {id:'own-finance',number:'OWN-FINANCE',company_id:company,amount:'5',party:ownParty.name},
    ])db.prepare('INSERT INTO finance VALUES (?,?)').run(doc.id,JSON.stringify({...doc,date:'2026-11-20',type:'财务-收款单'}));
    const data=await ok('bootstrap');
    assert.deepEqual(data.companies.map(c=>c.id),[company]);assert.equal(data.materials.length,1);
    assert.ok(!data.projects.some(p=>p.id==='foreign-project'));assert.equal(data.stats.finance,1);
    assert.ok(!data.categories.some(c=>['foreign-category','unused-category'].includes(c.id)));
    assert.ok(!JSON.stringify(data.company_split).includes('secret_total'));
    const directory=await ok('party-directory');
    assert.ok(directory.parties.some(p=>p.id===ownParty.id));assert.ok(directory.parties.some(p=>p.id==='legacy-used'));
    assert.ok(!directory.parties.some(p=>['legacy-unused','foreign-party'].includes(p.id)));
    assert.ok(!directory.categories.some(c=>c.id==='unused-party-cat'));
    const documents=await ok('documents?include_history=1');
    assert.ok(documents.some(d=>d.id===purchase.id));assert.ok(!documents.some(d=>d.id.startsWith('foreign')||d.id==='pending-finance'));
    assert.deepEqual((await ok('finance')).items.map(r=>r.id),['own-finance']);
    assert.equal((await ok('archive')).items.length,1);assert.equal((await ok('catalog')).total,0);
    for(const route of ['archive/foreign-history','historical-documents/foreign-history','historical-documents/finance/pending-finance','historical-documents/finance/pending-finance?original=1','reference-price?material=foreign-material&type=purchase'])assert.equal((await call(route)).status,400,route);
    for(const item of [{id:'pending-finance',historical:true,finance:true},{id:'foreign-history',historical:true},{id:'foreign-local'}])assert.equal((await call('print/batches',{items:[item]})).status,400);
    const financial=await ok('finance-workspace');
    assert.ok(financial.trades.every(r=>r.company_id===company));assert.ok(financial.entries.every(r=>r.company_id===company));
    assert.equal(financial.report.party.reduce((s,r)=>s+Number(r.payable),0),30);
    assert.equal(financial.report.party.reduce((s,r)=>s+Number(r.receivable),0),20);
    assert.ok(!financial.parties.includes('未关联旧供应商'));
    const pending=await ok('company-unassigned');assert.deepEqual(pending.finance.map(r=>r.id),['pending-finance']);
    assert.ok(pending.parties.some(p=>p.id==='legacy-unused'));
    assert.equal((await ok('company-unassigned/finance/pending-finance')).id,'pending-finance');
    assert.equal((await call('company-unassigned',undefined,'xcsm')).status,400);
    assert.equal((await call('documents',{id:'foreign-local',type:'purchase'})).status,400);
    const newCategory=await ok('categories',{name:'新建尚未使用分类'});
    assert.ok((await ok('bootstrap')).categories.some(c=>c.id===newCategory.id));
    const opening={id:'opening',date:'2026-11-20',stock:[],parties:[
      {company_id:company,project_id:project.id,party:ownParty.name,receivable:'7',payable:'8',advance_received:'0',advance_paid:'0'},
      {company_id:'foreign-company',project_id:'foreign-project',party:'其他公司客户',receivable:'9999',payable:'9999',advance_received:'0',advance_paid:'0'},
    ]};put('settings',opening);
    assert.equal((await ok('opening')).opening.parties.length,1);
    const withOpening=await ok('finance-workspace');assert.ok(withOpening.trades.every(t=>t.company_id===company));
  }finally{
    await new Promise(r=>server.close(r));suite.close();assert.ok(path.resolve(temporary).startsWith(path.join(os.tmpdir(),'jxc-visible-')));fs.rmSync(temporary,{recursive:true,force:true});
  }
});

test('project customer contacts follow the confirmed project account without copying monetary records',()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-directory-link-'));
  try{
    const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
    const gx=suite.applications.get('gxsm').db,xc=suite.applications.get('xcsm').db;
    const party={id:'project-customer',code:'PROJECT',name:'已确认雄程项目',roles:['customer'],category_ids:{},contact:'项目联系人'};
    gx.prepare("INSERT INTO records VALUES ('party_directory',?,?)").run(party.id,JSON.stringify(party));
    xc.prepare("INSERT INTO records VALUES ('legacy_store_mappings','store',?)").run(JSON.stringify({id:'store',name:party.name,project_id:'xc-project'}));
    suite.close();
    const preview=linkCompanyDirectories(temporary);assert.equal(preview.changes.length,1);assert.equal(preview.changes[0].target,'xcsm');
    const result=linkCompanyDirectories(temporary,{apply:true});assert.equal(result.changes.length,1);assert.ok(result.backups.gxsm&&result.backups.xcsm);
    const source=new DatabaseSync(path.join(temporary,'data','trial.sqlite')),target=new DatabaseSync(path.join(temporary,'data','accounts','xcsm','trial.sqlite'));
    try{
      for(const db of [source,target]){
        const row=JSON.parse(db.prepare("SELECT body FROM records WHERE bucket='party_directory' AND id=?").get(party.id).body);
        assert.deepEqual(row,{...party,company_id:'company_xcsm'});assert.equal(db.prepare('SELECT count(*) n FROM archive').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM finance').get().n,0);
      }
    }finally{source.close();target.close();}
    assert.equal(linkCompanyDirectories(temporary,{apply:true}).changes.length,0);
  }finally{
    assert.ok(path.resolve(temporary).startsWith(path.join(os.tmpdir(),'jxc-directory-link-')));fs.rmSync(temporary,{recursive:true,force:true});
  }
});
