export const importHeaders=['单据分组','日期','公司','项目','往来单位','是否开票','材料编号','数量','数量单位','库存折算系数','计价单位','计价折算系数','不含税单价','税率','经手人','材料员','收货人','摘要','单据备注','明细备注'];
export const openingStockHeaders=['公司','项目','仓库','材料编号','主要单位','期初数量','期初成本金额'];
export const openingPartyHeaders=['公司','项目','往来单位编号','应收','应付','预收','预付'];

// RFC-style CSV parser: quoted commas, quotes, and newlines are supported.
export function parseImportCsv(text, expectedHeaders=importHeaders, allowEmpty=false) {
  text=text.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',quoted=false,closed=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"'){quoted=false;closed=true;}else cell+=c;continue;}
    if(c==='"'){if(cell||closed)throw new Error('CSV 引号格式不正确');quoted=true;continue;}
    if(c===','||c==='\r'||c==='\n'){
      row.push(cell);cell='';closed=false;
      if(c!==','){if(c==='\r'&&text[i+1]==='\n')i++;if(row.some(v=>v.trim()))rows.push(row);row=[];}
    }else {if(closed)throw new Error('CSV 引号后存在多余字符');cell+=c;}
  }
  if(quoted)throw new Error('CSV 存在未闭合的引号');
  row.push(cell);if(row.some(v=>v.trim()))rows.push(row);
  if(!rows.length)throw new Error('表格为空');
  const headers=rows.shift().map(x=>x.trim());
  if(headers.length!==expectedHeaders.length||headers.some((h,i)=>h!==expectedHeaders[i]))throw new Error('表头与模板不一致，请使用系统下载的模板');
  if(!rows.length&&!allowEmpty)throw new Error('请先填写单据明细');
  return rows.map((values,i)=>{if(values.length!==headers.length)throw new Error(`第 ${i+2} 行的列数与模板不一致`);return Object.fromEntries(headers.map((h,j)=>[h,values[j]]));});
}
