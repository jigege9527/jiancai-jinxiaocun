import {randomUUID} from 'node:crypto';
import {amount,dec,str} from './core.mjs';
import { billingRules, calendarCharge } from './machine-billing.mjs';
import { contractReference } from './contract-links.mjs';

export const machineKinds=['assets','rentals','logs','settlements','payments','funds','expenses'];
export const machineBucket=kind=>'machine_'+kind;
const fail=message=>{throw Object.assign(new Error(message),{userError:true});};
const text=(value,max=500)=>String(value??'').trim().slice(0,max);
function day(value){const date=text(value,20),parsed=new Date(date);if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==date)fail('请选择有效日期');return date;}
const active=row=>row.status!=='voided';
const posted=row=>row.status==='posted';
const usedLog=(records,id,except)=>records.settlements.some(row=>row.id!==except&&posted(row)&&row.log_ids.includes(id));
const sum=(rows,key)=>rows.reduce((value,row)=>value+dec(row[key]),0n);
export function machineryBalances(records){
  return records.settlements.map(row=>{
    const paid=sum(records.payments.filter(payment=>posted(payment)&&payment.settlement_id===row.id),'amount')+sum((records.funds??[]).filter(f=>posted(f)&&f.operation==='offset'&&f.settlement_id===row.id),'amount');
    return {...row,paid:str(paid),balance:posted(row)?str(dec(row.gross)-paid):null};
  });
}
export function prepareMachinery(kind,input,{records,old,username,userId,accountId,companyId}){
  if(!machineKinds.includes(kind))fail('机械业务类型不正确');
  if(old&&(input.revision!==old.revision||!active(old)))fail('记录已变更或已作废，请刷新');
  if(input.id&&!old)fail('机械记录不存在');
  const rows=records[kind],sequence=old?.sequence??Math.max(0,...rows.map(row=>row.sequence||0))+1;
  const date=day(input.date||old?.date),prefix={assets:'JX',rentals:'ZL',logs:'TB',settlements:'JXJS',payments:'JXFK',funds:'JXZJ',expenses:'JXFY'}[kind];
  const base={id:old?.id??randomUUID(),sequence,number:old?.number??`${accountId}-${prefix}-${date.replaceAll('-','')}-${String(sequence).padStart(5,'0')}`,
    date,company_id:companyId,revision:(old?.revision??0)+1,remark:text(input.remark,2000),created_at:old?.created_at??new Date().toISOString(),created_by:old?.created_by??username,created_by_id:old?.created_by_id??userId,updated_at:new Date().toISOString()};
  base.contract_ref=contractReference(input,old);
  if(input.void){
    if(!old)fail('记录不存在');
    if(kind==='assets'&&records.rentals.some(row=>row.asset_id===old.id&&active(row)))fail('机械已有租赁记录，请用停用状态保留档案');
    if(kind==='rentals'&&records.logs.some(row=>row.rental_id===old.id&&active(row)))fail('租赁已有台班记录，请先处理台班或办理退场');
    if(kind==='rentals'&&records.settlements.some(row=>row.rental_id===old.id&&active(row)))fail('租赁已有结算，请先处理结算');
    if(kind==='logs'&&usedLog(records,old.id))fail('台班已经结算，须先作废相应结算单');
    if(kind==='settlements'&&records.payments.some(row=>row.settlement_id===old.id&&posted(row)))fail('结算单已有付款，请先作废关联付款');
    if(kind==='settlements'&&(records.funds??[]).some(f=>f.settlement_id===old.id&&posted(f)))fail('结算单已有抵扣，请先作废抵扣');
    if(kind==='rentals'&&(records.funds??[]).some(f=>f.rental_id===old.id&&posted(f)))fail('租赁已有押金或预付款记录，请先处理关联资金');
    if(kind==='funds'&&(records.funds??[]).some(f=>f.source_id===old.id&&posted(f)))fail('资金已抵扣或退回，请先作废关联记录');
    return {...old,...base,status:'voided'};
  }
  if(kind==='assets'){
    const name=text(input.name,100),code=text(input.code,100),project_id=text(input.project_id,200);
    if(!name||!code||!project_id)fail('机械编号、名称和项目必填');
    if(rows.some(row=>row.id!==old?.id&&active(row)&&row.code===code))fail('本公司已有该机械编号');
    if(old&&old.project_id!==project_id&&records.rentals.some(row=>row.asset_id===old.id&&['draft','active'].includes(row.status)))fail('请先处理租赁草稿或办理退场，再调整机械项目');
    if(input.enabled===false&&records.rentals.some(row=>row.asset_id===old?.id&&row.status==='active'))fail('请先办理在租机械退场，再停用档案');
    return {...base,project_id,code,name,model:text(input.model,100),plate:text(input.plate,100),owner:text(input.owner,200),contact:text(input.contact,100),phone:text(input.phone,100),status:'active',enabled:input.enabled!==false};
  }
  if(kind==='rentals'){
    const asset=records.assets.find(row=>row.id===input.asset_id&&active(row));
    if(!asset||(!asset.enabled&&!old))fail('请选择有效的本项目机械');
    if(old&&old.project_id!==asset.project_id)fail('机械已调整到其他项目，原租赁保留查询和结算，请勿直接改动');
    const status=input.status;if(!['draft','active','closed'].includes(status))fail('租赁状态不正确');
    const party=text(input.party),start=day(input.start),end=input.end?day(input.end):'';
    if(!party||end&&end<start||status==='closed'&&!end)fail('请填写出租方和正确的进退场日期');
    if(!['台班','小时','天','月'].includes(input.unit))fail('请选择台班、小时、天或月计费');
    const rate=str(dec(input.rate)),tax_rate=str(dec(input.tax_rate));
    if(dec(rate)<0n||dec(tax_rate)<0n||dec(tax_rate)>dec('100'))fail('单价不得为负，税率为 0 至 100');
    const next={...base,asset_id:asset.id,project_id:asset.project_id,asset_name:asset.name,asset_code:asset.code,party,start,end,unit:input.unit,rate,tax_rate,status,contract_number:text(input.contract_number,100)};
    const mode=input.billing_mode??old?.billing_mode??'manual';
    if(!['manual','calendar'].includes(mode))fail('计费方式不正确');
    next.billing_mode=mode;
    if(mode==='calendar'){
      try{Object.assign(next,billingRules(input));}catch(error){fail(error.message);}
    }
    if(old&&old.status!=='draft'){
      const locked=['asset_id','party','start','unit','rate','tax_rate'];
      if(locked.some(key=>old[key]!==next[key])||status==='draft')fail('生效租赁的机械、出租方、计费单位和价格不能直接改变，请另建租赁');
      if((old.billing_mode??'manual')!==mode||mode==='calendar'&&['month_basis','month_days','minimum','standby_rate'].some(key=>String(old[key])!==String(next[key])))fail('生效租赁的自动计费规则不能直接修改，请另建租赁');
      const usages=records.logs.filter(row=>row.rental_id===old.id&&active(row));
      if(end&&usages.some(row=>row.date>end))fail('退场日不能早于已有台班日期');
      if(end&&records.settlements.some(row=>row.rental_id===old.id&&active(row)&&row.to>end))fail('退场日不能早于已有结算期间');
      if(status==='closed'&&usages.some(row=>row.status==='draft'))fail('请先确认或作废台班草稿，再办理退场');
    }
    if(status!=='draft'&&records.rentals.some(row=>row.id!==old?.id&&row.asset_id===asset.id&&['active','closed'].includes(row.status)&&row.start<=(end||'9999-12-31')&&(row.end||'9999-12-31')>=start))fail('该机械在此期间已有生效租赁，日期不能重叠');
    return next;
  }
  if(kind==='logs'){
    if(old&&old.status==='confirmed')fail('已确认台班不能直接修改，请在未结算时先作废重记');
    const rental=records.rentals.find(row=>row.id===input.rental_id&&['active','closed'].includes(row.status));
    if(!rental)fail('请选择已生效的租赁');
    if(rental.billing_mode==='calendar')fail('此租赁按日历自动计费，请直接创建期间结算，不重复录入台班费用');
    if(date<rental.start||rental.end&&date>rental.end)fail('台班日期必须在租赁期间内');
    const quantity=str(dec(input.quantity)),slot=text(input.slot,100),status=input.status;
    if(dec(quantity)<=0n||!slot||!['draft','confirmed'].includes(status))fail('请填写班次或记录标识、正数工作量和正确状态');
    if(rows.some(row=>row.id!==old?.id&&active(row)&&row.rental_id===rental.id&&row.date===date&&row.slot===slot))fail('同机械同日同班次已有记录，请修改原记录或区分班次');
    return {...base,rental_id:rental.id,asset_id:rental.asset_id,asset_name:rental.asset_name,asset_code:rental.asset_code,project_id:rental.project_id,party:rental.party,unit:rental.unit,rate:rental.rate,tax_rate:rental.tax_rate,
      quantity,...amount(quantity,rental.rate,rental.tax_rate),slot,operator:text(input.operator,100),worksite:text(input.worksite,200),work:text(input.work,500),status};
  }
  if(kind==='settlements'){
    if(old&&posted(old))fail('已过账结算单不能直接修改，请先处理付款并作废重记');
    const rental=records.rentals.find(row=>row.id===input.rental_id&&['active','closed'].includes(row.status));
    if(!rental)fail('请选择已生效租赁');
    const from=day(input.from),to=day(input.to);if(to<from||date<to)fail('结算期间起止或结算日期不正确');
    if(!['draft','posted'].includes(input.status))fail('请选择结算状态');
    if(rental.billing_mode==='calendar'){
      if(from<rental.start||rental.end&&to>rental.end)fail('自动结算期间必须在进退场日期内');
      if(records.settlements.some(row=>row.id!==old?.id&&row.rental_id===rental.id&&posted(row)&&row.from<=to&&row.to>=from))fail('该期间已有过账结算，不能重复计费');
      let value;
      try{value=calendarCharge(rental,from,to,input.stop_ranges??[]);}catch(error){fail(error.message);}
      return {...base,rental_id:rental.id,asset_id:rental.asset_id,asset_name:rental.asset_name,asset_code:rental.asset_code,project_id:rental.project_id,party:rental.party,from,to,unit:rental.unit,billing_mode:'calendar',log_ids:[],...value,status:input.status};
    }
    const logs=records.logs.filter(row=>row.rental_id===rental.id&&row.status==='confirmed'&&row.date>=from&&row.date<=to&&!usedLog(records,row.id,old?.id));
    if(!logs.length)fail('该期间没有尚未结算的已确认台班');
    if(input.log_ids&&JSON.stringify([...input.log_ids].sort())!==JSON.stringify(logs.map(row=>row.id).sort()))fail('台班范围已变化，请刷新后重新核对');
    return {...base,rental_id:rental.id,asset_id:rental.asset_id,asset_name:rental.asset_name,asset_code:rental.asset_code,project_id:rental.project_id,party:rental.party,from,to,unit:rental.unit,
      log_ids:logs.map(row=>row.id),lines:logs.map(row=>({id:row.id,number:row.number,date:row.date,slot:row.slot,quantity:row.quantity,unit:row.unit,rate:row.rate,tax_rate:row.tax_rate,net:row.net,tax:row.tax,gross:row.gross})),
      quantity:str(sum(logs,'quantity')),net:str(sum(logs,'net')),tax:str(sum(logs,'tax')),gross:str(sum(logs,'gross')),status:input.status};
  }
  if(old)fail('机械资金或费用不能直接修改，请作废重记');
  if(kind==='expenses'){
    const asset=records.assets.find(r=>r.id===input.asset_id&&active(r));
    if(!asset)fail('请选择机械档案');
    if(!['repair','fuel'].includes(input.expense_type))fail('请选择维修或油耗');
    const quantity=str(dec(input.quantity)),rate=str(dec(input.rate)),tax_rate=str(dec(input.tax_rate??'0'));
    if(dec(quantity)<=0n||dec(rate)<0n||dec(tax_rate)<0n||dec(tax_rate)>dec('100'))fail('数量须大于零，单价非负，税率为 0 至 100');
    const totals=amount(quantity,rate,tax_rate);
    if(dec(totals.gross)<=0n)fail('实付费用须大于零');
    return {...base,project_id:asset.project_id,asset_id:asset.id,asset_name:asset.name,asset_code:asset.code,expense_type:input.expense_type,quantity,rate,tax_rate,unit:input.expense_type==='fuel'?'升':'项',...totals,amount:totals.gross,party:text(input.party),account:text(input.account,100),work:text(input.work),meter:text(input.meter,100),status:'posted'};
  }
  if(kind==='funds'){
    const operation=input.operation;
    if(!['deposit','advance','offset','refund'].includes(operation))fail('请选择押金、预付款、抵扣或退回');
    const source=['offset','refund'].includes(operation)?records.funds?.find(f=>f.id===input.source_id&&posted(f)&&['deposit','advance'].includes(f.operation)):null;
    if(['offset','refund'].includes(operation)&&!source)fail('请选择有效押金或预付款来源');
    const rental=records.rentals.find(r=>r.id===(source?.rental_id??input.rental_id)&&['active','closed'].includes(r.status));
    if(!rental)fail('请选择已生效租赁');
    const money=dec(input.amount);if(money<=0n)fail('金额须大于零');
    if(date<rental.date)fail('资金日期不能早于租赁登记日期');
    if(source){
      if(date<source.date)fail('抵扣或退回日期不能早于原付款');
      const used=sum((records.funds??[]).filter(f=>f.source_id===source.id&&posted(f)),'amount');
      if(money+used>dec(source.amount))fail('金额超过押金或预付款剩余余额');
    }
    let settlement=null;
    if(operation==='offset'){
      settlement=records.settlements.find(r=>r.id===input.settlement_id&&posted(r)&&r.rental_id===rental.id);
      if(!settlement||date<settlement.date)fail('请选择同租赁的已过账结算，抵扣日期不能早于结算');
      const balance=machineryBalances(records).find(r=>r.id===settlement.id).balance;
      if(money>dec(balance))fail('抵扣超过结算未付金额');
    }
    return {...base,operation,source_id:source?.id??'',settlement_id:settlement?.id??'',rental_id:rental.id,asset_id:rental.asset_id,asset_name:rental.asset_name,asset_code:rental.asset_code,project_id:rental.project_id,party:rental.party,amount:str(money),account:text(input.account,100),status:'posted'};
  }
  const settlement=records.settlements.find(row=>row.id===input.settlement_id&&posted(row));
  if(!settlement)fail('请选择有效的已过账机械结算单');
  if(date<settlement.date)fail('付款日期不能早于结算日期');
  const money=dec(input.amount),paid=dec(machineryBalances(records).find(r=>r.id===settlement.id).paid);
  if(money<=0n||money+paid>dec(settlement.gross))fail('付款须大于零，且累计不能超过结算金额');
  return {...base,settlement_id:settlement.id,rental_id:settlement.rental_id,asset_id:settlement.asset_id,asset_name:settlement.asset_name,asset_code:settlement.asset_code,project_id:settlement.project_id,party:settlement.party,amount:str(money),account:text(input.account,100),status:'posted'};
}
