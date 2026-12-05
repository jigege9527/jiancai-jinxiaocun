import { dec, multiply, str, roundDiv, SCALE } from './core.mjs';
import { resolveTransferCosts } from './transfer-cost-dependencies.mjs';

// Business-date replay. All costs belong to company/project/material pools.
// Warehouse balances are quantities only; the current API uses one warehouse.
export function replayLinkedStock(documents, materials) {
  const graph=[], byNode=new Map(), pools=new Map(), moves=[];
  const byMaterial=new Map(materials.map(m=>[m.id,m]));
  const byDocument=new Map(documents.map(d=>[d.id,d]));
  const returned=new Map();
  const node=(kind,extra={})=>{const n={id:String(graph.length+1),kind,...extra};graph.push(n);byNode.set(n.id,n);return n.id;};
  const zero=()=>node('source',{cost:'0'});
  const sum=ids=>ids.length===1?ids[0]:node('sum',{source_ids:ids});
  const key=(company,project,material)=>JSON.stringify([company,project,material]);
  const pool=k=>{if(!pools.has(k))pools.set(k,{quantity:0n,cost:zero(),pending:[],warehouse:null});return pools.get(k);};
  const parts=(cost,weights)=>weights.length===1?[cost]:weights.map((_,index)=>node('sequential_partition',{source_id:cost,quantities:weights.map(str),index}));
  function consume(k,q){
    const p=pool(k),available=p.quantity>0n?p.quantity:0n,take=q<available?q:available;
    let cost=zero();
    if(take>0n){const rest=available-take;const split=parts(p.cost,rest>0n?[take,rest]:[take]);cost=split[0];p.cost=rest>0n?split[1]:zero();}
    const missing=q-take;
    if(missing>0n){const pending={quantity:missing,terms:[],ref:node('sum',{source_ids:[]}),unknown:node('source',{cost:null})};p.pending.push(pending);cost=sum([cost,pending.ref]);}
    p.quantity-=q;return cost;
  }
  function receive(k,q,cost){
    const p=pool(k),assigned=[];let rest=q;
    while(rest>0n&&p.pending.length){const pending=p.pending[0],take=rest<pending.quantity?rest:pending.quantity;assigned.push({pending,take});rest-=take;pending.quantity-=take;if(!pending.quantity)p.pending.shift();}
    const split=parts(cost,[...assigned.map(x=>x.take),...(rest>0n?[rest]:[])]);
    assigned.forEach((x,i)=>x.pending.terms.push(split[i]));
    if(rest>0n)p.cost=sum([p.cost,split.at(-1)]);
    p.quantity+=q;
  }
  const bind=()=>{for(const n of graph)if(n.kind==='sum'&&n.pending)n.source_ids=[...n.pending.terms,...(n.pending.quantity>0n?[n.pending.unknown]:[])];};
  const bindPending=()=>{for(const p of pools.values())for(const pending of p.pending)byNode.get(pending.ref).pending=pending;};
  // Keep references even after a shortage is filled.
  const originalConsume=consume;
  const take=(k,q)=>{const cost=originalConsume(k,q);bindPending();return cost;};
  const sorted=documents.filter(d=>d.status==='posted').sort((a,b)=>a.date.localeCompare(b.date)||(a.posted_sequence??a.sequence)-(b.posted_sequence??b.sequence));
  for(const doc of sorted){
    if(!['opening','purchase','sale','issue','other_in','other_out','purchase_return','sale_return','issue_return','transfer'].includes(doc.type))throw new Error('不支持的库存单据');
    const order=doc.posted_sequence??doc.sequence;
    if(!Number.isSafeInteger(order)||order<1)throw new Error('单据顺序不正确');
    for(const [index,line] of doc.lines.entries()){
      const material=byMaterial.get(line.material_id);
      if(!material||material.project_id!==doc.project_id)throw new Error('材料与项目不一致');
      const returning=doc.type.endsWith('_return');
      const q=returning?dec(line.stock_quantity):multiply(dec(line.quantity),dec(line.factor));
      if(q<=0n)throw new Error('库存折算数量必须大于零');
      const k=key(doc.company_id,doc.project_id,material.id);
      const p=pool(k);
      if(p.warehouse&&p.warehouse!==doc.warehouse_id)throw new Error('当前调拨流程每个项目使用一个仓库');
      p.warehouse=doc.warehouse_id;
      const metadata={id:`${doc.id}:${index}`,document_id:doc.id,number:doc.number,date:doc.date,type:doc.type,company_id:doc.company_id,project_id:doc.project_id,warehouse_id:doc.warehouse_id,material_id:material.id,unit:material.unit,posted_sequence:order};
      let original,sourceMove;
      if(returning){
        original=byDocument.get(doc.return_original_id);
        const sourceIndex=original?.lines.findIndex(l=>l.line_id===line.return_line_id);
        sourceMove=moves.find(m=>m.id===`${original?.id}:${sourceIndex}`);
        if(!sourceMove||original.type!=={purchase_return:'purchase',sale_return:'sale',issue_return:'issue'}[doc.type]||original.company_id!==doc.company_id||original.project_id!==doc.project_id||original.warehouse_id!==doc.warehouse_id||original.lines[sourceIndex].material_id!==material.id)throw Object.assign(new Error('退回单据必须关联日期不晚于退回单的同项目已过账原单'),{userError:true});
      }
      if(doc.type==='transfer'){
        const target=byMaterial.get(line.target_material_id);
        if(!target||target.project_id!==doc.target_project_id||line.mapping_confirmed!==true)throw new Error('调入材料或映射不正确');
        const targetQ=dec(line.target_quantity);if(targetQ<=0n)throw new Error('调入数量必须大于零');
        const targetK=key(doc.company_id,doc.target_project_id,target.id);
        const targetPool=pool(targetK);
        if(targetPool.warehouse&&targetPool.warehouse!==doc.target_warehouse_id)throw new Error('当前调拨流程每个项目使用一个仓库');
        targetPool.warehouse=doc.target_warehouse_id;
        const cost=take(k,q);receive(targetK,targetQ,cost);
        moves.push({...metadata,id:metadata.id+':out',quantity:str(-q),cost});
        moves.push({...metadata,id:metadata.id+':in',project_id:doc.target_project_id,warehouse_id:doc.target_warehouse_id,material_id:target.id,unit:target.unit,quantity:str(targetQ),cost});
      }else if(['opening','purchase','other_in','sale_return','issue_return'].includes(doc.type)){
        let cost;
        if(returning){
          bind();const resolved=resolveTransferCosts(graph,{cycleAsPending:true})[sourceMove.cost];
          if(resolved.state!=='complete')throw Object.assign(new Error('原出库单成本待核算，请先补齐入库成本再退货或退料'),{userError:true});
          const full=-dec(sourceMove.quantity),before=returned.get(sourceMove.id)??0n;
          if(before+q>full)throw new Error('累计退回数量超过原单');
          cost=node('cumulative_partition',{source_id:sourceMove.cost,before:str(before),quantity:str(q),total_quantity:str(full)});
          returned.set(sourceMove.id,before+q);
        }else cost=node('source',{cost:line.net!==undefined?str(dec(line.net)):str(multiply(multiply(dec(line.quantity),dec(line.pricing_factor??'1')),dec(line.net_price)))});
        receive(k,q,cost);moves.push({...metadata,quantity:str(q),cost});
      }else{
        moves.push({...metadata,quantity:str(-q),cost:take(k,q)});
      }
    }
  }
  bind();const resolved=resolveTransferCosts(graph,{cycleAsPending:true});
  return {stocks:[...pools].map(([k,p])=>{
    const [company_id,project_id,material_id]=JSON.parse(k),result=resolved[p.cost];
    return {key:`${company_id}|${project_id}|${p.warehouse}|${material_id}`,company_id,project_id,warehouse_id:p.warehouse,quantity:str(p.quantity),material_id,
      cost:result.state==='complete'?result.cost:null,average_cost:result.state==='complete'&&p.quantity>0n?str(roundDiv(dec(result.cost)*SCALE,p.quantity)):null,
      cost_state:p.pending.length?'pending':result.state,pending_quantity:str(p.pending.reduce((s,x)=>s+x.quantity,0n))};
  }),movements:moves.map(({cost,...m})=>({...m,known_cost:resolved[cost].state==='complete'?resolved[cost].cost:resolved[cost].known_cost??null,pending_quantity:resolved[cost].state==='complete'?'0':null,cost_state:resolved[cost].state}))};
}
