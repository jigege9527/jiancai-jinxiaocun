import { renderPrintDocument } from './print.js';
import { renderThreePartPrint } from './three-part-print.js';
export function createPrintSettingsUI({api,esc,data,onSaved}){
  const kinds={purchase:'采购入库单',sale:'销售出库单',issue:'施工领料单',other_in:'其他入库单',other_out:'其他出库单',purchase_return:'采购退货单',sale_return:'销售退货单',issue_return:'施工退料单',transfer:'项目调拨单',machinery:'机械结算单',finance:'历史财务单据'};
  return async function render(content){
    const catalog=await api('/api/v1/print-settings');
    let selected='purchase';
    content.innerHTML='<h1>打印模板</h1><p>按当前公司和单据类型保存默认打印参数。采购、销售支持 210 × 93 mm 三联纸。</p>';
    const form=document.createElement('form');content.append(form);
    const draw=()=>{
      const profile=catalog.items.find(x=>x.kind===selected);
      form.innerHTML=`<label>单据类型<select name="kind">${Object.keys(kinds).map(k=>`<option value="${k}" ${selected===k?'selected':''}>${kinds[k]}</option>`).join('')}</select></label>
        <div class="form-grid"><label>纸张<select name="paper">${['purchase','sale'].includes(selected)?'<option value="three">针式三联（210 × 93 mm）</option>':''}<option value="a4">A4</option><option value="custom">自定义</option></select></label><label>宽（mm）<input name="width" type="number" value="${profile.width}" min="80" max="500" required></label><label>高（mm）<input name="height" type="number" value="${profile.height}" min="60" max="500" required></label><label>页边距（mm）<input name="margin" type="number" value="${profile.margin}" min="0" max="30" required></label></div>
        <div class="btns">${['money','tax','extra','sign'].map((key,i)=>`<label><input name="${key}" type="checkbox" ${profile[key]?'checked':''}>${['显示价格金额','显示税额','显示备注','显示签字栏'][i]}</label>`).join('')}</div>
        <button type="submit">保存模板</button><button type="button" name="reset">恢复默认</button><p id="settings-status" role="status"></p>`;
      form.elements.paper.value=profile.paper;
      form.elements.kind.onchange=()=>{selected=form.elements.kind.value;draw();};
      const lock=()=>{
        const paper=form.elements.paper.value;
        if(paper!=='custom'){form.elements.width.value=210;form.elements.height.value=paper==='three'?93:297;}
        if(paper==='three')form.elements.margin.value=0;
        else if(Number(form.elements.margin.value)<3)form.elements.margin.value=10;
        form.elements.width.disabled=form.elements.height.disabled=paper!=='custom';form.elements.margin.disabled=paper==='three';
        for(const key of ['money','tax','extra','sign'])form.elements[key].disabled=paper==='three';
      };
      form.elements.paper.onchange=lock;lock();
      // A preview uses the same renderer; it contains sample data only.
      const sample={...profile,type:selected,number:'示例-00001',date:'2026-11-25',company_id:'c',project_id:'p',net:'100',gross:'100',tax:'0',lines:[{material_id:'m',name:'示例材料',quantity:'10',unit:'吨',net:'100',net_price:'10',source_quantity:'10',source_unit:'吨',target_material_id:'m2',target_quantity:'10000',target_unit:'千克'}],status:'posted'};
      if(selected==='finance')Object.assign(sample,{kind:'finance',type:'财务-收款单',party:'示例往来单位',amount:'100'});
      if(selected==='machinery')Object.assign(sample,{machine_settlement:true,asset_code:'JX-001',asset_name:'示例挖掘机',party:'示例出租方',from:'2026-11-01',to:'2026-11-25',paid:'0',balance:'100'});
      if(selected==='transfer')sample.target_project_id='p2';
      const previewData={companies:[{id:'c',name:data().account?.name||'本公司'}],projects:[{id:'p',name:'示例项目'}],materials:[{id:'m',name:'示例材料'}]};
      const previous=content.querySelector('iframe');previous?.remove();
      const preview=document.createElement('iframe');preview.title='模板示例预览';
      preview.style.cssText='width:100%;height:420px;border:1px solid #ddd';
      const collect=()=>({...profile,paper:form.elements.paper.value,width:Number(form.elements.width.value),height:Number(form.elements.height.value),margin:Number(form.elements.margin.value)});
      const update=()=>{
        const current=collect();
        for(const key of ['money','tax','extra','sign'])current[key]=form.elements[key].checked;
        const html=current.paper==='three'?renderThreePartPrint(sample,previewData,{}):renderPrintDocument(sample,previewData,current);
        preview.srcdoc=`<link rel="stylesheet" href="/print.css">${html}`;
      };
      if(data().role!=='superadmin')form.querySelectorAll('input,select,button').forEach(el=>el.disabled=true);
      form.onchange=event=>{if(event.target.name==='kind')return;update();};
      const save=async reset=>{
        const revision=profile.revision;
        try{
          const current=collect();
          const result=await api('/api/v1/print-settings',{...current,revision,...Object.fromEntries(['money','tax','extra','sign'].map(k=>[k,form.elements[k].checked])),reset});
          catalog.items[catalog.items.findIndex(x=>x.kind===result.kind)]=result;onSaved?.();
          if(selected===result.kind)draw();
        }catch(error){form.insertAdjacentHTML('beforeend',`<p role="alert">${esc(error.message)}</p>`);}
      };
      form.onsubmit=async event=>{event.preventDefault();await save(false);};
      form.elements.reset.onclick=()=>save(true);
      update();
      content.append(preview);
    };
    draw();
  };
}
