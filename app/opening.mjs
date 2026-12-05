import { dec, str } from './core.mjs';

export const openingFields = [['receivable','应收'],['payable','应付'],['advance_received','预收'],['advance_paid','预付']];

function money(value, label) {
  const raw=String(value??'').trim();
  if(!/^\d{1,18}(?:\.\d{1,8})?$/.test(raw))throw new Error(`${label}须填写非负数字，最多 8 位小数。没有金额请填 0`);
  return dec(raw);
}

export function validOpeningDate(date){
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const value=new Date(date);
  return Number.isFinite(value.getTime())&&value.toISOString().slice(0,10)===date;
}

export function prepareOpening(input, data) {
  if(!validOpeningDate(input?.date))throw new Error('请选择有效的切换日期');
  if(!Array.isArray(input.stock)||!Array.isArray(input.parties)||input.stock.length+input.parties.length>5000)
    throw new Error('两张表合计最多 5,000 行');
  const key=(...values)=>JSON.stringify(values);
  const field=(row,label)=>String(row[label]??'').trim();
  const index=(rows,id)=>new Map(rows.map(row=>[id(row),row]));
  const companies=index(data.companies,row=>row.name);
  const projects=index(data.projects,row=>row.name);
  const materials=index(data.materials,row=>key(row.project_id,row.code));
  const directory=index(data.parties,row=>String(row.code).trim().toLowerCase());
  const scopes=(row)=>{
    const company=companies.get(field(row,'公司')),project=projects.get(field(row,'项目'));
    if(!company||company.active===false)throw new Error('本方公司未建立或已停用');
    if(!project||project.active===false||!project.warehouse_id)throw new Error('项目未建立或没有可用的项目仓库');
    return {company,project};
  };
  const errors=[],seenStock=new Set(),seenParties=new Set();
  const check=(rows,table,validate)=>rows.flatMap((row,index)=>{
    try {
      if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('表格格式不正确');
      const result=validate(row);
      return result?[result]:[];
    } catch(error) {
      errors.push({table,row:index+2,message:error.message});
      return [];
    }
  });
  const stock=check(input.stock,'库存',(row)=>{
    const {company,project}=scopes(row);
    if(field(row,'仓库')!==project.warehouse_name)throw new Error(`仓库必须是该项目的仓库「${project.warehouse_name}」`);
    const material=materials.get(key(project.id,field(row,'材料编号')));
    if(!material||material.active===false||!material.unit)throw new Error('该项目的材料编号不存在、已停用或缺主要单位');
    if(field(row,'主要单位')!==material.unit)throw new Error(`主要单位须为「${material.unit}」`);
    const quantity=money(row['期初数量'],'期初数量'),cost=money(row['期初成本金额'],'期初成本金额');
    if(quantity===0n&&cost!==0n)throw new Error('库存数量为零时，成本金额必须为零');
    const id=key(company.id,project.id,project.warehouse_id,material.id);
    if(seenStock.has(id))throw new Error('同公司、项目、仓库及材料的期初库存重复');
    seenStock.add(id);
    return quantity===0n?null:{
      company_id:company.id,company:company.name,project_id:project.id,project:project.name,
      warehouse_id:project.warehouse_id,warehouse:project.warehouse_name,material_id:material.id,
      code:material.code,name:material.name,unit:material.unit,quantity:str(quantity),cost:str(cost),
    };
  });
  const parties=check(input.parties,'往来',(row)=>{
    const {company,project}=scopes(row);
    const party=directory.get(field(row,'往来单位编号').toLowerCase());
    if(!party||party.active===false)throw new Error('往来单位编号不存在或已停用');
    const amounts=Object.fromEntries(openingFields.map(([key,label])=>[key,str(money(row[label],label))]));
    if((amounts.receivable!=='0'||amounts.advance_received!=='0')&&!party.roles?.includes('customer'))
      throw new Error('有应收或预收余额的单位须具备客户类型');
    if((amounts.payable!=='0'||amounts.advance_paid!=='0')&&!party.roles?.includes('supplier'))
      throw new Error('有应付或预付余额的单位须具备供应商类型');
    const id=key(company.id,project.id,party.id);
    if(seenParties.has(id))throw new Error('同公司、项目和往来单位的期初余额重复');
    seenParties.add(id);
    return Object.values(amounts).every(value=>value==='0')?null:{
      company_id:company.id,company:company.name,project_id:project.id,project:project.name,
      party_id:party.id,party:party.name,code:party.code,...amounts,
    };
  });
  if(!errors.length&&!stock.length&&!parties.length)throw new Error('至少填写一条非零期初库存或往来余额');
  return {date:input.date,stock,parties,errors};
}

export function openingStockDocuments(opening) {
  return (opening?.stock??[]).map((row,index)=>({
    id:`opening-stock:${index+1}`,number:`QC-KC-${index+1}`,date:opening.date,posted_sequence:0,
    status:'posted',type:'opening',company_id:row.company_id,project_id:row.project_id,warehouse_id:row.warehouse_id,
    lines:[{material_id:row.material_id,quantity:row.quantity,unit:row.unit,factor:'1',net:row.cost}],
  }));
}

export function openingFinance(opening) {
  const trades=[],advances=[];
  for(const [index,row] of (opening?.parties??[]).entries()){
    for(const [field,label] of openingFields){
      if(row[field]==='0')continue;
      const info={
        id:`opening-finance:${index+1}:${field}`,number:`期初${label}-${index+1}`,date:opening.date,
        company_id:row.company_id,project_id:row.project_id,party:row.party,opening_balance:true,
      };
      if(field==='receivable'||field==='payable'){
        trades.push({...info,type:field==='receivable'?'sale':'purchase',outstanding:row[field]});
      }else{
        advances.push({...info,kind:field==='advance_received'?'advance_receipt':'advance_payment',amount:row[field]});
      }
    }
  }
  return {trades,advances};
}

export function summarizeOpening(opening, history) {
  const totals=Object.fromEntries(openingFields.map(([field])=>[field,str(opening.parties.reduce((sum,row)=>sum+dec(row[field]),0n))]));
  const groups=new Map();
  for(const row of opening.stock){
    const key=JSON.stringify([row.company_id,row.project_id,row.warehouse_id,row.unit]);
    const summary=groups.get(key)??{company:row.company,project:row.project,warehouse:row.warehouse,unit:row.unit,count:0,quantity:0n,cost:0n};
    summary.count++;summary.quantity+=dec(row.quantity);summary.cost+=dec(row.cost);groups.set(key,summary);
  }
  const comparison=[];
  const imported=new Map(),archived=new Map();
  const group=(map,project,party)=>{
    const key=JSON.stringify([project,party]);
    if(!map.has(key))map.set(key,{project,party,receivable:0n,payable:0n,missing:0});
    return map.get(key);
  };
  for(const row of opening.parties){
    const current=group(imported,row.project_id,row.party);
    current.receivable+=dec(row.receivable);current.payable+=dec(row.payable);
  }
  for(const row of history){
    const current=group(archived,row.project_id,row.party);
    try{current[row.type==='sale'?'receivable':'payable']+=dec(row.outstanding);}
    catch{current.missing++;}
  }
  for(const key of new Set([...imported.keys(),...archived.keys()])){
    const input=imported.get(key),reference=archived.get(key);
    const {project,party}=input??reference,missing=reference?.missing??0;
    const row={project_id:project,party,missing};
    for(const field of ['receivable','payable']){
      const actual=input?.[field]??0n,old=reference?.[field]??0n;
      row[field]=str(actual);row[`history_${field}`]=str(old);row[`difference_${field}`]=str(actual-old);
    }
    if(missing||row.difference_receivable!=='0'||row.difference_payable!=='0')comparison.push(row);
  }
  return {totals,stock: [...groups.values()].map(row=>({...row,quantity:str(row.quantity),cost:str(row.cost)})),comparison};
}
