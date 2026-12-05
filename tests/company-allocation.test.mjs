import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { createApplication } from '../app/server.mjs';
import { createCompanySuite } from '../app/company-accounts.mjs';
import { materialOwner, materialGroup } from '../app/company-allocation.mjs';
import { splitCompanyBusiness } from '../scripts/split-company-business.mjs';
import { renderPrintDocument } from '../app/public/print.js';
import { historyDocumentSummary } from '../app/history-document.mjs';

const snapshot=db=>Object.fromEntries(['records','archive','catalog','parties','finance'].map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY '+(t==='records'?'bucket,id':'id')).all()]));
const read=(db,b)=>db.prepare('SELECT body FROM records WHERE bucket=? ORDER BY id').all(b).map(r=>JSON.parse(r.body));
function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-split-'));
  const suite=createCompanySuite(createApplication,{root,seedPath:path.join(root,'none')});
  const db=suite.applications.get('gxsm').db;
  const put=(b,o)=>db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(b,o.id,JSON.stringify(o));
  db.exec("DELETE FROM records WHERE bucket IN ('projects','categories')");
  for(const p of ['ch','ylh','yd','wh'])put('projects',{id:p,name:p,warehouse_id:'wh-'+p,legacy_stores:[]});
  put('categories',{id:'cat',name:'材料'});
  const stores=[['YHIC-草海一标-001','草海砂石料','ch'],['YHIC-草海一标-002','草海钢材','ch'],
    ['YHIC-运粮河-003','新运粮河分洪工程其他耗材','ylh'],['YHIC-运粮河-002','运粮河砂石料','ylh'],
    ['YHIC8-云大-001','云南建投总承包云南大学呈贡校区项目','yd'],['CSCEC7-002','中建七局武汉长投生态中心项目','wh']];
  for(const [id,name,project_id] of stores)put('legacy_store_mappings',{id,name,project_id});
  const codes=['CH1B-GC-001','CH1B-ssl-001','YLHQTCL-034','YLHSSL-001','YDST-001','GC002','WHCT-001'];
  const project=code=>code.startsWith('CH1B')?'ch':code.startsWith('YLH')?'ylh':code.startsWith('WH')?'wh':'yd';
  for(const code of codes){
    const m={id:'m-'+code,code,name:code,project_id:project(code),category_id:'cat',unit:'件'};
    put('materials',m);db.prepare('INSERT INTO catalog VALUES (?,?)').run(code,JSON.stringify({...m,id:code}));
  }
  put('party_directory',{id:'supplier',code:'S-1',name:'共用供应商',roles:['supplier'],category_ids:{},active:true});
  let index=0;
  for(const [store,type,lines] of [
    ['YHIC-草海一标-002','purchase',[['CH1B-GC-001','100']]],
    ['YHIC-草海一标-001','purchase',[['CH1B-ssl-001','200']]],
    ['YHIC-运粮河-003','sale',[['YLHQTCL-034','300']]],
    ['YHIC8-云大-001','sale',[['YDST-001','400'],['YLHQTCL-034','0']]],
    ['YHIC8-云大-001','sale',[['YDST-001','500'],['GC002','50']]],
  ]){
    const s=stores.find(s=>s[0]===store),id='doc'+(++index),gross=String(lines.reduce((n,l)=>n+Number(l[1]),0));
    const d={id,number:'OLD-'+index,kind:type,party:'共用供应商',party_id:'supplier',date:'2026-01-01',legacy_store_code:store,legacy_store_name:s[1],
      gross,paid:'0',outstanding:gross,lines:lines.map(([code,gross])=>({code,name:code,unit:'件',quantity:'1',gross}))};
    db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(id,type,d.number,d.date,d.party,s[1],s[2],null,JSON.stringify(d));
  }
  for(const [id,party] of [['f1','新运粮河分洪工程其他耗材'],['f2','云南建投总承包云南大学呈贡校区项目'],['f3','共用供应商']]){
    db.prepare('INSERT INTO finance VALUES (?,?)').run(id,JSON.stringify({id,number:id,type:'财务-收款单',party,amount:'10'}));
  }
  const original=snapshot(db),target=snapshot(suite.applications.get('xcsm').db),labor=snapshot(suite.applications.get('ssjz').db);
  suite.close();return {root,original,target,labor};
}
function cleanup(root){assert.ok(path.resolve(root).startsWith(path.join(os.tmpdir(),'jxc-split-')));fs.rmSync(root,{recursive:true,force:true});}

test('confirmed split conserves every historical document, assigns shared projects, and labels unresolved finance',()=>{
  const f=fixture();
  try{
    const preview=splitCompanyBusiness(f.root,{cloudMixedToGx:true});
    assert.equal(preview.summary.cloud_whole_document_exceptions.length,1);assert.equal(preview.pendingFinance.length,1);
    const result=splitCompanyBusiness(f.root,{apply:true,cloudMixedToGx:true});
    const gx=new DatabaseSync(path.join(f.root,'data','trial.sqlite')),
      xc=new DatabaseSync(path.join(f.root,'data','accounts','xcsm','trial.sqlite')),
      ss=new DatabaseSync(path.join(f.root,'data','accounts','ssjz','trial.sqlite'));
    try{
      assert.deepEqual(snapshot(ss),f.labor);
      const all=[...snapshot(gx).archive,...snapshot(xc).archive];
      assert.equal(new Set(all.map(r=>r.id)).size,5);assert.equal(all.length,5);
      for(const row of all){
        const old=f.original.archive.find(r=>r.id===row.id),a=JSON.parse(old.body),b=JSON.parse(row.body);
        assert.deepEqual(b.lines,a.lines);for(const k of ['id','number','gross','paid','outstanding'])assert.equal(b[k],a[k]);
      }
      assert.equal(gx.prepare('SELECT count(*) n FROM archive').get().n,3);assert.equal(xc.prepare('SELECT count(*) n FROM archive').get().n,2);
      assert.deepEqual(read(gx,'materials').map(m=>m.code),['CH1B-ssl-001','GC002','YDST-001','YLHSSL-001']);
      assert.ok(read(xc,'materials').every(m=>materialOwner[materialGroup(m.code)]==='xcsm'));
      assert.ok(read(gx,'projects').some(p=>p.id==='ch')&&read(xc,'projects').some(p=>p.id==='ch'));
      assert.ok(read(gx,'party_directory').some(p=>p.id==='supplier')&&read(xc,'party_directory').some(p=>p.id==='supplier'));
      const unresolved=JSON.parse(gx.prepare("SELECT body FROM finance WHERE id='f3'").get().body);
      assert.equal(unresolved.company_id,null);assert.equal(unresolved.allocation_status,'pending');
      assert.equal(historyDocumentSummary({...unresolved,kind:'finance'}).allocation_status,'pending');
      const printed=renderPrintDocument({...unresolved,kind:'finance'},{account:{id:'gxsm'},companies:[{id:'gx',name:'云南亘旭商贸'}],projects:[],materials:[]});
      assert.match(printed,/公司归属待确认/);assert.doesNotMatch(printed,/云南亘旭商贸/);
      const backup=JSON.parse(gunzipSync(fs.readFileSync(path.join(f.root,'backups',result.backups.gxsm))));
      assert.equal(backup.account_id,'gxsm');assert.deepEqual(backup.tables,JSON.parse(JSON.stringify(f.original)));
    }finally{gx.close();xc.close();ss.close();}
    assert.equal(splitCompanyBusiness(f.root,{apply:true,cloudMixedToGx:true}).already_applied,true);
  }finally{cleanup(f.root);}
});

test('both accounts roll back together when the split fails before commit',()=>{
  const f=fixture();
  try{
    assert.throws(()=>splitCompanyBusiness(f.root,{apply:true,cloudMixedToGx:true,beforeCommit(){throw new Error('模拟失败');}}),/模拟失败/);
    const gx=new DatabaseSync(path.join(f.root,'data','trial.sqlite')),xc=new DatabaseSync(path.join(f.root,'data','accounts','xcsm','trial.sqlite'));
    try{assert.deepEqual(snapshot(gx),f.original);assert.deepEqual(snapshot(xc),f.target);}finally{gx.close();xc.close();}
    assert.throws(()=>splitCompanyBusiness(f.root,{apply:true}),/须明确确认/);
  }finally{cleanup(f.root);}
});

