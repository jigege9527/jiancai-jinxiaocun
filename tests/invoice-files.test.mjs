import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
import {createApplication} from '../app/server.mjs';
test('invoice amounts, rate and attachments save atomically and remain downloadable',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-invoice-'));const app=createApplication({dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backups'),seedPath:path.join(dir,'none')});
  const server=http.createServer(app.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;let cookie='';
  const call=async(route,body)=>{const r=await fetch(base+'/api/v1/'+route,{method:body?'POST':'GET',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,body:await r.json()};};
  try{
    await call('setup',{username:'测试',password:'test-password',company:'测试公司'});await call('login',{username:'测试',password:'test-password'});
    const company=(await call('bootstrap')).body.companies[0].id;
    const material=(await call('materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'M',name:'水泥',unit:'吨'})).body;
    const doc=(await call('documents',{company_id:company,project_id:'proj_xylh',type:'purchase',status:'posted',date:'2026-11-01',party:'供应商',invoice_required:true,lines:[{material_id:material.id,quantity:'1',unit:'吨',net_price:'100',tax_rate:'13'}]})).body;
    const input={company_id:company,project_id:'proj_xylh',kind:'invoice',date:'2026-11-02',party:'供应商',amount:'113',invoice_tax_rate:'13',invoice_number:'INV-01',invoice_side:'purchase',trade_id:doc.id,attachments:[{name:'发票.pdf',data:Buffer.from('%PDF-1.4\n%%EOF').toString('base64')}]};
    const result=await call('finance-workspace',input);assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.invoice_net,'100');assert.equal(result.body.invoice_tax,'13');assert.ok(!JSON.stringify(result.body).includes('JVBER'));
    const source=(await call('documents')).body.find(r=>r.id===doc.id);
    const draft=await call('documents',{...source,id:undefined,status:'draft',inline_invoice:{number:'NATIVE-01',amount:'113',tax_rate:'13',attachments:input.attachments}});
    assert.equal(draft.status,200,JSON.stringify(draft.body));assert.ok(draft.body.inline_invoice.attachments[0].id);
    const posted=await call('documents',{...draft.body,status:'posted',inline_invoice:undefined});
    assert.equal(posted.status,200,JSON.stringify(posted.body));
    const invoice=app.db.prepare("SELECT body FROM records WHERE bucket='finance_entries' AND id=?").get('document-invoice:'+draft.body.id);
    assert.equal(JSON.parse(invoice.body).invoice_net,'100');
    const file=await fetch(base+'/api/v1/invoice-attachments/'+result.body.attachments[0].id,{headers:{Cookie:cookie}});assert.equal(file.status,200);assert.match(await file.text(),/%PDF/);
    assert.equal((await call('finance-workspace',{...input,invoice_number:'BAD',attachments:[{name:'bad.html',data:Buffer.from('<script>1</script>').toString('base64')}]})).status,400);
    const edited=await call('finance-workspace',{...input,id:result.body.id,revision:result.body.revision,attachments:[]});assert.equal(edited.status,200);assert.equal(edited.body.attachments.length,0);
    assert.equal((await fetch(base+'/api/v1/invoice-attachments/'+result.body.attachments[0].id,{headers:{Cookie:cookie}})).status,400);
  }finally{await new Promise(r=>server.close(r));app.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
