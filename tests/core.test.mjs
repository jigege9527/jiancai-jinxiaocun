import test from 'node:test';
import assert from 'node:assert/strict';
import { dec, str, amount, replay } from '../app/core.mjs';

const material = { id: 'm1', project_id: 'p1', unit: '吨' };
const doc = (sequence, type, quantity, price = '0', extra = {}) => ({
  id: `d${sequence}`, sequence, number: `D${sequence}`, date: '2026-10-21',
  type, status: 'posted', project_id: 'p1', company_id: 'c1', warehouse_id: 'w1',
  lines: [{ material_id: 'm1', quantity, factor: '1', net_price: price }], ...extra,
});

test('decimal arithmetic preserves eight digits and separates tax', () => {
  assert.equal(str(dec('0.02460001')), '0.02460001');
  assert.deepEqual(amount('2.46', '3350', '13'), { net: '8241', tax: '1071.33', gross: '9312.33' });
  assert.throws(() => dec('0.000000001'));
});
test('same material uses moving average, independent project and owner pools', () => {
  const p2 = { ...material, id: 'm2', project_id: 'p2' };
  const result = replay([doc(1,'purchase','10','1000'),doc(2,'purchase','10','1200'),doc(3,'sale','5'),
    doc(4,'purchase','10','9000',{ project_id:'p2', warehouse_id:'w2', lines:[{material_id:'m2',quantity:'10',factor:'1',net_price:'9000'}] }),
    doc(5,'purchase','1','3000',{company_id:'c2'})], [material,p2]);
  const first = result.stocks.find(x=>x.project_id==='p1'&&x.company_id==='c1');
  assert.equal(first.quantity,'15');assert.equal(first.average_cost,'1100');assert.equal(first.cost,'16500');
  assert.equal(result.movements.find(x=>x.document_id==='d3').known_cost,'5500');
  assert.equal(result.stocks.find(x=>x.project_id==='p2').average_cost,'9000');
  assert.equal(result.stocks.find(x=>x.company_id==='c2').average_cost,'3000');
});
test('partial and complete late receipts resolve negative inventory without zero-cost fiction', () => {
  let result = replay([doc(1,'sale','10'),doc(2,'purchase','4','100')],[material]);
  assert.equal(result.stocks[0].quantity,'-6');assert.equal(result.stocks[0].cost_state,'pending');
  assert.equal(result.movements[0].known_cost,'400');assert.equal(result.movements[0].pending_quantity,'6');
  result = replay([doc(1,'sale','10'),doc(2,'purchase','4','100'),doc(3,'purchase','8','200')],[material]);
  assert.equal(result.movements[0].known_cost,'1600');assert.equal(result.movements[0].pending_quantity,'0');
  assert.equal(result.stocks[0].quantity,'2');assert.equal(result.stocks[0].cost,'400');
  assert.equal(result.stocks[0].average_cost,'200');
});
test('quantity, stock unit and price unit are not conflated', () => {
  const incoming = doc(1,'purchase','100','3350');
  Object.assign(incoming.lines[0],{factor:'0.0246',pricing_factor:'0.0246'});
  const result = replay([incoming],[material]);
  assert.equal(result.stocks[0].quantity,'2.46');assert.equal(result.stocks[0].cost,'8241');
  assert.equal(result.stocks[0].average_cost,'3350');
});
test('zero-priced internal receipt remains a real zero cost rather than missing cost', () => {
  const result = replay([doc(1,'purchase','10','0'),doc(2,'issue','3')],[material]);
  assert.equal(result.stocks[0].quantity,'7');assert.equal(result.movements[1].cost_state,'complete');
  assert.equal(result.movements[1].known_cost,'0');
});
test('deleted and draft documents never contribute; restored records replay once', () => {
  const incoming = doc(1,'purchase','10','100');
  const outgoing = doc(2,'sale','3');
  assert.equal(replay([{...incoming,status:'draft'},outgoing],[material]).stocks[0].quantity,'-3');
  assert.equal(replay([incoming,{...outgoing,status:'deleted'}],[material]).stocks[0].quantity,'10');
  assert.equal(replay([incoming,outgoing],[material]).stocks[0].quantity,'7');
});
test('late confirmation of a draft uses posting order, not draft creation order', () => {
  const result=replay([
    doc(1,'purchase','10','100',{posted_sequence:1}),
    doc(2,'sale','10','0',{posted_sequence:4}),
    doc(3,'sale','5','0',{posted_sequence:2}),
    doc(4,'purchase','10','200',{posted_sequence:3}),
  ],[material]);
  assert.equal(result.movements.find(x=>x.document_id==='d3').known_cost,'500');
  assert.equal(result.movements.find(x=>x.document_id==='d2').known_cost,'1666.66666667');
  assert.equal(result.stocks[0].cost,'833.33333333');
});
