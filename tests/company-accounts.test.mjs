import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { createApplication } from '../app/server.mjs';
import { createCompanySuite } from '../app/company-accounts.mjs';

test('company accounts preserve the legacy ledger and share login while isolating stock, finance, printing and restore', async () => {
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-accounts-'));
  const seed=path.join(temporary,'seed.json');
  fs.writeFileSync(seed,JSON.stringify({catalog:[],history:[],parties:[],finance:[],sources:[]}));
  const options={root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:seed};
  // Start from a real, pre-split account, with its original password and history.
  const legacy=createApplication(options);
  const crypto=await import('node:crypto');
  const credentials={username:'账套主管',password:'account-test-password'};
  const salt='account-test-salt';
  legacy.db.prepare('INSERT INTO records VALUES (?,?,?)').run('settings','auth',JSON.stringify({id:'auth',...credentials,password:undefined,salt,hash:crypto.scryptSync(credentials.password,salt,64).toString('hex')}));
  const historical={id:'old-purchase',number:'OLD-001',kind:'purchase',date:'2026-10-01',party:'旧供应商',source_group:'旧项目',gross:'10',outstanding:'10',lines:[]};
  legacy.db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(historical.id,historical.kind,historical.number,historical.date,historical.party,historical.source_group,null,null,JSON.stringify(historical));
  legacy.close();
  let suite=createCompanySuite(createApplication,options);
  const server=http.createServer((req,res)=>suite.handler(req,res));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const cookies={};
  async function request(account,route,body,extra={}) {
    const response=await fetch(base+route,{method:body===undefined?'GET':'POST',
      headers:{Origin:base,'X-JXC-Account':account,Cookie:cookies[account]||'',...(body===undefined?{}:{'Content-Type':'application/json'}),...extra.headers},
      body:body===undefined?undefined:extra.raw?body:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookies[account]=response.headers.get('set-cookie').split(';')[0];
    const bytes=Buffer.from(await response.arrayBuffer());
    return {status:response.status,body:response.headers.get('content-type')?.includes('json')?JSON.parse(bytes):bytes};
  }
  const ok=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  try{
    for(const account of ['gxsm','xcsm','ssjz']){
      const status=await ok(account,'/api/v1/status');
      assert.equal(status.account.id,account);assert.equal(status.accounts.length,3);assert.equal(status.configured,true);
      if(account==='gxsm')await ok(account,'/api/v1/login',credentials);
      else cookies[account]=cookies.gxsm;
      assert.match(cookies[account],/^jxc_session_suite=/);
      assert.equal((await ok(account,'/api/v1/status')).username,credentials.username);
    }
    assert.equal((await request('xcsm','/api/v1/bootstrap',undefined,{headers:{Cookie:''}})).status,401);
    assert.equal((await request('xcsm','/api/v1/bootstrap',undefined,{headers:{Cookie:cookies.gxsm}})).body.account.id,'xcsm');
    assert.equal((await request('invalid','/api/v1/status')).status,400);
    assert.equal((await request('xcsm','/api/v1/status?account=gxsm')).status,400);
    const gx=await ok('gxsm','/api/v1/bootstrap');
    assert.equal(gx.stats.history_purchase,1);assert.equal(gx.companies.length,1);assert.equal(gx.companies[0].code,'gxsm');
    for(const account of ['xcsm','ssjz']){
      const data=await ok(account,'/api/v1/bootstrap');
      assert.equal(data.projects.length,0);assert.equal(data.materials.length,0);assert.equal(data.stats.history_purchase,0);
      assert.equal(data.companies[0].code,account);assert.equal(data.stats.finance,0);
    }
    assert.equal((await request('gxsm','/api/v1/companies',{name:'另外一家公司'})).status,400);
    const saved={};
    for(const account of ['gxsm','xcsm','ssjz']){
      const data=await ok(account,'/api/v1/bootstrap');
      const project=await ok(account,'/api/v1/projects',{name:account+'项目'});
      const category=await ok(account,'/api/v1/categories',{name:'材料'});
      const material=await ok(account,'/api/v1/materials',{code:'M1',name:'水泥',unit:'袋',project_id:project.id,category_id:category.id});
      const head={date:'2026-11-19',status:'posted',company_id:data.companies[0].id,project_id:project.id,invoice_required:false,party:'本账套供应商'};
      const line={material_id:material.id,quantity:'10',unit:'袋',net_price:'100',tax_rate:'0'};
      const purchase=await ok(account,'/api/v1/documents',{...head,type:'purchase',lines:[line]});
      const out=await ok(account,'/api/v1/documents',{...head,type:account==='ssjz'?'issue':'sale',team:'一班组',location:'基础施工',lines:[{...line,quantity:'4',net_price:'150'}]});
      saved[account]={head,line,purchase,out};
      const ledger=await ok(account,'/api/v1/ledger');
      assert.equal(ledger.stocks.length,1);assert.equal(ledger.stocks[0].quantity,'6');assert.equal(ledger.stocks[0].cost,'600');
      assert.equal((await ok(account,'/api/v1/documents')).filter(d=>d.status!=='historical').length,2);
    }
    assert.equal((await request('xcsm','/api/v1/documents',{...saved.xcsm.head,type:'purchase',lines:[saved.gxsm.line]})).status,400);
    assert.equal((await request('xcsm','/api/v1/print/batches',{items:[{id:saved.gxsm.purchase.id}]})).status,400);
    const batch=await ok('gxsm','/api/v1/print/batches',{items:[{id:saved.gxsm.purchase.id}]});
    assert.equal((await request('xcsm','/api/v1/print/batches/'+batch.batch)).status,400);
    const consumption=await ok('ssjz','/api/v1/consumption');
    assert.equal(consumption.total_cost,'400');assert.equal(consumption.rows.length,1);assert.equal(consumption.rows[0].quantity,'4');
    assert.equal(consumption.rows[0].team,'一班组');assert.equal(consumption.rows[0].pending_quantity,'0');
    assert.equal((await ok('ssjz','/api/v1/consumption?team=其他班组')).rows.length,0);
    assert.equal((await ok('gxsm','/api/v1/consumption')).rows.length,0);
    const finance=await ok('ssjz','/api/v1/finance-workspace');
    assert.equal(finance.trades.filter(row=>row.type==='sale').length,0);
    assert.equal(finance.trades.filter(row=>row.type==='purchase').length,1);
    const backup=await ok('gxsm','/api/v1/backup');
    const unpacked=JSON.parse(gunzipSync(backup));assert.equal(unpacked.account_id,'gxsm');
    assert.equal((await request('xcsm','/api/v1/restore',backup,{raw:true,headers:{'Content-Type':'application/octet-stream'}})).status,400);
    // Restoring data ends the shared login; other company data remains intact.
    await ok('gxsm','/api/v1/restore',backup,{raw:true,headers:{'Content-Type':'application/octet-stream'}});
    assert.equal((await request('gxsm','/api/v1/bootstrap')).status,401);
    assert.equal((await request('xcsm','/api/v1/bootstrap')).status,401);
    await ok('xcsm','/api/v1/login',credentials);
    assert.equal((await ok('xcsm','/api/v1/ledger')).stocks[0].quantity,'6');
    suite.close();suite=createCompanySuite(createApplication,options);
    await ok('ssjz','/api/v1/login',credentials);
    assert.equal((await ok('ssjz','/api/v1/consumption')).total_cost,'400');
    assert.equal(suite.applications.get('gxsm').db.prepare('SELECT count(*) n FROM archive').get().n,1);
    assert.equal(fs.existsSync(path.join(options.dataDir,'accounts','ssjz','trial.sqlite')),true);
    assert.ok(fs.readdirSync(options.backupDir).some(name=>name.includes('分公司账套启用前备份')));
  }finally{
    await new Promise(resolve=>server.close(resolve));suite.close();assert.ok(path.resolve(temporary).startsWith(path.join(os.tmpdir(),'jxc-accounts-')));fs.rmSync(temporary,{recursive:true,force:true});
  }
});

test('one supervisor login covers all accounts, uses primary credentials, expires and logs out everywhere',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-login-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const request=async(account,route,body)=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:base,'X-JXC-Account':account,Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  };
  const credentials={username:'统一主管',password:'shared-supervisor-password'};
  try{
    assert.equal((await request('ssjz','status')).body.configured,false);
    assert.equal((await request('ssjz','setup',credentials)).status,200);
    for(const account of ['gxsm','xcsm','ssjz']){
      assert.equal((await request(account,'status')).body.configured,true);
      assert.equal((await request(account,'bootstrap')).status,401);
    }
    assert.equal((await request('xcsm','login',{...credentials,password:'wrong-password'})).status,401);
    assert.equal((await request('ssjz','login',credentials)).status,200);
    assert.match(cookie,/^jxc_session_suite=/);
    for(const account of ['gxsm','xcsm','ssjz']){
      const result=await request(account,'bootstrap');assert.equal(result.status,200);assert.equal(result.body.account.id,account);
      assert.equal(result.body.username,credentials.username);
    }
    // An older password in a secondary backup cannot become a second login path.
    const crypto=await import('node:crypto'),salt='secondary-test';
    suite.applications.get('xcsm').db.prepare("INSERT OR REPLACE INTO records VALUES ('settings','auth',?)").run(JSON.stringify({id:'auth',username:'旧主管',salt,hash:crypto.scryptSync('secondary-old-password',salt,64).toString('hex')}));
    assert.equal((await request('xcsm','login',{username:'旧主管',password:'secondary-old-password'})).status,401);
    assert.equal((await request('xcsm','status')).body.username,credentials.username);
    const realNow=Date.now;
    try{Date.now=()=>realNow()+9*3600*1000;assert.equal((await request('gxsm','bootstrap')).status,401);assert.equal((await request('ssjz','status')).body.username,null);}
    finally{Date.now=realNow;}
    assert.equal((await request('xcsm','logout',{})).status,200);
    for(const account of ['gxsm','xcsm','ssjz'])assert.equal((await request(account,'bootstrap')).status,401);
  }finally{
    await new Promise(r=>server.close(r));suite.close();assert.ok(path.resolve(temporary).startsWith(path.join(os.tmpdir(),'jxc-login-')));fs.rmSync(temporary,{recursive:true,force:true});
  }
});
