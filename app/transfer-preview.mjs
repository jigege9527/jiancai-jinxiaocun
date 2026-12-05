import { dec, multiply, str } from './core.mjs';
import { replayTransferExperiment } from './transfer-replay-experimental.mjs';

// Read-only preview for normalized trial documents. Not connected to API or
// persisted ledger, and intentionally rejects unsupported documents.
export function previewTransferLedger(documents, materials) {
  const materialById=new Map(materials.map(m=>[m.id,m]));
  const pool=(company,project,material)=>JSON.stringify([company,project,material]);
  const events=[];
  for(const doc of documents){
    if(doc.status!=='posted')continue;
    if(!['opening','purchase','sale','issue','other_in','other_out','transfer'].includes(doc.type))throw new Error('不支持的单据类型');
    const order=doc.posted_sequence??doc.sequence;
    if(!Number.isSafeInteger(order)||order<1||!Array.isArray(doc.lines)||doc.lines.length>200)throw new Error('单据顺序或明细不正确');
    for(const [index,line] of doc.lines.entries()){
      const from=materialById.get(line.material_id);
      if(!from||from.project_id!==doc.project_id||!doc.company_id)throw new Error('单据材料或项目不匹配');
      const quantity=str(multiply(dec(line.quantity),dec(line.factor)));
      const common={id:`${doc.id}:${index}`,date:doc.date,sequence:order*201+index,quantity};
      if(doc.type==='transfer'){
        const to=materialById.get(line.target_material_id);
        if(!to||to.project_id!==doc.target_project_id||line.mapping_confirmed!==true)throw new Error('调入材料或映射不正确');
        events.push({...common,kind:'transfer',from:pool(doc.company_id,doc.project_id,from.id),from_warehouse:doc.warehouse_id,
          to:pool(doc.company_id,doc.target_project_id,to.id),to_warehouse:doc.target_warehouse_id,target_quantity:line.target_quantity});
      }else if(['opening','purchase','other_in'].includes(doc.type)){
        const cost=line.net!==undefined&&line.net!==null&&line.net!=='' ? line.net
          : str(multiply(multiply(dec(line.quantity),dec(line.pricing_factor??'1')),dec(line.net_price)));
        events.push({...common,kind:'receipt',pool:pool(doc.company_id,doc.project_id,from.id),warehouse:doc.warehouse_id,cost});
      }else events.push({...common,kind:'out',pool:pool(doc.company_id,doc.project_id,from.id),warehouse:doc.warehouse_id});
    }
  }
  return replayTransferExperiment(events);
}
