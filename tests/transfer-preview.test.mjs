import test from 'node:test';
import assert from 'node:assert/strict';
import { previewTransferLedger } from '../app/transfer-preview.mjs';

test('read-only preview links posted documents and leaves drafts out',()=>{
  const materials=[{id:'m1',project_id:'p1'},{id:'m2',project_id:'p2'}];
  const base={company_id:'c',project_id:'p1',date:'2026-10-20',status:'posted'};
  const docs=[{...base,id:'purchase',posted_sequence:1,type:'purchase',lines:[{material_id:'m1',quantity:'10',factor:'1',net:'1000'}]},
    {...base,id:'transfer',posted_sequence:2,type:'transfer',target_project_id:'p2',lines:[{material_id:'m1',target_material_id:'m2',quantity:'4',factor:'1',target_quantity:'4',mapping_confirmed:true}]},
    {...base,id:'draft',posted_sequence:3,status:'draft',type:'sale',lines:[{material_id:'m1',quantity:'2',factor:'1'}]}];
  const result=previewTransferLedger(docs,materials);
  assert.equal(result.movements.find(x=>x.id==='transfer:0:out').cost,'400');
  assert.equal(result.movements.find(x=>x.id==='transfer:0:in').cost,'400');
  assert.equal(result.movements.some(x=>x.id.startsWith('draft')),false);
  assert.throws(()=>previewTransferLedger([{...docs[1],lines:[{...docs[1].lines[0],mapping_confirmed:false}]}],materials),/映射/);
});
