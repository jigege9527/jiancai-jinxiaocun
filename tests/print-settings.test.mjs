import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { defaultPrintSettings, validatePrintSettings } from '../app/print-settings.mjs';
import { createCompanySuite } from '../app/company-accounts.mjs';
import { createApplication } from '../app/server.mjs';

test('print defaults and validation keep three-part paper fixed and reject invalid settings',()=>{
  assert.equal(defaultPrintSettings('purchase').paper,'three');
  assert.equal(defaultPrintSettings('transfer').paper,'a4');
  const input={kind:'purchase',...defaultPrintSettings('purchase')};
  assert.equal(validatePrintSettings({...input,width:999}).width,210);
  assert.throws(()=>validatePrintSettings({...input,kind:'transfer'}),/不支持/);
  assert.throws(()=>validatePrintSettings({...input,paper:'custom',margin:1}),/不正确/);
  assert.throws(()=>validatePrintSettings({...input,paper:'custom',width:NaN}),/不正确/);
});

test('templates persist per company, reject stale saves and staff edits without changing documents',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-print-settings-'));
  const suite=createCompanySuite(createApplication,{root:process.cwd(),dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backups'),seedPath:path.join(dir,'none')});
  const server=http.createServer(suite.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  const cookies={};
  const call=async(who,route,body,account='gxsm')=>{
    const response=await fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{'X-JXC-Account':account,Cookie:cookies[who]||'',Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if(response.headers.get('set-cookie'))cookies[who]=response.headers.get('set-cookie').split(';')[0];
    return {status:response.status,body:await response.json()};
  };
  try{
    await call('admin','setup',{username:'测试',password:'test-password'});await call('admin','login',{username:'测试',password:'test-password'});
    const defaults=(await call('admin','print-settings')).body;
    const before=(await call('admin','documents')).body;
    const input={...defaults.items.find(p=>p.kind==='purchase'),paper:'custom',width:220,height:100,margin:5};
    const result=await call('admin','print-settings',input);assert.equal(result.status,200,JSON.stringify(result.body));
    assert.equal((await call('admin','print-settings',input)).status,400);
    assert.equal((await call('admin','print-settings',undefined,'xcsm')).body.items.find(p=>p.kind==='purchase').paper,'three');
    assert.equal((await call('admin','print-settings')).body.items.find(p=>p.kind==='purchase').width,220);
    const project=(await call('admin','projects',{name:'授权项目'})).body;
    await call('admin','users',{username:'材料员',password:'clerk-password',role:'clerk',grants:[{account_id:'gxsm',projects:[project.id]}]});
    await call('clerk','login',{username:'材料员',password:'clerk-password'});
    assert.equal((await call('clerk','print-settings')).status,200);
    assert.equal((await call('clเพลงerk','print-settings',result.body)).status,401);
    assert.equal((await call('clerk','print-settings',result.body)).status,403);
    assert.deepEqual((await call('admin','documents')).body,before);
    const reset=await call('admin','print-settings',{kind:'purchase',revision:result.body.revision,reset:true});
    assert.equal(reset.status,200);assert.equal(reset.body.paper,'three');assert.equal(reset.body.revision,2);
    assert.deepEqual((await call('admin','documents')).body,before);
  }finally{await new Promise(r=>server.close(r));suite.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
