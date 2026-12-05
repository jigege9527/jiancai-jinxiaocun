import test from 'node:test';
import assert from 'node:assert/strict';
import { contractReference } from '../app/contract-links.mjs';
test('contract references retain stable OA identifiers and reject unsafe links',()=>{
  const ref=contractReference({contract_number:'HT-01',contract_title:'材料合同',oa_contract_id:'oa-123',oa_contract_url:'https://oa.example/contract/123'});
  assert.equal(ref.external_id,'oa-123');assert.equal(ref.source,'oa');
  assert.deepEqual(contractReference({}, {contract_ref:ref}),ref);
  assert.equal(contractReference({contract_ref:null},{contract_ref:ref}),null);
  assert.throws(()=>contractReference({contract_number:'1',oa_contract_url:'javascript:alert(1)'}),/地址/);
  assert.throws(()=>contractReference({contract_number:'1',oa_contract_url:'https://user:secret@example.com'}),/地址/);
});
