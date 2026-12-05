import { randomUUID } from 'node:crypto';
import { dec, str, multiply, roundDiv } from './core.mjs';

export const returnTypes={purchase_return:'purchase',sale_return:'sale',issue_return:'issue'};
export const isReturn=doc=>Object.hasOwn(returnTypes,doc?.type);
const fail=message=>{throw Object.assign(new Error(message),{userError:true});};
export const activeReturns=documents=>documents.filter(doc=>isReturn(doc)&&['draft','posted'].includes(doc.status));
export function validateReturnLinks(documents){
  const byId=new Map(documents.map(doc=>[doc.id,doc]));
  for(const doc of activeReturns(documents)){
    const source=byId.get(doc.return_original_id);
    if(!source||source.status!=='posted'||source.type!==returnTypes[doc.type]||source.company_id!==doc.company_id||source.project_id!==doc.project_id||source.warehouse_id!==doc.warehouse_id||doc.date<source.date.slice(0,10))fail('退货或退料原单不存在、已停用或归属一致性检查未通过');
  }
  const quantities=new Map();
  for(const doc of activeReturns(documents).filter(doc=>doc.status==='posted')){
    const source=byId.get(doc.return_original_id);
    for(const line of doc.lines){
      const original=source.lines.find(l=>l.line_id===line.return_line_id);
      if(!original)fail('退货原单明细已变化');
      const key=source.id+'|'+original.line_id;
      const sum=(quantities.get(key)||0n)+dec(line.quantity);
      if(sum>dec(original.quantity))fail('累计退货或退料数量超过原单');
      quantities.set(key,sum);
    }
  }
}

export function returnAvailability(source,documents,excludeId){
  return source.lines.map(line=>{
    const used=documents.filter(doc=>doc.id!==excludeId&&doc.status==='posted'&&doc.return_original_id===source.id)
      .flatMap(doc=>doc.lines).filter(row=>row.return_line_id===line.line_id);
    return {...line,returned:str(used.reduce((n,row)=>n+dec(row.quantity),0n)),
      available:str(dec(line.quantity)-used.reduce((n,row)=>n+dec(row.quantity),0n))};
  });
}

export function prepareReturn(input,{documents,old=null,username,dateTime=new Date().toISOString()}){
  if(!Object.hasOwn(returnTypes,input.type))fail('退货或退料类型不正确');
  if(old&&(!isReturn(old)||old.status!=='draft'||old.type!==input.type))fail('仅退货草稿可以继续修改');
  const source=documents.find(doc=>doc.id===input.return_original_id&&doc.status==='posted'&&doc.type===returnTypes[input.type]);
  if(!source||source.count_id)fail('请选择本公司已过账的采购、销售或施工领料单');
  if(source.lines.some(line=>!line.line_id)||new Set(source.lines.map(line=>line.line_id)).size!==source.lines.length)fail('原单明细缺少唯一标识，请先重新保存原单后再退回');
  const date=String(input.date||''),parsed=new Date(date);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)fail('请填写有效业务日期');
  if(date<source.date.slice(0,10))fail('退货或退料日期不能早于原单');
  const reason=String(input.reason||'').trim().slice(0,500);
  if(!reason)fail('请填写退货或退料原因');
  if(!['draft','posted'].includes(input.status))fail('单据状态不正确');
  if(!Array.isArray(input.lines)||!input.lines.length||input.lines.length>200)fail('请填写至少一行退回材料');
  const ids=new Set();let net=0n,tax=0n,gross=0n;
  const lines=input.lines.map(row=>{
    if(!row||typeof row!=='object')fail('退回明细格式不正确');
    const line=source.lines.find(line=>line.line_id===row.return_line_id);
    if(!line||ids.has(line.line_id))fail('原单明细不存在或重复选择');
    ids.add(line.line_id);
    const quantity=dec(row.quantity);
    const used=documents.filter(doc=>doc.id!==old?.id&&doc.status==='posted'&&doc.return_original_id===source.id)
      .flatMap(doc=>doc.lines).filter(item=>item.return_line_id===line.line_id);
    const previous=used.reduce((n,item)=>n+dec(item.quantity),0n),full=dec(line.quantity);
    if(quantity<=0n||previous+quantity>full)fail('退回数量须大于零，且累计不能超过原单数量');
    const final=previous+quantity===full;
    const part=field=>(final?dec(line[field]??'0'):roundDiv(dec(line[field]??'0')*(previous+quantity),full))-used.reduce((n,item)=>n+dec(item[field]??'0'),0n);
    const lineNet=part('net'),lineTax=part('tax');
    const stock=multiply(final?full:previous+quantity,dec(line.factor))-used.reduce((n,item)=>n+dec(item.stock_quantity),0n);
    if(stock<=0n)fail('退回的库存折算数量须大于零');
    net+=lineNet;tax+=lineTax;gross+=lineNet+lineTax;
    return {...line,line_id:randomUUID(),return_line_id:line.line_id,quantity:str(quantity),stock_quantity:str(stock),
      pricing_quantity:str(multiply(quantity,dec(line.pricing_factor??'1'))),net:str(lineNet),tax:str(lineTax),gross:str(lineNet+lineTax),
      remark:String(row.remark||'').trim().slice(0,500)};
  });
  const sequence=old?.sequence??Math.max(0,...documents.map(doc=>doc.sequence||0))+1;
  const prefix={purchase_return:'CT',sale_return:'XT',issue_return:'TL'}[input.type];
  const posted_sequence=input.status==='posted'?Math.max(0,...documents.map(doc=>doc.posted_sequence||0))+1:null;
  return {id:old?.id??randomUUID(),revision:(old?.revision??0)+1,type:input.type,status:input.status,date,sequence,posted_sequence,
    number:old?.number??`${prefix}-${date.replaceAll('-','')}-${String(sequence).padStart(5,'0')}`,
    return_original_id:source.id,return_original_number:source.number,company_id:source.company_id,project_id:source.project_id,
    warehouse_id:source.warehouse_id,party:source.party,team:source.team,location:source.location,handler:source.handler,receiver:source.receiver,
    agent:source.agent,invoice_required:source.invoice_required,reason,summary:reason,remark:String(input.remark||'').trim().slice(0,2000),lines,
    net:str(net),tax:str(tax),gross:str(gross),created_at:old?.created_at??dateTime,created_by:old?.created_by??username,updated_at:dateTime};
}

export function attachReturnCredits(trades,documents){
  return trades.map(trade=>{
    const returns=documents.filter(doc=>doc.status==='posted'&&['purchase_return','sale_return'].includes(doc.type)&&doc.return_original_id===trade.id);
    return {...trade,returned:str(returns.reduce((sum,doc)=>sum+dec(doc.gross),0n)),returns:returns.map(doc=>({id:doc.id,number:doc.number,date:doc.date,gross:doc.gross}))};
  });
}
