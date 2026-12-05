import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransfer } from '../app/transfer-validation.mjs';

const context={companies:[{id:'c1',active:true}],projects:[{id:'p1',warehouse_id:'w1'},{id:'p2',warehouse_id:'w2'}],
  materials:[{id:'a',project_id:'p1',unit:'吨'}, {id:'b',project_id:'p2',unit:'千克'}]};
const transfer={company_id:'c1',source_project_id:'p1',target_project_id:'p2',lines:[{source_material_id:'a',target_material_id:'b',quantity:'2',source_factor:'1',target_factor:'1000',mapping_confirmed:true}]};

test('transfer mapping is explicit and retains each project unit and exact conversion',()=>{
  const result=validateTransfer(transfer,context);
  assert.equal(result.lines[0].source_quantity,'2');assert.equal(result.lines[0].target_quantity,'2000');
  assert.equal(result.lines[0].source_unit,'吨');assert.equal(result.lines[0].target_unit,'千克');
});
test('rejects missing mappings, wrong project materials and invalid quantities',()=>{
  const line=transfer.lines[0];
  assert.throws(()=>validateTransfer({...transfer,lines:[{...line,mapping_confirmed:false}]},context),/确认/);
  assert.throws(()=>validateTransfer({...transfer,lines:[{...line,target_material_id:'a'}]},context),/材料/);
  assert.throws(()=>validateTransfer({...transfer,lines:[{...line,source_factor:'0'}]},context),/大于零/);
  assert.throws(()=>validateTransfer({...transfer,company_id:'unknown'},context),/公司/);
  assert.throws(()=>validateTransfer({...transfer,target_project_id:'p1'},context),/仓库/);
});

test('rejects cross-company projects and materials even with explicitly supplied lookup data',()=>{
  assert.throws(()=>validateTransfer(transfer,{...context,projects:context.projects.map(p=>p.id==='p2'?{...p,company_id:'c2'}:p)}),/公司/);
  assert.throws(()=>validateTransfer(transfer,{...context,materials:context.materials.map(m=>m.id==='b'?{...m,company_id:'c2'}:m)}),/公司/);
});
