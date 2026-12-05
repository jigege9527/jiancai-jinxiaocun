import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApplication } from '../app/server.mjs';

test('isolated transfer posting commits both sides and rolls back failed requests', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-transfer-'));
  const app=createApplication({root:process.cwd(),dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backup'),seedPath:path.join(dir,'absent'),enableTransferPosting:true});
  const server=http.createServer(app.handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;let cookie='';
  async function api(route,body){
    const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  }
  try {
    await api('/api/v1/setup',{username:'测试',password:'local-test-password',company:'测试公司'});
    await api('/api/v1/login',{username:'测试',password:'local-test-password'});
    const initial=(await api('/api/v1/bootstrap')).body,company=initial.companies[0].id;
    const p2=(await api('/api/v1/projects',{name:'测试目标项目'})).body;
    const a=(await api('/api/v1/materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'A',name:'测试材料',unit:'吨'})).body;
    const b=(await api('/api/v1/materials',{project_id:p2.id,category_id:'cat_misc',code:'B',name:'测试材料',unit:'吨'})).body;
    const draft=(await api('/api/v1/transfer-drafts',{company_id:company,source_project_id:'proj_xylh',target_project_id:p2.id,date:'2026-10-20',lines:[{source_material_id:a.id,target_material_id:b.id,quantity:'4',quantity_unit:'吨',source_factor:'1',target_factor:'1',mapping_confirmed:true}]})).body;
    assert.ok(draft.id);
    const pendingIssue=await api('/api/v1/documents',{type:'issue',status:'posted',company_id:company,project_id:'proj_xylh',date:'2026-10-19',lines:[{material_id:a.id,quantity:'1',unit:'吨',factor:'1',price_unit:'吨'}]});
    assert.equal(pendingIssue.status,200);
    const check=await api('/api/v1/transfer-migration-check');
    assert.equal(check.body.safe,false);assert.equal(check.body.issues[0].kind,'pending_cost');
    assert.equal((await api(`/api/v1/transfer-drafts/${draft.id}/post`,{})).status,400);
    assert.equal((await api('/api/v1/transfer-drafts')).body.find(d=>d.id===draft.id).status,'draft');
    assert.equal((await api(`/api/v1/documents/${pendingIssue.body.id}/delete`,{})).status,200);
    assert.equal((await api('/api/v1/transfer-migration-check')).body.safe,true);
    assert.equal((await api(`/api/v1/transfer-drafts/${draft.id}/post`,{lines:[{...draft.lines[0],mapping_confirmed:false}]})).status,400);
    assert.equal((await api('/api/v1/ledger')).body.movements.length,0);
    const posted=await api(`/api/v1/transfer-drafts/${draft.id}/post`,{});
    assert.equal(posted.status,200);assert.equal(posted.body.status,'posted');
    let ledger=(await api('/api/v1/ledger')).body;
    assert.deepEqual(ledger.movements.map(m=>m.quantity),['-4','4']);
    assert.ok(ledger.movements.every(m=>m.cost_state==='pending'));
    assert.equal((await api(`/api/v1/transfer-drafts/${draft.id}/post`,{})).status,400);
    assert.equal((await api('/api/v1/ledger')).body.movements.length,2);
    const receipt=await api('/api/v1/documents',{type:'other_in',status:'posted',company_id:company,project_id:'proj_xylh',date:'2026-10-21',summary:'补入',lines:[{material_id:a.id,quantity:'4',unit:'吨',factor:'1',price_unit:'吨',net_price:'100'}]});
    assert.equal(receipt.status,200);
    ledger=(await api('/api/v1/ledger')).body;
    assert.equal(ledger.movements.find(m=>m.id===`${draft.id}:0:in`).known_cost,'400');
    assert.equal(ledger.stocks.find(s=>s.project_id===p2.id).cost,'400');
    assert.equal((await api(`/api/v1/documents/${draft.id}/delete`,{})).status,200);
    ledger=(await api('/api/v1/ledger')).body;
    assert.equal(ledger.movements.some(m=>m.document_id===draft.id),false);
    assert.equal((await api(`/api/v1/documents/${draft.id}/restore`,{})).status,200);
    ledger=(await api('/api/v1/ledger')).body;
    assert.equal(ledger.movements.filter(m=>m.document_id===draft.id).length,2);
    const reversal=await api(`/api/v1/documents/${draft.id}/reverse`,{});
    assert.equal(reversal.status,200);assert.equal(reversal.body.replacement.status,'draft');
    ledger=(await api('/api/v1/ledger')).body;
    assert.equal(ledger.movements.some(m=>m.document_id===draft.id),false);
    assert.ok((await api('/api/v1/transfer-drafts')).body.some(d=>d.id===reversal.body.replacement.id));
  } finally {
    await new Promise(resolve=>server.close(resolve));app.close();fs.rmSync(dir,{recursive:true,force:true});
  }
});
