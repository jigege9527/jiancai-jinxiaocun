const SCALE = 100000000n;
const decimal = value => {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,8})?$/.test(text)) throw new Error('请输入非负数字，小数最多 8 位');
  const [a, b = ''] = text.split('.'); return BigInt(a) * SCALE + BigInt(b.padEnd(8, '0'));
};
const raw = value => `${value / SCALE}.${String(value % SCALE).padStart(8, '0')}`.replace(/\.?0+$/, '') || '0';
const div = (a, b) => (a + b / 2n) / b;
export function calculateLine(line, mainUnit, issue = false) {
  const quantity = decimal(line.quantity); if (quantity <= 0n) throw new Error('数量须大于零');
  const factor = line.unit === mainUnit ? SCALE : decimal(line.factor);
  if (factor <= 0n) throw new Error('请填写实际库存折算系数');
  const priceFactor = line.price_unit === line.unit ? SCALE : line.price_unit === mainUnit ? factor : decimal(line.pricing_factor);
  if (priceFactor <= 0n) throw new Error('请填写实际计价折算系数');
  const pricing = div(quantity * priceFactor, SCALE);
  if (issue) return { pricing_quantity: raw(pricing), stock_quantity: raw(div(quantity * factor, SCALE)) };
  const price = decimal(line.net_price); const rate = decimal(line.tax_rate);
  if (rate > 100n * SCALE) throw new Error('税率应在 0 至 100 之间');
  const net = div(pricing * price, SCALE); const tax = div(net * rate, SCALE * 100n);
  return { pricing_quantity: raw(pricing), stock_quantity: raw(div(quantity * factor, SCALE)),
    gross_price: raw(price + div(price * rate, SCALE * 100n)), net: raw(net), tax: raw(tax), gross: raw(net + tax) };
}

const columns = [
  ['code','材料编号',130], ['name','材料名称',180], ['spec','规格',140], ['category','材料大类',110],
  ['quantity','实收数量',110], ['unit','数量单位',95], ['price_unit','计价单位',95],
  ['factor','库存折算系数',125,true], ['pricing_factor','其他计价折算系数',145,true], ['pricing_quantity','计价数量',110],
  ['net_price','不含税单价',125], ['tax_rate','税率 %',90], ['gross_price','含税单价',120],
  ['net','不含税金额',130], ['tax','税额',115], ['gross','含税金额',130], ['remark','明细备注',180],
];

export function createEntryEditor(ctx) {
  const { api, esc, format, modal, toast, getData, materialEditor, reloadData, finish } = ctx;
  const $ = selector => document.querySelector(selector);
  let doc, rows, dirty = false, preferences, referenceTokens = new Map();
  const setDirty = value => { dirty=value;ctx.onDirty?.(value); };
  const kindName = () => ({ purchase:'采购入库单', sale:'销售出库单', issue:'施工领料单', other_in:'其他入库单', other_out:'其他出库单' }[doc.type]);
  const material = row => getData().materials.find(m => m.id === row.material_id);
  const mainUnit = row => row.main_unit || material(row)?.unit;
  const units = row => [...new Set([...(material(row)?.units || [material(row)?.unit]), row.unit, row.price_unit].filter(Boolean))];
  const textOptions = (values, value) => '<option value="">请选择</option>' + values.map(v => `<option ${v === value?'selected':''} value="${esc(v)}">${esc(v)}</option>`).join('');
  const configKey = () => 'jxc-columns-v2:' + (getData().account?.id||'legacy') + ':' + getData().username + ':' + doc.type;
  const defaults = () => columns.map(([key,label,width,hidden]) => ({key,width,visible:!hidden}));
  const settings = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(configKey()));
      if (Array.isArray(saved) && saved.length === columns.length && new Set(saved.map(c=>c.key)).size === columns.length && saved.every(c=>columns.some(x=>x[0]===c.key)))
        return saved.map(c=>({key:c.key,visible:!!c.visible,width:Math.min(800,Math.max(80,Number(c.width)||120))}));
    } catch { /* Use defaults when browser storage is unavailable. */ }
    return defaults();
  };
  const trade = () => ['purchase','sale'].includes(doc.type);
  const costOut = () => ['issue','other_out'].includes(doc.type);
  const other = () => ['other_in','other_out'].includes(doc.type);
  const columnLabel = key => key==='quantity' ? ({purchase:'实收数量',sale:'销售数量',issue:'领用数量',other_in:'入库数量',other_out:'出库数量'}[doc.type]) : doc.type==='other_in' && key==='net_price' ? '实际成本单价' : doc.type==='other_in' && key==='net' ? '入库成本金额' : columns.find(c=>c[0]===key)?.[1]||key;
  const applicable = key => costOut() ? !['price_unit','pricing_factor','pricing_quantity','net_price','tax_rate','gross_price','net','tax','gross'].includes(key) : doc.type==='other_in' ? !['tax_rate','gross_price','tax','gross'].includes(key) : true;
  const visible = () => preferences.filter(c=>applicable(c.key) && (c.visible || c.key==='name' || c.key==='quantity' || c.key==='unit' ||
    c.key==='factor' && rows.some(r=>r.unit && r.unit!==mainUnit(r)) ||
    c.key==='pricing_factor' && rows.some(r=>r.price_unit && r.price_unit!==r.unit && r.price_unit!==mainUnit(r))));
  const headField = (label,key,value='',extra='') => `<label>${esc(label)}<input name="${key}" value="${esc(value)}" ${extra}></label>`;
  // ID and display labels are kept separate; no replacement of escaped option values.
  const headSelect = (label,key,items,value) => `<label>${esc(label)}<select name="${key}" required><option value="">请选择</option>${items.map(x=>`<option value="${esc(x.id)}" ${x.id===value?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>`;
  function collectHead() {
    const form = $('#document-form'); if (!form) return;
    for (const element of form.querySelectorAll('.entry-head [name]')) doc[element.name] = element.value;
  }
  function input(key,row,index,extra='') {
    const label=columnLabel(key);
    return `<input data-key="${key}" data-row="${index}" aria-label="第${index+1}行${esc(label)}" value="${esc(row[key]??'')}" ${extra}>`;
  }
  function cell(key,row,index) {
    const m=material(row);
    if(key==='name')return `<button type="button" class="material-cell" data-pick="${index}">${esc(row.name || m?.name || '点击选择或新增材料')} <span>⌄</span></button>`;
    if(['code','spec'].includes(key))return `<span class="locked-cell" title="从材料档案带出，单据内不可修改">${esc(row[key]??m?.[key]??'—')}</span>`;
    if(key==='category')return `<span class="locked-cell">${esc(row.category_name??getData().categories.find(c=>c.id===(row.category_id||m?.category_id))?.name??'—')}</span>`;
    if(['unit','price_unit'].includes(key))return `<select data-key="${key}" data-row="${index}" aria-label="第${index+1}行${key==='unit'?'数量单位':'计价单位'}" required>${textOptions(units(row),row[key])}</select>`;
    if(['quantity','net_price','tax_rate','factor','pricing_factor'].includes(key))return input(key,row,index,'inputmode="decimal" autocomplete="off" required');
    if(key==='remark')return input(key,row,index);
    return `<span class="calculated" data-result="${key}" data-row="${index}">—</span>`;
  }
  function drawLines() {
    const shown=visible();
    $('#entry-table').innerHTML=`<table class="entry-table"><colgroup><col style="width:44px"><col style="width:104px">${shown.map(c=>`<col style="width:${c.width}px">`).join('')}</colgroup><thead><tr><th>序号</th><th>操作</th>${shown.map(c=>`<th>${esc(columnLabel(c.key))}</th>`).join('')}</tr></thead><tbody>${rows.map((r,i)=>`<tr data-line="${i}"><td>${i+1}</td><td><button type="button" class="link" data-extra="${i}" aria-label="第${i+1}行辅助计量及批次">⋯</button>${!trade()?'':`<button type="button" class="link" data-price="${i}" aria-label="第${i+1}行参考价格">价</button>`}<button type="button" class="link danger" data-remove="${i}" aria-label="移除第${i+1}行">×</button></td>${shown.map(c=>`<td>${cell(c.key,r,i)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const grid=$('#entry-table .entry-table');
    for(const [selector,label,title] of [['[data-extra]','辅助计量','填写辅助单位、数量及批次'],['[data-price]','参考价格','查询本单位历史成交价格'],['[data-remove]','删除','删除这一行材料']]){
      grid.querySelectorAll(selector).forEach(button=>{button.textContent=label;button.title=title;});
    }
    let fixed=[44,184];
    try{const saved=JSON.parse(localStorage.getItem(configKey()+':fixed'));if(Array.isArray(saved)&&saved.length===2)fixed=saved.map((w,i)=>Math.min(800,Math.max(i?80:44,Number(w)||fixed[i])));}catch{}
    const allColumns=[{key:'sequence',width:fixed[0],fixed:true},{key:'actions',width:fixed[1],fixed:true},...shown];
    const apply=()=>{
      allColumns.forEach((c,i)=>grid.querySelectorAll('col')[i].style.width=c.width+'px');
      grid.style.width=allColumns.reduce((sum,c)=>sum+c.width,0)+'px';
      grid.style.setProperty('--entry-sequence-width',allColumns[0].width+'px');
    };apply();
    allColumns.forEach((column,index)=>{
      const header=grid.tHead.rows[0].cells[index],handle=document.createElement('span');
      handle.className='column-resizer';handle.title='按住拖动调整列宽';handle.setAttribute('aria-label',columnLabel(column.key)+'列宽');
      header.title=columnLabel(column.key);header.append(handle);
      handle.onpointerdown=event=>{
        if(event.button!==0)return;event.preventDefault();event.stopPropagation();
        const start=event.clientX,initial=column.width,key=configKey();
        handle.setPointerCapture(event.pointerId);grid.classList.add('resizing-columns');
        handle.onpointermove=move=>{
          column.width=Math.min(800,Math.max(index===0?44:80,initial+move.clientX-start));apply();
        };
        const finish=()=>{
          handle.onpointermove=null;handle.onpointerup=null;handle.onpointercancel=null;grid.classList.remove('resizing-columns');
          try{
            if(column.fixed)localStorage.setItem(key+':fixed',JSON.stringify(allColumns.slice(0,2).map(c=>c.width)));
            else{const config=settings();config.find(c=>c.key===column.key).width=column.width;localStorage.setItem(key,JSON.stringify(config));}
          }catch{toast('当前浏览器无法记住列宽，本次调整仍然有效');}
        };
        handle.onpointerup=finish;handle.onpointercancel=finish;
      };
    });
    calculate();
  }
  function calculate() {
    let net=0n,tax=0n,gross=0n,complete=0; const quantities=new Map(),auxiliary=new Map();
    rows.forEach((row,index)=>{
      let result={}; let error='';
      try { if(!material(row))throw new Error('请选择材料'); result=calculateLine(row,mainUnit(row),costOut()); complete++;
        if(!costOut()){net+=decimal(result.net);tax+=decimal(result.tax);gross+=decimal(result.gross);}
        quantities.set(row.unit,(quantities.get(row.unit)||0n)+decimal(row.quantity));
        for(const measure of row.measurements||[])auxiliary.set(measure.unit,(auxiliary.get(measure.unit)||0n)+decimal(measure.quantity));
      } catch(e){error=e.message;}
      const tr=$(`#entry-table tr[data-line="${index}"]`); if(!tr)return;
      tr.title=error; tr.classList.toggle('incomplete-line',!!error);
      tr.querySelectorAll('[data-result]').forEach(output=>{
        const key=output.dataset.result;output.textContent=result[key]===undefined?'—':format(result[key],key==='pricing_quantity'?'quantity':key==='gross_price'?'price':'amount');
      });
    });
    const count=rows.length; const amountText=costOut()?'出库成本按项目平均成本核算；缺少依据的部分标记待核算。':doc.type==='other_in'?`入库成本 <strong>${format(raw(net))}</strong>`:`不含税金额 <strong>${format(raw(net))}</strong><span>税额 <strong>${format(raw(tax))}</strong></span><span>含税金额 <strong>${format(raw(gross))}</strong></span>`;
    $('#entry-total').innerHTML=`<div>合计 <span class="muted">${complete}/${count} 行已完整填写${complete<count?'，合计仅包含完整行':''}</span></div><div class="quantity-totals">${[...quantities].map(([u,q])=>`${format(raw(q),'quantity')} ${esc(u)}`).join('　')||'—'}${auxiliary.size?`<div class="small muted">辅助计量：${[...auxiliary].map(([u,q])=>`${format(raw(q),'quantity')} ${esc(u)}`).join('　')}</div>`:''}</div><div class="amount-totals">${amountText}</div>`;
  }
  async function fillReference(index) {
    const row=rows[index]; const m=material(row);
    if(!m||!trade())return;
    const token={};referenceTokens.set(row,token);
    const params=new URLSearchParams({material:m.id,type:doc.type,unit:row.price_unit||'',project:doc.project_id,company:doc.company_id||'',party:doc.party||'',date:doc.date||'',exclude:doc.id||''});
    const data=await api('/api/v1/reference-price?'+params);
    if(referenceTokens.get(row)!==token || !rows.includes(row))return;
    row.net_price=data.price;row.reference_source=data.source;drawLines();
  }
  async function picker(index) {
    collectHead();await reloadData();
    if(!doc.project_id){toast('请先选择所属项目');return;}
    modal('选择项目材料',`<div class="toolbar"><input id="pick-query" type="search" placeholder="编号、名称或规格" aria-label="搜索项目材料"><button type="button" id="pick-new" class="primary">＋ 新增材料</button></div><p class="small muted">只显示当前项目的启用材料。规格等在档案维护。</p><div id="pick-results"></div>`,'<button data-action="close-modal">取消</button>');
    const show = () => {
      const q=$('#pick-query').value.trim().toLowerCase();
      const list=getData().materials.filter(m=>m.project_id===doc.project_id&&m.active!==false&&`${m.code} ${m.name} ${m.spec}`.toLowerCase().includes(q));
      $('#pick-results').innerHTML=`<div class="table-wrap"><table><thead><tr><th>编号</th><th>名称</th><th>规格</th><th>可选单位</th><th>操作</th></tr></thead><tbody>${list.map(m=>`<tr><td>${esc(m.code)}</td><td>${esc(m.name)}</td><td>${esc(m.spec)}</td><td>${esc((m.units||[m.unit]).join('、'))}</td><td><button class="link" type="button" data-material="${esc(m.id)}">选用</button></td></tr>`).join('')||'<tr><td colspan="5" class="empty">没有匹配材料，可点击“新增材料”建立档案。</td></tr>'}</tbody></table></div>`;
      $('#pick-results').onclick=async event=>{
        const button=event.target.closest('[data-material]');if(!button)return;
        const m=getData().materials.find(x=>x.id===button.dataset.material);await choose(m,index);
      };
    };
    async function choose(m,rowIndex) {
      rows[rowIndex]={material_id:m.id,code:m.code,name:m.name,spec:m.spec,category_id:m.category_id,
        category_name:getData().categories.find(c=>c.id===m.category_id)?.name,main_unit:m.unit,
        quantity:'',unit:m.unit,price_unit:m.unit,factor:'1',pricing_factor:'1',net_price:'',
        tax_rate:other()?'0':(doc.type==='purchase'?m.purchase_tax:m.sale_tax)??'',measurements:[]};
      setDirty(true);$('#modal').close();drawLines();
      try{await fillReference(rowIndex);}catch(e){toast(e.message);}
    }
    $('#pick-query').oninput=show;$('#pick-new').onclick=()=>materialEditor(undefined,{project_id:doc.project_id,onSaved:async m=>{await reloadData();await choose(m,index);}});show();$('#pick-query').focus();
  }
  async function priceHistory(index) {
    collectHead();const row=rows[index],m=material(row);if(!m){toast('请先选择材料');return;}
    const params=new URLSearchParams({material:m.id,type:doc.type,unit:row.price_unit||'',project:doc.project_id,company:doc.company_id||'',party:doc.party||'',date:doc.date||'',exclude:doc.id||''});
    const result=await api('/api/v1/reference-price?'+params);
    modal('本单位历史成交价格',`<p>${esc(row.name||m.name)} · ${esc(row.price_unit)} · ${esc(doc.party||'尚未填写往来单位')}</p><p class="small muted">只匹配同公司、同项目、同往来单位、同材料及同计价单位；不使用未确认主体的历史导出档案自动带价。</p><p>建议不含税单价：<strong>${esc(result.price===''?'暂无':result.price)}</strong>（${esc(result.source)}）</p><div class="table-wrap"><table><thead><tr><th>日期</th><th>单号</th><th>不含税单价</th></tr></thead><tbody>${result.history.map(x=>`<tr><td>${esc(x.date)}</td><td>${esc(x.number)}</td><td>${esc(x.price)}</td></tr>`).join('')||'<tr><td colspan="3" class="empty">暂无匹配的新业务成交记录</td></tr>'}</tbody></table></div>`,'<button data-action="close-modal">关闭</button>'+ (result.price!==''?'<button id="apply-reference" class="primary">采用建议价</button>':''));
    if($('#apply-reference'))$('#apply-reference').onclick=()=>{referenceTokens.delete(row);row.net_price=result.price;setDirty(true);$('#modal').close();drawLines();};
  }
  function extra(index) {
    const row=rows[index];const m=material(row);if(!m){toast('请先选择材料');return;}
    modal('辅助计量与选填信息',`<form id="extra-form"><p class="small muted">${esc(row.name||m.name)} · 主要库存单位：${esc(mainUnit(row))}。填写本次实际数量与系数，不预设固定换算。</p><div class="form-grid">${[0,1,2].map(i=>headField('辅助数量 '+(i+1),'aux_q_'+i,row.measurements?.[i]?.quantity||'','inputmode="decimal"')+`<label>辅助单位 ${i+1}<select name="aux_u_${i}">${textOptions(units(row),row.measurements?.[i]?.unit||'')}</select></label>`).join('')}${headField('批次号','batch',row.batch)}${headField('生产日期','production_date',row.production_date,'type="date"')}${headField('到期日期','expiry_date',row.expiry_date,'type="date"')}</div></form>`,'<button data-action="close-modal">取消</button><button id="save-extra" class="primary">保存选填信息</button>');
    $('#save-extra').onclick=()=>{
      const data=Object.fromEntries(new FormData($('#extra-form')));
      try{
        const measurements=[0,1,2].map(i=>({quantity:data['aux_q_'+i],unit:data['aux_u_'+i]})).filter(x=>x.quantity!==''||x.unit!=='');
        measurements.forEach(x=>{if(!x.unit)throw new Error('请选择辅助单位');decimal(x.quantity);});
        row.measurements=measurements;
        for(const key of ['batch','production_date','expiry_date'])row[key]=data[key];
        setDirty(true);$('#modal').close();drawLines();
      }catch(e){$('#modal-error').textContent=e.message;}
    };
  }
  function columnSettings() {
    let draft=structuredClone(preferences);
    modal('明细列设置','<div id="column-options"></div>','<button id="reset-columns">恢复默认</button><button data-action="close-modal">取消</button><button id="save-columns" class="primary">保存设置</button>');
    const draw=()=>{
      $('#column-options').innerHTML=`<p class="small muted">材料、数量和单位始终显示；需要折算时系数列自动显示。设置按账号与单据类型保存。</p>${draft.map((c,i)=>applicable(c.key)?`<div class="column-option"><label class="checkbox-label"><input type="checkbox" data-visible="${i}" ${c.visible?'checked':''} ${['name','quantity','unit'].includes(c.key)?'disabled':''}>${esc(columns.find(x=>x[0]===c.key)[1])}</label><label>列宽<input type="number" min="80" max="800" data-width="${i}" value="${c.width}"></label><button data-up="${i}" ${i===0?'disabled':''}>上移</button><button data-down="${i}" ${i===draft.length-1?'disabled':''}>下移</button></div>`:'').join('')}`;
      $('#column-options').onchange=e=>{if(e.target.dataset.visible!==undefined)draft[Number(e.target.dataset.visible)].visible=e.target.checked;if(e.target.dataset.width!==undefined)draft[Number(e.target.dataset.width)].width=Math.min(800,Math.max(80,Number(e.target.value)||120));};
      $('#column-options').onclick=e=>{const up=e.target.dataset.up,down=e.target.dataset.down;if(up===undefined&&down===undefined)return;const i=Number(up??down),j=i+(up!==undefined?-1:1);[draft[i],draft[j]]=[draft[j],draft[i]];draw();};
    };
    $('#reset-columns').onclick=()=>{draft=defaults();draw();};
    $('#save-columns').onclick=()=>{preferences=draft;try{localStorage.setItem(configKey(),JSON.stringify(draft));}catch{toast('浏览器未允许保存偏好，本次仍生效');}$('#modal').close();drawLines();};draw();
  }
  async function submit(status) {
    collectHead();const form=$('#document-form');if(!form.reportValidity())return;
    $('#entry-error').textContent='';
    try {
      if(!rows.length)throw new Error('至少添加一行材料');
      for(const [i,row] of rows.entries()){
        if(!material(row))throw new Error(`第 ${i+1} 行请选择材料`);
        try{calculateLine(row,mainUnit(row),costOut());}catch(e){throw new Error(`第 ${i+1} 行：${e.message}`);}
      }
      $('#save-draft')?.setAttribute('disabled','');$('#post-document').disabled=true;
      let inlineInvoice=doc.inline_invoice;
      if($('#inline-invoice-enabled')){
        if($('#inline-invoice-enabled').checked){
          const attachments=(doc.inline_invoice?.attachments||[]).filter(f=>!document.querySelector(`[data-remove-inline="${f.id}"]`)?.checked).map(f=>({id:f.id}));
          for(const file of $('#inline-invoice-files').files){
            if(file.size>5*1024*1024)throw new Error('单个附件不能超过5 MB');
            const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));attachments.push({name:file.name,data:btoa(binary)});
          }
          inlineInvoice={number:$('#inline-invoice-number').value,amount:$('#inline-invoice-amount').value,tax_rate:$('#inline-invoice-rate').value,attachments};
        }else inlineInvoice=null;
      }
      const result=await api('/api/v1/documents',{...doc,inline_invoice:inlineInvoice,invoice_required:!trade()?null:doc.invoice_required===''?null:doc.invoice_required===true||doc.invoice_required==='true',status,lines:rows});
      setDirty(false);await reloadData();toast(status==='draft'?'草稿已保存':'已过账，库存与成本已更新');await finish(result.type);
    }catch(e){$('#entry-error').textContent=e.message;}
    finally{$('#save-draft')?.removeAttribute('disabled');if($('#post-document'))$('#post-document').disabled=false;}
  }
  async function open(existing,forcedType='purchase') {
    doc=structuredClone(existing||{type:forcedType,date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),project_id:getData().projects[0]?.id||'',company_id:getData().companies.find(x=>x.active!==false)?.id||'',invoice_required:'',lines:[{}]});
    rows=doc.lines.map(x=>structuredClone(x));setDirty(false);preferences=settings();referenceTokens=new Map();
    $('#content').innerHTML=`<section class="document-page"><div class="document-title"><div><span class="small muted">${esc(doc.number||'编号将在保存时自动生成')}</span><h1>${kindName()}</h1></div><div class="btns"><button id="entry-columns" type="button">明细列设置</button><button id="entry-cancel" type="button">返回列表</button></div></div><form id="document-form"><div class="entry-head form-grid">${headSelect('本方公司 *','company_id',getData().companies.filter(x=>x.active!==false||x.id===doc.company_id),doc.company_id)}${headSelect('所属项目 *','project_id',getData().projects,doc.project_id)}<label>收发仓库<input id="entry-warehouse" value="${esc(getData().projects.find(x=>x.id===doc.project_id)?.warehouse_name||'项目仓库')}" readonly></label>${headField('业务日期 *','date',doc.date,'type="date" required')}${trade()?headField(doc.type==='purchase'?'供应商 *':'客户 *','party',doc.party,'required list="party-list"')+`<label>开票需求 *<select name="invoice_required" required><option value="">请选择</option><option value="true" ${doc.invoice_required===true?'selected':''}>需要发票</option><option value="false" ${doc.invoice_required===false?'selected':''}>不需发票</option></select></label>`:doc.type==='issue'?headField('领用班组／分包单位','team',doc.team)+headField('施工部位／用途','location',doc.location):''}${headField('经手人','agent',doc.agent,'list="person-list"')}${headField('材料员','handler',doc.handler,'list="person-list"')}${headField(doc.type==='issue'?'领料人':'收货人','receiver',doc.receiver,'list="person-list"')}${headField(other()?'出入库原因 *':'摘要','summary',doc.summary,other()?'required':'')}${doc.type==='sale'?headField('收货电话','phone',doc.phone)+headField('送货地址','address',doc.address):''}</div><datalist id="party-list"></datalist><datalist id="person-list">${(getData().personnel||[]).filter(p=>p.active).map(p=>`<option value="${esc(p.name)}"></option>`).join('')}</datalist><div class="entry-tools"><button type="button" id="add-line" class="primary">＋ 添加材料行</button><span class="small muted">点击材料名称选择或新增；规格锁定，单位下拉。行首 ⋯ 填辅助计量。</span></div><div id="entry-table" class="entry-table-wrap"></div><div id="entry-total" class="entry-total"></div><details class="entry-notes"><summary>单据备注</summary><textarea id="entry-remark" aria-label="单据备注">${esc(doc.remark||'')}</textarea></details><div class="notice info small">${doc.type==='other_in'?'请填写实际成本单价；真实零成本填 0，不能留空。其他入库不生成应付。':doc.type==='other_out'?'其他出库按平均成本核算，不生成应收；成本不足部分标记待核算。':doc.type==='issue'?'内部领用按项目平均成本计耗用，不产生销售收入和应收。':'本页保存材料及税额；收付款、预收预付抵扣、费用及发票在财务菜单登记。'} 历史档案不参与当前试用库存。</div><div id="entry-error" class="error" role="alert"></div><div class="entry-actions"><span class="small muted">${trade()?'价格均为不含税单价 · ':''}最多 200 行</span><div class="btns">${doc.status==='posted'?'':'<button type="button" id="save-draft">保存草稿</button>'}<button type="button" id="post-document" class="primary">${doc.status==='posted'?'保存修改并重算':'保存并过账'}</button></div></div></form></section>`;
    const form=$('#document-form');form.onsubmit=e=>e.preventDefault();
    if(trade()&&(getData().role==='superadmin'||getData().permissions?.includes('finance'))){
      const invoice=doc.inline_invoice;
      form.querySelector('.entry-actions').insertAdjacentHTML('beforebegin',`<section class="panel"><label><input type="checkbox" id="inline-invoice-enabled" ${invoice?'checked':''}>随单填写发票</label><div id="inline-invoice-fields" class="form-grid"><label>发票号码<input id="inline-invoice-number" value="${esc(invoice?.number||'')}"></label><label>发票含税金额<input id="inline-invoice-amount" inputmode="decimal" value="${esc(invoice?.amount||'')}"></label><label>发票税率 %<input id="inline-invoice-rate" inputmode="decimal" value="${esc(invoice?.tax_rate??'')}"></label><label>附件（PDF、PNG、JPG）<input type="file" multiple accept=".pdf,.png,.jpg,.jpeg" id="inline-invoice-files"></label>${(invoice?.attachments||[]).map(f=>`<label>${esc(f.name)} <input type="checkbox" data-remove-inline="${esc(f.id)}">移除</label>`).join('')}</div><p>草稿保留发票；过账时同步登记。金额和税率不改变材料价格。</p></section>`);
      const toggle=()=>{const enabled=$('#inline-invoice-enabled').checked;$('#inline-invoice-fields').hidden=!enabled;for(const input of document.querySelectorAll('#inline-invoice-fields input')){input.disabled=!enabled;input.required=enabled&&['inline-invoice-number','inline-invoice-amount','inline-invoice-rate'].includes(input.id);}};
      $('#inline-invoice-enabled').onchange=()=>{toggle();setDirty(true);};$('#inline-invoice-fields').oninput=()=>setDirty(true);toggle();
    }
    form.querySelector('.entry-head').insertAdjacentHTML('beforeend',headSelect?`<label>合同编号<input name="contract_number" value="${esc(doc.contract_ref?.number||'')}"></label><label>合同名称<input name="contract_title" value="${esc(doc.contract_ref?.title||'')}"></label><label>OA合同ID<input name="oa_contract_id" value="${esc(doc.contract_ref?.external_id||'')}"></label><label>OA合同地址<input name="oa_contract_url" value="${esc(doc.contract_ref?.url||'')}"></label>`:'');
    form.querySelector('.entry-head').oninput=e=>{setDirty(true);referenceTokens.clear();if(e.target.name!=='project_id')collectHead();};
    form.querySelector('.entry-head').onchange=async e=>{
      if(e.target.name==='project_id'){
        if(rows.some(r=>r.material_id)&&!await ctx.confirm('更换项目需要清空当前材料明细，继续？')){e.target.value=doc.project_id;return;}
        doc.project_id=e.target.value;rows=[{}];$('#entry-warehouse').value=getData().projects.find(x=>x.id===doc.project_id)?.warehouse_name||'';drawLines();
      }
      collectHead();setDirty(true);
      // Party/date/company changes do not overwrite a price already typed by the user.
      if(['party','company_id','date'].includes(e.target.name))$('#entry-error').textContent='往来单位、日期或公司已变更；需重新带价时，使用材料行的“参考价格”入口。';
    };
    $('#entry-table').oninput=e=>{
      const {row:index,key}=e.target.dataset;if(index===undefined||!key||e.target.tagName==='SELECT')return;
      const row=rows[Number(index)];row[key]=e.target.value;referenceTokens.delete(row);setDirty(true);calculate();
    };
    $('#entry-table').onchange=async e=>{
      const {row:index,key}=e.target.dataset;if(index===undefined||!key||e.target.tagName!=='SELECT')return;
      const row=rows[Number(index)];const previous=row[key];row[key]=e.target.value;setDirty(true);
      if(key==='unit'){
        row.factor=row.unit===mainUnit(row)?'1':'';
        if(row.price_unit===previous)row.price_unit=row.unit;
      }
      row.pricing_factor=row.price_unit===row.unit?'1':row.price_unit===mainUnit(row)?row.factor:'';drawLines();
      try{await fillReference(Number(index));}catch(error){toast(error.message);}
    };
    $('#entry-table').onclick=async e=>{
      const button=e.target.closest('button');if(!button)return;
      if(button.dataset.pick!==undefined)await picker(Number(button.dataset.pick));
      if(button.dataset.remove!==undefined){rows.splice(Number(button.dataset.remove),1);setDirty(true);drawLines();}
      if(button.dataset.extra!==undefined)extra(Number(button.dataset.extra));
      if(button.dataset.price!==undefined)await priceHistory(Number(button.dataset.price));
    };
    $('#entry-remark').oninput=e=>{doc.remark=e.target.value;setDirty(true);};
    $('#entry-columns').onclick=columnSettings;
    $('#entry-cancel').onclick=async()=>{if(await canLeave()){setDirty(false);await finish(doc.type);}};
    $('#add-line').onclick=()=>{if(rows.length>=200){toast('最多添加 200 行');return;}rows.push({});setDirty(true);drawLines();};
    if($('#save-draft'))$('#save-draft').onclick=()=>submit('draft');$('#post-document').onclick=()=>submit('posted');drawLines();
    if(trade())try{
      const {parties}=await api('/api/v1/party-directory');
      const role=doc.type==='purchase'?'supplier':'customer';
      const names=new Set(parties.filter(p=>p.active&&p.roles.includes(role)).map(p=>p.name));
      if($('#party-list'))$('#party-list').innerHTML=[...names].map(name=>`<option value="${esc(name)}"></option>`).join('');
    }catch{/* The document still accepts manually entered names. */}
  }
  const canLeave=()=>!dirty||ctx.confirm('当前单据尚未保存，确定离开并放弃本次修改？');
  window.addEventListener('beforeunload',event=>{if(ctx.guardUnload!==false&&dirty){event.preventDefault();event.returnValue='';}});
  return {open,canLeave,discard(){setDirty(false);}};
}


