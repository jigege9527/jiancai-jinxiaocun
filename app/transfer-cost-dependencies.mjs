import { dec, str, roundDiv } from './core.mjs';

// Allocate the full amount without creating or losing the smallest supported
// unit. Equal remainders are resolved in the original input order.
export function allocateTransferCost(cost, quantities) {
  if(!Array.isArray(quantities)||!quantities.length) throw new Error('分配明细不能为空');
  const weights=quantities.map(dec);
  if(weights.some(x=>x<0n)) throw new Error('分配数量不能为负');
  const total=weights.reduce((a,b)=>a+b,0n);
  if(total<=0n) throw new Error('分配总数量必须大于零');
  if(cost===null||cost===undefined) return weights.map(()=>null);
  const amount=dec(cost);if(amount<0n) throw new Error('成本不能为负');
  const values=weights.map((weight,index)=>({index,value:amount*weight/total,remainder:amount*weight%total}));
  let remaining=amount-values.reduce((sum,x)=>sum+x.value,0n);
  const order=[...values].sort((a,b)=>a.remainder===b.remainder?a.index-b.index:a.remainder>b.remainder?-1:1);
  for(let i=0;remaining>0n;i++,remaining--) order[i].value++;
  return values.map(x=>str(x.value));
}

// Match the existing ledger's sequential shortage allocation: each slice is
// rounded against the remaining amount and remaining quantity.
export function allocateSequentialCost(cost, quantities) {
  if(!Array.isArray(quantities)||!quantities.length)throw new Error('分配明细不能为空');
  const weights=quantities.map(dec);if(weights.some(x=>x<0n))throw new Error('分配数量不能为负');
  let remainingQuantity=weights.reduce((a,b)=>a+b,0n);if(remainingQuantity<=0n)throw new Error('分配总数量必须大于零');
  if(cost===null||cost===undefined)return weights.map(()=>null);
  let remainingCost=dec(cost);if(remainingCost<0n)throw new Error('成本不能为负');
  return weights.map(weight=>{
    if(weight===0n)return '0';
    const allocated=weight===remainingQuantity?remainingCost:roundDiv(remainingCost*weight,remainingQuantity);
    remainingQuantity-=weight;remainingCost-=allocated;return str(allocated);
  });
}

// Resolve explicit allocations in dependency order. A missing source amount
// remains unknown; it is never treated as zero. This is a pure calculation,
// not a ledger posting or a complete moving-average replay implementation.
export function resolveTransferCosts(nodes, { cycleAsPending=false }={}) {
  const byId=new Map(nodes.map(n=>[n.id,n]));
  if(byId.size!==nodes.length || nodes.some(n=>!n.id)) throw new Error('成本节点编号重复或为空');
  const state=new Map(), results=new Map(), allocationCache=new WeakMap();
  function resolve(id) {
    if(!byId.has(id)) throw new Error('成本依赖节点不存在');
    if(state.get(id)==='visiting') { if(cycleAsPending)return null; throw new Error('成本依赖存在循环'); }
    if(results.has(id)) return results.get(id);
    state.set(id,'visiting');const node=byId.get(id);let value;
    if(node.kind==='source') {
      value=node.cost===null||node.cost===undefined?null:dec(node.cost);
      if(value!==null&&value<0n) throw new Error('成本不能为负');
    } else if(node.kind==='allocate') {
      const cost=resolve(node.source_id), quantity=dec(node.quantity), total=dec(node.total_quantity);
      if(total<=0n||quantity<0n||quantity>total) throw new Error('分配数量不正确');
      value=cost===null?null:roundDiv(cost*quantity,total);
    } else if(node.kind==='cumulative_partition') {
      const cost=resolve(node.source_id),before=dec(node.before),quantity=dec(node.quantity),total=dec(node.total_quantity);
      if(before<0n||quantity<=0n||before+quantity>total)throw new Error('退回分配数量不正确');
      value=cost===null?null:roundDiv(cost*(before+quantity),total)-roundDiv(cost*before,total);
    } else if(node.kind==='partition'||node.kind==='sequential_partition') {
      const cost=resolve(node.source_id);
      if(!Array.isArray(node.quantities)||!Number.isInteger(node.index)||node.index<0||node.index>=node.quantities.length)
        throw new Error('分配明细或序号不正确');
      let cache=allocationCache.get(node.quantities);
      if(!cache){cache=new Map();allocationCache.set(node.quantities,cache);}
      const cacheKey=node.kind+':'+(cost===null?'pending':str(cost));
      let allocations=cache.get(cacheKey);
      if(!allocations){allocations=(node.kind==='partition'?allocateTransferCost:allocateSequentialCost)(cost===null?null:str(cost),node.quantities);cache.set(cacheKey,allocations);}
      value=allocations[node.index]===null?null:dec(allocations[node.index]);
    } else if(node.kind==='sum') {
      if(!Array.isArray(node.source_ids)||!node.source_ids.length) throw new Error('成本汇总缺少来源');
      const parts=node.source_ids.map(resolve);value=parts.some(x=>x===null)?null:parts.reduce((a,b)=>a+b,0n);
    } else throw new Error('成本节点类型不正确');
    state.set(id,'done');results.set(id,value);return value;
  }
  for(const node of nodes) resolve(node.id);
  // Only report the already-known subtotal when it can be separated exactly.
  // A pending proportional allocation cannot safely expose such a subtotal:
  // its final rounding depends on the missing source amount.
  const partialCache=new Map(), partialStack=new Set();
  function knownPart(id){
    if(results.get(id)!==null)return results.get(id);
    if(partialCache.has(id))return partialCache.get(id);
    if(partialStack.has(id))return null;
    partialStack.add(id);const n=byId.get(id);let value=null;
    if(n.kind==='source')value=0n;
    else if(n.kind==='sum'){const parts=n.source_ids.map(knownPart);if(parts.every(x=>x!==null))value=parts.reduce((a,b)=>a+b,0n);}
    partialStack.delete(id);partialCache.set(id,value);return value;
  }
  return Object.fromEntries([...results].map(([id,value])=>{
    if(value!==null)return [id,{cost:str(value),state:'complete'}];
    const known=knownPart(id);return [id,{cost:null,state:'pending',known_cost:known===null?null:str(known)}];
  }));
}
