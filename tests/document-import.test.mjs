import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApplication } from '../app/server.mjs';
import { importHeaders, parseImportCsv } from '../app/public/document-import.js';

test('CSV template parser handles UTF-8, quotes, commas and rejects malformed rows',()=>{
  const values=importHeaders.map((_,i)=>i===0?'"A,1"':i===1?'"a""b"':'x');
  assert.deepEqual(Object.values(parseImportCsv('\ufeff'+importHeaders.join(',')+'\r\n'+values.join(',')+'\r\n')[0]).slice(0,2),['A,1','a"b']);
  assert.throws(()=>parseImportCsv(importHeaders.join(',')+'\n"bad'),/引号/);
  assert.throws(()=>parseImportCsv('wrong,header\na,b'),/表头/);
});

test('purchase and sale import drafts atomically, idempotently and can be copied',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-import-'));
  const app=createApplication({root:process.cwd(),dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backup'),seedPath:path.join(dir,'none')});
  const server=http.createServer(app.handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;let cookie='';
  async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];return {status:response.status,body:await response.json()};}
  try{
    await api('/api/v1/setup',{username:'测试',password:'local-test-password',company:'测试公司'});await api('/api/v1/login',{username:'测试',password:'local-test-password'});
    const mat=(await api('/api/v1/materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'TEST',name:'测试材料',unit:'吨'})).body;assert.ok(mat.id);
    const row={'单据分组':'A','日期':'2026-10-20','公司':'测试公司','项目':'新运粮河分洪工程','往来单位':'测试单位','是否开票':'是','材料编号':'TEST','数量':'2','数量单位':'吨','库存折算系数':'1','计价单位':'吨','计价折算系数':'1','不含税单价':'10','税率':'13','经手人':'','材料员':'','收货人':'','摘要':'','单据备注':'','明细备注':''};
    const rows=[row,{...row,'数量':'3'},{...row,'单据分组':'B'}];
    const req={type:'purchase',rows,batch_id:crypto.randomUUID()};
    const preview=await api('/api/v1/import-documents/preview',req);assert.equal(preview.status,200);assert.equal(preview.body.count,2);
    const bad=await api('/api/v1/import-documents/commit',{...req,rows:[...rows,{...row,'单据分组':'C','材料编号':'不存在'}]});assert.equal(bad.status,400);
    assert.equal((await api('/api/v1/documents')).body.length,0);
    const rollback=await api('/api/v1/import-documents/commit',{...req,rows:[row,{...row,'单据分组':'C','数量':'不是数字'}]});assert.equal(rollback.status,400);
    assert.equal((await api('/api/v1/documents')).body.length,0);
    const imported=await api('/api/v1/import-documents/commit',req);assert.equal(imported.status,200);assert.equal(imported.body.count,2);
    assert.equal((await api('/api/v1/import-documents/commit',req)).body.repeated,true);
    let docs=(await api('/api/v1/documents')).body;assert.equal(docs.length,2);assert.ok(docs.every(d=>d.status==='draft'));assert.equal(new Set(docs.map(d=>d.number)).size,2);assert.equal(docs.find(d=>d.import_group==='A').lines.length,2);
    assert.equal((await api('/api/v1/ledger')).body.movements.length,0);
    const sale=await api('/api/v1/import-documents/commit',{...req,type:'sale',batch_id:crypto.randomUUID(),rows:[row]});assert.equal(sale.status,200);
    const original=docs.find(d=>d.import_group==='A');const copied=await api(`/api/v1/documents/${original.id}/copy`,{});
    assert.equal(copied.status,200);assert.notEqual(copied.body.id,original.id);assert.notEqual(copied.body.number,original.number);assert.equal(copied.body.lines.length,2);assert.equal(copied.body.copied_from,original.id);
    assert.equal((await api('/api/v1/ledger')).body.movements.length,0);
  }finally{await new Promise(resolve=>server.close(resolve));app.close();fs.rmSync(dir,{recursive:true,force:true});}
});
