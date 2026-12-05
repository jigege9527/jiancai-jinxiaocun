export const reportTitles={purchase:'商品采购统计',sales:'销售及毛利统计','sale-prices':'客户历史售价',stock:'库存变动统计',projects:'项目材料经营汇总'};
export function createReportsUI(ctx){
  const {api,esc,heading,table,field,selectField,format,modal,notify}=ctx;
  const $=selector=>document.querySelector(selector),saved={};
  const value=(row,column)=>row[column.key]==null?'—':column.type==='text'||!column.type?esc(row[column.key]):column.type==='number'?esc(Number(row[column.key]).toLocaleString('zh-CN',{maximumFractionDigits:0})):format(row[column.key],column.type==='quantity'?'quantity':column.type==='percent'?'tax':column.type==='number'?'quantity':'amount');
  async function render(content,kind){
    const data=ctx.data(),isAdmin=data.role==='superadmin',can=key=>isAdmin||data.permissions.includes(key);
    let report,page=1,loading=false,sequence=0;
    const old=saved[kind]||{},localOnly=['stock','projects'].includes(kind),grouped=['purchase','sales'].includes(kind);
    content.innerHTML=heading(reportTitles[kind],'按公司、项目和业务日期统计，退货冲减，缺失资料单独标记')+
      `<form class="panel form-grid" id="report-filter">${field('开始日期','from',old.from,'type="date"')}${field('结束日期','to',old.to,'type="date"')}${selectField('项目','project',data.projects,old.project)}
      ${isAdmin?`<label>业务范围<select name="scope">${[['current','新业务项目'],['historical','历史范围'],['all','全部范围']].map(([key,label])=>`<option value="${key}" ${old.scope===key?'selected':''}>${label}</option>`).join('')}</select></label>`:'<input name="scope" value="current" type="hidden">'}
      ${isAdmin&&!localOnly?`<label>单据来源<select name="source">${[['local','本系统过账业务'],['history','管家婆历史导入'],['all','两种来源分列']].map(([key,label])=>`<option value="${key}" ${old.source===key?'selected':''}>${label}</option>`).join('')}</select></label>`:'<input name="source" value="local" type="hidden">'}
      ${field(kind==='sale-prices'?'客户全称 / 关键词':'往来单位 / 班组','party',old.party)}${field('材料编号 / 名称 / 规格','material',old.material)}${selectField('材料大类','category',data.categories,old.category)}${field(kind==='sale-prices'?'计价单位':'数量单位','unit',old.unit,'placeholder="留空显示各单位"')}
      ${grouped?`<label>分组<select name="group_by">${[['material','按材料'],['party','按往来单位'],['project','按项目']].map(([key,label])=>`<option value="${key}" ${old.group_by===key?'selected':''}>${label}</option>`).join('')}</select></label>`:''}
      ${kind==='sale-prices'?`<label>价格记录<select name="latest"><option value="1">各客户及单位最近一笔</option><option value="0" ${old.latest==='0'?'selected':''}>全部价格记录</option></select></label><label class="checkbox-label"><input type="checkbox" name="include_zero" value="1" ${old.include_zero==='1'?'checked':''}>包含零价记录</label>`:''}
      <div class="btns"><button type="submit" class="primary">查询</button><button type="button" id="report-reset">重置</button>${can('export')?'<button type="button" id="report-export">导出 CSV</button>':''}${can('print')?'<button type="button" id="report-print">打印 / PDF</button>':''}</div><div class="error wide" role="alert" id="report-error"></div></form>
      <div id="report-output" aria-live="polite"></div>`;
    const read=()=>Object.fromEntries(new FormData($('#report-filter')));
    const draw=()=>{
      const pages=Math.max(1,Math.ceil(report.rows.length/50));page=Math.min(page,pages);const rows=report.rows.slice((page-1)*50,page*50);
      $('#report-output').innerHTML=`<div class="metrics">${report.metrics.map(metric=>`<div class="metric"><div class="label">${esc(metric.label)}</div><div class="value">${metric.value==null?'待核算 / 缺失':metric.type==='number'?esc(metric.value):format(metric.value)}</div></div>`).join('')}</div>
        <div class="notice info">${report.notes.map(note=>esc(note)).join('<br>')}</div><p class="small muted">共 ${report.rows.length} 行 · 第 ${page} / ${pages} 页 · 每页 50 行</p>
        <section class="panel flush">${table([...report.columns.map(column=>column.label),'明细'],rows.map((row,index)=>[...report.columns.map(column=>value(row,column)),
          row.details?.length?`<button class="link" data-report-detail="${(page-1)*50+index}">查看明细</button>`:row.document_id?`<button class="link" data-report-source="${(page-1)*50+index}">查看单据</button>`:'—']))}</section>
        ${pages>1?`<div class="pager"><button type="button" data-report-page="${page-1}" ${page===1?'disabled':''}>上一页</button><span>${page} / ${pages}</span><button type="button" data-report-page="${page+1}" ${page===pages?'disabled':''}>下一页</button></div>`:''}`;
    };
    const load=async()=>{
      const filters=read();saved[kind]=filters;const current=++sequence;
      if(filters.from&&filters.to&&filters.from>filters.to){$('#report-error').textContent='开始日期不能晚于结束日期';report=null;$('#report-output').innerHTML='';loading=false;return;}
      $('#report-error').textContent='';loading=true;
      try{const next=await api('/api/v1/reports/'+kind+'?'+new URLSearchParams(filters));if(current!==sequence)return;report=next;page=1;draw();}
      catch(error){if(current===sequence){report=null;$('#report-output').innerHTML='';$('#report-error').textContent=error.message;}}
      finally{if(current===sequence)loading=false;}
    };
    $('#report-filter').onsubmit=event=>{event.preventDefault();void load();};
    $('#report-reset').onclick=()=>{for(const input of $('#report-filter').querySelectorAll('input,select')){if(input.type==='hidden')continue;if(input.type==='checkbox')input.checked=false;else if(input.name==='scope')input.value='current';else if(input.name==='source')input.value='local';else if(input.name==='group_by')input.value='material';else if(input.name==='latest')input.value='1';else input.value='';}void load();};
    const source=$('#report-filter').elements.source;if(source?.tagName==='SELECT')source.onchange=()=>{if(source.value!=='local')$('#report-filter').elements.scope.value='all';void load();};
    if($('#report-export'))$('#report-export').onclick=async()=>{
      if(loading||!report)return;
      if(JSON.stringify(read())!==JSON.stringify(saved[kind])){await load();if(!report)return;}
      await ctx.download('/api/v1/reports/'+kind+'/export?'+new URLSearchParams(saved[kind]),reportTitles[kind]+'.csv');
    };
    if($('#report-print'))$('#report-print').onclick=async()=>{
      if(loading||!report)return;const button=$('#report-print');button.disabled=true;
      try{
        const filters=read();if(JSON.stringify(filters)!==JSON.stringify(saved[kind])){await load();if(!report)return;}
        const preview=await ctx.preview(kind,filters);notify('open-print',{documentId:preview.id,report:true});
      }catch(error){$('#report-error').textContent=error.message;}finally{button.disabled=false;}
    };
    $('#report-output').onclick=async event=>{
      const button=event.target.closest('button');if(!button||!report)return;
      try{
        if(button.dataset.reportPage){page=Number(button.dataset.reportPage);draw();return;}
        if(button.dataset.reportSource){await ctx.openSource(report.rows[Number(button.dataset.reportSource)]);return;}
        if(button.hasAttribute('data-report-detail')){
          const row=report.rows[Number(button.dataset.reportDetail)],columns=report.detail_columns;
          modal('统计明细',table([...columns.map(column=>column.label),'原单'],row.details.map((detail,index)=>[...columns.map(column=>value(detail,column)),
            `<button class="link" data-detail-source="${index}">查看单据</button>`])),'<button data-action="close-modal">关闭</button>');
          $('#modal').querySelectorAll('[data-detail-source]').forEach(button=>button.onclick=()=>{void ctx.openSource(row.details[Number(button.dataset.detailSource)]).catch(error=>ctx.toast(error.message));});
        }
      }catch(error){ctx.toast(error.message);}
    };
    await load();
  }
  return {render};
}
