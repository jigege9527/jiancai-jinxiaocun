import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTransferCosts, allocateTransferCost } from '../app/transfer-cost-dependencies.mjs';

test('pending source propagates through a two-project transfer chain and resolves after backfill',()=>{
  const graph=[{id:'incoming',kind:'source',cost:null},
    {id:'transfer-a',kind:'allocate',source_id:'incoming',quantity:'4',total_quantity:'10'},
    {id:'transfer-b',kind:'allocate',source_id:'transfer-a',quantity:'2',total_quantity:'4'}];
  let result=resolveTransferCosts(graph);assert.equal(result['transfer-b'].state,'pending');assert.equal(result['transfer-b'].cost,null);
  result=resolveTransferCosts([{...graph[0],cost:'1000'},...graph.slice(1)]);
  assert.equal(result['transfer-a'].cost,'400');assert.equal(result['transfer-b'].cost,'200');
});
test('split costs conserve exact amount and distribute rounding deterministically',()=>{
  assert.deepEqual(allocateTransferCost('1',['1','1','1']),['0.33333334','0.33333333','0.33333333']);
  assert.deepEqual(allocateTransferCost('0',['1','2']),['0','0']);
  assert.deepEqual(allocateTransferCost(null,['1','2']),[null,null]);
  assert.throws(()=>allocateTransferCost('1',['0','0']),/大于零/);
  assert.throws(()=>allocateTransferCost(null,['-1','2']),/不能为负/);
});
test('actual zero remains known while cycles and invalid dependencies are rejected',()=>{
  assert.deepEqual(resolveTransferCosts([{id:'a',kind:'source',cost:'0'},{id:'b',kind:'allocate',source_id:'a',quantity:'1',total_quantity:'2'}]).b,{cost:'0',state:'complete'});
  assert.throws(()=>resolveTransferCosts([{id:'a',kind:'sum',source_ids:['b']},{id:'b',kind:'sum',source_ids:['a']}]),/循环/);
  assert.throws(()=>resolveTransferCosts([{id:'a',kind:'sum',source_ids:['missing']}]),/不存在/);
  assert.throws(()=>resolveTransferCosts([{id:'a',kind:'source',cost:'10'},{id:'b',kind:'allocate',source_id:'a',quantity:'3',total_quantity:'2'}]),/数量/);
});
test('dependency partitions preserve total and keep unknown source pending through chains',()=>{
  const source={id:'s',kind:'source',cost:'1'};
  const split=[0,1,2].map(index=>({id:'p'+index,kind:'partition',source_id:'s',quantities:['1','1','1'],index}));
  const sum={id:'sum',kind:'sum',source_ids:['p0','p1','p2']};
  const nodes=[source,...split,sum,{id:'downstream',kind:'partition',source_id:'p0',quantities:['1','1'],index:0}];
  const result=resolveTransferCosts(nodes);assert.equal(result.sum.cost,'1');assert.equal(result.p0.cost,'0.33333334');
  assert.equal(result.downstream.cost,'0.16666667');
  const pending=resolveTransferCosts([{...source,cost:null},...nodes.slice(1)]);
  assert.equal(pending.sum.state,'pending');assert.equal(pending.downstream.cost,null);
  assert.throws(()=>resolveTransferCosts([source,{id:'bad',kind:'partition',source_id:'s',quantities:['1'],index:1}]),/序号/);
});
test('partially known sums retain a provable subtotal without inventing allocated values',()=>{
  const nodes=[{id:'known',kind:'source',cost:'100'},{id:'unknown',kind:'source',cost:null},
    {id:'mixed',kind:'sum',source_ids:['known','unknown']},
    {id:'part',kind:'partition',source_id:'mixed',quantities:['1','1'],index:0}];
  const result=resolveTransferCosts(nodes);
  assert.equal(result.mixed.cost,null);assert.equal(result.mixed.known_cost,'100');
  assert.equal(result.part.cost,null);assert.equal(result.part.known_cost,null);
});
