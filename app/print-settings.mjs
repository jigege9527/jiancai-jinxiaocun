export const printKinds={purchase:'采购入库单',sale:'销售出库单',issue:'施工领料单',other_in:'其他入库单',other_out:'其他出库单',purchase_return:'采购退货单',sale_return:'销售退货单',issue_return:'施工退料单',transfer:'项目调拨单',machinery:'机械结算单',finance:'历史财务单据'};
export function defaultPrintSettings(kind){
  const trade=['purchase','sale'].includes(kind);
  return {paper:trade?'three':'a4',width:210,height:trade?93:297,margin:trade?0:10,money:!['issue','issue_return','other_out','transfer'].includes(kind),tax:!['issue','issue_return','other_out','transfer'].includes(kind),extra:true,sign:true};
}
export function validatePrintSettings(input){
  if(!Object.hasOwn(printKinds,input.kind))throw new Error('单据类型不正确');
  const allowed=['a4','custom'];if(['purchase','sale'].includes(input.kind))allowed.push('three');
  if(!allowed.includes(input.paper))throw new Error('此单据不支持所选纸张');
  let width=Number(input.width),height=Number(input.height),margin=Number(input.margin);
  if(input.paper==='three'){width=210;height=93;margin=0;}else if(input.paper==='a4'){width=210;height=297;}
  if(!Number.isFinite(width)||!Number.isFinite(height)||!Number.isFinite(margin)||width<80||width>500||height<60||height>500||margin<3&&input.paper!=='three'||margin>30||width<=margin*2||height<=margin*2)throw new Error('纸张或页边距不正确');
  for(const key of ['money','tax','extra','sign'])if(typeof input[key]!=='boolean')throw new Error('显示选项不正确');
  return {paper:input.paper,width,height,margin,money:input.money,tax:input.tax,extra:input.extra,sign:input.sign};
}
