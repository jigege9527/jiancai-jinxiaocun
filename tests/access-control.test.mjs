import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {createApplication} from '../app/server.mjs';
import {createCompanySuite} from '../app/company-accounts.mjs';
import {roleDefaults} from '../app/access-control.mjs';

test('staff accounts enforce project boundaries, own drafts, lifecycle permissions, history separation and session revocation',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-access-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:path.join(temporary,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
  const cookies={};
  const call=async(who,route,body,account='gxsm')=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Origin:base,'X-JXC-Account':account,Cookie:cookies[who]||''},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookies[who]=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  const reject=async(status,...args)=>{const r=await call(...args);assert.equal(r.status,status,JSON.stringify(r.body));};
  try{
    const admin={username:'原主管账号',password:'admin-access-test'};await ok('admin','setup',admin);await ok('admin','login',admin);
    const fixtures={};
    for(const [key,account]of [['a','gxsm'],['b','gxsm'],['old','gxsm'],['x','xcsm']]){
      const project=await ok('admin','projects',{name:key==='old'?'历史项目':key+'新项目'},account);
      const category=await ok('admin','categories',{name:key+'材料分类'},account);
      const material=await ok('admin','materials',{code:key,name:key+'水泥',unit:'吨',project_id:project.id,category_id:category.id},account);
      const input={type:'purchase',status:'posted',date:'2026-11-24',project_id:project.id,party:key+'供应商',invoice_required:false,lines:[{material_id:material.id,unit:'吨',quantity:'10',net_price:'100',tax_rate:'0'}]};
      const document=await ok('admin','documents',input,account);fixtures[key]={project,category,material,document,input};
      if(key==='old'){
        const db=suite.applications.get(account).db;delete project.business_scope;db.prepare("UPDATE records SET body=? WHERE bucket='projects' AND id=?").run(JSON.stringify(project),project.id);
        const history={...document,id:'history',kind:'purchase',outstanding:'88'};
        db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(history.id,history.kind,'历史单号',history.date,history.party,'历史门店',project.id,null,JSON.stringify(history));
      }
    }
    const grant=[{account_id:'gxsm',projects:[fixtures.a.project.id]}];
    const worker=await ok('admin','users',{username:'材料员甲',password:'clerk-access-test',role:'clerk',grants:grant});
    const worker2=await ok('admin','users',{username:'材料员乙',password:'clerk-access-test',role:'clerk',grants:grant});
    const supervisor=await ok('admin','users',{username:'材料主管甲',password:'supervisor-access-test',role:'supervisor',grants:grant,permissions:[...roleDefaults.supervisor,'finance']});
    await reject(400,'admin','users',{username:'伪管理员',password:'clerk-access-test',role:'superadmin',grants:grant});
    await reject(400,'admin','users',{username:admin.username,password:'clerk-access-test',role:'clerk',grants:grant});
    await reject(400,'admin','users',{username:'历史人员',password:'clerk-access-test',role:'clerk',grants:[{account_id:'gxsm',projects:[fixtures.old.project.id]}]});
    const catalog=await ok('admin','users');assert.equal(JSON.stringify(catalog).includes('"hash"'),false);assert.equal(JSON.stringify(catalog).includes('"salt"'),false);
    assert.equal(catalog.projects.some(p=>p.id===fixtures.old.project.id),false);
    for(const [who,username,password]of [['clerk',worker.username,'clerk-access-test'],['other',worker2.username,'clerk-access-test'],['manager',supervisor.username,'supervisor-access-test']])await ok(who,'login',{username,password});
    const boot=await ok('clerk','bootstrap');assert.equal(boot.role,'clerk');assert.equal(boot.user_id,worker.id);
    assert.deepEqual(boot.projects.map(p=>p.id),[fixtures.a.project.id]);assert.deepEqual(boot.materials.map(m=>m.id),[fixtures.a.material.id]);
    assert.deepEqual(boot.accounts.map(a=>a.id),['gxsm']);assert.equal(boot.stats.history_purchase,0);assert.equal(boot.sources.length,0);
    await reject(403,'clerk','bootstrap',undefined,'xcsm');
    for(const route of ['users','archive','catalog','audit','backup','finance','parties','prices','opening','company-unassigned','balances-overview','finance-workspace'])await reject(403,'clerk',route);
    assert.deepEqual(await ok('clerk','transfer-drafts'),[]);
    const entries=await ok('clerk','documents?include_history=1');assert.deepEqual(entries.map(d=>d.id),[fixtures.a.document.id]);
    const input={...fixtures.a.input,status:'draft',lines:[{...fixtures.a.input.lines[0],quantity:'2'}]};
    await reject(403,'clerk','documents',{...input,status:'posted'});
    const draft=await ok('clerk','documents',input);assert.equal(draft.created_by_id,worker.id);assert.equal(draft.business_scope,'current');
    await ok('clerk','documents',{...draft,remark:'本人修改'});
    await reject(403,'other','documents',{...draft,remark:'他人修改'});
    await reject(403,'clerk','documents/'+fixtures.a.document.id+'/delete',{});
    await reject(400,'manager','documents',{...fixtures.b.document,remark:'越权'});
    await reject(400,'clerk','documents',{...fixtures.b.input,status:'draft'});
    await reject(403,'clerk','print/three-part',{pages:[]});
    await reject(400,'clerk','print/batches',{items:[{id:fixtures.b.document.id}]});
    await reject(403,'clerk','print/batches',{items:[{id:'history',historical:true}]});
    await ok('clerk','print/batches',{items:[{id:fixtures.a.document.id}]});
    const batch={operation:'post',request_id:randomUUID(),items:[{id:draft.id,status:'draft',updated_at:(await ok('manager','documents')).find(d=>d.id===draft.id).updated_at}]};
    await reject(403,'clerk','documents/batch',batch);await ok('manager','documents/batch',batch);
    const full=await ok('admin','ledger');assert.equal(full.stocks.length,3);assert.equal(full.stocks.find(s=>s.project_id===fixtures.a.project.id).quantity,'12');
    for(const key of ['b','old'])assert.equal(full.stocks.find(s=>s.project_id===fixtures[key].project.id).quantity,'10');
    assert.equal((await ok('clerk','ledger')).stocks.length,1);
    const financial={kind:'expense',project_id:fixtures.a.project.id,company_id:fixtures.a.document.company_id,date:'2026-11-24',party:'本项目费用',amount:'20'};
    await ok('manager','finance-workspace',financial);
    assert.equal((await ok('clerk','documents?include_history=1')).some(row=>row.type==='finance'),false);
    const concurrent=await Promise.all(Array.from({length:12},async(_,i)=>ok(i%2?'clerk':'admin','bootstrap')));
    for(let i=0;i<concurrent.length;i++)assert.equal(concurrent[i].projects.length,i%2?1:4);
    await reject(403,'clerk','document-export');
    const updated=await ok('admin','users',{...worker,active:false,password:''});assert.equal(updated.active,false);
    await reject(401,'clerk','bootstrap');await reject(401,'clerk','login',{username:worker.username,password:'clerk-access-test'});
    const exportResponse=await fetch(base+'/api/v1/document-export?kind=purchase',{headers:{Cookie:cookies.manager,'X-JXC-Account':'gxsm'}});
    assert.equal(exportResponse.status,200);const exported=await exportResponse.text();assert.ok(exported.includes('a水泥'));assert.ok(!exported.includes('b水泥'));assert.ok(!exported.includes('old水泥'));
    await reject(403,'manager','users');assert.equal((await ok('admin','bootstrap')).role,'superadmin');
    const adminDocs=await ok('admin','documents?include_history=1');assert.ok(adminDocs.some(row=>row.status==='historical'));
    assert.equal((await ok('admin','status')).username,admin.username);
  }finally{
    await new Promise(r=>server.close(r));suite.close();assert.equal(path.dirname(temporary),os.tmpdir());assert.ok(path.basename(temporary).startsWith('jxc-access-'));fs.rmSync(temporary,{recursive:true,force:true});
  }
});
