import { captureThreePartPages, renderThreePartPrint, threePartCompany } from './three-part-print.js';

const labels={purchase_return:'采购退货单',sale_return:'销售退货单',issue_return:'施工退料单',purchase:'采购入库单',sale:'销售出库单',issue:'施工领料单',other_in:'其他入库单',other_out:'其他出库单'};
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const has=value=>value!==undefined&&value!==null&&value!=='';
const present=value=>has(value)?escapeHtml(value):'—';
const meta=(label,value)=>has(value)?`<div>${escapeHtml(label)}：${escapeHtml(value)}</div>`:'';

// Render only the selected document. Display settings do not mutate data.
export function renderPrintDocument(doc, data, settings={}) {
  if(doc?.type==='transfer')return renderTransfer(doc,data,settings);
  if(doc?.report_snapshot)return renderReportSnapshot(doc,data,settings);
  if(doc?.machine_settlement)return renderMachinerySettlement(doc,data,settings);
  const historical=['purchase','sale','finance'].includes(doc?.kind);
  const type=historical?doc.kind:doc?.type;
  const finance=historical&&type==='finance';
  if(!finance&&(!Object.hasOwn(labels,type)||!Array.isArray(doc.lines)))throw new Error('该类型的单据暂不支持打印');
  const company=doc.allocation_status==='pending'?null:data.companies.find(c=>c.id===doc.company_id)||(data.account?data.companies[0]:null),project=data.projects.find(p=>p.id===doc.project_id);
  const money=settings.money!==false&&!['issue','issue_return','other_out'].includes(type), tax=money&&settings.tax!==false&&['purchase','sale','purchase_return','sale_return'].includes(type);
  const fields=settings.extra!==false,sign=settings.sign!==false;
  const title=finance?String(doc.type||'财务单据').replace(/^财务-/,''):labels[type];
  const stamp=historical?`<div class="history-mark">历史导入${settings.original?' · 原始导出':''}</div>`
    :doc.status==='draft'?'<div class="draft">草稿 · 未过账</div>'
    :doc.status==='deleted'?'<div class="draft">已删除</div>'
    :doc.status==='reversed'?'<div class="draft">已冲销</div>':'';
  const heading=`${doc.allocation_status==='pending'?'<div class="draft">公司归属待确认 · 暂存资料</div>':company?.name||!historical?`<h1>${present(company?.name)}</h1>`:''}<h2>${escapeHtml(title)}</h2>${stamp}`;
  const identity=meta('关联原单',doc.return_original_number)+meta('退回原因',doc.reason)+meta('单号',doc.number)+meta('业务日期',doc.date)+meta('项目',project?.name);
  const note=fields&&doc.remark?`<div class="note">备注：${escapeHtml(doc.remark)}</div>`:'';
  if(finance){
    const totals=money?`<div class="meta">${meta('单据金额',doc.amount)}${meta('已分配金额',doc.assigned)}${meta('未分配金额',doc.unassigned)}</div>`:'';
    return `<article class="sheet">${heading}<div class="meta">${identity}${meta('结算单位',doc.party)}</div>${totals}${note}
      ${sign?'<div class="signatures"><span>经办人：________</span><span>复核人：________</span></div>':''}</article>`;
  }
  const priceUnit=money&&!historical;
  const header=['序号','材料编号','材料名称','规格','数量','单位',...(priceUnit?['计价单位']:[]),
    ...(money?['不含税单价','不含税金额']:[]),...(tax?['税率 %','税额']:[]),
    ...((tax||historical&&money)?['含税金额']:[])];
  const rows=doc.lines.map((line,index)=>{
    const material=data.materials.find(m=>m.id===line.material_id)||{};
    const values=[index+1,line.code??material.code,line.name??material.name,line.spec??material.spec,line.quantity,line.unit,
      ...(priceUnit?[line.price_unit]:[]),...(money?[line.net_price,line.net]:[]),...(tax?[line.tax_rate,line.tax]:[]),
      ...((tax||historical&&money)?[line.gross]:[])];
    return `<tr>${values.map((v,i)=>`<td${i===4||i>=(priceUnit?7:6)?' class="number"':''}>${present(v)}</td>`).join('')}</tr>`;
  }).join('');
  const payment=type==='purchase'?'付款':'收款';
  const historyTotals=[['含税合计',doc.gross],['已'+payment,doc.paid],['待'+payment,doc.outstanding]]
    .filter(([,value])=>has(value)).map(([label,value])=>`${label}：${present(value)}`).join('　');
  return `<article class="sheet">${heading}
    <div class="meta">${identity}${meta(['purchase','purchase_return'].includes(type)?'供应商':'客户',['purchase','sale','purchase_return','sale_return'].includes(type)?doc.party:'')}${meta('领用班组',doc.team)}${meta('施工部位',doc.location)}${meta('出入库原因',['other_in','other_out'].includes(type)?doc.summary:'')}${fields?meta('原归属',doc.source_group)+meta('摘要',['other_in','other_out'].includes(type)?'':doc.summary)+meta('联系电话',doc.phone)+meta('送货地址',doc.address):''}</div>
    <table><thead><tr>${header.map(h=>`<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
    ${money?`<div class="totals">${historical?historyTotals:`不含税合计：${present(doc.net)}${tax?`　税额：${present(doc.tax)}　含税合计：${present(doc.gross)}`:''}`}</div>`:''}
    ${note}
    ${sign?`<div class="signatures"><span>经手人：${present(doc.agent)}</span><span>材料员：${present(doc.handler)}</span><span>${type==='issue'?'领料人':'收货人'}：${present(doc.receiver)}</span></div>`:''}</article>`;
}

function renderTransfer(doc,data,settings){
  if(!doc.target_project_id||!doc.lines?.length)throw new Error('该类型的单据暂不支持打印，缺少调入资料');
  const project=id=>data.projects.find(p=>p.id===id)?.name??id;
  const material=id=>data.materials.find(m=>m.id===id);
  return `<article class="sheet"><h1>${present(data.companies.find(c=>c.id===doc.company_id)?.name)}</h1><h2>项目材料调拨单</h2>
    <div class="meta">${meta('单据编号',doc.number)}${meta('日期',doc.date)}${meta('调出项目',project(doc.project_id))}${meta('调入项目',project(doc.target_project_id))}${meta('状态',doc.status==='posted'?'已过账':doc.status==='deleted'?'已删除':'已冲销')}</div>
    <table><thead><tr><th>调出材料</th><th>调出数量</th><th>调入材料</th><th>调入数量</th></tr></thead><tbody>${doc.lines.map(l=>`<tr><td>${present(material(l.material_id)?.name)}</td><td>${present(l.source_quantity)} ${present(l.source_unit)}</td><td>${present(material(l.target_material_id)?.name)}</td><td>${present(l.target_quantity)} ${present(l.target_unit)}</td></tr>`).join('')}</tbody></table>
    ${settings.extra!==false?`<p>${escapeHtml(doc.summary??'')}</p>`:''}${settings.sign!==false?`<div class="signatures"><span>制单人：${present(doc.created_by)}</span><span>调出确认：________</span><span>调入确认：________</span></div>`:''}</article>`;
}

export function renderMachinerySettlement(doc,data,settings={}){
  const company=data.companies.find(row=>row.id===doc.company_id),project=data.projects.find(row=>row.id===doc.project_id);
  return `<article class="sheet"><h1>${present(company?.name)}</h1><h2>机械费用结算单</h2>${doc.status==='draft'?'<div class="draft">草稿 · 未过账</div>':doc.status==='voided'?'<div class="draft">已作废</div>':''}
    <div class="meta">${meta('单号',doc.number)}${meta('日期',doc.date)}${meta('项目',project?.name)}${meta('出租方',doc.party)}${meta('机械',doc.asset_code+' '+doc.asset_name)}${meta('结算期间',doc.from+' 至 '+doc.to)}</div>
    <table><thead><tr>${['台班单号','日期','班次','数量','单位',...(settings.money!==false?['单价','不含税',...(settings.tax!==false?['税额']:[]),'含税']:[])].map(label=>'<th>'+escapeHtml(label)+'</th>').join('')}</tr></thead><tbody>${doc.lines.map(line=>'<tr>'+[line.number,line.date,line.slot,line.quantity,line.unit,...(settings.money!==false?[line.rate,line.net,...(settings.tax!==false?[line.tax]:[]),line.gross]:[])].map(value=>'<td>'+present(value)+'</td>').join('')+'</tr>').join('')}</tbody></table>
    ${settings.money!==false?`<div class="totals">不含税 ${present(doc.net)}${settings.tax!==false?'　税额 '+present(doc.tax):''}　含税 ${present(doc.gross)}　已付 / 抵扣 ${present(doc.paid)}　未付 ${present(doc.balance)}</div>`:''}
    ${doc.billing_mode==='calendar'?`<p>自动计费：${doc.rules.month_basis==='fixed'?'合同每月 '+present(doc.rules.month_days)+' 天':'自然月实际天数'}；本次最低 ${present(doc.rules.minimum)} ${present(doc.unit)}；停机按 ${present(doc.rules.standby_rate)}%。金额按实际天数比例计算。</p><p>停机期间：${doc.stop_ranges.map(r=>present(r.from)+' 至 '+present(r.to)).join('；')||'无'}</p>`:''}
    ${settings.extra!==false?`<p>备注：${escapeHtml(doc.remark)}</p>`:''}${settings.sign!==false?'<div class="signatures"><span>制单人：________</span><span>项目确认：________</span><span>出租方：________</span></div>':''}</article>`;
}

export function renderReportSnapshot(report,data,settings={}){
  const company=data.companies.find(row=>row.id===report.company_id)||data.companies[0];
  const columns=report.columns.filter(column=>(settings.money!==false||!['money','percent'].includes(column.type))&&(settings.tax!==false||!['tax','tax_rate'].includes(column.key)));
  const display=(value,type='text')=>{
    if(value==null)return '待核算 / 缺失';
    if(type==='text'||!/^[-]?\d+(?:\.\d+)?$/.test(String(value)))return escapeHtml(value);
    const selected=type==='number'?0:(data.precision?.[type==='quantity'?'quantity':type==='percent'?'tax':'amount']??2);
    const places=Number.isInteger(selected)&&selected>=0&&selected<=8?selected:2;
    const negative=String(value).startsWith('-'),[whole,fraction='']=String(value).replace(/^-/,'').split('.');
    let scaled=BigInt(whole+(fraction+'0'.repeat(places)).slice(0,places));
    if(fraction.length>places&&Number(fraction[places])>=5)scaled++;
    const divisor=10n**BigInt(places),integer=String(scaled/divisor).replace(/\B(?=(\d{3})+(?!\d))/g,',');
    return (negative&&scaled>0n?'-':'')+integer+(places?'.'+String(scaled%divisor).padStart(places,'0'):'');
  };
  return `<article class="sheet report-sheet"><h1>${present(company?.name)}</h1><h2>${escapeHtml(report.title)}</h2>
    <div class="meta">${meta('日期范围',(report.filters.from||'不限')+' 至 '+(report.filters.to||'不限'))}${meta('业务范围',{current:'新业务',historical:'历史范围',all:'全部范围'}[report.filters.scope])}${meta('往来条件',report.filters.party)}${meta('材料条件',report.filters.material)}</div>
    <table><thead><tr>${columns.map(column=>'<th>'+escapeHtml(column.label)+'</th>').join('')}</tr></thead><tbody>${report.rows.map(row=>'<tr>'+columns.map(column=>'<td>'+display(row[column.key],column.type)+'</td>').join('')+'</tr>').join('')}</tbody></table>
    <div class="totals">共 ${report.rows.length} 行${report.metrics.filter(metric=>metric.key&&settings.money!==false&&metric.type==='money').map(metric=>'　'+escapeHtml(metric.label)+'：'+display(metric.value,metric.type)).join('')}</div>
    ${settings.extra!==false?'<div class="note">'+report.notes.map(escapeHtml).join('<br>')+'</div>':''}</article>`;
}

async function start(){
  const root=document.querySelector('#print-app');
  const params=new URLSearchParams(location.search);
  const accountHeaders={'X-JXC-Account':params.get('account')||'gxsm'};
  const embedded=params.get('embedded')==='1'&&window.parent!==window;
  const notify=(type,extra={})=>{
    if(embedded)window.parent.postMessage({channel:'jxc-workspace',type,...extra},location.origin);
  };
  try{
    const batch=params.get('batch');
    const id=params.get('id');if(!id&&!batch)throw new Error('缺少单据编号');
    const machinery=params.get('source')==='machinery',report=params.get('source')==='report';
    const historical=params.get('source')==='history', finance=historical&&params.get('kind')==='finance';
    const original=historical&&params.get('original')==='1';
    const url=batch?'/api/v1/print/batches/'+encodeURIComponent(batch):
      report?'/api/v1/report-previews/'+encodeURIComponent(id):machinery?'/api/v1/machinery/settlements/'+encodeURIComponent(id):historical?'/api/v1/historical-documents/'+(finance?'finance/':'')+encodeURIComponent(id)+(original?'?original=1':''):'/api/v1/documents';
    const [docsResponse,dataResponse]=await Promise.all([fetch(url,{headers:accountHeaders}),fetch('/api/v1/bootstrap',{headers:accountHeaders})]);
    if(docsResponse.status===401||dataResponse.status===401)throw new Error('登录已过期，请先返回系统登录，再重新打开打印预览');
    if(!docsResponse.ok||!dataResponse.ok)throw new Error('单据读取失败');
    const records=await docsResponse.json(),data=await dataResponse.json();
    const documents=batch?records.documents:[report?records:machinery?{...records,machine_settlement:true,type:'machinery'}:historical?records:records.find(x=>x.id===id)];
    if(!Array.isArray(documents)||!documents.length||documents.some(doc=>!doc))throw new Error('单据不存在');
    if(data.role!=='superadmin'&&!data.permissions?.includes('print'))throw new Error('当前账号没有打印权限');
    const doc=documents[0];
    const type=doc.kind||doc.type;
    const trade=documents.every(item=>['purchase','sale'].includes(item.kind||item.type));
    const key=`jxc-print-v1:${data.account?.id||'legacy'}:${data.username}:${batch?'batch:':historical?'history:':''}${type}`;let saved={};try{saved=JSON.parse(localStorage.getItem(key)||'{}');}catch{}
    const response=await fetch('/api/v1/print-settings',{headers:accountHeaders});
    if(!response.ok)throw new Error('公司打印模板读取失败，请重新登录');
    const catalog=await response.json();
    const profile=documents.every(item=>(item.kind||item.type)===type)?catalog.items.find(item=>item.kind===type):undefined;
    if(profile?.revision&&saved.template_revision!==profile.revision)saved={...profile,templateSelected:true};
    root.innerHTML=`<div class="toolbar"><button id="back-button">返回单据</button><label>纸张<select id="paper">${trade?'<option value="three">针式三联（210 × 93 mm）</option>':''}<option value="a4">A4（210 × 297 mm）</option>${report?'<option value="landscape">A4 横向（297 × 210 mm）</option>':''}<option value="custom">针式 / 自定义纸张</option></select></label><label>宽（mm）<input id="width" type="number" min="80" max="500" step="1"></label><label>高（mm）<input id="height" type="number" min="60" max="500" step="1"></label><label>页边距（mm）<input id="margin" type="number" min="3" max="30" step="1"></label><label class="check"><input id="money" type="checkbox">显示价格和金额</label><label class="check"><input id="tax" type="checkbox">显示税额</label><label class="check"><input id="extra" type="checkbox">显示备注等信息</label><label class="check"><input id="sign" type="checkbox">显示签字栏</label>${trade?'<button class="primary" id="direct-print" hidden>一键打印三联单</button>':''}<button id="print-button">打印 / 另存为 PDF</button></div>
      ${trade?'<div id="three-fields" class="toolbar" hidden><label>抬头公司<input id="three-company" maxlength="42"></label><label>制单人<input id="three-maker" maxlength="24"></label><label>地址<input id="three-address" maxlength="64"></label><label>联系电话<input id="three-phone" maxlength="30"></label></div>':''}
      ${batch?`<div class="help">批量打印，共 ${documents.length} 张单据，按查询列表顺序排列。</div>`:''}
      <div class="help" id="print-help"></div><div class="help" id="print-status" role="status" hidden></div><div id="print-error" class="error" hidden></div><div class="preview" id="preview"></div>`;
    const get=id=>document.getElementById(id);
    get('paper').value=trade&&(!saved.templateSelected||saved.paper==='three')?'three':saved.paper==='custom'?'custom':'a4';
    if(report)get('paper').value=['custom','a4','landscape'].includes(saved.paper)?saved.paper:'landscape';
    get('width').value=saved.width??210;get('height').value=saved.height??297;get('margin').value=saved.margin??10;
    const documentHeader=item=>{
      const company=(data.companies.find(company=>company.id===item.company_id)||(data.account?data.companies[0]:null))?.name;
      const useReference=!company||company===threePartCompany.name;
      return {company:company||threePartCompany.name,maker:item.created_by||item.raw?.['制单人']||'',
        address:useReference?threePartCompany.address:'',phone:useReference?threePartCompany.phone:''};
    };
    const initialHeader=documentHeader(doc),overridden=new Set();
    if(trade){
      if(data.role!=='superadmin')get('direct-print').disabled=true;
      for(const [name,value] of Object.entries(initialHeader))get('three-'+name).value=value;
      if(batch){
        const row=document.createElement('div');
        row.className='help';
        row.textContent='公司抬头和制单人按每张单据带出。修改上方栏位后，会统一用于本批单据。';
        get('three-fields').after(row);
      }
    }
    for(const name of ['money','tax','extra','sign'])get(name).checked=saved[name]??(!['issue','issue_return','other_out'].includes(type)||!['money','tax'].includes(name));
    let pageStyle=document.createElement('style');document.head.append(pageStyle);
    const update=()=>{
      const paper=get('paper').value, three=paper==='three',custom=paper==='custom';
      get('width').disabled=get('height').disabled=!custom;
      for(const name of ['width','height','margin','money','tax','extra','sign']){
        get(name).closest('label').hidden=three||(finance&&name==='tax')||(report&&name==='sign');
      }
      if(trade){
        get('three-fields').hidden=!three;
        get('direct-print').hidden=!three;
      }
      get('print-button').classList.toggle('primary',!three);
      get('print-help').textContent=three
        ?'一键打印使用 Jolimark 针式打印机，210 × 93 mm，1 份。选其他打印机或存 PDF，请用「打印 / 另存为 PDF」。'
        :'打印对话框中请选择对应的打印机及纸张。导出 PDF 时选择“另存为 PDF”。针式纸张须在驱动中设置相同宽高。';
      const width=custom?Number(get('width').value):paper==='landscape'?297:210,height=custom?Number(get('height').value):paper==='landscape'?210:297,margin=Number(get('margin').value);
      if(report&&!custom){get('width').value=width;get('height').value=height;}
      const valid=three||(Number.isFinite(width)&&width>=80&&width<=500&&Number.isFinite(height)&&height>=60&&height<=500&&Number.isFinite(margin)&&margin>=3&&margin<=30&&width>2*margin&&height>2*margin);
      get('print-error').hidden=valid;get('print-error').textContent=valid?'':'请填写有效纸张宽高及页边距';get('print-button').disabled=!valid;if(!valid)return;
      const options={paper,templateSelected:true,template_revision:profile?.revision,width:three?210:width,height:three?93:height,
        margin:three?saved.margin??10:margin,...Object.fromEntries(['money','tax','extra','sign'].map(k=>[k,get(k).checked]))};
      localStorage.setItem(key,JSON.stringify({...options,template_revision:profile?.revision??0}));saved=options;
      if(three){
        const header=Object.fromEntries(['company','maker','address','phone'].map(name=>[name,get('three-'+name).value]));
        get('preview').innerHTML=documents.map(item=>{
          const values=batch?documentHeader(item):header;
          for(const name of overridden)values[name]=header[name];
          return renderThreePartPrint(item,data,{...values,original});
        }).join('');
        pageStyle.textContent='@page{size:210mm 93mm;margin:0}';
        return;
      }
      get('preview').innerHTML=documents.map(item=>renderPrintDocument(item,data,{...options,original})).join('');
      for(const sheet of get('preview').children){
        sheet.style.width=`${width}mm`;sheet.style.padding=`${margin}mm`;
      }
      pageStyle.textContent=`@page{size:${width}mm ${height}mm;margin:${margin}mm}`;
    };
    if(trade)get('three-fields').addEventListener('input',event=>{
      overridden.add(event.target.id.replace('three-',''));update();
    });
    root.querySelectorAll('input,select').forEach(input=>input.addEventListener('change',update));
    if(profile){
      const button=document.createElement('button');button.textContent='恢复公司模板';
      get('print-button').before(button);
      button.onclick=()=>{
        saved={...profile,templateSelected:true};
        get('paper').value=profile.paper;
        get('width').value=profile.width;get('height').value=profile.height;get('margin').value=profile.margin;
        for(const name of ['money','tax','extra','sign'])get(name).checked=profile[name];
        update();
      };
    }
    get('back-button').onclick=()=>{if(embedded)notify('close-print');else history.back();};
    get('print-button').onclick=()=>window.print();
    if(trade)get('direct-print').onclick=async()=>{
      const button=get('direct-print'), status=get('print-status');
      if(button.disabled||get('paper').value!=='three')return;
      button.disabled=true;
      status.hidden=false;
      status.textContent='正在提交到针式打印机…';
      try {
        const pages=captureThreePartPages(get('preview'));
        const response=await fetch('/api/v1/print/three-part',{
          method:'POST',headers:{'Content-Type':'application/json',...accountHeaders},body:JSON.stringify(batch?{batch,pages}:{id,historical,pages}),
        });
        const result=await response.json();
        if(!response.ok)throw new Error(result.error||'打印任务提交失败');
        status.textContent='已提交到 '+result.printer+' 打印队列。';
      }catch(error){
        status.textContent=error.message;
      }finally{
        button.disabled=false;
      }
    };
    update();
    notify('ready',{documentNumber:report?doc.title:batch?`批量 ${documents.length} 张`:doc.number});
  }catch(error){root.innerHTML=`<div class="error">${escapeHtml(error.message)}</div>`;}
}
if(typeof document!=='undefined'&&document.querySelector('#print-app'))start();

