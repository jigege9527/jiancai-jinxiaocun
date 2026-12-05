import { replay, dec } from './core.mjs';
import { replayLinkedStock } from './linked-stock-replay.mjs';

export function linkedLedger(documents,materials,projectIds){
  const ids=new Set(projectIds);
  const selected=documents.filter(d=>ids.has(d.project_id));
  if(selected.some(d=>d.type==='transfer'&&!ids.has(d.target_project_id)))throw new Error('调拨两端项目必须一起核算');
  const legacy=replay(documents.filter(d=>!ids.has(d.project_id)),materials);
  const modern=replayLinkedStock(selected,materials);
  return {stocks:[...legacy.stocks,...modern.stocks],movements:[...legacy.movements,...modern.movements]};
}

export function checkLinkedMigration(documents,materials,projectIds){
  const current=replay(documents.filter(d=>projectIds.includes(d.project_id)),materials);
  const next=replayLinkedStock(documents.filter(d=>projectIds.includes(d.project_id)),materials);
  const nextMoves=new Map(next.movements.map(m=>[m.id,m]));
  const nextStocks=new Map(next.stocks.map(s=>[s.key,s]));
  const issues=[];
  for(const old of current.movements){
    const move=nextMoves.get(old.id);
    if(old.cost_state!=='complete'||move?.cost_state!=='complete')issues.push({kind:'pending_cost',number:old.number});
    else if(old.quantity!==move.quantity||old.known_cost!==move.known_cost)issues.push({kind:'movement_changed',number:old.number,before:old.known_cost,after:move.known_cost});
  }
  for(const old of current.stocks){
    const next=nextStocks.get(old.key);
    if(!next||old.quantity!==next.quantity||old.cost!==next.cost)issues.push({kind:'stock_changed',id:old.key});
  }
  return {safe:issues.length===0,issues};
}

// A completed count fixes the quantity immediately before its adjustment.
// Backdated changes remain possible only when they leave that quantity intact.
export function verifyCountFences(ledger,counts,documents){
  for(const count of counts.filter(c=>c.status==='completed')){
    const date=count.count_date??count.completed_at?.slice(0,10);
    const adjustments=documents.filter(d=>count.adjustment_ids?.includes(d.id));
    const sequence=count.fence_sequence??Math.min(...adjustments.map(d=>d.posted_sequence));
    if(!date||!Number.isFinite(sequence))throw Object.assign(new Error('原盘点缺少顺序依据，该项目暂不能启用调拨'),{userError:true});
    for(const line of count.lines.filter(l=>l.actual!=='')){
      const book=ledger.movements.filter(m=>m.project_id===count.project_id&&m.company_id===count.company_id&&m.material_id===line.material_id&&
        (m.date<date||(m.date===date&&m.posted_sequence<sequence)));
      // Decimal addition is exact, including quantities with eight decimals.
      const total=book.reduce((s,m)=>s+dec(m.quantity),0n);
      if(total!==dec(line.book))throw Object.assign(new Error('此操作会改变已完成盘点的账面数量，请使用盘点后的业务日期'),{userError:true});
    }
  }
}
