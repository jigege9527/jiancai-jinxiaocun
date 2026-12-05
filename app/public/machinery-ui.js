const titles={assets:'机械档案',rentals:'机械租赁与进退场',logs:'机械台班登记',settlements:'机械费用结算',payments:'机械付款',funds:'机械押金与预付款',expenses:'机械维修与油耗'};
const states={active:'在用 / 在租',draft:'草稿',confirmed:'已确认',closed:'已退场',posted:'已过账',voided:'已作废'};
export function createMachineryUI(ctx){
  const {api,esc,table,heading,formModal,modal,field,selectField,format,nameOf,localDate,refresh,notify,confirm}=ctx;
  let data,view;const $=selector=>document.querySelector(selector);
  const fundLabels={deposit:'付押金',advance:'付预付款',offset:'抵扣结算',refund:'押金 / 预付款退回'};
  const parseStops=value=>String(value??'').trim()?String(value).split(/\n/).map(s=>{const parts=s.trim().split(/\s*~\s*/);return {from:parts[0],to:parts[0]===parts[1]?parts[0]:parts[1]??parts[0]};}):[];
  const can=key=>ctx.data().role==='superadmin'||ctx.data().permissions.includes(key);
  const permission=kind=>({assets:'machine',rentals:'machine',logs:'machine_log',settlements:'machine_settle',payments:'finance',funds:'finance',expenses:'finance'}[kind]);
  const choices=(rows,value,label)=>'<option value="">请选择</option>'+rows.map(row=>`<option value="${esc(row.id)}" ${row.id===value?'selected':''}>${esc(label(row))}</option>`).join('');
  const stateSelect=(values,current)=>`<label>保存方式<select name="status">${values.map(value=>`<option value="${value}" ${value===current?'selected':''} ${!can('post')&&value!=='draft'?'disabled':''}>${states[value]}</option>`).join('')}</select></label>`;
  async function load(){data=await api('/api/v1/machinery');}
  async function render(content,kind){
    view=kind;await load();
    content.innerHTML=heading(titles[kind],'机械档案 → 生效租赁 → 确认台班 → 结算过账 → 分次付款',
      can(permission(kind))?`<button class="primary" data-action="new-machine" data-kind="${kind}">＋ 新增${titles[kind]}</button>`:'')+
      '<div class="notice info">支持确认台班数量计费，或按天、月自动折算。自动租赁直接做期间结算，不再重复录入台班费用。结算付款同步财务付款及应付，不能重复录入普通付款单。</div>'+
      `<form id="machinery-filter" class="panel form-grid">${selectField('项目','project',ctx.data().projects,'')}${field('日期起','from','','type="date"')}${field('日期止','to','','type="date"')}${field('出租方','party')}${field('机械编号 / 名称 / 单号','keyword')}<label>状态<select name="status"><option value="">全部有效记录</option>${Object.entries(states).map(([key,label])=>`<option value="${key}">${esc(label)}</option>`).join('')}</select></label><div class="btns"><button class="primary" type="submit">查询</button>${kind==='logs'&&can('export')?'<button type="button" id="export-machinery">导出台班</button>':''}</div></form><div id="machinery-results"></div>`;
    const draw=()=>{
      const filters=Object.fromEntries(new FormData($('#machinery-filter')));ctx.filters[kind]=filters;
      if(filters.from&&filters.to&&filters.from>filters.to){$('#machinery-results').textContent='开始日期不能晚于结束日期';return;}
      const rows=data[kind].filter(row=>(filters.status?row.status===filters.status:row.status!=='voided')&&(!filters.project||row.project_id===filters.project)&&(!filters.from||row.date>=filters.from)&&(!filters.to||row.date<=filters.to)&&(!filters.party||String(row.party||row.owner||'').includes(filters.party))&&(!filters.keyword||[row.number,row.asset_name,row.name,row.asset_code,row.code].some(value=>String(value||'').includes(filters.keyword))));
      const columns=kind==='assets'?['编号','机械','型号 / 车牌','所属项目','所有人 / 联系人','状态']:kind==='rentals'?['单号','机械','项目','出租方','进场 / 退场','计费单位 / 单价','状态']:kind==='logs'?['单号 / 日期','机械 / 项目','出租方','班次','工作量','含税费用','状态']:kind==='settlements'?['单号 / 日期','机械 / 项目','出租方','结算期间','工作量','含税结算','已付 / 抵扣','未付','状态']:['单号 / 日期','机械 / 项目','出租方','金额','资金账户','状态'];
      const values=row=>kind==='assets'?[esc(row.code),esc(row.name),esc([row.model,row.plate].filter(Boolean).join(' / ')),esc(nameOf('projects',row.project_id)),esc([row.owner,row.contact,row.phone].filter(Boolean).join(' / ')),row.enabled?'启用':'停用']:
        kind==='rentals'?[esc(row.number),esc(row.asset_name),esc(nameOf('projects',row.project_id)),esc(row.party),esc(row.start+' / '+(row.end||'未定')),esc(row.unit)+' / '+format(row.rate),esc(states[row.status])]:
        kind==='logs'?[esc(row.number)+'<br>'+esc(row.date),esc(row.asset_name)+'<br>'+esc(nameOf('projects',row.project_id)),esc(row.party),esc(row.slot),esc(row.quantity+' '+row.unit),format(row.gross),esc(states[row.status])]:
        kind==='settlements'?[esc(row.number)+'<br>'+esc(row.date),esc(row.asset_name)+'<br>'+esc(nameOf('projects',row.project_id)),esc(row.party),esc(row.from+' 至 '+row.to),esc(row.quantity+' '+row.unit),format(row.gross),format(row.paid),format(row.balance),esc(states[row.status])]:
        [esc(row.number)+'<br>'+esc(row.date),esc(row.asset_name)+'<br>'+esc(nameOf('projects',row.project_id)),esc(row.party),format(row.amount),esc(row.account),esc(states[row.status])];
      $('#machinery-results').innerHTML=`<p class="small muted">共 ${rows.length} 条</p>${kind==='settlements'?`<div class="notice">筛选结果已过账含税结算：${format(rows.filter(row=>row.status==='posted').reduce((sum,row)=>sum+Number(row.gross),0))}；当前未付：${format(rows.filter(row=>row.status==='posted').reduce((sum,row)=>sum+Number(row.balance),0))}</div>`:''}<section class="panel flush">${table([...columns,...(kind==='funds'?['资金类型','来源剩余']:[]),'操作'],rows.map(row=>[...values(row),...(kind==='funds'?[esc(fundLabels[row.operation]),format(row.remaining)]:[]),`<button class="link" data-action="view-machine" data-kind="${kind}" data-id="${esc(row.id)}">查看</button>${editable(kind,row)?`<button class="link" data-action="edit-machine" data-kind="${kind}" data-id="${esc(row.id)}">${kind==='rentals'&&row.status==='active'?'办理退场 / 编辑':'编辑 / 确认'}</button>`:''}`]))}</section>`;
    };
    for(const [key,value]of Object.entries(ctx.filters[kind]||{}))if($('#machinery-filter').elements[key])$('#machinery-filter').elements[key].value=value;
    $('#machinery-filter').onsubmit=event=>{event.preventDefault();draw();};
    if($('#export-machinery'))$('#export-machinery').onclick=async()=>{
      const filters=Object.fromEntries(new FormData($('#machinery-filter')));
      await ctx.download('/api/v1/machinery/export?'+new URLSearchParams(filters),'机械台班-'+localDate()+'.csv');
    };
    draw();
  }
  function editable(kind,row){return can(permission(kind))&&row.status!=='voided'&&kind!=='expenses'&&kind!=='funds'&&kind!=='payments'&&!(kind==='settlements'&&row.status==='posted')&&!(kind==='logs'&&row.status==='confirmed')&&
    (ctx.data().role!=='clerk'||row.status==='draft'&&row.created_by_id===ctx.data().user_id);}
  async function edit(kind,id){
    await load();const row=id?data[kind].find(row=>row.id===id):{};if(!row)throw new Error('记录不存在');
    let content=field('记录日期 *','date',row.date||localDate(),'type="date" required');
    if(kind==='assets')content+=selectField('所属项目 *','project_id',ctx.data().projects,row.project_id,'required')+field('机械编号 *','code',row.code,'required')+field('机械名称 *','name',row.name,'required')+field('规格型号','model',row.model)+field('车牌 / 设备号','plate',row.plate)+field('所有人','owner',row.owner)+field('联系人','contact',row.contact)+field('联系电话','phone',row.phone)+`<label>状态<select name="enabled"><option value="true">启用</option><option value="false" ${row.enabled===false?'selected':''}>停用</option></select></label>`;
    if(kind==='rentals')content+=`<label>机械 *<select name="asset_id" required>${choices(data.assets.filter(asset=>asset.status!=='voided'&&(asset.enabled||asset.id===row.asset_id)),row.asset_id,asset=>asset.code+' · '+asset.name+' · '+nameOf('projects',asset.project_id))}</select></label>`+field('出租方 *','party',row.party,'required')+field('合同号','contract_number',row.contract_number)+field('进场日期 *','start',row.start||localDate(),'type="date" required')+field('退场日期','end',row.end,'type="date"')+`<label>计费单位<select name="unit">${['台班','小时','天','月'].map(unit=>`<option ${row.unit===unit?'selected':''}>${unit}</option>`).join('')}</select></label>`+field('不含税单价 *','rate',row.rate??'','required inputmode="decimal"')+field('税率 % *','tax_rate',row.tax_rate??'0','required inputmode="decimal"')+stateSelect(row.status&&row.status!=='draft'?['active','closed']:['draft','active'],row.status||'draft');
    if(['logs','settlements'].includes(kind))content+=`<label class="wide">租赁 *<select name="rental_id" required>${choices(data.rentals.filter(rental=>['active','closed'].includes(rental.status)||rental.id===row.rental_id),row.rental_id,rental=>rental.number+' · '+rental.asset_name+' · '+rental.party+' · '+rental.unit+'单价 '+rental.rate)}</select></label>`;
    if(kind==='logs')content+=field('班次 / 记录标识 *','slot',row.slot||'白班','required')+field('实际工作量 *','quantity',row.quantity,'required inputmode="decimal"')+field('操作人','operator',row.operator)+field('施工部位','worksite',row.worksite)+field('工作内容','work',row.work)+stateSelect(['draft','confirmed'],row.status||'draft');
    if(kind==='settlements')content+=field('结算期间起 *','from',row.from||localDate().slice(0,8)+'01','type="date" required')+field('结算期间止 *','to',row.to||localDate(),'type="date" required')+stateSelect(['draft','posted'],row.status||'draft');
    if(kind==='rentals')content+=`<label>计费方式<select name="billing_mode"><option value="manual">按确认台班数量</option><option value="calendar" ${row.billing_mode==='calendar'?'selected':''}>按日历自动计费（仅天、月）</option></select></label><label>月租折算<select name="month_basis"><option value="calendar">按自然月实际天数</option><option value="fixed" ${row.month_basis==='fixed'?'selected':''}>按合同固定天数</option></select></label>`+field('合同每月折算天数','month_days',row.month_days??30)+field('每次结算最低计费数量（天 / 月）','minimum',row.minimum??0)+field('停机计费比例 %','standby_rate',row.standby_rate??0);
    if(kind==='settlements')content+=`<label class="wide">停机期间（仅自动计费；每行一个起止日期）<textarea name="stop_ranges">${esc((row.stop_ranges||[]).map(r=>r.from+'~'+r.to).join('\n'))}</textarea></label>`;
    if(kind==='payments')content+=`<label class="wide">机械结算单 *<select name="settlement_id" required>${choices(data.settlements.filter(settlement=>settlement.status==='posted'&&Number(settlement.balance)>0),row.settlement_id,settlement=>settlement.number+' · '+settlement.party+' · 未付 '+settlement.balance)}</select></label>`+field('本次付款 *','amount',row.amount,'required inputmode="decimal"')+field('资金账户 / 支付方式','account',row.account);
    if(kind==='funds')content+=`<label>操作<select name="operation">${Object.keys(fundLabels).map(k=>`<option value="${k}">${fundLabels[k]}</option>`).join('')}</select></label><label>租赁<select name="rental_id">${choices(data.rentals.filter(r=>['active','closed'].includes(r.status)),'',r=>r.number+' '+r.asset_name+' '+r.party)}</select></label><label>原押金 / 预付款<select name="source_id">${choices(data.funds.filter(f=>f.status==='posted'&&Number(f.remaining)>0),'',f=>f.number+' '+fundLabels[f.operation]+' 余额 '+f.remaining)}</select></label><label>抵扣结算单<select name="settlement_id"></select></label>`+field('金额 *','amount','','required inputmode="decimal"')+field('资金账户 / 支付方式','account');
    if(kind==='expenses')content+=`<label>机械<select name="asset_id" required>${choices(data.assets.filter(a=>a.status!=='voided'),'',a=>a.code+' '+a.name)}</select></label><label>费用类型<select name="expense_type"><option value="repair">维修</option><option value="fuel">油耗</option></select></label>`+field('收款方','party')+field('数量（油耗为升，维修为项）','quantity','1','required')+field('不含税单价','rate','','required')+field('税率 %','tax_rate','0','required')+field('资金账户 / 支付方式','account')+field('公里数 / 工作小时','meter')+field('维修或用油说明','work');
    content+=field('备注','remark',row.remark,'maxlength="2000"');
    let logIds;const requestId=crypto.randomUUID();
    formModal((id?'编辑':'新增')+titles[kind],`<div class="form-grid" id="machinery-edit">${content}</div>${kind==='settlements'?'<p class="footer-note">台班租赁汇总已确认工作量；自动租赁按合同和停机期间试算。建议先存草稿核对。</p><div id="machinery-settle-preview"></div>':''}`,body=>api('/api/v1/machinery/'+kind,{...body,id:row.id,revision:row.revision,request_id:requestId,enabled:body.enabled!=='false',log_ids:logIds,stop_ranges:parseStops(body.stop_ranges)}));
    if(kind==='settlements'){
      let generation=0;
      const preview=async()=>{
        const current=++generation;
        const rental=data.rentals.find(r=>r.id===$('#entry-form').elements.rental_id.value);
        if(rental?.billing_mode==='calendar'){
          logIds=undefined;
          try{
            const input=Object.fromEntries(new FormData($('#entry-form')));
            const calculated=await api('/api/v1/machinery/preview',{...input,id:row.id,revision:row.revision,stop_ranges:parseStops(input.stop_ranges)});
            if(current!==generation)return;
            $('#machinery-settle-preview').innerHTML=table(['期间 / 原因','计费数量','单位','不含税','税额','含税'],calculated.lines.map(line=>[esc(line.slot),esc(line.quantity),esc(line.unit),esc(line.net),esc(line.tax),esc(line.gross)]));
          }catch(error){if(current===generation)$('#machinery-settle-preview').textContent=error.message;}
          return;
        }
        const form=$('#entry-form').elements,used=new Set(data.settlements.filter(settlement=>settlement.id!==row.id&&settlement.status==='posted').flatMap(settlement=>settlement.log_ids));
        const selected=data.logs.filter(log=>log.rental_id===form.rental_id.value&&log.status==='confirmed'&&log.date>=form.from.value&&log.date<=form.to.value&&!used.has(log.id));logIds=selected.map(log=>log.id);
        $('#machinery-settle-preview').innerHTML=table(['日期','台班单号','班次','数量','单位','含税费用'],selected.map(log=>[esc(log.date),esc(log.number),esc(log.slot),esc(log.quantity),esc(log.unit),format(log.gross)]));
      };$('#entry-form').onchange=preview;preview();
    }
    if(kind==='payments')$('#entry-form').elements.settlement_id.onchange=()=>{
      const settlement=data.settlements.find(row=>row.id===$('#entry-form').elements.settlement_id.value);if(settlement)$('#entry-form').elements.amount.value=settlement.balance;
    };
    if(kind==='rentals'){
      const form=$('#entry-form').elements;
      const update=()=>{for(const key of ['month_basis','month_days','minimum','standby_rate'])form[key].closest('label').hidden=form.billing_mode.value!=='calendar';};
      form.billing_mode.onchange=update;update();
    }
    if(kind==='funds'){
      const f=$('#entry-form').elements;
      const sync=()=>{
        const consuming=['offset','refund'].includes(f.operation.value),offset=f.operation.value==='offset';
        f.rental_id.closest('label').hidden=consuming;f.rental_id.required=!consuming;
        f.source_id.closest('label').hidden=!consuming;f.source_id.required=consuming;
        f.settlement_id.closest('label').hidden=!offset;f.settlement_id.required=offset;
        const source=data.funds.find(row=>row.id===f.source_id.value),selected=f.settlement_id.value;
        f.settlement_id.innerHTML=choices(data.settlements.filter(s=>s.status==='posted'&&Number(s.balance)>0&&s.rental_id===source?.rental_id),selected,s=>s.number+' 未付 '+s.balance);
      };
      f.operation.onchange=sync;f.source_id.onchange=sync;sync();
    }
    $('#modal').oncancel=async event=>{event.preventDefault();if(await ctx.canClose())$('#modal').close();};
  }
  async function show(kind,id){
    await load();const row=data[kind].find(row=>row.id===id);if(!row)throw new Error('记录不存在或未获授权');
    let body=kind==='funds'?`<p>${esc(fundLabels[row.operation])} · ${esc(row.date)} · ${esc(row.asset_name)} · ${esc(row.party)}</p><p>金额 ${format(row.amount)}；来源剩余 ${format(row.remaining)}；资金账户 ${esc(row.account)}</p><p>来源：${esc(data.funds.find(f=>f.id===row.source_id)?.number||'—')}；结算单：${esc(data.settlements.find(s=>s.id===row.settlement_id)?.number||'—')}</p>`:kind==='settlements'?table(['台班单号','日期','班次','数量','单位','单价','税率 %','含税费用'],row.lines.map(line=>[esc(line.number),esc(line.date),esc(line.slot),esc(line.quantity),esc(line.unit),format(line.rate),esc(line.tax_rate),format(line.gross)]))+`<p>含税结算 ${format(row.gross)}；已付 ${format(row.paid)}；未付 ${format(row.balance)}</p>`:
      table(['项目','机械','出租方 / 所有人','状态'],[[esc(nameOf('projects',row.project_id)),esc(row.asset_name||row.name),esc(row.party||row.owner),esc(states[row.status])]])+
      (kind==='logs'?`<p>${esc(row.date)} ${esc(row.slot)} · ${esc(row.quantity+' '+row.unit)} · 单价 ${format(row.rate)} · 含税费用 ${format(row.gross)}</p><p>操作人：${esc(row.operator)} · 部位：${esc(row.worksite)} · 工作内容：${esc(row.work)}</p>`:kind==='payments'?`<p>付款：${format(row.amount)} · ${esc(row.account)}</p>`:kind==='rentals'?`<p>进场 ${esc(row.start)} · 退场 ${esc(row.end||'未定')} · ${esc(row.unit)}单价 ${format(row.rate)} · 税率 ${esc(row.tax_rate)}%</p>`:`<p>${esc(row.code)} · ${esc(row.model)} · ${esc(row.plate)} · 联系人 ${esc(row.contact)} ${esc(row.phone)}</p>`);
    if(kind==='expenses')body=`<p>${row.expense_type==='fuel'?'油耗':'维修'} · ${esc(row.asset_name)} · ${esc(row.party)}</p><p>${esc(row.quantity)} ${esc(row.unit)} × 不含税单价 ${esc(row.rate)}；税额 ${esc(row.tax)}；实付 ${esc(row.gross)}</p><p>里程 / 工时：${esc(row.meter)}；${esc(row.work)}</p>`;
    modal(titles[kind]+' '+row.number,'<div id="machinery-details">'+body+`<p>备注：${esc(row.remark)}</p></div>`,`<button data-action="close-modal">关闭</button>${kind==='settlements'&&can('print')?`<button data-action="print-machine" data-id="${esc(row.id)}">打印结算单</button>`:''}${editable(kind,row)?`<button data-action="edit-machine" data-kind="${kind}" data-id="${esc(row.id)}">编辑 / 确认</button>`:''}${row.status!=='voided'&&can('delete')&&can(permission(kind))?`<button class="danger" data-action="void-machine" data-kind="${kind}" data-id="${esc(row.id)}">作废</button>`:''}`);
  }
  async function voidRow(kind,id){await load();const row=data[kind].find(row=>row.id===id);if(!row)throw new Error('记录不存在');if(!await confirm('确认作废此机械记录？已关联的台班、结算和付款会检查，不能跳过关联直接作废。'))return;await api('/api/v1/machinery/'+kind,{id,revision:row.revision,date:row.date,void:true});$('#modal').close();await refresh();}
  return {render,edit,show,voidRow};
}




