const HEADER_FIELDS=['日期','公司','项目','往来单位','是否开票','经手人','材料员','收货人','摘要','单据备注'];
export function prepareDocumentImport({type,rows}, {companies,projects,materials}) {
  if(!['purchase','sale'].includes(type))throw new Error('仅支持采购和销售单据');
  if(!Array.isArray(rows)||!rows.length||rows.length>5000)throw new Error('表格须包含 1 至 5000 行明细');
  const groups=new Map();
  const find=(items,name,description,row)=>{
    const matches=items.filter(x=>x.name===name && x.active!==false);
    if(matches.length!==1)throw new Error(`第 ${row} 行：${description}“${name}”${matches.length?'存在重名':'不存在或已停用'}，请先核对资料`);
    return matches[0];
  };
  for(const [index,source] of rows.entries()){
    const row=index+2, r=Object.fromEntries(Object.entries(source).map(([k,v])=>[k,String(v??'').trim()]));
    const group=r['单据分组'];if(!group)throw new Error(`第 ${row} 行：请填写单据分组`);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(r['日期']) || Number.isNaN(Date.parse(r['日期'])) || new Date(r['日期']).toISOString().slice(0,10)!==r['日期'])throw new Error(`第 ${row} 行：日期请填写 YYYY-MM-DD`);
    if(!['是','否'].includes(r['是否开票']))throw new Error(`第 ${row} 行：是否开票请填写“是”或“否”`);
    if(!r['往来单位'])throw new Error(`第 ${row} 行：请填写供应商或客户`);
    const company=find(companies,r['公司'],'公司',row),project=find(projects,r['项目'],'项目',row);
    const matches=materials.filter(m=>m.project_id===project.id&&m.active!==false&&m.code===r['材料编号']);
    if(matches.length!==1)throw new Error(`第 ${row} 行：材料编号“${r['材料编号']}”在该项目${matches.length?'存在重复':'不存在或已停用'}`);
    let groupItem=groups.get(group);
    if(!groupItem){groupItem={type,status:'draft',date:r['日期'],company_id:company.id,project_id:project.id,party:r['往来单位'],invoice_required:r['是否开票']==='是',agent:r['经手人'],handler:r['材料员'],receiver:r['收货人'],summary:r['摘要'],remark:r['单据备注'],lines:[],source:group,header:r};groups.set(group,groupItem);}
    else if(HEADER_FIELDS.some(key=>groupItem.header[key]!==r[key]))throw new Error(`第 ${row} 行：同一单据分组的单头信息不一致`);
    groupItem.lines.push({material_id:matches[0].id,quantity:r['数量'],unit:r['数量单位'],factor:r['库存折算系数'],price_unit:r['计价单位'],pricing_factor:r['计价折算系数'],net_price:r['不含税单价'],tax_rate:r['税率'],remark:r['明细备注']});
    if(groupItem.lines.length>200)throw new Error(`第 ${row} 行：每张单据最多 200 行明细`);
    if(groups.size>500)throw new Error('每次最多导入 500 张单据');
  }
  return [...groups.values()].map(({header,...item})=>item);
}
