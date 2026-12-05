import {dec,str} from './core.mjs';
export function historicalStock(documents,materials){
 const stocks=new Map(),movements=[];let unmatched=0;
 for(const doc of documents){
  if(!['purchase','sale'].includes(doc.kind))continue;
  for(const [index,line]of (doc.lines||[]).entries()){
   const matches=materials.filter(m=>m.project_id===doc.project_id&&m.code===line.code&&(!m.company_id||m.company_id===doc.company_id));
   let quantity;try{quantity=dec(line.quantity);}catch{unmatched++;continue;}
   if(matches.length!==1||matches[0].unit!==line.unit){unmatched++;continue;}
   const material=matches[0],sign=(doc.kind==='purchase'?1n:-1n)*(/退货/.test(doc.type??'')?-1n:1n);quantity*=sign;
   const key=doc.company_id+'|'+doc.project_id+'|'+material.id;
   if(!stocks.has(key))stocks.set(key,{company_id:doc.company_id,project_id:doc.project_id,material_id:material.id,quantity:0n});
   stocks.get(key).quantity+=quantity;
   movements.push({id:doc.id+':history:'+index,document_id:doc.id,number:doc.number,date:doc.date,type:doc.kind,company_id:doc.company_id,project_id:doc.project_id,material_id:material.id,quantity:str(quantity),unit:material.unit,historical:true,known_cost:null,pending_quantity:null,cost_state:'pending'});
  }
 }
 return {stocks:[...stocks.values()].map(s=>({...s,quantity:str(s.quantity),cost:null,average_cost:null,cost_state:'pending',historical:true})),movements,unmatched};
}
