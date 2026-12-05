import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
import { createApplication } from '../app/server.mjs';
test('admin and staff can update only their own credentials, revoke sessions and keep roles',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-self-'));const app=createApplication({dataDir:path.join(dir,'data'),backupDir:path.join(dir,'backups'),seedPath:path.join(dir,'none')});const server=http.createServer(app.handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,cookies={};
  const call=async(who,route,body)=>{const r=await fetch(base+'/api/v1/'+route,{method:body?'POST':'GET',headers:{Origin:base,Cookie:cookies[who]||'','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});if(r.headers.get('set-cookie'))cookies[who]=r.headers.get('set-cookie').split(';')[0];return {status:r.status,body:await r.json()};};
  try{
    await call('a','setup',{username:'管理员',password:'old-password',company:'测试'});await call('a','login',{username:'管理员',password:'old-password'});
    assert.equal((await call('a','my-account',{username:'管理员',current_password:'wrong',new_password:'new-password',confirm_password:'new-password'})).status,400);
    assert.equal((await call('a','my-account',{username:'超级管理员',current_password:'old-password',new_password:'new-password',confirm_password:'new-password'})).status,200);
    assert.equal((await call('a','bootstrap')).status,401);
    assert.equal((await call('a','login',{username:'管理员',password:'old-password'})).status,401);
    assert.equal((await call('a','login',{username:'超级管理员',password:'new-password'})).status,200);
    await call('a','users',{username:'材料员',password:'worker-password',role:'clerk',grants:[{account_id:'local',projects:'*'}]});await call('w','login',{username:'材料员',password:'worker-password'});
    const before=(await call('w','bootstrap')).body;
    assert.equal((await call('w','my-account',{username:'材料员新',current_password:'worker-password',new_password:'worker-new-password',confirm_password:'worker-new-password',role:'superadmin'})).status,200);
    assert.equal((await call('w','bootstrap')).status,401);
    assert.equal((await call('w','login',{username:'材料员新',password:'worker-new-password'})).status,200);
    const after=(await call('w','bootstrap')).body;assert.equal(after.role,'clerk');assert.deepEqual(after.permissions,before.permissions);
  }finally{await new Promise(r=>server.close(r));app.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
