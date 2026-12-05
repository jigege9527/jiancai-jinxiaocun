import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApplication } from '../app/server.mjs';

test('batch changes are atomic, reject stale selections, and print batches snapshot both local and historical documents',async()=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-batch-'));
  let printed;
  const app=createApplication({dataDir:path.join(folder,'data'),backupDir:path.join(folder,'backups'),
    seedPath:path.join(folder,'none'),sendToPrinter:async job=>{printed=job;}});
  const server=http.createServer(app.handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function api(route,body,status=200){
    const response=await fetch(base+'/api/v1/'+route,{
      method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data;
  }
  const selection=doc=>({id:doc.id,updated_at:doc.updated_at,status:doc.status});
  const request=(operation,docs)=>({operation,items:docs.map(selection),request_id:crypto.randomUUID()});
  try{
    await api('documents/batch',{},401);
    const user={username:'批量测试',password:'batch-test-password',company:'测试公司'};
    await api('setup',user);
    await api('login',user);
    const data=await api('bootstrap'),company=data.companies[0].id;
    const material=await api('materials',{project_id:'proj_xylh',category_id:'cat_misc',name:'材料',code:'A-01',unit:'吨'});
    const draft={type:'purchase',status:'draft',date:'2026-11-19',company_id:company,project_id:'proj_xylh',party:'供应商',
      invoice_required:false,lines:[{material_id:material.id,quantity:'2',unit:'吨',net_price:'10',tax_rate:'0'}]};
    const first=await api('documents',draft),second=await api('documents',draft);
    const stale=request('post',[first,second]);
    stale.items[1].updated_at='outdated';
    await api('documents/batch',stale,400);
    assert.ok((await api('documents')).every(doc=>doc.status==='draft'));
    const post=request('post',[first,second]);
    assert.equal((await api('documents/batch',post)).count,2);
    assert.equal((await api('documents/batch',post)).repeated,true);
    assert.equal((await api('ledger')).stocks[0].quantity,'4');
    const posted=await api('documents');
    const removed=await api('documents/batch',request('delete',posted));
    assert.equal(removed.count,2);
    assert.equal((await api('ledger')).movements.length,0);
    const deleted=await api('documents');
    await api('documents/batch',request('restore',deleted));
    assert.equal((await api('ledger')).stocks[0].quantity,'4');
    const linked=(await api('documents')).find(doc=>doc.id===first.id);
    const finance={company_id:company,project_id:'proj_xylh',date:'2026-11-19',party:'供应商',kind:'payment',trade_id:linked.id,amount:'1'};
    await api('finance-workspace',finance);
    await api('documents/batch',request('delete',await api('documents')),400);
    assert.ok((await api('documents')).every(doc=>doc.status==='posted'));
    assert.equal((await api('ledger')).stocks[0].quantity,'4');
    const old={id:'old:1',number:'HISTORY-1',kind:'sale',date:'2025-01-01',party:'客户',lines:[{code:'A',name:'旧材料',quantity:'1',unit:'件'}]};
    app.db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)')
      .run(old.id,'sale',old.number,old.date,old.party,'',null,null,JSON.stringify(old));
    const batch=await api('print/batches',{items:[{id:old.id,historical:true},{id:first.id}]});
    assert.equal(batch.count,2);
    const preview=await api('print/batches/'+batch.batch);
    assert.equal(preview.documents[0].number,old.number);
    assert.equal(preview.documents[1].number,first.number);
    const page={cells:Array.from({length:12},()=>({x:12,y:15,w:10,h:5})),
      text:Array.from({length:8},()=>({x:12,y:15,w:10,h:5,value:'测试',size:3,bold:false}))};
    await api('print/three-part',{batch:batch.batch,pages:[page,page]});
    assert.equal(printed.pages.length,2);
    await api('print/batches',{items:[{id:old.id,historical:true},{id:old.id,historical:true}]},400);
    await api('print/batches',{items:[{id:'missing'}]},400);
    await api('logout',{});
    await api('login',user);
    await api('print/batches/'+batch.batch,undefined,400);
  }finally{
    await new Promise(resolve=>server.close(resolve));app.close();
    fs.rmSync(folder,{recursive:true,force:true});
  }
});
