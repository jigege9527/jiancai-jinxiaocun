import { dec, str } from './core.mjs';
import { resolveTransferCosts } from './transfer-cost-dependencies.mjs';

// Experimental in-memory replay. Not connected to the production ledger.
// Events are already-normalized primary-unit quantities and explicit pools.
export function replayTransferExperiment(events) {
  const graph=[], graphById=new Map(), pools=new Map(), warehouses=new Map(), moves=[], shortages=[]; let next=0;
  const node=(kind,extra={})=>{const n={id:'n'+(++next),kind,...extra};graph.push(n);graphById.set(n.id,n);return n.id;};
  const zero=()=>node('source',{cost:'0'});
  const sum=ids=>ids.length===1?ids[0]:node('sum',{source_ids:ids});
  const pool=key=>{if(!pools.has(key))pools.set(key,{quantity:0n,cost:zero(),pending:[]});return pools.get(key);};
  const warehouseChange=(key,warehouse,quantity)=>{const id=JSON.stringify([key,warehouse??'']);const row=warehouses.get(id)??{pool:key,warehouse:warehouse??'',quantity:0n};row.quantity+=quantity;warehouses.set(id,row);};
  const parts=(cost,weights,kind='partition')=>{if(weights.length===1)return [cost];const quantities=weights.map(str);return weights.map((_,index)=>node(kind,{source_id:cost,quantities,index}));};
  function consume(key,quantity) {
    const p=pool(key),available=p.quantity>0n?p.quantity:0n,take=quantity<available?quantity:available;
    let known=zero();
    if(take>0n){const rest=available-take;const ids=parts(p.cost,rest>0n?[take,rest]:[take]);known=ids[0];p.cost=rest>0n?ids[1]:zero();}
    const missing=quantity-take;let cost=known;
    if(missing>0n){const pending={quantity:missing,terms:[],placeholder:node('source',{cost:null}),ref:node('sum',{source_ids:[]})};p.pending.push(pending);shortages.push(pending);cost=sum([known,pending.ref]);}
    p.quantity-=quantity;return cost;
  }
  function receive(key,quantity,cost) {
    const p=pool(key),assignments=[];let remaining=quantity;
    while(remaining>0n && p.pending.length){const pending=p.pending[0],take=pending.quantity<remaining?pending.quantity:remaining;
      assignments.push({pending,quantity:take});pending.quantity-=take;remaining-=take;if(pending.quantity===0n)p.pending.shift();}
    const weights=assignments.map(x=>x.quantity);if(remaining>0n)weights.push(remaining);
    const allocations=parts(cost,weights,'sequential_partition');
    assignments.forEach((entry,index)=>entry.pending.terms.push(allocations[index]));
    if(remaining>0n)p.cost=sum([p.cost,allocations.at(-1)]);
    p.quantity+=quantity;
  }
  if(!Array.isArray(events))throw new Error('库存事件格式不正确');
  if(events.some(e=>!/^\d{4}-\d{2}-\d{2}$/.test(e.date??'')||!Number.isSafeInteger(e.sequence)||e.sequence<1))throw new Error('业务日期或顺序不正确');
  if(new Set(events.map(e=>`${e.date}|${e.sequence}`)).size!==events.length)throw new Error('同日业务顺序重复');
  const sorted=[...events].sort((a,b)=>a.date.localeCompare(b.date)||a.sequence-b.sequence);
  const seen=new Set();
  for(const event of sorted){
    if(!event.id||seen.has(event.id))throw new Error('业务编号重复或为空');seen.add(event.id);
    if((event.kind==='receipt'||event.kind==='out')&&!event.pool)throw new Error('库存池不能为空');
    const quantity=dec(event.quantity);if(quantity<=0n)throw new Error('数量必须大于零');
    if(event.kind==='receipt'){
      const value=event.cost===null?null:str(dec(event.cost));if(value!==null&&dec(value)<0n)throw new Error('成本不能为负');
      const cost=node('source',{cost:value});receive(event.pool,quantity,cost);warehouseChange(event.pool,event.warehouse,quantity);moves.push({id:event.id,pool:event.pool,warehouse:event.warehouse??'',quantity:str(quantity),cost});
    }else if(event.kind==='out'){
      const cost=consume(event.pool,quantity);warehouseChange(event.pool,event.warehouse,-quantity);moves.push({id:event.id,pool:event.pool,warehouse:event.warehouse??'',quantity:str(-quantity),cost});
    }else if(event.kind==='transfer'){
      if(!event.from||!event.to)throw new Error('调拨两端必须明确');
      const targetQuantity=dec(event.target_quantity??event.quantity);if(targetQuantity<=0n)throw new Error('调入数量必须大于零');
      let cost;
      if(event.from===event.to){
        if(!event.from_warehouse||!event.to_warehouse||event.from_warehouse===event.to_warehouse)throw new Error('同项目调拨须选择不同仓库');
        if(targetQuantity!==quantity)throw new Error('同项目同材料调拨两端数量必须一致');
        pool(event.from);cost=null;
      }else{cost=consume(event.from,quantity);receive(event.to,targetQuantity,cost);}
      warehouseChange(event.from,event.from_warehouse,-quantity);warehouseChange(event.to,event.to_warehouse,targetQuantity);
      moves.push({id:event.id+':out',pool:event.from,warehouse:event.from_warehouse??'',quantity:str(-quantity),cost},{id:event.id+':in',pool:event.to,warehouse:event.to_warehouse??'',quantity:str(targetQuantity),cost});
    }else throw new Error('不支持的库存事件');
  }
  // Bind shortage references after all later receipts have been processed.
  for(const pending of shortages){const n=graphById.get(pending.ref);n.source_ids=[...pending.terms,...(pending.quantity>0n?[pending.placeholder]:[])];}
  // A circular dependency cannot be valued from the transfers themselves.
  // Keep its cost unknown instead of inventing a zero cost or failing replay.
  const resolved=resolveTransferCosts(graph,{cycleAsPending:true});
  return {stocks:[...pools].map(([key,p])=>({pool:key,quantity:str(p.quantity),...resolved[p.cost],state:p.pending.length?'pending':resolved[p.cost].state,
      shortage_quantity:str(p.pending.reduce((total,item)=>total+item.quantity,0n))})),
    warehouses:[...warehouses.values()].map(x=>({...x,quantity:str(x.quantity)})),
    movements:moves.map(({cost,...m})=>({...m,...(cost===null?{cost:null,state:'not_applicable'}:resolved[cost])}))};
}
