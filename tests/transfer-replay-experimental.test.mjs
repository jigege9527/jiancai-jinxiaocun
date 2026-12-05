import test from 'node:test';
import assert from 'node:assert/strict';
import { replayTransferExperiment } from '../app/transfer-replay-experimental.mjs';
import { replay } from '../app/core.mjs';

const e=(sequence,kind,more)=>({id:'e'+sequence,date:'2026-10-20',sequence,kind,...more});
test('normal transfer preserves cost and target moving average',()=>{
  const result=replayTransferExperiment([
    e(1,'receipt',{pool:'a',quantity:'10',cost:'1000'}),
    e(2,'receipt',{pool:'b',quantity:'6',cost:'1200'}),
    e(3,'transfer',{from:'a',to:'b',quantity:'4'}),
    e(4,'out',{pool:'b',quantity:'5'}),
  ]);
  assert.equal(result.stocks.find(x=>x.pool==='a').cost,'600');
  assert.equal(result.stocks.find(x=>x.pool==='b').cost,'800');
  assert.equal(result.movements.find(x=>x.id==='e3:out').cost,'400');
  assert.equal(result.movements.find(x=>x.id==='e3:in').cost,'400');
  assert.equal(result.movements.find(x=>x.id==='e4').cost,'800');
});
test('negative-stock transfer cost propagates through a second transfer after a later receipt',()=>{
  const first=e(1,'transfer',{from:'a',to:'b',quantity:'4'});
  const second=e(2,'transfer',{from:'b',to:'c',quantity:'2'});
  const pending=replayTransferExperiment([first,second]);
  assert.equal(pending.movements.find(x=>x.id==='e2:in').state,'pending');
  const done=replayTransferExperiment([first,second,e(3,'receipt',{pool:'a',quantity:'4',cost:'400'})]);
  assert.equal(done.movements.find(x=>x.id==='e1:out').cost,'400');
  assert.equal(done.movements.find(x=>x.id==='e2:in').cost,'200');
  assert.equal(done.stocks.find(x=>x.pool==='b').cost,'200');
  assert.equal(done.stocks.find(x=>x.pool==='c').cost,'200');
});
test('sorts by business date before sequence and keeps partial shortage unresolved',()=>{
  const result=replayTransferExperiment([
    {...e(1,'out',{pool:'a',quantity:'4'}),date:'2026-10-21'},
    {...e(2,'receipt',{pool:'a',quantity:'2',cost:'20'}),date:'2026-10-20'},
  ]);
  assert.equal(result.movements.find(x=>x.id==='e1').state,'pending');
  assert.equal(result.stocks.find(x=>x.pool==='a').quantity,'-2');
});
test('matches existing replay for one project without transfers, including backfill',()=>{
  const events=[e(1,'out',{pool:'a',quantity:'4'}),e(2,'receipt',{pool:'a',quantity:'2',cost:'20'}),
    e(3,'receipt',{pool:'a',quantity:'5',cost:'100'}),e(4,'out',{pool:'a',quantity:'1'})];
  const docs=events.map(event=>({id:event.id,sequence:event.sequence,date:event.date,number:event.id,status:'posted',
    type:event.kind==='receipt'?'purchase':'sale',company_id:'c',project_id:'p',warehouse_id:'w',
    lines:[{material_id:'m',quantity:event.quantity,factor:'1',...(event.kind==='receipt'?{net:event.cost}: {})}]}));
  const old=replay(docs,[{id:'m',project_id:'p',unit:'吨'}]);const current=replayTransferExperiment(events);
  assert.equal(current.stocks[0].quantity,old.stocks[0].quantity);assert.equal(current.stocks[0].cost,old.stocks[0].cost);
  for(const move of old.movements)assert.equal(current.movements.find(x=>x.id===move.document_id).cost,move.known_cost);
});
test('matches existing known costs across 500 deterministic one-pool histories',()=>{
  let seed=7;const rand=n=>(seed=(seed*48271)%2147483647)%n;
  for(let trial=0;trial<500;trial++){
    const events=Array.from({length:12},(_,index)=>{const receipt=rand(2)===0,quantity=String(rand(9)+1);
      return e(index+1,receipt?'receipt':'out',{pool:'a',quantity,...(receipt?{cost:String((rand(999)+1)/100)}:{})});});
    const docs=events.map(event=>({id:event.id,sequence:event.sequence,date:event.date,number:event.id,status:'posted',
      type:event.kind==='receipt'?'purchase':'sale',company_id:'c',project_id:'p',warehouse_id:'w',
      lines:[{material_id:'m',quantity:event.quantity,factor:'1',...(event.kind==='receipt'?{net:event.cost}:{})}]}));
    const old=replay(docs,[{id:'m',project_id:'p',unit:'吨'}]),current=replayTransferExperiment(events);
    for(const move of old.movements){const actual=current.movements.find(x=>x.id===move.document_id);
      if(actual.state==='complete')assert.equal(actual.cost,move.known_cost,`trial ${trial}, ${move.document_id}`);}
  }
});
test('rejects invalid dates and missing pools; circular cost remains pending',()=>{
  assert.throws(()=>replayTransferExperiment([{...e(1,'receipt',{pool:'a',quantity:'1',cost:'1'}),date:'bad'}]),/日期/);
  assert.throws(()=>replayTransferExperiment([e(1,'out',{quantity:'1'})]),/库存池/);
  assert.throws(()=>replayTransferExperiment([e(1,'out',{pool:'a',quantity:'1'}),{...e(1,'out',{pool:'a',quantity:'1'}),id:'other'}]),/顺序重复/);
  const cycle=replayTransferExperiment([e(1,'transfer',{from:'a',to:'b',quantity:'1'}),e(2,'transfer',{from:'b',to:'a',quantity:'1'})]);
  assert.equal(cycle.movements.find(x=>x.id==='e1:out').state,'pending');
  assert.equal(cycle.movements.find(x=>x.id==='e2:in').cost,null);
});
test('one receipt can backfill thousands of shortages while conserving cost',()=>{
  const n=3000;
  const events=Array.from({length:n},(_,i)=>e(i+1,'out',{pool:'a',quantity:'1'}));
  events.push(e(n+1,'receipt',{pool:'a',quantity:String(n),cost:String(n)}));
  const result=replayTransferExperiment(events);
  assert.equal(result.movements.length,n+1);
  assert.ok(result.movements.slice(0,n).every(move=>move.cost==='1'&&move.state==='complete'));
  assert.equal(result.stocks[0].quantity,'0');assert.equal(result.stocks[0].cost,'0');
});
test('same-project warehouse transfer moves quantities without changing the shared cost pool',()=>{
  const result=replayTransferExperiment([
    e(1,'receipt',{pool:'project-material',warehouse:'w1',quantity:'10',cost:'1000'}),
    e(2,'receipt',{pool:'project-material',warehouse:'w2',quantity:'10',cost:'3000'}),
    e(3,'transfer',{from:'project-material',to:'project-material',from_warehouse:'w1',to_warehouse:'w2',quantity:'4'}),
    e(4,'out',{pool:'project-material',warehouse:'w2',quantity:'5'}),
  ]);
  assert.equal(result.stocks[0].quantity,'15');assert.equal(result.stocks[0].cost,'3000');
  assert.equal(result.warehouses.find(x=>x.warehouse==='w1').quantity,'6');
  assert.equal(result.warehouses.find(x=>x.warehouse==='w2').quantity,'9');
  assert.equal(result.movements.find(x=>x.id==='e4').cost,'1000');
  assert.equal(result.movements.find(x=>x.id==='e3:out').state,'not_applicable');
  assert.throws(()=>replayTransferExperiment([e(1,'transfer',{from:'p',to:'p',from_warehouse:'w1',to_warehouse:'w1',quantity:'1'})]),/不同仓库/);
  assert.throws(()=>replayTransferExperiment([e(1,'transfer',{from:'p',to:'p',from_warehouse:'w1',to_warehouse:'w2',quantity:'1',target_quantity:'2'})]),/数量必须一致/);
});
test('partial backfill exposes only provably known transfer cost and remains pending',()=>{
  const result=replayTransferExperiment([
    e(1,'transfer',{from:'a',to:'b',quantity:'4'}),
    e(2,'receipt',{pool:'a',quantity:'2',cost:'200'}),
  ]);
  const out=result.movements.find(x=>x.id==='e1:out');
  const incoming=result.movements.find(x=>x.id==='e1:in');
  assert.equal(out.state,'pending');assert.equal(out.cost,null);assert.equal(out.known_cost,'200');
  assert.equal(incoming.known_cost,'200');assert.equal(result.stocks.find(x=>x.pool==='a').quantity,'-2');
});
