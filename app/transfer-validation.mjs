import { dec, multiply, str } from './core.mjs';

// Pure validation for future transfer processing. This module does not post
// documents or alter the existing trial ledger.
export function validateTransfer(input, { companies, projects, materials }) {
  const company=companies.find(x=>x.id===input.company_id && x.active!==false);
  const source=projects.find(x=>x.id===input.source_project_id);
  const target=projects.find(x=>x.id===input.target_project_id);
  if(!company||!source||!target) throw new Error('请选择有效的本方公司和调出、调入项目');
  if([source,target].some(x=>x.company_id&&x.company_id!==company.id))throw new Error('调拨只限同一公司');
  if(source.id===target.id && source.warehouse_id===target.warehouse_id) throw new Error('调出和调入仓库不能相同');
  if(!Array.isArray(input.lines)||input.lines.length===0||input.lines.length>200) throw new Error('调拨明细需为 1 至 200 行');
  const lines=input.lines.map(line=>{
    const from=materials.find(x=>x.id===line.source_material_id);
    const to=materials.find(x=>x.id===line.target_material_id);
    if(!from||!to||from.active===false||to.active===false||from.project_id!==source.id||to.project_id!==target.id)
      throw new Error('请明确选择调出和调入项目的启用材料');
    if([from,to].some(x=>x.company_id&&x.company_id!==company.id))throw new Error('材料不属于调拨公司');
    const quantity=dec(line.quantity), sourceFactor=dec(line.source_factor), targetFactor=dec(line.target_factor);
    if(quantity<=0n||sourceFactor<=0n||targetFactor<=0n) throw new Error('数量及两侧实际折算系数必须大于零');
    const fromQuantity=multiply(quantity,sourceFactor), toQuantity=multiply(quantity,targetFactor);
    if(fromQuantity<=0n||toQuantity<=0n) throw new Error('折算后数量必须大于零');
    if(line.mapping_confirmed!==true) throw new Error('请确认两侧材料及单位对应关系');
    const quantityUnit=String(line.quantity_unit??from.unit).trim().slice(0,40);
    if(!quantityUnit)throw new Error('请填写录入数量的单位');
    return { source_material_id:from.id,target_material_id:to.id,quantity:str(quantity),quantity_unit:quantityUnit,
      source_factor:str(sourceFactor),target_factor:str(targetFactor),source_quantity:str(fromQuantity),target_quantity:str(toQuantity),
      source_unit:from.unit,target_unit:to.unit,mapping_confirmed:true };
  });
  return {company_id:company.id,source_project_id:source.id,target_project_id:target.id,
    source_warehouse_id:source.warehouse_id,target_warehouse_id:target.warehouse_id,lines};
}
