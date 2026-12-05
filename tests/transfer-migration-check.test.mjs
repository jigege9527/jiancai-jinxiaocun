import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTransferMigration } from '../app/transfer-migration-check.mjs';

const materials=[{id:'m',project_id:'p',unit:'吨'}];
const doc=(id,sequence,date,type,quantity,net)=>({id,number:id,sequence,posted_sequence:sequence,date,type,status:'posted',company_id:'c',project_id:'p',warehouse_id:'w',lines:[{material_id:'m',quantity,factor:'1',...(net===undefined?{}:{net})}]});

test('migration accepts histories whose existing cost remains unchanged',()=>{
  const docs=[doc('buy',1,'2026-10-20','purchase','10','100'),doc('sale',2,'2026-10-21','sale','5')];
  assert.deepEqual(checkTransferMigration(docs,materials),{safe:true,issues:[]});
});

test('migration identifies changes caused by backdated purchases',()=>{
  const docs=[doc('buy',1,'2026-10-21','purchase','10','100'),doc('sale',2,'2026-10-21','sale','5'),doc('backdated',3,'2026-10-20','purchase','10','300')];
  const result=checkTransferMigration(docs,materials);
  assert.equal(result.safe,false);
  const change=result.issues.find(i=>i.kind==='movement_changed'&&i.number==='sale');
  assert.deepEqual([change.before,change.after],['50','100']);
});

test('migration does not certify unresolved stock costs',()=>{
  const result=checkTransferMigration([doc('sale',1,'2026-10-20','sale','5')],materials);
  assert.equal(result.safe,false);
  assert.equal(result.issues[0].kind,'pending_cost');
});
