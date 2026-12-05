import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApplication } from '../app/server.mjs';

test('production transfer lifecycle, count fence, concurrency and financial neutrality',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-linked-'));
  const app=createApplication({dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backup'),seedPath:path.join(dir,'absent')});
  const server=http.createServer(app.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${server.address().port}`;let cookie='';
  const api=async(route,body)=>{const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,body:await r.json()};};
  try{
    await api('/api/v1/setup',{username:'测试',password:'local-test-password',company:'测试公司'});
    await api('/api/v1/login',{username:'测试',password:'local-test-password'});
    const company=(await api('/api/v1/bootstrap')).body.companies[0].id;
    const p2=(await api('/api/v1/projects',{name:'目标项目'})).body;
    const a=(await api('/api/v1/materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'A',name:'钢材',unit:'吨'})).body;
    const b=(await api('/api/v1/materials',{project_id:p2.id,category_id:'cat_misc',code:'B',name:'钢材',unit:'千克'})).body;
    const receipt=(await api('/api/v1/documents',{type:'other_in',status:'posted',company_id:company,project_id:'proj_xylh',date:'2026-10-01',summary:'入库',lines:[{material_id:a.id,quantity:'10',unit:'吨',price_unit:'吨',factor:'1',net_price:'100'}]})).body;
    assert.ok(receipt.id,JSON.stringify(receipt));
    const linked=await api('/api/v1/documents',{...receipt,contract_number:'HT-01',oa_contract_id:'OA-123'});
    assert.equal(linked.status,200);assert.equal(linked.body.contract_ref.external_id,'OA-123');
    assert.equal((await api('/api/v1/contract-links?external_id=OA-123')).body[0].id,receipt.id);
    const draft=(await api('/api/v1/transfer-drafts',{company_id:company,source_project_id:'proj_xylh',target_project_id:p2.id,date:'2026-10-02',lines:[{source_material_id:a.id,target_material_id:b.id,quantity:'4',source_factor:'1',target_factor:'1000',mapping_confirmed:true}]})).body;
    assert.equal((await api(`/api/v1/transfer-drafts/${draft.id}/post`,{revision:0})).status,400);
    const posted=await api(`/api/v1/transfer-drafts/${draft.id}/post`,{revision:draft.revision});assert.equal(posted.status,200,JSON.stringify(posted.body));
    let ledger=(await api('/api/v1/ledger')).body;
    assert.equal(ledger.stocks.find(s=>s.project_id===p2.id).cost,'400');
    const edited=await api(`/api/v1/transfers/${draft.id}`,{...draft,revision:posted.body.revision,lines:[{...draft.lines[0],quantity:'5'}]});
    assert.equal(edited.status,200,JSON.stringify(edited.body));
    assert.equal((await api(`/api/v1/transfers/${draft.id}`,{...draft,revision:posted.body.revision})).status,400);
    assert.equal((await api('/api/v1/ledger')).body.stocks.find(s=>s.project_id===p2.id).quantity,'5000');
    const fin=(await api('/api/v1/finance-workspace')).body;
    assert.equal(fin.trades.some(t=>t.id===draft.id),false);
    assert.equal((await api('/api/v1/documents/batch',{operation:'delete',request_id:crypto.randomUUID(),items:[{id:draft.id,updated_at:edited.body.updated_at||'',status:'posted',revision:edited.body.revision}]})).status,200);
    assert.equal((await api('/api/v1/ledger')).body.movements.some(m=>m.document_id===draft.id),false);
    const deleted=(await api('/api/v1/documents')).body.find(d=>d.id===draft.id);
    assert.equal((await api(`/api/v1/documents/${draft.id}/restore`,{revision:deleted.revision})).status,200);
    const count=(await api('/api/v1/counts',{company_id:company,project_id:p2.id})).body;
    const completed=await api(`/api/v1/counts/${count.id}/complete`,{lines:count.lines.map(l=>({...l,actual:l.book}))});
    assert.equal(completed.status,200,JSON.stringify(completed.body));
    const blocked=await api(`/api/v1/documents/${draft.id}/delete`,{revision:deleted.revision+1});
    assert.equal(blocked.status,400);assert.match(blocked.body.error,/盘点/);
    assert.equal((await api('/api/v1/ledger')).body.stocks.find(s=>s.project_id===p2.id).quantity,'5000');
    // Cost-only corrections propagate through the count without changing book quantity.
    assert.equal((await api('/api/v1/documents',{...receipt,lines:receipt.lines.map(l=>({...l,net_price:'200'}))})).status,200);
    assert.equal((await api('/api/v1/ledger')).body.stocks.find(s=>s.project_id===p2.id).cost,'1000');
  }finally{await new Promise(r=>server.close(r));app.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
