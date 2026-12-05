import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptTransferLedger } from '../app/transfer-ledger-adapter.mjs';

const materials = [{ id:'a', project_id:'p1', unit:'吨' }, { id:'b', project_id:'p2', unit:'吨' }, { id:'c', project_id:'p3', unit:'吨' }];
const doc = (id, sequence, type, project, warehouse, line, extra={}) => ({ id, number:id, posted_sequence:sequence, status:'posted', date:'2026-10-20', type, company_id:'co', project_id:project, warehouse_id:warehouse, lines:[line], ...extra });
const transfer = (id, sequence, from, to, source, target) => doc(id, sequence, 'transfer', from, `w${from}`, {material_id:source,target_material_id:target,quantity:'4',factor:'1',target_quantity:'4',mapping_confirmed:true}, {target_project_id:to,target_warehouse_id:`w${to}`});

test('adapter preserves paired transfer movements and production stock fields', () => {
  const docs=[doc('buy',1,'purchase','p1','wp1',{material_id:'a',quantity:'10',factor:'1',net:'1000'}),transfer('move',2,'p1','p2','a','b')];
  const ledger=adaptTransferLedger(docs,materials);
  assert.deepEqual(ledger.stocks.map(s=>[s.project_id,s.quantity,s.cost,s.average_cost]),[['p1','6','600','100'],['p2','4','400','100']]);
  assert.deepEqual(ledger.movements.filter(m=>m.document_id==='move').map(m=>[m.project_id,m.quantity,m.known_cost]),[['p1','-4','400'],['p2','4','400']]);
});

test('pending transfer costs are not presented as zero and propagate until replenished', () => {
  const docs=[transfer('one',1,'p1','p2','a','b'),transfer('two',2,'p2','p3','b','c')];
  const pending=adaptTransferLedger(docs,materials);
  assert.equal(pending.stocks.find(s=>s.project_id==='p3').cost,null);
  assert.equal(pending.stocks.find(s=>s.project_id==='p3').average_cost,null);
  assert.equal(pending.movements.find(m=>m.id==='two:0:in').cost_state,'pending');
  assert.equal(pending.movements.find(m=>m.id==='two:0:in').pending_quantity,null);
  const done=adaptTransferLedger([...docs,doc('buy',3,'purchase','p1','wp1',{material_id:'a',quantity:'4',factor:'1',net:'400'})],materials);
  assert.equal(done.stocks.find(s=>s.project_id==='p3').cost,'400');
  assert.equal(done.movements.find(m=>m.id==='two:0:in').known_cost,'400');
});

test('legacy incoming amounts are derived and ambiguous warehouse costs are rejected', () => {
  const buy=doc('buy',1,'purchase','p1','wp1',{material_id:'a',quantity:'4',factor:'1',pricing_factor:'1',net_price:'25'});
  assert.equal(adaptTransferLedger([buy],materials).stocks[0].cost,'100');
  const other=doc('other',2,'purchase','p1','another',{material_id:'a',quantity:'1',factor:'1',net:'10'});
  assert.throws(()=>adaptTransferLedger([buy,other],materials),/多仓项目成本/);
});
