import {dec,str,multiply,roundDiv,SCALE} from './core.mjs';
import {tradeBalances,withAdvanceBalances} from './finance.mjs';

export const reportTitles={purchase:'商品采购统计',sales:'销售及毛利统计','sale-prices':'客户历史售价',stock:'库存变动统计',projects:'项目材料经营汇总'};
const fail=message=>{throw Object.assign(new Error(message),{userError:true});};
const clean=value=>String(value??'').trim();
const column=(key,label,type='text')=>({key,label,type});
// Historical exports may use a leading plus, a leading decimal point or more precision.
function number(value){
  if(value==null||clean(value)==='')return null;
  try{return dec(value);}catch{
    const match=/^([+-]?)(\d*)(?:\.(\d*))?$/.exec(clean(value));
    if(!match||!(match[2]||match[3])||clean(value).length>100)return null;
    const digits=(match[2]||'0')+(match[3]||''),places=(match[3]||'').length;
    const n=BigInt(digits),scaled=places>8?roundDiv(n,10n**BigInt(places-8)):n*10n**BigInt(8-places);
    return match[1]==='-'?-scaled:scaled;
  }
}
const date=value=>{
  const day=clean(value);if(!day)return '';
  const parsed=new Date(day);if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==day)fail('请填写有效的报表日期');return day;
};
const out=value=>value==null?null:str(value);
const add=(target,key,value)=>{if(value==null){target[key]=null;return;}if(target[key]!==null)target[key]=(target[key]??0n)+value;};
const total=(rows,key)=>rows.some(row=>row[key]==null)?null:rows.reduce((n,row)=>n+number(row[key]),0n);
const sourceLabel=source=>source==='history'?'历史导入':'本系统';
const moneyColumns=[column('net','不含税净额','money'),column('tax','税额','money'),column('gross','含税净额','money')];
const detailColumns=[column('number','单号'),column('date','日期'),column('source_label','来源'),column('type_label','业务'),column('party','往来单位'),column('name','材料'),column('quantity','数量','quantity'),column('unit','单位'),...moneyColumns];

export function buildReport(kind,snapshot,input={},access={history:true,profit:true,finance:true,machinery:true}){
  if(!Object.hasOwn(reportTitles,kind))fail('报表类型不存在');
  if(['sales','projects'].includes(kind)&&!access.profit)throw Object.assign(new Error('没有销售毛利和项目经营权限'),{userError:true,httpStatus:403});
  const filters={from:date(input.from),to:date(input.to),project:clean(input.project),party:clean(input.party),material:clean(input.material),category:clean(input.category),unit:clean(input.unit),
    scope:clean(input.scope)||'current',source:clean(input.source)||'local',group_by:clean(input.group_by)||'material',include_zero:input.include_zero==='1'||input.include_zero===true,latest:input.latest!=='0'&&input.latest!==false};
  if(filters.from&&filters.to&&filters.from>filters.to)fail('开始日期不能晚于结束日期');
  if(!['current','historical','all'].includes(filters.scope)||!['local','history','all'].includes(filters.source)||!['material','party','project'].includes(filters.group_by))fail('报表筛选条件不正确');
  if(!access.history&&(filters.scope!=='current'||filters.source!=='local'))throw Object.assign(new Error('材料岗位不能查询历史业务报表'),{userError:true,httpStatus:403});
  if(['stock','projects'].includes(kind)&&filters.source!=='local')fail('库存与项目经营仅统计本系统过账业务，历史档案请使用采购或销售报表');
  const projects=new Map(snapshot.projects.map(project=>[project.id,project])),materials=new Map(snapshot.materials.map(material=>[material.id,material]));
  const projectScope=(id,source='local')=>{
    const project=projects.get(id),scope=source==='history'?'historical':project?.business_scope==='current'?'current':'historical';
    return (!filters.project||filters.project===id)&&(filters.scope==='all'||filters.scope===scope);
  };
  const range=day=>(!filters.from||day>=filters.from)&&(!filters.to||day<=filters.to);
  const partyMatches=party=>!filters.party||clean(party).toLowerCase().includes(filters.party.toLowerCase());
  const lineMatches=line=>(!filters.material||[line.code,line.name,line.spec].some(value=>clean(value).toLowerCase().includes(filters.material.toLowerCase())))&&(!filters.category||line.category_id===filters.category);
  const movementById=new Map((snapshot.ledger?.movements||[]).map(move=>[move.id,move]));
  const documents=snapshot.documents.filter(doc=>doc.status==='posted'&&projectScope(doc.project_id));
  const notes=['本系统业务仅统计已过账单据；草稿、删除和冲销单不计入。退货在退货业务日期冲减。金额按保存值及当前核算结果汇总，历史数据不回写。'];
  const result={kind,title:reportTitles[kind],filters,notes,columns:[],rows:[],metrics:[],detail_columns:detailColumns};
  const metrics=(rows,keys)=>keys.map(([key,label,type='money'])=>({key,label,type,value:out(total(rows,key))}));
  function lines(types){
    const local=filters.source==='history'?[]:documents.filter(doc=>types.includes(doc.type));
    const history=filters.source==='local'?[]:(snapshot.history||[]).filter(doc=>types.includes(doc.kind)&&projectScope(doc.project_id,'history'));
    const rows=[];
    for(const [source,docs]of [['local',local],['history',history]])for(const doc of docs){
      const day=clean(doc.date).slice(0,10);if(!range(day)||!partyMatches(doc.party))continue;
      for(const [index,line]of (doc.lines||[]).entries()){
        const candidates=source==='history'?snapshot.materials.filter(material=>material.project_id===doc.project_id&&material.code===line.code):[];
        const material=materials.get(line.material_id)||(candidates.length===1?candidates[0]:{});
        const full={...material,...line,category_id:line.category_id||material.category_id||doc.category_id};if(!lineMatches(full))continue;
        const returning=source==='local'&&['purchase_return','sale_return'].includes(doc.type),sign=returning?-1n:1n;
        const isReturn=returning||source==='history'&&(/退货|退料|_return/.test(doc.type||'')||number(line.quantity)<0n||number(line.gross)<0n);
        const raw=number(line.quantity),factor=source==='local'?number(line.factor):SCALE;
        const quantity=source==='local'&&returning?number(line.stock_quantity)==null?null:number(line.stock_quantity)*sign:raw==null||factor==null?null:multiply(raw,factor)*sign;
        const move=movementById.get(`${doc.id}:${index}`),cost=source==='local'&&move?number(move.known_cost):null;
        const pending=source==='local'&&move?number(move.pending_quantity):null;
        rows.push({source,source_label:sourceLabel(source),historical:source==='history',document_id:doc.id,number:doc.number,date:day,original_date:doc.date,order:doc.sequence||0,type:doc.type||doc.kind,
          is_return:isReturn,type_label:isReturn?'退货':types[0]==='purchase'?'采购':'销售',company_id:doc.company_id,project_id:doc.project_id,project:projects.get(doc.project_id)?.name||'未指定项目',party:doc.party||'',
          material_id:line.material_id||material.id||'',code:full.code||'',name:full.name||'',spec:full.spec||'',category_id:full.category_id,
          unit:source==='local'?(line.main_unit||material.unit||line.unit||''):(line.unit||''),quantity:out(quantity),raw_quantity:out(raw),raw_unit:line.unit||'',
          net:out(number(line.net)==null?null:number(line.net)*sign),tax:out(number(line.tax)==null?null:number(line.tax)*sign),gross:out(number(line.gross)==null?null:number(line.gross)*sign),
          price_unit:line.price_unit||line.unit||'',net_price:out(number(line.net_price)),tax_rate:out(number(line.tax_rate)),gross_price:out(number(line.gross_price)),pricing_quantity:out(number(line.pricing_quantity)),
          known_cost:out(cost==null?null:cost*sign),pending_quantity:out(pending),cost_state:cost==null||pending==null||pending>0n?'待核算':'已核算',cost_unknown:cost==null||pending==null||pending>0n});
      }
    }
    return rows;
  }
  if(['purchase','sales'].includes(kind)){
    const selected=lines(kind==='purchase'?['purchase','purchase_return']:['sale','sale_return']),groups=new Map();
    for(const row of selected){
      if(filters.unit&&row.unit!==filters.unit)continue;
      const dimension=filters.group_by==='party'?row.party:filters.group_by==='project'?'':row.material_id||JSON.stringify([row.code,row.name,row.spec]);
      const key=JSON.stringify([row.company_id,row.project_id,row.source,dimension,row.unit]);
      if(!groups.has(key))groups.set(key,{project_id:row.project_id,project:row.project,source_label:row.source_label,party:filters.group_by==='party'?row.party:'多家 / 见明细',code:filters.group_by==='material'?row.code:'',name:filters.group_by==='material'?row.name:filters.group_by==='party'?row.party:row.project,spec:filters.group_by==='material'?row.spec:'',unit:row.unit,
        quantity:0n,net:0n,tax:0n,gross:0n,known_cost:0n,pending_quantity:0n,cost_unknown:0,details:[]});
      const group=groups.get(key);group.details.push(row);
      for(const field of ['quantity','net','tax','gross'])add(group,field,number(row[field]));
      if(kind==='sales'){
        add(group,'known_cost',number(row.known_cost));add(group,'pending_quantity',number(row.pending_quantity));if(row.cost_unknown)group.cost_unknown++;
      }
    }
    result.rows=[...groups.values()].map(group=>{
      const profit=group.cost_unknown||group.net==null||group.known_cost==null?null:group.net-group.known_cost;
      return {...group,quantity:out(group.quantity),net:out(group.net),tax:out(group.tax),gross:out(group.gross),known_cost:out(group.known_cost),pending_quantity:out(group.pending_quantity),
        average_price:group.quantity>0n&&group.net!=null?out(roundDiv(group.net*SCALE,group.quantity)):null,
        profit:out(profit),profit_rate:profit!=null&&group.net>0n?out(roundDiv(profit*100n*SCALE,group.net)):null,cost_state:group.cost_unknown?'待核算':'已核算'};
    });
    result.columns=[column('project','项目'),column('source_label','来源'),column('name',filters.group_by==='material'?'材料名称':filters.group_by==='party'?'往来单位':'项目汇总'),...(filters.group_by==='material'?[column('code','材料编号'),column('spec','规格')]:[]),column('quantity','净数量','quantity'),column('unit','数量单位'),...moneyColumns,
      ...(kind==='purchase'&&filters.group_by==='material'?[column('average_price','每数量单位净额均价','money')]:[]),...(kind==='sales'?[column('known_cost','已核算净销售成本','money'),column('pending_quantity','待核算数量','quantity'),column('profit','不含税毛利','money'),column('profit_rate','毛利率 %','percent'),column('cost_state','成本状态')]:[])];
    result.metrics=metrics(result.rows,[['net','不含税净额'],['gross','含税净额'],...(kind==='sales'?[['profit','不含税毛利']]:[])]);
    if(kind==='sales'){result.detail_columns=[...detailColumns,column('known_cost','已核算成本','money'),column('pending_quantity','待核算数量','quantity'),column('cost_state','成本状态')];}
    if(kind==='sales')notes.push('毛利 = 不含税销售净额 − 净销售成本，未扣除施工领用、机械、独立费用等。成本缺失或待核算时毛利留空；已核算成本是可确认的部分。');
    notes.push('数量按单位分行，不同单位不合计。新单按主要库存单位统计，历史按原表数量单位统计；来源分别列示，不混成一笔均价。历史金额、数量缺失时对应合计留空，不当成零。');
  }else if(kind==='sale-prices'){
    let selected=lines(['sale']),skipped=0;
    selected=selected.filter(row=>{if(row.is_return||filters.unit&&row.price_unit!==filters.unit)return false;if(!filters.include_zero&&number(row.net_price)===0n){skipped++;return false;}return true;});
    selected.sort((a,b)=>clean(b.original_date).localeCompare(clean(a.original_date))||b.order-a.order||b.number.localeCompare(a.number));
    if(filters.latest){const seen=new Set();selected=selected.filter(row=>{const key=JSON.stringify([row.source,row.project_id,row.party,row.material_id||[row.code,row.name,row.spec],row.price_unit]);if(seen.has(key))return false;seen.add(key);return true;});}
    result.rows=selected.map(({known_cost,pending_quantity,cost_unknown,cost_state,...row})=>({...row,quantity:row.raw_quantity,unit:row.raw_unit,gross_price:row.gross_price??(row.net_price!=null&&row.tax_rate!=null?out(number(row.net_price)+roundDiv(number(row.net_price)*number(row.tax_rate),100n*SCALE)):null)}));
    result.columns=[column('date','日期'),column('number','销售单号'),column('source_label','来源'),column('project','项目'),column('party','客户全称'),column('code','材料编号'),column('name','材料名称'),column('spec','规格'),column('price_unit','计价单位'),column('net_price','不含税单价','money'),column('tax_rate','税率 %','percent'),column('gross_price','含税单价','money'),column('quantity','录入数量','quantity'),column('unit','录入单位')];
    result.metrics=[{label:'价格记录',value:String(result.rows.length),type:'number'},{label:'已排除零价记录',value:String(skipped),type:'number'}];
    notes.push('按客户、项目、材料、计价单位及来源分别找最近记录。不同单位不自动换算；税率或单价缺失时不推算。零价默认排除，可勾选查看真实零价记录。');
  }else if(kind==='stock'){
    const groups=new Map(),docLookup=new Map(snapshot.documents.map(doc=>[doc.id,doc]));
    for(const move of snapshot.ledger?.movements||[]){
      const day=clean(move.date).slice(0,10),material=materials.get(move.material_id)||{},doc=docLookup.get(move.document_id),warehouse=move.warehouse_id||doc?.warehouse_id||projects.get(move.project_id)?.warehouse_id||'';
      if(!projectScope(move.project_id)||filters.to&&day>filters.to||!lineMatches(material)||filters.unit&&move.unit!==filters.unit||filters.party&&!partyMatches(doc?.party||doc?.team))continue;
      const key=JSON.stringify([move.company_id,move.project_id,warehouse,move.material_id,move.unit]);
      if(!groups.has(key))groups.set(key,{project_id:move.project_id,project:projects.get(move.project_id)?.name||'未指定项目',warehouse:projects.get(move.project_id)?.warehouse_name||warehouse,code:material.code||'',name:material.name||'',spec:material.spec||'',unit:move.unit,
        opening_quantity:0n,opening_cost:0n,in_quantity:0n,in_cost:0n,out_quantity:0n,out_cost:0n,closing_quantity:0n,closing_cost:0n,pending_quantity:0n,details:[]});
      const group=groups.get(key),quantity=number(move.quantity),cost=number(move.known_cost),signedCost=cost==null?null:quantity<0n?-cost:cost;
      if(quantity==null||cost==null||number(move.pending_quantity)==null)group.incomplete=true;
      const opening=filters.from?day<filters.from||move.type==='opening'&&day===filters.from:move.type==='opening';
      add(group,'closing_quantity',quantity);add(group,'closing_cost',signedCost);add(group,'pending_quantity',number(move.pending_quantity));
      if(opening){add(group,'opening_quantity',quantity);add(group,'opening_cost',signedCost);}
      else if(quantity>=0n){add(group,'in_quantity',quantity);add(group,'in_cost',cost);}
      else {add(group,'out_quantity',-quantity);add(group,'out_cost',cost);}
      group.details.push({document_id:move.document_id,number:move.number,date:day,source_label:'本系统',type_label:move.type,party:doc?.party||'',name:material.name||'',quantity:out(quantity),unit:move.unit,known_cost:out(signedCost),cost_state:move.cost_state==='pending'?'待核算':'已核算'});
    }
    result.rows=[...groups.values()].map(group=>({...group,...Object.fromEntries(['opening_quantity','opening_cost','in_quantity','in_cost','out_quantity','out_cost','closing_quantity','closing_cost','pending_quantity'].map(key=>[key,out(group[key])])),cost_state:group.incomplete||group.pending_quantity>0n?'待核算':'已核算'}));
    result.columns=[column('project','项目'),column('warehouse','仓库'),column('code','材料编号'),column('name','材料名称'),column('spec','规格'),column('unit','主要单位'),column('opening_quantity','期初数量','quantity'),column('opening_cost','期初已核算成本','money'),column('in_quantity','期间入库数量','quantity'),column('in_cost','已核算入库成本','money'),column('out_quantity','期间出库数量','quantity'),column('out_cost','已核算出库成本','money'),column('closing_quantity','期末数量','quantity'),column('closing_cost','期末已核算成本','money'),column('pending_quantity','待核算出库数量','quantity'),column('cost_state','成本状态')];
    result.detail_columns=[...detailColumns.slice(0,8),column('known_cost','已核算成本变动','money'),column('cost_state','状态')];
    result.metrics=metrics(result.rows,[['closing_cost','期末已核算成本']]);
    notes.push('期初 + 入库 − 出库 = 期末。日期按业务日期，成本按当前重算结果，不是历史关账快照；期初导入在切换日作为期初，查询更早日期时作为期间调整。待核算成本仅列已知部分。');
    if(filters.party)notes.push('已按往来单位筛选，显示其相关流水的数量与成本变动，不代表完整仓库结存。');
  }else{
    const purchase=buildReport('purchase',snapshot,{...input,group_by:'project',source:'local'},access),sales=buildReport('sales',snapshot,{...input,group_by:'project',source:'local'},access),stock=buildReport('stock',snapshot,{...input,source:'local'},access);
    const rows=[];
    for(const project of snapshot.projects.filter(project=>projectScope(project.id))){
      const local=documents.filter(doc=>doc.project_id===project.id&&range(clean(doc.date).slice(0,10))&&partyMatches(doc.party));
      const p=purchase.rows.filter(row=>row.project_id===project.id),s=sales.rows.filter(row=>row.project_id===project.id),st=stock.rows.filter(row=>row.project_id===project.id);
      const issues=(snapshot.ledger?.movements||[]).filter(move=>move.project_id===project.id&&['issue','issue_return'].includes(move.type)&&range(clean(move.date).slice(0,10))&&lineMatches(materials.get(move.material_id)||{})&&(!filters.unit||move.unit===filters.unit)&&(!filters.party||partyMatches(snapshot.documents.find(doc=>doc.id===move.document_id)?.team)));
      const issueCost=issues.some(move=>number(move.known_cost)==null)?null:issues.reduce((n,move)=>n+number(move.known_cost)*(move.type==='issue_return'?-1n:1n),0n);
      const issuePending=issues.some(move=>move.cost_state==='pending'||number(move.pending_quantity)>0n);
      const finance=(snapshot.entries||[]).filter(entry=>!entry.voided&&entry.project_id===project.id&&range(entry.date.slice(0,10))&&partyMatches(entry.party));
      const balances=access.finance?tradeBalances((snapshot.trades||[]).filter(trade=>trade.project_id===project.id&&!trade.historical&&range(trade.date.slice(0,10))&&partyMatches(trade.party)),(snapshot.entries||[]).filter(entry=>!entry.voided)):[];
      const advances=access.finance?withAdvanceBalances(snapshot.entries||[]).filter(entry=>!entry.voided&&entry.project_id===project.id&&range(entry.date.slice(0,10))&&partyMatches(entry.party)):[];
      const machinery=(snapshot.machinery||[]).filter(row=>row.status==='posted'&&row.project_id===project.id&&range(row.date.slice(0,10))&&partyMatches(row.party));
      rows.push({project:project.name,purchase:out(total(p,'net')),sale:out(total(s,'net')),sale_cost:out(total(s,'known_cost')),profit:out(total(s,'profit')),issue_cost:out(issueCost),issue_state:issuePending?'待核算':'已核算',stock_cost:out(total(st,'closing_cost')),stock_state:st.some(row=>row.cost_state==='待核算')?'待核算':'已核算',documents:local.length,
        ...(access.machinery?{machinery:out(machinery.reduce((n,row)=>n+number(row.gross),0n))}:{}),...(access.finance?{receivable:out(total(balances.filter(row=>row.type==='sale'),'balance')),payable:out(total(balances.filter(row=>['purchase','machinery'].includes(row.type)),'balance')),advance_received:out(total(advances.filter(row=>row.kind==='advance_receipt'),'remaining')),advance_paid:out(total(advances.filter(row=>row.kind==='advance_payment'),'remaining')),balance_unknown:balances.filter(row=>row.balance==null).length,expense:out(finance.filter(row=>row.kind==='expense').reduce((n,row)=>n+number(row.amount),0n)),income:out(finance.filter(row=>row.kind==='income').reduce((n,row)=>n+number(row.amount),0n))}:{})});
    }
    result.rows=rows;result.columns=[column('project','项目'),column('documents','期间单据数','number'),column('purchase','采购不含税净额','money'),column('sale','销售不含税净额','money'),column('sale_cost','已核算净销售成本','money'),column('profit','材料销售毛利','money'),column('issue_cost','已核算净领用成本','money'),column('issue_state','领用成本状态'),column('stock_cost','期末已核算库存成本','money'),column('stock_state','库存成本状态'),...(access.machinery?[column('machinery','期间机械结算含税额','money')]:[]),...(access.finance?[column('receivable','范围单据当前应收','money'),column('payable','范围单据当前应付','money'),column('advance_received','范围预收当前余额','money'),column('advance_paid','范围预付当前余额','money'),column('balance_unknown','余额缺失单据数','number'),column('expense','期间独立费用实付','money'),column('income','期间其他收入实收','money')]:[])];
    result.metrics=metrics(rows,[['purchase','采购不含税净额'],['sale','销售不含税净额'],['profit','材料销售毛利']]);
    notes.push('这是材料经营汇总，不是项目完整利润表；项目汇总的购销及往来只含本系统业务和期初，历史导入往来请在财务查询或跨公司总览核对。往来余额针对所选单据日期范围，显示当前未结，不是期间末关账余额。销售毛利未扣领用、机械和独立费用；机械按结算日统计含税结算，独立费用/其他收入按资金单据日期统计，不能直接相加当作正式净利润。');
    if(filters.material||filters.category||filters.unit)notes.push('材料条件只筛选材料购销、领用和库存；单据数、机械及独立费用仍按项目、日期和往来单位统计。');
  }
  if(kind!=='sale-prices')result.rows.sort((a,b)=>clean(a.project).localeCompare(clean(b.project),'zh-CN')||clean(a.name).localeCompare(clean(b.name),'zh-CN'));
  result.metrics.unshift({label:'统计行数',value:String(result.rows.length),type:'number'});
  result.notes.push('报表小数最多按八位计算，显示精度可设置；空白金额表示资料缺失或尚未核算，真实零金额显示为 0。');
  return result;
}

export function reportCsv(report){
  const cell=value=>{let text=String(value??'');if(/^\s*[=+@]/.test(text)||/^[\t\r\n]/.test(text)||/^\s*-(?!\d+(?:\.\d+)?\s*$)/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
  return '\ufeff'+[report.columns.map(column=>column.label),...report.rows.map(row=>report.columns.map(column=>row[column.key]))].map(row=>row.map(cell).join(',')).join('\r\n');
}
