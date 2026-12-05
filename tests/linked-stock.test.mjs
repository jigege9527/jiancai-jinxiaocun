import test from 'node:test';
import assert from 'node:assert/strict';
import { replayLinkedStock } from '../app/linked-stock-replay.mjs';
import { checkLinkedMigration } from '../app/linked-ledger.mjs';
import { replay } from '../app/core.mjs';

const materials=[{id:'a',project_id:'p1',unit:'吨'},{id:'b',project_id:'p2',unit:'吨'}];
const doc=(id,type,date,sequence,project_id,lines)=>({id,type,date,posted_sequence:sequence,company_id:'c',warehouse_id:project_id,project_id,status:'posted',lines});
const incoming=(id,date,sequence,q,price)=>doc(id,'other_in',date,sequence,'p1',[{material_id:'a',quantity:q,factor:'1',net_price:price}]);
const transfer=()=>({...doc('t','transfer','2026-10-02',2,'p1',[{material_id:'a',quantity:'4',factor:'1',target_quantity:'4000',mapping_confirmed:true,target_material_id:'b'}]),target_project_id:'p2',target_warehouse_id:'p2'});

test('business date transfer conserves value and backfills downstream costs',()=>{
  const sale=doc('s','sale','2026-10-03',3,'p2',[{material_id:'b',quantity:'1000',factor:'1',line_id:'sl'}]);
  let ledger=replayLinkedStock([transfer(),sale],materials);
  assert.equal(ledger.movements.find(m=>m.id==='s:0').cost_state,'pending');
  assert.equal(ledger.movements.find(m=>m.id==='s:0').known_cost,null);
  ledger=replayLinkedStock([transfer(),sale,incoming('r','2026-10-04',4,'4','100')],materials);
  assert.equal(ledger.movements.find(m=>m.id==='s:0').known_cost,'100');
  assert.equal(ledger.stocks.find(s=>s.project_id==='p2').cost,'300');
  // A backdated receipt sorts before the transfer even if posted last.
  ledger=replayLinkedStock([transfer(),sale,incoming('r','2026-10-01',4,'4','200')],materials);
  assert.equal(ledger.movements.find(m=>m.id==='t:0:in').known_cost,'800');
});

test('returns restore original cost and reject unresolved upstream cost',()=>{
  const sale=doc('s','sale','2026-10-03',3,'p2',[{material_id:'b',quantity:'1000',factor:'1',line_id:'sl'}]);
  const returned={...doc('sr','sale_return','2026-10-05',5,'p2',[{material_id:'b',stock_quantity:'1000',return_line_id:'sl'}]),return_original_id:'s'};
  assert.throws(()=>replayLinkedStock([transfer(),sale,returned],materials),/待核算/);
  const ledger=replayLinkedStock([incoming('r','2026-10-01',1,'4','100'),transfer(),sale,returned],materials);
  assert.equal(ledger.movements.find(m=>m.id==='sr:0').known_cost,'100');
  assert.equal(ledger.stocks.find(s=>s.project_id==='p2').cost,'400');
});

test('migration refuses to reprice existing stock',()=>{
  const docs=[incoming('r','2026-10-01',1,'4','100'),doc('s','sale','2026-10-03',2,'p1',[{material_id:'a',quantity:'1',factor:'1'}]),incoming('r2','2026-10-02',3,'4','200')];
  assert.equal(checkLinkedMigration(docs,materials,['p1']).safe,false);
});

test('normal stock replay retains eight-decimal rounding and shortage allocation',()=>{
  const docs=[incoming('r1','2026-10-01',1,'3','0.33333333'),doc('s1','sale','2026-10-02',2,'p1',[{material_id:'a',quantity:'7',factor:'1'}]),incoming('r2','2026-10-03',3,'2','1.11111111'),incoming('r3','2026-10-04',4,'9','0.77777777')];
  const old=replay(docs,materials),modern=replayLinkedStock(docs,materials);
  assert.equal(modern.stocks[0].cost,old.stocks[0].cost);
  assert.deepEqual(modern.movements.map(m=>m.known_cost),old.movements.map(m=>m.known_cost));
});

test('cost follows a second transfer and cycles remain unresolved',()=>{
  const all=[...materials,{id:'c',project_id:'p3',unit:'吨'}];
  const next={...doc('t2','transfer','2026-10-03',3,'p2',[{material_id:'b',quantity:'2000',factor:'1',target_material_id:'c',target_quantity:'2',mapping_confirmed:true}]),target_project_id:'p3',target_warehouse_id:'p3'};
  const docs=[transfer(),next,incoming('r','2026-10-04',4,'4','100')];
  assert.equal(replayLinkedStock(docs,all).stocks.find(s=>s.project_id==='p3').cost,'200');
  const cycle={...next,target_project_id:'p1',target_warehouse_id:'p1',lines:[{...next.lines[0],quantity:'4000',target_material_id:'a',target_quantity:'4'}]};
  assert.ok(replayLinkedStock([transfer(),cycle],all).movements.every(m=>m.cost_state==='pending'));
});
