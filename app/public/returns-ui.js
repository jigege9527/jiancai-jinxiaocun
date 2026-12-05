export function createReturnsUI(ctx){
  const {api,esc,format,table,heading,queryControls,bindQuery,filterDocuments,formModal,modal,field,tag,nameOf,localDate}=ctx;
  const names={purchase:'采购退货',sale:'销售退货',issue:'施工退料'};
  const typeOf=kind=>kind+'_return';
  const $=selector=>document.querySelector(selector);
  let records=[];
  async function render(content,kind){
    records=await api('/api/v1/returns?type='+typeOf(kind));
    const filters=ctx.filters(kind);
    content.innerHTML=heading(names[kind]+'单','关联本公司已过账原单，支持分次退回；草稿不影响库存和往来',
      `<button class="primary" data-action="new-return" data-kind="${kind}">＋ 新增${names[kind]}单</button>`)+
      '<div class="notice info">原单价格、税率和折算系数自动带出。历史导入单据暂不作为退回原单。已过账退回单需先处理关联退款，再删除或恢复。</div>'+
      queryControls(filters,{type:kind,page:'returns'})+'<div id="returns-results"></div>';
    const draw=values=>{
      const rows=filterDocuments(records.filter(row=>row.status!=='deleted'),values,ctx.data().materials);
      $('#returns-results').innerHTML=`<p class="small muted">共 ${rows.length} 张</p><section class="panel flush">${table(
        ['单据编号','日期','项目','往来单位 / 班组','原单编号',...(kind==='issue'?[]:['含税退货金额']),'状态','操作'],
        rows.map(doc=>[esc(doc.number),esc(doc.date),esc(nameOf('projects',doc.project_id)),esc(doc.party||doc.team),esc(doc.return_original_number),
          ...(kind==='issue'?[]:[format(doc.gross)]),tag(doc.status==='posted'?'已过账':'草稿',doc.status==='posted'?'green':''),
          `<button class="link" data-action="view-return" data-id="${esc(doc.id)}">查看</button>${doc.status==='draft'?`<button class="link" data-action="edit-return" data-id="${esc(doc.id)}">修改 / 过账</button>`:''}`]))}</section>`;
    };
    bindQuery(values=>{ctx.setFilters(kind,values);draw(values);});draw(filters);
  }
  async function edit(kind,id,sourceId){
    const doc=id?(await api('/api/v1/returns')).find(doc=>doc.id===id):{};
    if(!doc)throw new Error('退回单据不存在');
    kind=kind||doc.type.replace('_return','');
    const sources=await api('/api/v1/returns/sources?'+new URLSearchParams({type:kind,exclude:id||''}));
    if(!sources.length)throw new Error('没有可退回的原单，请先将本公司的采购、销售或施工领料单过账');
    formModal(doc.number||'新增'+names[kind]+'单',`<div id="return-edit" class="form-grid">
      <label class="wide">原单 *<select name="return_original_id" required>${'<option value="">请选择原单</option>'+sources.map(source=>
        `<option value="${esc(source.id)}" ${source.id===(doc.return_original_id||sourceId)?'selected':''}>${esc(source.number+' · '+source.date+' · '+nameOf('projects',source.project_id)+' · '+(source.party||source.team||''))}</option>`).join('')}</select></label>
      ${field('业务日期 *','date',doc.date||localDate(),'type="date" required')}
      <label>保存方式<select name="status"><option value="draft">保存草稿</option><option value="posted">确认过账</option></select></label>
      ${field('退回原因 *','reason',doc.reason,'required maxlength="500"')}
      ${field('备注','remark',doc.remark,'maxlength="2000"')}
      </div><p id="return-source-info" class="small muted"></p><div id="return-lines"></div>
      <p class="footer-note">只填写本次退回数量，留空的行不退回。累计不能超过原单数量。销售退货、施工退料须在原出库成本核算完整后过账。</p>`,async body=>{
        const lines=[...$('#return-lines').querySelectorAll('[data-return-line]')].filter(input=>input.value.trim()!=='')
          .map(input=>({return_line_id:input.dataset.returnLine,quantity:input.value.trim(),remark:input.closest('tr').querySelector('[data-return-remark]').value}));
        return api('/api/v1/returns',{...body,id:doc.id,revision:doc.revision,type:typeOf(kind),lines});
      });
    const select=$('#entry-form').elements.return_original_id;
    const draw=()=>{
      const source=sources.find(row=>row.id===select.value),same=source?.id===doc.return_original_id;
      $('#return-source-info').textContent=source?'原单：'+source.number+'；公司：'+nameOf('companies',source.company_id)+'；项目：'+nameOf('projects',source.project_id)+'；往来 / 班组：'+(source.party||source.team||'—'):'';
      $('#return-lines').innerHTML=source?table(['材料编号','名称','规格','单位','原单数量','已退数量','尚可退回','本次退回','明细备注'],source.lines.map(line=>{
        const previous=same?doc.lines?.find(row=>row.return_line_id===line.line_id):null;
        return [esc(line.code),esc(line.name),esc(line.spec),esc(line.unit),esc(line.quantity),esc(line.returned),esc(line.available),
          `<input aria-label="${esc(line.name)}本次退回数量" inputmode="decimal" style="width:120px" data-return-line="${esc(line.line_id)}" value="${esc(previous?.quantity)}">`,
          `<input aria-label="${esc(line.name)}退回备注" maxlength="500" style="width:140px" data-return-remark value="${esc(previous?.remark)}">`];
      })):'';
    };
    let previousSource=select.value;
    select.onchange=async()=>{
      if([...$('#return-lines').querySelectorAll('[data-return-line]')].some(input=>input.value.trim())&&!await ctx.confirm('切换原单会清除本次已填数量，继续切换？')){select.value=previousSource;return;}
      previousSource=select.value;draw();
    };
    $('#modal').oncancel=async event=>{event.preventDefault();if(await ctx.canClose())$('#modal').close();};
    draw();
  }
  function view(doc){
    const kind=doc.type.replace('_return',''),active=['draft','posted'].includes(doc.status);
    const moves=ctx.data().ledger.movements.filter(move=>move.document_id===doc.id);
    modal(doc.number,`<p>${tag(doc.status==='posted'?'已过账':doc.status==='deleted'?'已删除':'草稿')} ${esc(names[kind])} · ${esc(doc.date)} · ${esc(nameOf('projects',doc.project_id))}</p>
      <p>原单：<button class="link" data-action="stock-document" data-id="${esc(doc.return_original_id)}">${esc(doc.return_original_number)}</button></p>
      <p>往来单位 / 班组：${esc(doc.party||doc.team||'—')}　退回原因：${esc(doc.reason)}</p>
      ${table(['材料编号','名称','规格','数量','单位',...(kind==='issue'?[]:['退货含税金额'])],doc.lines.map(line=>
        [esc(line.code),esc(line.name),esc(line.spec),esc(line.quantity),esc(line.unit),...(kind==='issue'?[]:[format(line.gross)])]))}
      ${kind==='issue'?'':`<p>退货含税合计：${format(doc.gross)}</p>`}
      ${moves.length?table(['材料','库存变动','结转成本','状态'],moves.map(move=>[esc(ctx.data().materials.find(row=>row.id===move.material_id)?.name),esc(move.quantity),format(move.known_cost),move.cost_state==='pending'?'待核算':'已核算'])):''}
      <p>备注：${esc(doc.remark)}</p>`,
      `<button data-action="print-document" data-id="${esc(doc.id)}">打印预览</button>${active?`<button class="danger" data-action="delete-document" data-id="${esc(doc.id)}">删除到回收站</button>`:''}
      ${doc.status==='draft'?`<button class="primary" data-action="edit-return" data-id="${esc(doc.id)}">修改 / 过账</button>`:''}
      ${doc.status==='posted'&&kind!=='issue'?`<button data-action="return-refund" data-kind="${kind}" data-id="${esc(doc.id)}">登记退款</button>`:''}
      ${doc.status==='deleted'?`<button data-action="restore-document" data-id="${esc(doc.id)}">恢复</button>`:''}<button data-action="close-modal">关闭</button>`);
  }
  async function find(id){return (await api('/api/v1/returns')).find(doc=>doc.id===id);}
  return {render,edit,view,find};
}
