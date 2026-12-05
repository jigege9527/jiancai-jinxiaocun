import { modules, moduleOf, modulesFor } from './navigation.js';
import { createEntryEditor } from './entry.js';
import { createWorkspace, routes } from './workspace.js';
import { importHeaders, openingPartyHeaders, openingStockHeaders, parseImportCsv } from './document-import.js';
import { filterDocuments } from './document-filter.js';
import { createReturnsUI } from './returns-ui.js';
import { createUsersUI } from './users-ui.js';
import { createMachineryUI } from './machinery-ui.js';
import { createReportsUI } from './reports-ui.js';
import { createPrintSettingsUI } from './print-settings-ui.js';
import { documentTotals } from './document-totals.js';
const viewParameters=new URLSearchParams(location.search);
const accountId=viewParameters.get('account') || 'gxsm';
const accountHeaders={'X-JXC-Account':accountId};
const embedded=viewParameters.get('embedded')==='1'&&window.parent!==window;
const notify=(type,extra={})=>{if(embedded)window.parent.postMessage({channel:'jxc-workspace',type,...extra},location.origin);};
let workspace=null,mutating=0,stale=false,entryDirty=false,modalDirty=false,pageDirty=false;
const publishDirty=()=>notify('dirty',{value:entryDirty||modalDirty||pageDirty});
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const state = { page: 'home', historyKind: 'purchase', archivePage: 1, archiveQuery: '', catalogCache: [] };
const labels = { machinery:'机械费用结算',purchase: '采购入库', sale: '销售出库', finance: '财务', issue: '内部领料', purchase_return:'采购退货',sale_return:'销售退货',issue_return:'施工退料',other_in:'其他入库', other_out:'其他出库', opening:'期初库存', draft: '草稿', posted: '已生效', deleted: '已删除', reversed: '已冲销', historical: '历史导入' };
const returnTypes=['purchase_return','sale_return','issue_return'];
labels.transfer='项目调拨';

const partyRoleLabels = { customer: '客户', supplier: '供应商' };
const partyRoleKeys = Object.keys(partyRoleLabels);
const precision = key => state.data?.precision?.[key] ?? 2;
const format = (value, key = 'amount') => value === null || value === undefined || value === '' ? '—' : Number(value).toLocaleString('zh-CN', { minimumFractionDigits: precision(key), maximumFractionDigits: precision(key) });
const localDate = () => new Date().toLocaleDateString('sv-SE');
const dateTime = value => value ? new Date(value).toLocaleString('sv-SE', { timeZone:'Asia/Shanghai' }) : '—';
function toast(message) { $('#toast').textContent = message; $('#toast').style.display = 'block'; clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => $('#toast').style.display = 'none', 3500); }
async function api(url, body, method) {
  const mutation=body!==undefined&&!url.endsWith('/login');if(mutation){mutating++;notify('busy',{value:true});}
  try{
  const options = body === undefined ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  options.headers={...options.headers,...accountHeaders};
  const response = await fetch(url, options); const value = await response.json();
  if (!response.ok) { if (response.status === 401 && !url.endsWith('/login')){if(embedded)notify('session-expired');else if(!workspace)start();} throw new Error(value.error || '操作失败'); }
  if(mutation)notify('data-changed');
  return value;
  }finally{if(mutation){mutating--;notify('busy',{value:mutating>0});}}
}
const nameOf = (bucket, id) => state.data?.[bucket]?.find(item => item.id === id)?.name || '待映射';
const allocationTag = doc => doc.allocation_status==='pending'?tag('公司归属待确认','orange'):'';
const tag = (text, color = '') => `<span class="tag ${color}">${esc(text)}</span>`;
function table(headers, rows, empty = '暂无记录') {
  return `<div class="table-wrap"><table><thead><tr>${headers.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}" class="empty">${esc(empty)}</td></tr>`}</tbody></table></div>`;
}
function resizeAllocationTable(root,key){
  const grid=root.querySelector('table');
  let widths=[180,85,130,150,125,140,115,130];
  try{const saved=JSON.parse(localStorage.getItem(key));if(Array.isArray(saved)&&saved.length===widths.length)widths=saved.map((v,i)=>Math.min(600,Math.max(i>=6?100:65,Number(v)||widths[i])));}catch{}
  const group=document.createElement('colgroup');widths.forEach(()=>group.append(document.createElement('col')));grid.prepend(group);
  const apply=()=>{
    [...group.children].forEach((col,i)=>col.style.width=widths[i]+'px');grid.style.width=widths.reduce((a,b)=>a+b,0)+'px';
    grid.style.setProperty('--allocation-last-width',widths.at(-1)+'px');
  };apply();
  [...grid.rows].forEach(row=>[...row.cells].forEach(cell=>{if(!cell.querySelector('input'))cell.title=cell.textContent;}));
  [...grid.tHead.rows[0].cells].forEach((header,i)=>{
    const handle=document.createElement('span');handle.className='allocation-resizer';handle.title='拖动调整列宽';handle.setAttribute('aria-hidden','true');header.append(handle);
    handle.onpointerdown=event=>{
      if(event.button!==0)return;event.preventDefault();event.stopPropagation();handle.setPointerCapture(event.pointerId);
      const start=event.clientX,initial=widths[i];grid.classList.add('resizing-columns');
      handle.onpointermove=e=>{widths[i]=Math.min(600,Math.max(i>=6?100:65,initial+e.clientX-start));apply();};
      const finish=()=>{handle.onpointermove=null;handle.onpointerup=null;handle.onpointercancel=null;grid.classList.remove('resizing-columns');try{localStorage.setItem(key,JSON.stringify(widths));}catch{}};
      handle.onpointerup=finish;handle.onpointercancel=finish;
    };
  });
}
const options = (items, value, label = item => item.name, blank = '请选择') => `<option value="">${esc(blank)}</option>` + items.map(item => `<option value="${esc(item.id)}" ${item.id === value ? 'selected' : ''}>${esc(label(item))}</option>`).join('');
function field(label, name, value = '', extra = '') { return `<label>${label}<input name="${name}" value="${esc(value)}" ${extra}></label>`; }
function selectField(label, name, items, value, extra = '') { return `<label>${label}<select name="${name}" aria-label="${esc(label)}" ${extra}>${options(items, value)}</select></label>`; }
function askConfirmation(message){
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');dialog.className='workspace-confirm';
    dialog.innerHTML=`<div class="modal-head"><h2>请确认</h2></div><div class="modal-body"><p>${esc(message)}</p></div><div class="modal-footer"><button data-cancel>取消</button><button class="primary" data-continue>继续</button></div>`;
    document.body.append(dialog);let done=false;
    const finish=value=>{if(done)return;done=true;dialog.close();dialog.remove();resolve(value);};
    dialog.querySelector('[data-cancel]').onclick=()=>finish(false);dialog.querySelector('[data-continue]').onclick=()=>finish(true);
    dialog.oncancel=event=>{event.preventDefault();finish(false);};dialog.showModal();dialog.querySelector('[data-cancel]').focus();
  });
}
function modal(title, content, footer = '', after) {
  const dialog = $('#modal');
  dialog.oncancel=null;
  modalDirty=false;publishDirty();
  dialog.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2><button data-action="close-modal" aria-label="关闭">×</button></div><div class="modal-body">${content}</div><div class="modal-error error" id="modal-error"></div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}`;
  if (!dialog.open) dialog.showModal();
  dialog.onclose=()=>{modalDirty=false;publishDirty();};
  after?.();
}
function formModal(title, content, save, onSaved) {
  modal(title, `<form id="entry-form">${content}</form>`, '<button data-action="close-modal">取消</button><button class="primary" id="save-entry">保存</button>', () => {
    $('#save-entry').onclick = async () => {
      const form = $('#entry-form'); if (!form.reportValidity()) return;
      try { $('#save-entry').disabled = true; const record = await save(Object.fromEntries(new FormData(form))); $('#modal').close(); if(onSaved)await onSaved(record);else await refresh(); toast('已保存'); }
      catch (error) { $('#modal-error').textContent = error.message; }
      finally { if ($('#save-entry')) $('#save-entry').disabled = false; }
    };
  });
}
async function refresh() { if($('#machinery-details'))$('#modal').close();state.data = await api('/api/v1/bootstrap'); await render(); }
const editor = createEntryEditor({api,esc,format,modal,toast,getData:()=>state.data,materialEditor,
  confirm:askConfirmation,
  onDirty:value=>{entryDirty=value;publishDirty();},guardUnload:!embedded,
  reloadData:async()=>{state.data=await api('/api/v1/bootstrap');},
  finish:async type=>{if(embedded){notify('finished',{kind:type});return;}state.page='documents';state.docType=type;state.module=type;await render();}});
const returnsUI=createReturnsUI({api,esc,format,table,heading,queryControls,bindQuery,filterDocuments,formModal,modal,field,tag,nameOf,localDate,
  data:()=>state.data,filters:kind=>state.returnFilters?.[kind]||{},setFilters:(kind,value)=>{(state.returnFilters||={})[kind]=value;},
  confirm:askConfirmation,canClose:async()=>!modalDirty||await askConfirmation('退回单据修改尚未保存，继续关闭？')});
const usersUI=createUsersUI({api,esc,table,heading,formModal,modal,field,refresh});
const machineryUI=createMachineryUI({api,esc,table,heading,formModal,modal,field,selectField,format,nameOf,localDate,refresh,notify,confirm:askConfirmation,data:()=>state.data,filters:{},
  canClose:async()=>!modalDirty||await askConfirmation('机械记录修改尚未保存，继续关闭？'),
  download:async(url,name)=>{try{const response=await fetch(url,{headers:accountHeaders});if(!response.ok)throw new Error((await response.json()).error);const object=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=object;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(object),1000);}catch(error){toast(error.message);}}});
const reportsUI=createReportsUI({api,esc,heading,table,field,selectField,format,modal,notify,toast,data:()=>state.data,
  download:async(url,name)=>{try{const response=await fetch(url,{headers:accountHeaders});if(!response.ok)throw new Error((await response.json()).error);const object=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=object;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(object),1000);}catch(error){toast(error.message);}},
  preview:async(kind,filters)=>{const response=await fetch('/api/v1/report-previews',{method:'POST',headers:{...accountHeaders,'Content-Type':'application/json'},body:JSON.stringify({kind,filters})});const data=await response.json();if(!response.ok)throw new Error(data.error);return data;},
  openSource:async row=>{if(row.historical){await viewHistory(row.document_id,false);return;}state.docs=await api('/api/v1/documents');if(!state.docs.some(doc=>doc.id===row.document_id))throw new Error('这条记录是期初导入或不支持单独查看，请在期初资料或库存流水核对');viewDocument(row.document_id);}});
function shell() {
  if(embedded){document.body.classList.add('embedded-page');$('#root').innerHTML='<main class="content" id="content"></main>';return;}
  const active=state.module||moduleOf(state.page);const group=modules.find(m=>m.id===active);
  $('#root').innerHTML = `<div class="layout"><aside class="sidebar"><button class="brand brand-home" data-page="home"><div class="brand-symbol">材</div><strong>建材进销存</strong></button>${modules.map(m=>`<button class="nav-button ${active===m.id?'active':''}" data-module="${m.id}"><span>${m.icon}</span><span>${m.name}</span></button>`).join('')}<div class="sidebar-foot">离线试用版 v0.3<br>本机数据 · 项目独立核算</div></aside><div class="workspace"><header class="topbar"><div class="btns"><button class="link" data-module="${active}">☷ ${esc(group?.name||'综合')}菜单</button><span class="label">项目材料管理</span></div><div class="user-pill"><span class="offline">本机离线运行</span><span class="avatar">主</span><span>${esc(state.data.username)}</span><button class="link" data-action="logout">退出</button></div></header><main class="content" id="content"></main></div></div>`;
}
function heading(title, subtitle, action = '') { return `<div class="page-heading"><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div>${action}</div>`; }
async function render() {
  if(!embedded){
    if(!workspace){workspace=createWorkspace({esc,toast,account:state.data.account,accounts:state.data.accounts,identity:state.data,onLogout:async()=>{await api('/api/v1/logout',{});workspace.destroy();workspace=null;await start();},onExpired:reauthenticate});workspace.mount(state.data.username);}
    return;
  }
  shell(); const content = $('#content');
  pageDirty=false;publishDirty();
  const d = state.data;
  if(d.role!=='superadmin'&&!new Set(modulesFor(d.account,d).flatMap(module=>module.groups.flatMap(([,items])=>items.map(([,route])=>route)))).has(viewParameters.get('route')||'home')){content.innerHTML=heading('没有此功能权限','请联系超级管理员调整账号权限');return;}
  if(state.page==='reports'){
    await reportsUI.render(content,state.reportKind||'purchase');
  }else if(state.page==='machinery'){
    await machineryUI.render(content,state.machineryView||'logs');
  }else if(state.page==='users'){
    await usersUI.render(content);
  }else if(state.page==='returns'){
    await returnsUI.render(content,state.docType);
  }else if(state.page==='payables-overview'){
    await renderPayablesOverview(content);
  }else if(state.page==='company-unassigned'){
    await renderUnassigned(content);
  }else if(state.page==='consumption'){
    renderConsumption(content);
  }else if(state.page==='finance'){
    await renderFinance(content);
  }else if(state.page==='opening'){
    await renderOpening(content);
  }else if(state.page==='module'){
    const module=modules.find(m=>m.id===state.module);
    content.innerHTML=heading(module.name,'选择功能进入；标记“待开发”的功能保留位置')+`<section class="module-menu">${module.groups.map(([name,items])=>`<div class="menu-column"><h2>${esc(name)}</h2>${items.map(([label,route])=>`<button ${route?`data-route="${route}"`:'disabled'}><span class="menu-glyph">${route?'▧':'·'}</span><span>${esc(label)}</span>${route?'':'<small>待开发</small>'}</button>`).join('')}</div>`).join('')}</section>`;
  }else if(state.page==='entry'){
    if(state.docType==='transfer')renderTransferDraft(state.entryDocument);
    else await editor.open(state.entryDocument,state.docType||'purchase');
    notify('ready',{documentNumber:state.entryDocument?.number||''});
  }else if(state.page==='my-account'){
    content.innerHTML=heading('我的账号','修改本人账号或密码；岗位和公司权限由超级管理员管理')+`<form id="my-account-form" class="panel form-grid">${field('账号名称','username',d.username,'required autocomplete="username" maxlength="60"')}${field('当前密码','current_password','','type="password" required autocomplete="current-password"')}${field('新密码（留空不修改）','new_password','','type="password" minlength="8" maxlength="200" autocomplete="new-password"')}${field('确认新密码','confirm_password','','type="password" maxlength="200" autocomplete="new-password"')}<div class="btns"><button class="primary">保存账号设置</button></div><p id="my-account-status" role="status"></p></form>`;
    $('#my-account-form').onsubmit=async event=>{event.preventDefault();const form=event.target,button=form.querySelector('button');button.disabled=true;try{await api('/api/v1/my-account',Object.fromEntries(new FormData(form)));pageDirty=false;publishDirty();form.reset();form.querySelectorAll('input,button').forEach(e=>e.disabled=true);$('#my-account-status').textContent='设置已保存，请使用新账号和密码重新登录。';notify('session-expired');}catch(error){$('#my-account-status').textContent=error.message;button.disabled=false;}};
  }else if(state.page==='print-settings'){
    await createPrintSettingsUI({api,esc,data:()=>state.data,onSaved:()=>{pageDirty=false;publishDirty();toast('公司打印模板已保存');}})(content);
  }else if(state.page==='transfer-drafts'){
    const drafts=(await api('/api/v1/transfer-drafts')).filter(x=>x.status==='draft');
    content.innerHTML=heading('调拨草稿','草稿不改变库存；核对后可过账')+`<section class="panel flush">${table(['日期','公司','调出项目','调入项目','明细数','操作'],drafts.map(x=>[esc(x.date),esc(nameOf('companies',x.company_id)),esc(nameOf('projects',x.source_project_id)),esc(nameOf('projects',x.target_project_id)),x.lines.length,`<button class="link" data-action="edit-transfer-draft" data-id="${esc(x.id)}">继续编辑</button>`]))}</section>`;
  }else if(state.page==='import'){
    renderDocumentImport(state.docType);
  }else if(state.page==='party-directory'){
    await renderPartyDirectory(content);
  }else if(state.page==='personnel'){
    content.innerHTML=heading('人员信息','维护业务人员及负责项目；操作日志仍记录实际登录人','<button class="primary" data-action="new-person">＋ 新增人员</button>')+`<section class="panel flush">${table(['姓名','电话','岗位','负责项目','状态','备注','操作'],(d.personnel||[]).map(x=>[esc(x.name),esc(x.phone),esc(x.role),esc((x.project_ids||[]).map(id=>nameOf('projects',id)).join('、')||'未指定'),tag(x.active?'启用':'停用',x.active?'green':''),esc(x.remark),`<button class="link" data-action="edit-person" data-id="${esc(x.id)}">编辑</button>`]))}</section>`;
  }else if(state.page==='counts'){
    const counts=await api('/api/v1/counts');
    content.innerHTML=heading('库存盘点','先保存盘点记录，核对后完成盘点；草稿不改变库存')+`<div class="notice">账面数量以创建盘点时为基准。完成前如果账套的库存流水或成本变动，需要重新创建盘点。未填写实盘的材料不调整。</div><div class="toolbar"><select id="count-company" aria-label="盘点公司">${options(d.companies,'',x=>x.name,'选择公司')}</select><select id="count-project" aria-label="盘点项目">${options(d.projects,'',x=>x.name,'选择项目')}</select><button class="primary" id="count-create">新建盘点</button></div><section class="panel flush">${table(['创建时间','公司','项目','状态','操作'],counts.map(c=>[esc(dateTime(c.created_at)),esc(nameOf('companies',c.company_id)),esc(nameOf('projects',c.project_id)),tag(c.status==='draft'?'草稿':'已完成',c.status==='draft'?'orange':'green'),`<button class="link" data-action="view-count" data-id="${esc(c.id)}">${c.status==='draft'?'继续盘点':'查看'}</button>`]))}</section>`;
    $('#count-create').onclick=async()=>{try{const count=await api('/api/v1/counts',{company_id:$('#count-company').value,project_id:$('#count-project').value});await countEditor(count);}catch(e){toast(e.message);}};
    state.counts=counts;
  }else if(state.page==='companies'){
    content.innerHTML=heading('本方公司',d.account?`${d.account.name} · 独立账套，其他公司请在顶部切换`:'分别核算各业务主体',d.account?'':'<button class="primary" data-action="new-company">＋ 新增公司</button>')+`<section class="panel">${table(['公司名称','状态','操作'],d.companies.map(x=>[esc(x.name),tag(x.active?'启用':'停用'),`<button class="link" data-action="edit-company" data-id="${x.id}">编辑</button>`]))}</section>`;
  }else if(state.page==='warehouses'){
    content.innerHTML=heading('项目仓库','每个项目默认一个仓库，多仓业务将在后续批次开放')+`<section class="panel">${table(['项目','默认仓库','操作'],d.projects.map(x=>[esc(x.name),esc(x.warehouse_name),`<button class="link" data-action="edit-project" data-id="${x.id}">维护项目与仓库</button>`]))}</section>`;
  }else if (state.page === 'home') {
    const pending = d.ledger.movements.filter(x => x.cost_state === 'pending').length;
    content.innerHTML = heading(d.account?.name || '工作台', d.account ? `${d.account.business_label} · ${d.account.id} · 独立账套` : '项目独立核算，材料分类管理', '<button class="primary" data-action="new-document">＋ 新建业务单据</button>') +
      `${d.company_split?.pending_finance&&d.history_policy?.mode!=='preserve'?`<div class="notice">原混合账套中还有 ${d.company_split.pending_finance} 张财务单据等待确认公司，已从本公司单据和往来查询中分开。<button class="link" data-route="company-unassigned">主管归属待确认</button></div>`:''}${d.account?`<div class="notice info">${d.account.business_type==='construction'?'采购入库 → 施工领料 → 项目材料耗用。领料减少库存，按平均成本计入项目材料耗用，不生成销售应收。':'采购入库 → 销售出库 → 收付款核销，分别查询项目库存及往来。'}<div class="btns"><button data-route="entry:purchase">采购入库</button><button data-route="${d.account.business_type==='construction'?'entry:issue':'entry:sale'}">${d.account.business_type==='construction'?'施工领料':'销售出库'}</button><button data-route="stock">库存与流水</button>${d.account.business_type==='construction'?'<button data-route="consumption">项目材料耗用</button>':''}</div></div>`:''}<div class="notice">当前为独立试用账套。历史单据仅供查询与映射核对，不参与当前试用库存；试用库存从新录入的业务计算。</div><div class="metrics">${[
        ['历史采购单', d.stats.history_purchase, '保留原单号与来源'], ['历史销售单', d.stats.history_sale, '历史明细可追溯'], ['商品资料', d.stats.catalog, '按项目建立材料档案'], ['成本待核算', pending, '负库存补入库后自动补算'],
      ].map(([label, value, desc]) => `<div class="metric"><div class="metric-label">${label}</div><div class="value">${value}</div><div class="description">${desc}</div></div>`).join('')}</div><div class="split"><section class="panel"><div class="page-heading"><h2>项目概览</h2><button class="link" data-page="master">管理项目 →</button></div><div class="project-cards">${d.projects.map(project => `<div class="project-card"><div class="topline">${tag(project.status || '在建','green')}<span class="code">PROJECT</span></div><h3>${esc(project.name)}</h3><p>${esc(project.warehouse_name)} · ${d.materials.filter(x => x.project_id === project.id).length} 项试用材料</p></div>`).join('')}</div></section><section class="panel"><h2>本轮数据准备</h2><div class="category-row"><span class="name">历史材料明细</span><strong>${d.stats.historical_lines} 条</strong></div><div class="category-row"><span class="name">历史往来单位</span><strong>${d.stats.parties} 个</strong></div><div class="category-row"><span class="name">待确认项目映射</span>${tag(d.stats.pending_mappings + ' 张单据','orange')}</div><div class="category-row"><span class="name">最近备份</span><span class="small">${d.last_backup?.success ? esc(dateTime(d.last_backup.at)) : '待备份'}</span></div><p class="footer-note">建议先建立项目材料，再用少量真实业务核对采购、销售、领用和成本。历史账套正式切换前仍需核对期初库存及往来。</p></section></div>`;
  } else if (state.page === 'master') {
    content.innerHTML = heading('项目与材料分类', '同一项目内按材料大类统计，不为分类重复建项目', '<button class="primary" data-action="new-project">＋ 新建项目</button>') + `<div class="split"><section class="panel"><h2>项目资料</h2>${table(['项目','业务范围','默认仓库','状态','操作'], d.projects.map(x => [esc(x.name),tag(x.business_scope==='current'?'新业务':'历史项目'),esc(x.warehouse_name),tag(x.status || '在建','green'),`<button class="link" data-action="edit-project" data-id="${x.id}">编辑</button>`]))}</section><section class="panel"><div class="page-heading"><h2>材料大类</h2><button data-action="new-category">＋ 新增</button></div>${d.categories.map(x => `<div class="category-row"><span class="name">${esc(x.name)}</span>${tag(x.active ? '启用' : '停用',x.active ? 'green':'')}<button class="link" data-action="edit-category" data-id="${x.id}">编辑</button></div>`).join('')}<p class="footer-note">分类可新增、改名、停用。分类维护不改变材料库存和成本。</p></section></div>`;
  } else if (state.page === 'materials') {
    renderMaterials(content,d);
  } else if (state.page === 'documents' || state.page === 'recycle' || state.page==='drafts') {
    await renderDocumentQuery(content);
  } else if (state.page === 'stock') {
    const historyStock=state.data.role==='superadmin'&&!d.opening_date?await api('/api/v1/history-stock'):{stocks:[],movements:[],unmatched:0};
    const f=state.stockFilter ||= {company:'',project:'',category:'',path:[],key:materialBranchKey(),query:'',showZero:false};
    content.innerHTML = heading('库存台账','按公司、项目和材料查询库存及来源单据') +
      `<div class="notice">${d.opening_date?`当前库存从 ${esc(d.opening_date)} 的期初库存起算，加减本系统已过账业务。`:'当前库存按本系统过账业务统计。管家婆历史购销单可在单据中心查询。'}</div>
      <div class="classified-layout"><aside id="stock-tree" class="panel category-tree" aria-label="库存商品分类"></aside>
      <div class="classified-results"><div class="toolbar"><select id="stock-company" aria-label="筛选公司">${options(d.companies,f.company,x=>x.name,'全部公司')}</select>
      <input id="stock-query" type="search" aria-label="搜索库存材料" placeholder="材料编号、名称或规格" value="${esc(f.query)}"><label class="checkbox-label"><input id="stock-zero" type="checkbox" ${f.showZero?'checked':''}>显示零库存</label></div><section class="panel flush" id="stock-results"></section><section class="panel flush"><div class="panel-head"><h2>收发与成本流水</h2></div><div id="stock-movements"></div></section></div></div>`;
    const materialsById=new Map(d.materials.map(item=>[item.id,item]));
    if(historyStock.movements.length){
      const label=document.createElement('label');label.className='checkbox-label';label.innerHTML='<input type="checkbox" id="stock-history" checked>计入历史购销估算';document.querySelector('#stock-company').parentElement.append(label);
      document.querySelector('#content .notice').textContent='参考结存＝历史采购减销售＋本系统过账数量；历史成本未核定。'+(historyStock.unmatched?'有 '+historyStock.unmatched+' 行因材料或单位无法匹配未计入。':'');
    }
    const draw=()=>{
      const displayLedger={stocks:d.ledger.stocks.map(s=>({...s})),movements:[...d.ledger.movements]};
      const scaled=v=>{const sign=String(v).startsWith('-')?-1n:1n,[a,b='']=String(v).replace(/^-/,'').split('.');return sign*(BigInt(a)*100000000n+BigInt(b.padEnd(8,'0')));};
      const plain=v=>(v<0n?'-':'')+String((v<0n?-v:v)/100000000n)+'.'+String((v<0n?-v:v)%100000000n).padStart(8,'0');
      if(document.querySelector('#stock-history')?.checked){
        for(const h of historyStock.stocks){const current=displayLedger.stocks.find(s=>s.company_id===h.company_id&&s.project_id===h.project_id&&s.material_id===h.material_id);if(current){current.quantity=plain(scaled(current.quantity)+scaled(h.quantity));current.historical=true;current.cost=null;current.average_cost=null;current.cost_state='pending';}else displayLedger.stocks.push({...h});}
        displayLedger.movements.push(...historyStock.movements);displayLedger.movements.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
      }
      if($('#stock-zero').checked)for(const m of d.materials){const company=m.company_id||d.companies[0]?.id;if(!displayLedger.stocks.some(s=>s.material_id===m.id&&s.company_id===company))displayLedger.stocks.push({company_id:company,project_id:m.project_id,material_id:m.id,quantity:'0',cost:'0',average_cost:null,cost_state:'complete'});}
      f.company=$('#stock-company').value;f.query=$('#stock-query').value;f.showZero=$('#stock-zero').checked;
      const matches=x=>{const m=materialsById.get(x.material_id);return (!f.company||x.company_id===f.company)&&
        (!f.project||x.project_id===f.project)&&(!f.category||m?.category_id===f.category)&&
        f.path.every((name,index)=>materialPath(m||{})[index]===name)&&
        `${m?.code||''} ${m?.name||''} ${m?.spec||''}`.toLowerCase().includes(f.query.trim().toLowerCase());};
      const stocks=displayLedger.stocks.filter(x=>matches(x)&&(f.showZero||Number(x.quantity)!==0));
      $('#stock-results').innerHTML=table(['公司','项目','材料 / 规格','主要单位','结存数量','平均成本','结存成本','成本状态'],stocks.map(x=>{const m=d.materials.find(item=>item.id===x.material_id);return [esc(nameOf('companies',x.company_id)),esc(nameOf('projects',x.project_id)),`${esc(m?.name)}<br><span class="muted">${esc(m?.spec)}</span>`,esc(m?.unit),`<span class="${Number(x.quantity)<0?'error':''}">${format(x.quantity,'quantity')}</span>`,format(x.average_cost,'price'),format(x.cost),tag(x.historical?'历史估算':x.cost_state==='pending'?'成本待核算':'已核算',x.cost_state==='pending'?'orange':'green')];}),'没有符合条件的库存记录。');
      $('#stock-movements').innerHTML=table(['日期','来源单据','类型','公司 / 项目','材料','主要单位数量','已核算成本','待核算数量'],displayLedger.movements.slice().reverse().filter(matches).map(x=>[esc(x.date),x.type==='opening'?`<button class="link" data-route="opening">${esc(x.number)}</button>`:`<button class="link" data-action="${x.historical?'view-imported-document':'stock-document'}" data-id="${esc(x.document_id)}">${esc(x.number)}</button>`,esc(labels[x.type]),`${esc(nameOf('companies',x.company_id))}<br><span class="muted">${esc(nameOf('projects',x.project_id))}</span>`,esc(d.materials.find(m=>m.id===x.material_id)?.name),`${format(x.quantity,'quantity')} ${esc(x.unit)}`,format(x.known_cost),format(x.pending_quantity,'quantity')]),'没有符合条件的流水。');
    };
    const mark=mountCategoryTree($('#stock-tree'),materialTree(d),'stockTreeCollapsed',node=>{
      Object.assign(f,{project:node.project,category:node.category,path:node.path,key:node.key});draw();
    });
    mark(f.key);
    $('#stock-query').oninput=draw;for(const selector of ['#stock-company','#stock-zero'])$(selector).onchange=draw;draw();
    if($('#stock-history'))$('#stock-history').onchange=draw;
  } else if (state.page === 'history') {
    await renderHistory();
  } else if (state.page === 'prices') {
    content.innerHTML = heading('历史采购比价','按原始进价查看，各项目平均成本保持独立') + `<div class="toolbar"><input type="search" id="price-search" placeholder="输入商品编号或名称"><select id="price-project">${options(d.projects,'',x=>x.name,'全部项目（含待映射）')}</select><label class="checkbox-label"><input type="checkbox" id="price-zero">显示内部账务零金额</label><button class="primary" id="price-run">查询</button></div><div class="notice info">不同规格、计价单位和运费口径应分别比较，不自动将最低数字判断为最低实际采购成本。</div><div id="price-results"></div>`;
    $('#price-run').onclick=loadPrices; await loadPrices();
  } else if (state.page === 'mapping') {
    const rows = await api('/api/v1/mappings'); state.mappings=rows;
    content.innerHTML = heading('历史项目映射','旧项目名可能包含材料分类，明确归属后再进入正式迁移') + `<div class="notice info">确认映射只标记历史单据的项目和大类，不生成当前库存、不合并往来法律主体，也不自动抵销余额。</div><section class="panel flush">${table(['原仓库 / 结算名称','来源','单据数','目标项目','材料大类','状态 / 操作'],rows.map((x,i)=>[esc(x.source_group),esc(labels[x.kind]),x.count,esc(x.project_id?nameOf('projects',x.project_id):'—'),esc(x.category_id?nameOf('categories',x.category_id):'—'),`${tag(x.project_id?'已映射':'待确认',x.project_id?'green':'orange')} <button class="link" data-action="map-source" data-index="${i}">设置</button>`]))}</section>`;
  } else if (state.page === 'settings') {
    content.innerHTML = heading('设置与备份','本机试用账套 · 资金账户暂不计算余额') + `<div class="split"><section class="panel"><h2>显示精度</h2><form id="precision-form"><div class="form-grid two">${[['amount','金额 / 税额'],['quantity','数量 / 重量'],['price','单价'],['factor','折算系数'],['tax','税率']].map(([key,label])=>`<label>${label}<select name="${key}">${Array.from({length:9},(_,i)=>`<option value="${i}" ${precision(key)===i?'selected':''}>${i} 位小数</option>`).join('')}</select></label>`).join('')}</div><p class="footer-note">修改精度只改变显示，不截断历史数值。录入最多支持 8 位小数。</p><button class="primary">保存精度</button></form></section><section class="panel"><h2>备份与恢复</h2><p class="muted small">使用期间每日自动备份。手动备份可通过浏览器保存到自选位置；恢复前自动保留当前账套。</p><p>${tag(d.last_backup?.success?'最近备份成功':'请检查备份',d.last_backup?.success?'green':'orange')} <span class="small muted">${esc(dateTime(d.last_backup?.at))}</span></p><div class="btns"><button class="primary" id="download-backup">下载完整备份</button><button id="choose-restore">选择备份恢复</button><input type="file" id="restore-file" accept=".gz" hidden></div><p class="footer-note">本轮备份包含历史档案、试用业务、账号、设置与日志。包含已上传的发票附件；附件随账套一起备份和恢复。</p></section></div><section class="panel"><div class="page-heading"><h2>本方公司</h2>${d.account?'':'<button data-action="new-company">＋ 新增公司</button>'}</div>${table(['公司名称','操作'],d.companies.map(x=>[esc(x.name),`<button class="link" data-action="edit-company" data-id="${x.id}">编辑</button>`]))}</section><section class="panel"><h2>操作及成本调整记录</h2><div id="audit-table"></div></section>`;
    $('#precision-form').onsubmit=async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(event.target));try{await api('/api/v1/precision',Object.fromEntries(Object.entries(values).map(([k,v])=>[k,Number(v)])));await refresh();toast('精度已保存，历史数值不变');}catch(e){toast(e.message);}};
    $('#download-backup').onclick=()=>{location.href='/api/v1/backup?account='+encodeURIComponent(accountId);};
    $('#choose-restore').onclick=()=>$('#restore-file').click();
    $('#restore-file').onchange=async event=>{const file=event.target.files[0];if(!file)return;if(!await askConfirmation('将恢复所选备份。当前账套会先自动备份，恢复后需重新登录。继续？'))return;if(!await confirmWorkspaceReset())return;try{const response=await fetch('/api/v1/restore',{method:'POST',headers:{'Content-Type':'application/octet-stream',...accountHeaders},body:await file.arrayBuffer()});const data=await response.json();if(!response.ok)throw new Error(data.error);toast(data.message);if(embedded)notify('reset');else await start();}catch(e){toast(e.message);}};
    const audit=await api('/api/v1/audit');
    $('#audit-table').innerHTML=table(['时间','操作人','操作'],audit.operations.map(x=>[esc(dateTime(x.at)),esc(x.username),esc(x.action)]))+`<p class="footer-note">已保留 ${audit.adjustments.length} 条可查成本调整记录、${audit.reversals.length} 条冲销记录。</p>`;
  }
}

function mountCategoryTree(container, root, stateKey, select) {
  const collapsed=state[stateKey] ||= new Set();
  const nodes=[];
  const branch=node=>{
    const index=nodes.push(node)-1;
    const expandable=Boolean(node.children?.length), open=!collapsed.has(node.key);
    return `<li><div class="category-tree-row">
      ${expandable?`<button type="button" class="category-toggle" data-tree-toggle="${index}" aria-expanded="${open}" aria-label="展开或收起 ${esc(node.label)}">${open?'▾':'▸'}</button>`:'<span class="category-indent"></span>'}
      <button type="button" class="category-node" data-tree-node="${index}" aria-pressed="false" title="${esc(node.label)}">${expandable?'📁':'▫'} ${esc(node.label)}</button>${node.action||''}
      </div>${expandable?`<ul ${open?'':'hidden'}>${node.children.map(branch).join('')}</ul>`:''}</li>`;
  };
  container.innerHTML=`<ul>${branch(root)}</ul>`;
  const buttons=[...container.querySelectorAll('[data-tree-node]')];
  const highlight=key=>buttons.forEach(button=>button.setAttribute('aria-pressed',String(nodes[button.dataset.treeNode].key===key)));
  container.onclick=event=>{
    const toggle=event.target.closest('[data-tree-toggle]');
    if(toggle){
      const node=nodes[toggle.dataset.treeToggle], next=toggle.getAttribute('aria-expanded')!=='true';
      if(next)collapsed.delete(node.key);else collapsed.add(node.key);
      toggle.setAttribute('aria-expanded',String(next));toggle.textContent=next?'▾':'▸';
      toggle.closest('li').lastElementChild.hidden=!next;
    }
    const button=event.target.closest('[data-tree-node]');
    if(button){const node=nodes[button.dataset.treeNode];highlight(node.key);select(node);}
  };
  return highlight;
}

const materialPath=item=>String(item.source_subcategory||'').split(/[\/／]/).map(part=>part.trim()).filter(Boolean);
const materialBranchKey=(project='',category='',path=[])=>JSON.stringify([project,category,path]);
function materialTree(data, showUnassignedCategories=false) {
  const make=(label,project='',category='',path=[])=>({label,project,category,path,key:materialBranchKey(project,category,path),children:[]});
  const root=make('全部商品分类'), building=make('建筑材料');
  building.key='building';root.children.push(building);
  const projects=new Map(data.projects.map(project=>[project.id,make(project.name,project.id)]));
  const categories=new Map(data.categories.map(category=>[category.id,category.name]));
  const categoryAction=category=>`<button type="button" class="link tree-action" data-action="edit-category" data-id="${esc(category)}" aria-label="编辑 ${esc(categories.get(category))}">编辑</button>`;
  building.children.push(...projects.values());
  const nodes=new Map();
  for(const material of data.materials){
    const project=projects.get(material.project_id);
    if(!project)continue;
    const branch=materialBranchKey(project.project,material.category_id);
    if(!nodes.has(branch)){
      const category=make(categories.get(material.category_id)||'未分类',project.project,material.category_id);
      nodes.set(branch,category);project.children.push(category);
    }
    let parent=nodes.get(branch);
    const basePath=[];
    for(const name of materialPath(material)){
      basePath.push(name);
      const key=materialBranchKey(project.project,material.category_id,basePath);
      if(!nodes.has(key)){
        const child=make(name,project.project,material.category_id,[...basePath]);
        nodes.set(key,child);parent.children.push(child);
      }
      parent=nodes.get(key);
    }
  }
  if(showUnassignedCategories&&data.categories.length){
    const shared=make('全部材料大类');shared.key='shared-categories';
    shared.children=data.categories.map(category=>({...make(category.name,'',category.id),action:categoryAction(category.id)}));
    root.children.push(shared);
  }
  return root;
}

function renderMaterials(content,data){
  const classification=viewParameters.get('route')==='materials:categories';
  const filters=state.materialFilters ||= {project:'',category:'',path:[],key:materialBranchKey(),query:'',inactive:false};
  content.innerHTML=heading(classification?'材料分类':'项目材料','按项目和分类浏览材料',
    '<div class="btns"><button data-action="new-category">＋ 新增大类</button><button class="primary" data-action="new-material">＋ 建立项目材料</button></div>')+
    `<div class="classified-layout"><aside id="material-tree" class="panel category-tree" aria-label="商品分类"></aside><section class="classified-results">
      <div class="toolbar"><input id="material-query" type="search" aria-label="搜索材料" placeholder="编号、名称或规格" value="${esc(filters.query)}">
      <label class="checkbox-label"><input id="material-inactive" type="checkbox" ${filters.inactive?'checked':''}>包含停用材料</label></div>
      <p id="material-count" class="small muted" aria-live="polite"></p><div id="material-list" class="panel flush"></div>
    </section></div>`;
  const draw=()=>{
    const query=filters.query.trim().toLowerCase();
    const list=data.materials.filter(item=>(!filters.project||item.project_id===filters.project)&&
      (!filters.category||item.category_id===filters.category)&&
      filters.path.every((name,index)=>materialPath(item)[index]===name)&&
      (filters.inactive||item.active!==false)&&`${item.code} ${item.name} ${item.spec||''}`.toLowerCase().includes(query));
    $('#material-count').textContent=`共 ${list.length} 项材料`;
    $('#material-list').innerHTML=table(['项目','材料分类','商品编号','名称 / 规格','主要单位','可选单位','主单位参考进价','主单位参考售价','状态','操作'],
      list.map(item=>[esc(nameOf('projects',item.project_id)),esc([nameOf('categories',item.category_id),...materialPath(item)].join(' / ')),esc(item.code),
        `${esc(item.name)}<br><span class="muted">${esc(item.spec)}</span>`,esc(item.unit),esc((item.units||[item.unit]).join('、')),
        format(item.net_purchase,'price'),format(item.net_sale,'price'),tag(item.active===false?'停用':'启用',item.active===false?'':'green'),
        `<button class="link" data-action="edit-material" data-id="${esc(item.id)}">编辑</button>`]),'没有符合条件的材料');
  };
  const mark=mountCategoryTree($('#material-tree'),materialTree(data,classification),'materialTreeCollapsed',node=>{
    Object.assign(filters,{project:node.project,category:node.category,path:node.path,key:node.key});draw();
  });
  mark(filters.key);
  $('#material-query').oninput=event=>{filters.query=event.target.value;draw();};
  $('#material-inactive').onchange=event=>{filters.inactive=event.target.checked;draw();};
  draw();
}

async function renderPartyDirectory(content){
  const directory = state.partyDirectory = await api('/api/v1/party-directory');
  const filter = state.partyFilter ||= { role: '', category: '', query: '' };
  content.innerHTML = heading('往来单位','按客户、供应商及二级分类管理单位档案',
    '<button class="primary" data-action="new-party">＋ 新增单位</button>') +
    `<div class="classified-layout"><aside id="party-tree" class="panel category-tree" aria-label="往来单位分类"></aside>
    <section class="panel classified-results"><div class="toolbar"><input id="party-query" type="search" aria-label="搜索往来单位" placeholder="输入单位编号或全称" value="${esc(filter.query)}"></div><div id="party-directory-results"></div></section></div>`;
  const draw = () => {
    const query = filter.query.trim().toLowerCase();
    const rows = directory.parties.filter(p =>
      (!filter.role || p.roles.includes(filter.role)) &&
      (!filter.category || (p.category_ids[filter.role] || 'none') === filter.category) &&
      (!query || [p.code,p.name].some(value=>value.toLowerCase().includes(query))));
    $('#party-directory-results').innerHTML = table(['单位编号','单位全称','合作类型','二级分类','状态','操作'],
      rows.sort((a,b)=>a.code.localeCompare(b.code,'zh-CN',{numeric:true})).map(p=>[
        esc(p.code),esc(p.name),esc(p.roles.map(r=>partyRoleLabels[r]).join('、')),
        esc(p.roles.map(r=>`${partyRoleLabels[r]} / ${directory.categories.find(c=>c.id===p.category_ids[r])?.name || '未分类'}`).join('；')),
        tag(p.active?'启用':'停用',p.active?'green':''),`<button class="link" data-action="edit-party" data-id="${esc(p.id)}">编辑</button>`
      ]),'没有符合条件的往来单位');
  };
  const root={label:'全部单位',key:':',role:'',category:'',children:partyRoleKeys.map(role=>({
    label:partyRoleLabels[role],key:role+':',role,category:'',
    action:`<button type="button" class="link tree-action" data-action="new-party-category" data-role="${role}" aria-label="新增${partyRoleLabels[role]}二级分类">＋</button>`,
    children:[
      ...directory.categories.filter(c=>c.role===role).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')).map(c=>({
        label:c.name,key:role+':'+c.id,role,category:c.id,
        action:`<button type="button" class="link tree-action" data-action="edit-party-category" data-id="${esc(c.id)}" aria-label="编辑 ${esc(c.name)}">编辑</button>`
      })),
      {label:'未分类',key:role+':none',role,category:'none'}
    ]
  }))};
  const mark=mountCategoryTree($('#party-tree'),root,'partyTreeCollapsed',node=>{
    filter.role=node.role;filter.category=node.category;draw();
  });
  mark(filter.role+':'+filter.category);
  $('#party-query').oninput=event=>{filter.query=event.target.value;draw();};
  draw();
}

function partyEditor(party){
  const filter=state.partyFilter;
  const roles=party?.roles ?? (filter.role?[filter.role]:[]);
  const categories=party?.category_ids ?? (filter.category && filter.category!=='none'?{[filter.role]:filter.category}:{});
  const optional=[['联系人','contact'],['电话','phone'],['手机','mobile'],['电子邮件','email'],['公司地址','address'],['纳税人识别号','tax_id'],['开户银行','bank'],['银行账号','bank_account'],['备注','remark']];
  formModal(party?'编辑往来单位':'新增往来单位',`<div class="form-grid two">${field('单位编号','code',party?.code,'required maxlength="100"')}${field('单位全称','name',party?.name,'required maxlength="300"')}</div>
    <fieldset class="party-roles"><legend>合作类型（可多选）</legend>${partyRoleKeys.map(role=>`<div><label class="checkbox-label"><input type="checkbox" name="role_${role}" ${roles.includes(role)?'checked':''}>${partyRoleLabels[role]}</label>${selectField(`${partyRoleLabels[role]}二级分类`,`category_${role}`,state.partyDirectory.categories.filter(c=>c.role===role),categories[role])}</div>`).join('')}</fieldset>
    <div class="form-grid two">${optional.map(([label,key])=>field(label,key,party?.[key])).join('')}<label>状态<select name="active"><option value="yes">启用</option><option value="no" ${party?.active===false?'selected':''}>停用</option></select></label></div>`,
    body=>api('/api/v1/party-directory',{...body,id:party?.id,active:body.active==='yes',
      roles:partyRoleKeys.filter(role=>body[`role_${role}`]),
      category_ids:Object.fromEntries(partyRoleKeys.map(role=>[role,body[`category_${role}`]]))}));
  const form=$('#entry-form');
  form.onsubmit=event=>{event.preventDefault();$('#save-entry').click();};
  for(const role of partyRoleKeys){
    const check=form.elements[`role_${role}`], select=form.elements[`category_${role}`];
    check.onchange=()=>{select.disabled=!check.checked;};
    check.onchange();
  }
}

function partyCategoryEditor(role, category){
  formModal(`${partyRoleLabels[role]} · ${category?'编辑':'新增'}二级分类`,
    field('分类名称','name',category?.name,'required maxlength="100"'),
    body=>api('/api/v1/party-categories',{...body,role,id:category?.id}));
  $('#entry-form').onsubmit=event=>{event.preventDefault();$('#save-entry').click();};
}

function openingReport(result){
  const sections=result.summary;
  const moneyKeys=['receivable','payable','advance_received','advance_paid'];
  const moneyLabels=['应收','应付','预收','预付'];
  const snapshot=`<section class="panel"><h2>期初汇总</h2>${table(['库存明细','往来余额明细',...moneyLabels],
    [[result.stock.length,result.parties.length,...moneyKeys.map(key=>format(sections.totals[key]))]])}
    ${table(['公司','项目','仓库','单位','材料数','期初数量','期初成本金额'],sections.stock.map(row=>[
      esc(row.company),esc(row.project),esc(row.warehouse),esc(row.unit),row.count,format(row.quantity,'quantity'),format(row.cost)]))}</section>`;
  const comparison=sections.comparison.length?`<details class="panel"><summary>应收应付差异（${sections.comparison.length} 组）</summary>
    <p class="small muted">按项目和往来单位对照历史购销单的待收、待付金额。差额等于本次期初减历史合计。交接期间的收付款等变动会产生差额，请与管家婆切换日前的余额表核对。</p>
    ${table(['项目','往来单位','期初应收','历史待收','应收差额','期初应付','历史待付','应付差额','历史缺余额单据'],
      sections.comparison.map(row=>[
        esc(nameOf('projects',row.project_id)),esc(row.party),format(row.receivable),format(row.history_receivable),format(row.difference_receivable),
        format(row.payable),format(row.history_payable),format(row.difference_payable),row.missing]))}</details>`:'';
  return snapshot+comparison+
    `<details class="panel"><summary>期初库存明细（${result.stock.length} 条）</summary>
      ${table(['公司','项目','仓库','材料编号','名称','单位','数量','成本金额'],result.stock.map(row=>[
        esc(row.company),esc(row.project),esc(row.warehouse),esc(row.code),esc(row.name),esc(row.unit),
        format(row.quantity,'quantity'),format(row.cost)]))}</details>
    <details class="panel"><summary>期初往来明细（${result.parties.length} 条）</summary>
      ${table(['公司','项目','往来单位编号','往来单位',...moneyLabels],result.parties.map(row=>[
        esc(row.company),esc(row.project),esc(row.code),esc(row.party),...moneyKeys.map(key=>format(row[key]))]))}</details>`;
}

async function renderOpening(content){
  const {opening}=await api('/api/v1/opening');
  const title=heading('期初导入与核对','按切换日接续库存与往来');
  if(opening){
    content.innerHTML=title+`<div class="notice info">已入账，切换日 ${esc(opening.date)} · 备份 ${esc(opening.backup)}</div>`+openingReport(opening);
    return;
  }
  content.innerHTML=title+`<section class="panel"><p>切换日是开始在本系统记账的第一天。请用管家婆截至前一天收盘的库存和四类往来余额填写模板，覆盖本账套所有公司和启用项目。某张表确实没有期初余额时，上传仅有表头的模板。</p>
    ${state.data.companies.length?'':'<div class="notice">账套还没有本方公司。<button class="link" data-route="companies">先添加本方公司</button></div>'}
    <form id="opening-form"><div class="form-grid">
      ${field('切换日期','date','','type="date" required')}
      <div><label>期初库存 CSV<input name="stock" type="file" accept=".csv,text/csv" required></label><button type="button" id="stock-template">下载库存模板</button></div>
      <div><label>期初往来 CSV<input name="parties" type="file" accept=".csv,text/csv" required></label><button type="button" id="party-template">下载往来模板</button></div>
    </div><p class="small muted">用 Excel 填表后另存为 CSV UTF-8。公司、项目、仓库、单位须与系统档案一致，往来用档案编号匹配。</p>
    <div class="btns"><button class="primary" type="submit">检查并预览</button><button id="opening-commit" type="button" disabled>确认期初入账</button></div>
    <p id="opening-error" class="error" role="alert"></p></form></section><div id="opening-result" aria-live="polite"></div>`;
  const saveTemplate=(headers,name)=>{
    const url=URL.createObjectURL(new Blob(['\uFEFF'+headers.join(',')+'\r\n'],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download=name;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  $('#stock-template').onclick=()=>saveTemplate(openingStockHeaders,'期初库存导入模板.csv');
  $('#party-template').onclick=()=>saveTemplate(openingPartyHeaders,'期初往来导入模板.csv');
  const form=$('#opening-form'), error=$('#opening-error'), result=$('#opening-result'), commit=$('#opening-commit');
  const previewButton=form.querySelector('[type=submit]');
  let preview=null, version=0;
  form.onchange=()=>{
    version++;
    preview=null;
    commit.disabled=true;
    result.innerHTML='';
    error.textContent='';
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const requestVersion=++version;
    preview=null;error.textContent='';result.innerHTML='';commit.disabled=true;previewButton.disabled=true;
    try{
      const input={date:form.elements.date.value,
        stock:parseImportCsv(await form.elements.stock.files[0].text(),openingStockHeaders,true),
        parties:parseImportCsv(await form.elements.parties.files[0].text(),openingPartyHeaders,true)};
      const checked=await api('/api/v1/opening/preview',input);
      if(requestVersion!==version)return;
      const errors=checked.errors.length?table(['表格','第几行','校验问题'],checked.errors.map(item=>[esc(item.table),item.row,esc(item.message)])):'';
      error.textContent=checked.issues.join('。');
      result.innerHTML=errors+openingReport(checked);
      if(!checked.errors.length&&!checked.issues.length){
        preview={...input,digest:checked.digest};
        commit.disabled=false;
      }
    }catch(problem){if(requestVersion===version)error.textContent=problem.message;}
    finally{previewButton.disabled=false;}
  };
  commit.onclick=async()=>{
    const input=preview;
    if(!input||!await askConfirmation(`以 ${input.date} 为切换日确认期初入账？系统会先备份当前账套。`)||input!==preview)return;
    commit.disabled=true;previewButton.disabled=true;
    try{
      await api('/api/v1/opening/commit',input);
      pageDirty=false;publishDirty();
      await refresh();toast('期初已入账');
    }catch(problem){error.textContent=problem.message;commit.disabled=false;previewButton.disabled=false;}
  };
}

function renderDocumentImport(type){
  const label=type==='sale'?'销售':'采购';let pending=null;
  $('#content').innerHTML=heading(`批量导入${label}单`,'先下载模板、填写表格，再检查并生成单据草稿')+`<section class="panel"><div class="notice info">每行填写一种材料；同一张单据的各行填写相同的“单据分组”和单头信息。公司、项目名称及材料编号须与系统资料完全一致。日期格式：2026-11-04；是否开票填写“是”或“否”。税率填写数字，例如 13；不含税单价填 0 表示真实零价。</div><p>模板为 UTF-8 CSV，可用 Excel 打开填写；保存时请选择“CSV UTF-8（逗号分隔）”。目前不支持直接导入 .xlsx 文件。</p><p>数量单位和计价单位须已在材料档案中设置。每个系数表示一单位录入数量对应的库存或计价数量；单位相同时填 1。导入只创建草稿，不改变库存。</p><div class="btns"><button id="import-template">下载${label}模板</button><input type="file" id="import-file" accept=".csv,text/csv" aria-label="选择已填写的 CSV 文件"><button id="import-preview" class="primary">检查表格</button></div><div id="import-status" role="alert"></div><div id="import-result"></div></section>`;
  $('#import-template').onclick=()=>{const blob=new Blob(['\uFEFF'+importHeaders.join(',')+'\r\n'],{type:'text/csv;charset=utf-8'});const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=`${label}单导入模板.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);};
  $('#import-file').onchange=()=>{pending=null;$('#import-result').innerHTML='';pageDirty=!!$('#import-file').files.length;publishDirty();};
  $('#import-preview').onclick=async()=>{const button=$('#import-preview');button.disabled=true;pending=null;$('#import-result').innerHTML='';
    try{const file=$('#import-file').files[0];if(!file)throw new Error('请先选择填写好的 CSV 文件');if(file.size>8*1024*1024)throw new Error('文件不能超过 8 MB');
      const rows=parseImportCsv(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
      const preview=await api('/api/v1/import-documents/preview',{type,rows});pending={type,rows,batch_id:crypto.randomUUID()};
      $('#import-status').textContent=`检查通过：${preview.count} 张单据，共 ${preview.line_count} 行明细。`;
      $('#import-result').innerHTML=table(['单据分组','日期','往来单位','材料行数'],preview.groups.map(x=>[esc(x.source),esc(x.date),esc(x.party),x.line_count]))+'<div class="btns"><button id="import-commit" class="primary">确认生成草稿</button></div>';
      $('#import-commit').onclick=async event=>{const commit=event.currentTarget;commit.disabled=true;try{const result=await api('/api/v1/import-documents/commit',pending);pending=null;pageDirty=false;publishDirty();$('#import-status').textContent=`已生成 ${result.count} 张单据草稿，可到单据查询或草稿中心逐张核对。`;$('#import-result').innerHTML='';toast('单据草稿已生成');}catch(error){$('#import-status').textContent=error.message;commit.disabled=false;}};
    }catch(error){$('#import-status').textContent=error instanceof TypeError?'文件编码不是 UTF-8，请另存为 CSV UTF-8':error.message;}finally{button.disabled=false;}
  };
}

function renderTransferDraft(existing){
  const d=state.data,item=existing||{date:localDate(),lines:[{}]};
  const posted=item.status==='posted';
  const headSelect=(label,name,items,value)=>`<label>${label}<select name="${name}" aria-label="${label}" required>${options(items,value)}</select></label>`;
  $('#content').innerHTML=heading('调拨草稿','选择双方项目及材料，确认单位换算')+`<div class="notice">当前只能保存草稿，不会改变库存。调拨过账和成本联动仍在开发。</div><form id="transfer-form"><div class="form-grid">${headSelect('本方公司 *','company_id',d.companies.filter(x=>x.active!==false),item.company_id)}${headSelect('调出项目 *','source_project_id',d.projects,item.source_project_id)}${headSelect('调入项目 *','target_project_id',d.projects,item.target_project_id)}${field('业务日期 *','date',item.date,'type="date" required')}${field('摘要','summary',item.summary)}</div><div id="transfer-lines"></div><div class="btns"><button type="button" id="transfer-add">＋ 添加材料行</button><button class="primary" type="submit">保存草稿</button></div><p id="transfer-error" class="error" role="alert"></p></form>`;
  const form=$('#transfer-form'), lines=structuredClone(item.lines?.length?item.lines:[{}]);
  $('#content h1').textContent=posted?'修改调拨单':'调拨单';
  $('#content .notice').textContent='同公司项目间调拨；两端库存一起生效。不产生应收应付。材料及单位关系须逐行确认。';
  form.querySelector('[type=submit]').textContent=posted?'保存已过账修改':'保存草稿';
  if(state.data.permissions?.includes('post')){
    const button=document.createElement('button');button.type='button';button.textContent=posted?'核对原账':'保存并过账';
    form.querySelector('.btns').append(button);
    button.onclick=async()=>{
      if(!form.reportValidity())return;
      collect();button.disabled=true;
      try{
        const data=Object.fromEntries(new FormData(form));
        const check=await api('/api/v1/transfer-migration-check?'+new URLSearchParams({source:data.source_project_id,target:data.target_project_id}));
        if(!check.safe)throw new Error('原账须先核对：'+check.issues.map(x=>x.number??x.id).slice(0,3).join('、'));
        if(posted){toast('原账核对通过');return;}
        const draft=await api('/api/v1/transfer-drafts',{...data,id:item.id,revision:item.revision,lines});
        item.id=draft.id;item.revision=draft.revision;
        await api(`/api/v1/transfer-drafts/${draft.id}/post`,{revision:draft.revision});
        pageDirty=false;publishDirty();toast('调拨已过账，两端库存已同步');notify('finished',{kind:'transfer'});
      }catch(error){$('#transfer-error').textContent=error.message;}finally{button.disabled=false;}
    };
  }
  const collect=()=>{document.querySelectorAll('#transfer-lines [data-line]').forEach(el=>{const row=lines[Number(el.dataset.line)];row[el.dataset.key]=el.type==='checkbox'?el.checked:el.value;});};
  const draw=()=>{const from=form.elements.source_project_id.value,to=form.elements.target_project_id.value;
    const materialOptions=(project,value)=>options(d.materials.filter(x=>x.project_id===project&&x.active!==false),value,x=>`${x.code} ${x.name} ${x.spec||''}（${x.unit}）`,'选择材料');
    $('#transfer-lines').innerHTML=lines.map((line,i)=>`<section class="panel"><h2>材料 ${i+1}</h2><div class="form-grid"><label>调出材料 *<select data-line="${i}" data-key="source_material_id" aria-label="第${i+1}行调出材料" required>${materialOptions(from,line.source_material_id)}</select></label><label>调入材料 *<select data-line="${i}" data-key="target_material_id" aria-label="第${i+1}行调入材料" required>${materialOptions(to,line.target_material_id)}</select></label><label>数量 *<input data-line="${i}" data-key="quantity" aria-label="第${i+1}行数量" value="${esc(line.quantity||'')}" required inputmode="decimal"></label><label>录入数量单位 *<input data-line="${i}" data-key="quantity_unit" aria-label="第${i+1}行数量单位" value="${esc(line.quantity_unit||line.source_unit||'')}" required></label><label>调出单位折算系数 *<input data-line="${i}" data-key="source_factor" aria-label="第${i+1}行调出系数" value="${esc(line.source_factor||'1')}" required inputmode="decimal"></label><label>调入单位折算系数 *<input data-line="${i}" data-key="target_factor" aria-label="第${i+1}行调入系数" value="${esc(line.target_factor||'1')}" required inputmode="decimal"></label></div><p class="small muted">两个系数均表示每个录入数量分别折算为两边材料主要单位的数量。</p><label class="checkbox-label"><input type="checkbox" data-line="${i}" data-key="mapping_confirmed" ${line.mapping_confirmed?'checked':''}>我已核对两边材料及单位对应关系</label> <button type="button" data-remove-transfer="${i}">移除此行</button></section>`).join('');};
  form.onchange=event=>{if(['source_project_id','target_project_id'].includes(event.target.name)){collect();for(const row of lines){if(event.target.name==='source_project_id')row.source_material_id='';else row.target_material_id='';row.mapping_confirmed=false;}draw();}};
  form.addEventListener('input',event=>{const el=event.target;if(!['source_material_id','target_material_id','quantity_unit','source_factor','target_factor'].includes(el.dataset.key))return;const i=Number(el.dataset.line);lines[i].mapping_confirmed=false;const checkbox=form.querySelector(`[data-line="${i}"][data-key="mapping_confirmed"]`);if(checkbox)checkbox.checked=false;});
  $('#transfer-add').onclick=()=>{collect();if(lines.length>=200)return;lines.push({});pageDirty=true;publishDirty();draw();};
  $('#transfer-lines').onclick=event=>{const button=event.target.closest('[data-remove-transfer]');if(!button)return;collect();lines.splice(Number(button.dataset.removeTransfer),1);if(!lines.length)lines.push({});pageDirty=true;publishDirty();draw();};
  form.onsubmit=async event=>{event.preventDefault();collect();try{const data=Object.fromEntries(new FormData(form));const button=form.querySelector('[type=submit]');button.disabled=true;try{await api(posted?`/api/v1/transfers/${item.id}`:'/api/v1/transfer-drafts',{...data,id:item.id,revision:item.revision,lines});pageDirty=false;publishDirty();toast(posted?'调拨两端已同步修改':'调拨草稿已保存');notify('finished',{kind:'transfer'});}finally{button.disabled=false;}}catch(error){$('#transfer-error').textContent=error.message;}};
  draw();
}

function queryControls(filters, {history=false, includeHistory=false, type='', page='documents'}={}) {
  const choices = (values, value, blank) => options(values.map(([id,name])=>({id,name})), value, item=>item.name, blank);
  const partyLabel=type==='purchase'?'供货单位':type==='sale'?'客户或结算单位':'往来单位或班组';
  return `<form class="panel document-query" id="document-query" aria-label="单据筛选">
    <div class="document-query-dates">
      ${field(history?'录单日期起':'业务日期起','from',filters.from,'type="date"')}
      ${field(history?'录单日期止':'业务日期止','to',filters.to,'type="date"')}
      <div class="btns document-query-presets">${[['today','今天'],['yesterday','昨天'],['7','近7天'],['30','近30天']].map(([range,label])=>`<button type="button" data-query-range="${range}">${label}</button>`).join('')}</div>
    </div>
    <div class="document-query-fields">
      <label>项目<select name="project">${options(state.data.projects,filters.project,item=>item.name,'全部项目')}</select></label>
      ${history?'':`<label>公司<select name="company">${options(state.data.companies,filters.company,item=>item.name,'全部公司')}</select></label>`}
      ${!history&&page==='documents'?`<label>单据状态<select name="status">${choices(['draft','posted','reversed',...(includeHistory?['historical']:[])].map(key=>[key,labels[key]]),filters.status,'全部状态')}</select></label>`:''}
      ${includeHistory?`<label>来源<select name="origin">${choices([['local','本系统录入'],['history','历史导入']],filters.origin,'全部来源')}</select></label>`:''}
      ${!history&&!type?`<label>单据类型<select name="type">${choices(['purchase','sale','finance','issue','other_in','other_out',...returnTypes].map(key=>[key,labels[key]]),filters.type,'全部类型')}</select></label>`:''}
      ${field(partyLabel,'party',filters.party,'placeholder="输入名称"')}
      ${type==='finance'?'':field('商品','material',filters.material,'placeholder="输入编号、名称或规格"')}
      ${field(history?'原单号':'单据编号','number',filters.number,'placeholder="输入单号"')}
      ${history?field('原门店或仓库','store',filters.store,'placeholder="输入名称或门店编号"'):''}
      ${history?`<label>原表结算状态<select name="settlement">${choices([['settled','已结清'],['outstanding','有待收付金额']],filters.settlement,'全部状态')}</select></label>`:''}
    </div>
    <div class="btns"><button class="primary" type="submit">查询</button><button type="button" data-query-clear>重置</button>
    ${history?`<label class="checkbox-label"><input type="checkbox" name="pending" ${filters.pending?'checked':''}>仅看待映射</label>`:''}</div>
    <div class="error" role="alert" id="document-query-error"></div>
  </form>`;
}

function bindQuery(run) {
  const form=$('#document-query');
  const error=form.querySelector('#document-query-error');
  const apply=async()=>{
    const filters=Object.fromEntries(new FormData(form));
    if(filters.from&&filters.to&&filters.from>filters.to){error.textContent='开始日期不能晚于结束日期';return;}
    error.textContent='';
    try{await run(filters);}catch(e){error.textContent=e.message;}
  };
  form.onsubmit=event=>{event.preventDefault();void apply();};
  form.querySelector('[data-query-clear]').onclick=()=>{
    for(const input of form.querySelectorAll('input,select')){
      if(input.type==='checkbox')input.checked=false;else input.value='';
    }
    void apply();
  };
  for(const button of form.querySelectorAll('[data-query-range]')) button.onclick=()=>{
    const range=button.dataset.queryRange;
    const today=new Date();
    const offset=days=>new Date(Date.UTC(today.getFullYear(),today.getMonth(),today.getDate()-days)).toISOString().slice(0,10);
    form.elements.from.value=offset(range==='today'?0:range==='yesterday'?1:Number(range)-1);
    form.elements.to.value=offset(range==='yesterday'?1:0);
    void apply();
  };
}

async function renderDocumentQuery(content) {
  const recycle=state.page==='recycle', drafts=state.page==='drafts', type=state.docType||'';
  const includeHistory=state.data.role==='superadmin'&&!recycle&&!drafts&&(!type||['purchase','sale','finance'].includes(type));
  const docs=state.docs=await api('/api/v1/documents'+(includeHistory?'?include_history=1':''));
  const visible=docs.filter(doc=>(recycle?doc.status==='deleted':doc.status!=='deleted')&&
    (!drafts||doc.status==='draft')&&(!type||doc.type===type||doc.type===type+'_return'));
  content.innerHTML=heading(recycle?'单据回收站':drafts?'草稿中心':type?labels[type]+'单据查询':'单据中心',
    recycle?'查看已删除的单据':includeHistory?'查询本系统单据和管家婆导入单据':'查询本系统录入的业务单据',
    recycle||type==='finance'?'':'<button class="primary" data-action="new-document">＋ 新建单据</button>')+
    queryControls(state.documentFilters||{},{type,page:state.page,includeHistory})+'<div id="document-query-results" aria-live="polite"></div>';
  const result=$('#document-query-results'), pageSize=50,selected=new Set();
  const keyOf=doc=>JSON.stringify([doc.id,doc.status==='historical',doc.type==='finance']);
  const printable=doc=>doc.status==='historical'||['purchase','sale','issue','other_in','other_out','transfer',...returnTypes].includes(doc.type);
  const mutable=doc=>doc.status!=='historical'&&!doc.count_id&&['purchase','sale','issue','other_in','other_out','transfer',...returnTypes].includes(doc.type);
  let currentMatches=[],pageMatches=[],busy=false;
  const selectedDocs=()=>currentMatches.filter(doc=>selected.has(keyOf(doc)));
  const updateSelection=()=>{
    const rows=selectedDocs(),tooMany=rows.length>100,none=!rows.length;
    $('#batch-selected').textContent=`已选 ${rows.length} 张${tooMany?'，每批最多 100 张':''}`;
    $('#batch-print').disabled=busy||none||tooMany||!rows.every(printable);
    if($('#batch-post'))$('#batch-post').disabled=busy||none||tooMany||!rows.every(doc=>mutable(doc)&&doc.status==='draft');
    if($('#batch-delete'))$('#batch-delete').disabled=busy||none||tooMany||!rows.every(doc=>mutable(doc)&&['draft','posted'].includes(doc.status));
    if($('#batch-restore'))$('#batch-restore').disabled=busy||none||tooMany||!rows.every(doc=>mutable(doc)&&doc.status==='deleted');
    for(const checkbox of result.querySelectorAll('[data-document-selection]')){
      checkbox.checked=selected.has(checkbox.dataset.documentSelection);
      checkbox.disabled=busy;
    }
    const all=$('#batch-page');
    all.checked=Boolean(pageMatches.length)&&pageMatches.every(doc=>selected.has(keyOf(doc)));
    all.indeterminate=!all.checked&&pageMatches.some(doc=>selected.has(keyOf(doc)));
    all.disabled=busy||!pageMatches.length;
    $('#batch-all').disabled=busy||!currentMatches.length||currentMatches.length>100;
    $('#batch-clear').disabled=busy||none;
  };
  const draw=filters=>{
    const matches=filterDocuments(visible,filters,state.data.materials);
    currentMatches=matches;
    const pages=Math.max(1,Math.ceil(matches.length/pageSize));
    const page=state.documentPage=Math.min(state.documentPage||1,pages);
    pageMatches=matches.slice((page-1)*pageSize,page*pageSize);
    result.innerHTML=`<div class="toolbar document-batch" aria-label="批量操作">
      <label class="checkbox-label"><input type="checkbox" id="batch-page">全选本页</label>
      <button type="button" id="batch-all">全选筛选结果</button><button type="button" id="batch-clear">清空勾选</button>
      <span id="batch-selected" class="small muted" role="status"></span>
      <button type="button" id="batch-print">批量打印</button><button type="button" id="document-export">导出本系统单据</button>
      ${recycle?'<button type="button" id="batch-restore">批量恢复</button>':
        '<button type="button" id="batch-post">草稿批量过账</button><button type="button" class="danger" id="batch-delete">批量删除</button>'}
      </div><p class="small muted">共 ${matches.length} 张单据 · 每批最多 100 张 · 历史单据可勾选打印</p>
      <p class="error" id="batch-error" role="alert"></p><section class="panel flush">${table(
      ['选择','单据编号','日期','类型','公司 / 项目','往来 / 班组 / 原因','金额 / 成本','状态','操作'],
      pageMatches.map(doc=>[`<input type="checkbox" aria-label="选择 ${esc(doc.number)}" data-document-selection="${esc(keyOf(doc))}">`,esc(doc.number),esc(doc.date),esc(doc.document_label||labels[doc.type]),
        `${allocationTag(doc)}${doc.company_id?esc(nameOf('companies',doc.company_id))+'<br>':''}<span class="muted">${doc.type==='finance'&&!doc.project_id?'—':esc(nameOf('projects',doc.project_id))}</span>`,
        esc(['other_in','other_out'].includes(doc.type)?doc.summary:doc.type==='issue'?doc.team:doc.party),
        doc.status==='historical'?`${doc.type==='finance'?'':'<span class="muted">含税</span> '}${format(doc.gross)}`:['issue','issue_return','other_out'].includes(doc.type)?'按原单 / 平均成本':format(doc.net),
        tag(labels[doc.status],doc.status==='historical'?'blue':doc.status==='posted'?'green':doc.status==='reversed'?'red':''),
        doc.status==='historical'
          ?`<button class="link" data-action="view-imported-document" data-id="${esc(doc.id)}" data-kind="${doc.type}">查看</button> <button class="link" data-action="edit-imported-document" data-id="${esc(doc.id)}" data-kind="${doc.type}">修改</button>`
          :doc.machine_payment_id?`<button class="link" data-action="view-machine" data-kind="payments" data-id="${esc(doc.machine_payment_id)}">查看机械付款</button>`:doc.type==='finance'?`<button class="link" data-action="edit-finance-entry" data-id="${esc(doc.id)}">查看 / 修改</button>`
          :`<button class="link" data-action="view-document" data-id="${esc(doc.id)}">查看</button>${recycle?`<button class="link" data-action="restore-document" data-id="${esc(doc.id)}">恢复</button>`:''}`
      ]),'没有符合筛选条件的单据')}</section>${pages>1?`<div class="pager"><span>第 ${page} / ${pages} 页</span><button data-doc-page="${page-1}" ${page===1?'disabled':''}>上一页</button><button data-doc-page="${page+1}" ${page===pages?'disabled':''}>下一页</button></div>`:''}`;
    result.insertAdjacentHTML('beforeend',`<footer class="document-query-summary" aria-label="筛选结果合计"><strong>筛选合计：${matches.length} 张</strong>${documentTotals(matches).map(group=>`<div class="query-summary-group"><b>${esc(labels[group.kind]||group.kind)} · ${esc(labels[group.status]||group.status)} ${group.count}张</b>${Object.entries(group.fields).filter(([,v])=>v.missing<group.count).map(([key,value])=>`<span>${{net:'不含税',tax:'税额',gross:group.isFinance?'金额':'含税'}[key]}：${format(value.value)}${value.missing?`（缺${value.missing}张金额）`:''}</span>`).join('')}</div>`).join('')}</footer>`);
    result.classList.add('has-fixed-summary');
    updateSelection();
  };
  result.onchange=event=>{
    if(event.target.matches('[data-document-selection]')){
      const key=event.target.dataset.documentSelection;
      if(event.target.checked)selected.add(key);else selected.delete(key);
    }else if(event.target.id==='batch-page'){
      for(const doc of pageMatches){
        if(event.target.checked)selected.add(keyOf(doc));else selected.delete(keyOf(doc));
      }
    }else return;
    updateSelection();
  };
  result.onclick=async event=>{
    const target=event.target.closest('button');
    if(!target||busy)return;
    if(target.id==='document-export'){
      try{const filters=Object.fromEntries(new FormData($('#document-query')));const response=await fetch('/api/v1/document-export?'+new URLSearchParams({...filters,kind:type,status:drafts?'draft':recycle?'deleted':filters.status||''}),{headers:accountHeaders});if(!response.ok)throw new Error((await response.json()).error);const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download='单据明细-'+localDate()+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){toast(error.message);}return;
    }
    if(target.id==='batch-all'){currentMatches.forEach(doc=>selected.add(keyOf(doc)));updateSelection();return;}
    if(target.id==='batch-clear'){selected.clear();updateSelection();return;}
    if(['batch-print','batch-post','batch-delete','batch-restore'].includes(target.id)){
      const rows=selectedDocs();
      if(!rows.length||rows.length>100)return;
      try{
        $('#batch-error').textContent='';
        const operation=target.id.slice(6);
        if(operation!=='print'){
          const title={post:'过账',delete:'删除到回收站',restore:'恢复'}[operation];
          if(!await askConfirmation(`确认将勾选的 ${rows.length} 张单据${title}并更新库存？`))return;
        }
        busy=true;updateSelection();
        if(operation==='print'){
          const batch=await api('/api/v1/print/batches',{items:rows.map(doc=>({
            id:doc.id,historical:doc.status==='historical',finance:doc.type==='finance',
          }))});
          notify('open-print-batch',{batch:batch.batch});
        }else{
          await api('/api/v1/documents/batch',{operation,request_id:crypto.randomUUID(),
            items:rows.map(({id,updated_at,status,revision})=>({id,updated_at:updated_at||'',status,revision}))});
          await refresh();
          toast('批量操作完成，已更新库存并保留日志');
        }
      }catch(error){
        if($('#batch-error'))$('#batch-error').textContent=error.message;
      }finally{
        busy=false;
        if(result===$('#document-query-results'))updateSelection();
      }
      return;
    }
    const button=event.target.closest('[data-doc-page]');
    if(!button)return;
    state.documentPage=Number(button.dataset.docPage);
    draw(state.documentFilters||{});
  };
  bindQuery(filters=>{if(busy)return;selected.clear();state.documentPage=1;state.documentFilters=filters;draw(filters);});
  draw(state.documentFilters||{});
}

async function renderHistory() {
  const kind=state.historyKind;
  const tabs=`<div class="page-tabs">${[['purchase','采购记录'],['sale','销售记录'],['parties','往来余额'],['finance','财务记录']].map(([key,label])=>`<button data-history="${key}" class="${kind===key?'active':''}">${label}</button>`).join('')}</div>`;
  if(['purchase','sale'].includes(kind)){
    const saved=state.historyFilters ||= {};
    $('#content').innerHTML=heading('历史档案','保留原值、单号与来源；这些记录未计入当前试用库存')+tabs+
      queryControls(saved[kind]||{},{history:true,type:kind})+'<div id="history-results" aria-live="polite"></div>';
    bindQuery(async filters=>{saved[kind]=filters;state.archivePage=1;await loadHistory();});
    await loadHistory();
    return;
  }
  $('#content').innerHTML=heading('历史档案','保留原值、单号与来源；这些记录未计入当前试用库存')+tabs+`<div class="toolbar"><input type="search" id="history-query" aria-label="单号或往来单位" value="${esc(state.archiveQuery)}" placeholder="输入单号或往来单位"><button class="primary" id="history-run">查询</button></div><div id="history-results"></div>`;
  $('#history-run').onclick=async()=>{state.archiveQuery=$('#history-query').value;await loadHistory();};
  $('#history-query').onkeydown=event=>{if(event.key==='Enter')$('#history-run').click();};
  await loadHistory();
}
async function loadHistory() {
  const kind=state.historyKind; const q=encodeURIComponent(state.archiveQuery);
  if(['purchase','sale'].includes(kind)) {
    const result=$('#history-results'), page=state.archivePage, filters=state.historyFilters?.[kind]||{};
    const token=state.archiveRequest=(state.archiveRequest||0)+1;
    const params=new URLSearchParams({...filters,kind,page,pending:filters.pending?'1':'0'});
    const data=await api('/api/v1/archive?'+params);
    if(token!==state.archiveRequest||result!==$('#history-results'))return;
    result.innerHTML=`<section class="panel flush">${table(['原单号','录单时间','往来单位','原仓库 / 分类','明细','含税金额','项目映射','操作'],data.items.map(x=>[esc(x.number),esc(x.date),esc(x.party),esc(x.source_group),x.line_count,format(x.gross),x.project_id?esc(nameOf('projects',x.project_id)):tag('待确认','orange'),`<button class="link" data-action="view-history" data-id="${esc(x.id)}">查看原单</button>`]),'没有符合筛选条件的历史单据')}</section><div class="pager"><span>共 ${data.total} 张 · 第 ${page} / ${Math.max(1,Math.ceil(data.total/30))} 页</span><button data-action="history-prev" ${page===1?'disabled':''}>上一页</button><button data-action="history-next" ${page*30>=data.total?'disabled':''}>下一页</button></div>`;
  } else if(kind==='parties') {
    const data=await api(`/api/v1/parties?q=${q}`);
    $('#history-results').innerHTML=`<div class="notice">这里显示导出当时的往来余额，不是已与新业务合并后的实时余额；资金账户余额不在本版核算。</div><section class="panel flush">${table(['单位编号','名称','类型','当前应付（原表）','当前应收（原表）','预收（原表）','预付（原表）'],data.items.map(x=>[esc(x.code),esc(x.name),esc(x.type),format(x.payable),format(x.receivable),format(x.advance_received),format(x.advance_paid)]))}</section>`;
  } else {
    const data=await api(`/api/v1/finance?q=${q}`);
    $('#history-results').innerHTML=`<div class="notice">财务档案含会计凭证、收付款和费用。原始负号保留，不将整表合计作为资金收入、支出或账户余额，也不据累计分配额猜测原购销核销关系。</div><section class="panel flush">${table(['原单号','录单时间','类型／归属','结算单位','原始金额','已分配','未分配','操作'],data.items.map(x=>[esc(x.number),esc(x.date),esc(x.type)+allocationTag(x),esc(x.party),format(x.amount),format(x.assigned),format(x.unassigned),`<button class="link" data-action="view-history" data-id="${esc(x.id)}" data-kind="finance">查看原单</button>`]))}</section>`;
  }
}
const historicalDocumentUrl=(id, finance)=>'/api/v1/historical-documents/'+(finance?'finance/':'')+encodeURIComponent(id);
const historicalLineFields=[
  ['code','商品编号'],['name','名称'],['spec','规格'],['unit','单位'],['quantity','数量'],
  ['net_price','不含税单价'],['tax_rate','税率%'],['net','不含税金额'],['tax','税额'],['gross','含税金额'],['remark','明细备注'],
];
const historicalLineValue=(line,key)=>key==='remark'?line.remark??line.raw?.['明细备注']:line[key];

async function viewHistory(id, original=true, finance=false) {
  const url=historicalDocumentUrl(id,finance);
  const doc=await api(url+(original?'?original=1':''));
  const purchase=doc.kind==='purchase';
  const store=doc.legacy_store_code?`<span>原门店：${esc(doc.legacy_store_code)} ${esc(doc.legacy_store_name)}</span>`:'';
  const amounts=finance
    ?table(['单据金额','已分配金额','未分配金额'],[[doc.amount,doc.assigned,doc.unassigned].map(value=>esc(value??'—'))])
    :table([original?'原表单据金额':'单据含税金额',purchase?'已付款':'已收款',purchase?'待付款':'待收款'],
      [[doc.gross,doc.paid,doc.outstanding].map(value=>esc(value??'—'))]);
  const details=finance?'':table(historicalLineFields.map(([,label])=>label),
    doc.lines.map(line=>historicalLineFields.map(([key])=>esc(historicalLineValue(line,key)))));
  const source=doc.source?`<div class="source-box">来源：${esc(doc.source.file)} · ${esc(doc.source.sheet)} · 第 ${esc(doc.source.row)} 行${original?`<br>文件校验：${esc(doc.source.sha256)}`:''}</div>`:'';
  const key=`data-id="${esc(id)}" data-kind="${doc.kind}"`;
  const actions=original?`<button data-action="view-imported-document" ${key}>查看当前单据</button>`
    :`<button data-action="view-history" ${key}>查看原始导出</button><button class="primary" data-action="edit-imported-document" ${key}>修改</button>`;
  const print=`<button data-action="print-document" ${key} data-source="history" data-original="${original?1:0}">打印预览</button>`;
  const note=original?'原始导出记录':doc.updated_at?`最近修改于 ${dateTime(doc.updated_at)}`:'按原始导出显示';
  const company=doc.allocation_status==='pending'?allocationTag(doc):doc.company_id?`<span>公司：${esc(nameOf('companies',doc.company_id))}</span>`:'';
  const project=doc.project_id||!finance?`<span>项目：${esc(nameOf('projects',doc.project_id))}</span>`:'';
  const origin=doc.source_group?`<span>原归属：${esc(doc.source_group)}</span>`:'';
  modal(doc.number,`<div class="status-line">${tag('历史导入','blue')}<span>${esc(doc.type||labels[doc.kind])}</span><span>${esc(doc.date)}</span><span>${esc(doc.party)}</span>${company}${project}${store}${origin}</div>${amounts}${details}${doc.remark?`<p class="footer-note">备注：${esc(doc.remark)}</p>`:''}<p class="footer-note">${esc(note)}</p>${source}`,print+actions+'<button data-action="close-modal">关闭</button>');
}

async function editHistoricalDocument(id, finance) {
  const url=historicalDocumentUrl(id,finance);
  const doc=await api(url);
  const select=(label,key,bucket)=>`<label>${label}<select name="${key}">${options(state.data[bucket],doc[key],item=>item.name,'未指定')}</select></label>`;
  const purchase=doc.kind==='purchase';
  const lineCells=(line={})=>[
    ...historicalLineFields.map(([key,label],index)=>{
      const numeric=index>=4&&key!=='remark';
      return `<input aria-label="${label}" data-history-key="${key}" value="${esc(historicalLineValue(line,key))}" maxlength="${numeric?64:500}" ${numeric?'inputmode="decimal"':''}>`;
    }),
    '<button type="button" class="link" data-remove-history-line>移除</button>',
  ];
  const lineTable=finance?'':table([...historicalLineFields.map(([,label])=>label),'操作'],doc.lines.map(lineCells));
  const amountFields=(finance?[['amount','单据金额'],['assigned','已分配金额'],['unassigned','未分配金额']]
    :[['gross','含税金额'],['paid',purchase?'已付款':'已收款'],['outstanding',purchase?'待付款':'待收款']])
    .map(([key,label])=>field(label,key,doc[key],'inputmode="decimal" maxlength="64"')).join('');
  const note=finance?'请核对单据金额及分配金额。更正记录用于查询和留档。':'修改明细时，请同时核对相关金额。历史单据更正用于查询和留档。';
  formModal('修改历史单据 '+doc.number,`<div id="history-edit"><div class="notice info">${note}</div>
    <div class="form-grid">
      ${field('业务日期','date',doc.date,'required maxlength="19"')}
      ${field(finance?'结算单位':purchase?'供货单位':'客户或结算单位','party',doc.party,'maxlength="500"')}
      ${select('项目','project_id','projects')}${select('公司','company_id','companies')}
      ${amountFields}
      <label class="wide">备注<textarea name="remark" maxlength="2000">${esc(doc.remark)}</textarea></label>
    </div>
    ${finance?'':`<h3>商品明细</h3>${lineTable}<button type="button" id="history-add-line">＋ 添加明细行</button>`}</div>`,
  body=>{
    if(finance)return api(url,{...body,revision:doc.revision});
    const lines=Array.from($('#history-edit tbody').rows,row=>Object.fromEntries(
      Array.from(row.querySelectorAll('[data-history-key]'),input=>[input.dataset.historyKey,input.value])));
    return api(url,{...body,revision:doc.revision,lines});
  });
  const dialog=$('#modal'), rows=$('#history-edit tbody');
  dialog.oncancel=async event=>{
    event.preventDefault();
    if(!modalDirty||await askConfirmation('历史单据修改尚未保存，继续关闭？'))dialog.close();
  };
  if(finance)return;
  $('#history-add-line').onclick=()=>{
    if(rows.rows.length>=1000)return;
    rows.insertAdjacentHTML('beforeend',`<tr>${lineCells().map(cell=>`<td>${cell}</td>`).join('')}</tr>`);
    rows.lastElementChild.querySelector('input').focus();
    modalDirty=true;publishDirty();
  };
  rows.onclick=event=>{
    const button=event.target.closest('[data-remove-history-line]');
    if(!button)return;
    if(rows.rows.length===1){toast('请至少保留一行明细');return;}
    button.closest('tr').remove();
    modalDirty=true;publishDirty();
  };
}
async function loadPrices() {
  const q=encodeURIComponent($('#price-search').value);const project=encodeURIComponent($('#price-project').value);const zero=$('#price-zero').checked?'1':'0';
  const data=await api(`/api/v1/prices?q=${q}&project=${project}&zero=${zero}`);
  $('#price-results').innerHTML=`<p class="small muted">匹配 ${data.total} 条，最多展示 250 条；请用编号或名称缩小范围。</p><section class="panel flush">${table(['采购日期','材料','供应商','原归属','计价单位','不含税单价','税率%','含税单价','原单'],data.items.map(x=>[esc(x.date.slice(0,10)),`${esc(x.name)}<br><span class="muted">${esc(x.code)}</span>`,esc(x.party),esc(x.source_group),esc(x.unit),esc(x.net_price),esc(x.tax_rate),esc(x.gross_price??x.raw?.['折后含税单价']),`<button class="link" data-action="view-history" data-id="${esc(x.document_id)}">${esc(x.number)}</button>`]))}</section>`;
}
const financeUrl='/api/v1/finance-workspace';
const financeNames={
  receipt:'收款单',payment:'付款单',advance_receipt:'预收单',advance_payment:'预付单',
  purchase_refund:'收到供应商退款',sale_refund:'退给客户款',
  offset_receipt:'预收抵扣',offset_payment:'预付抵扣',expense:'费用单',income:'其他收入单',invoice:'发票登记',
};
const financeViews={
  receipts:['收款单',['receipt','purchase_refund']],payments:['付款单',['payment','sale_refund']],
  advances:['预收预付及抵扣',['advance_receipt','advance_payment','offset_receipt','offset_payment']],
  flows:['费用 / 其他收入',['expense','income']],invoices:['发票登记',['invoice']],
  parties:['往来账查询',[]],projects:['项目对账',[]],
};
const financeCompany=row=>row.company_id?nameOf('companies',row.company_id):state.data.account?.name||'未指定公司';
function showFinanceDetail(data,filters,scope){
  const matches=row=>(!scope.company||row.company_id===scope.company)&&(!scope.project||row.project_id===scope.project)&&(!scope.party||row.party===scope.party);
  const trades=data.report.trades.filter(matches);
  const entries=data.entries.filter(row=>!row.voided&&matches(row)&&(!filters.from||row.opening_balance||row.date.slice(0,10)>=filters.from)&&(!filters.to||row.date.slice(0,10)<=filters.to)&&(!filters.project||row.project_id===filters.project)&&(!filters.party||String(row.party||'').includes(filters.party))&&(!filters.company||row.company_id===filters.company));
  const tradeButton=row=>row.opening_balance?'<button class="link" data-route="opening">查看期初</button>':`<button class="link" data-action="${row.source_domain==='machinery'?'view-machine':row.historical?'view-imported-document':'stock-document'}" data-kind="settlements" data-id="${esc(row.source_id||row.id)}">查看单据</button>`;
  const title=[scope.company?financeCompany({company_id:scope.company}):'往来明细',scope.project?nameOf('projects',scope.project):'全部项目',scope.party||'全部往来单位'].join(' · ');
  modal('往来明细',`<p>${esc(title)}</p><p class="small muted">单据按当前查询条件展示当前余额；资金及发票按登记日期筛选。历史已收付款包含在原表待收付起点中，不伪造逐笔核销关系。</p><h3>购销与结算单据（${trades.length}张）</h3>${table(['单号','日期','公司','项目','往来单位','类型','原含税金额','待收付起点','退货冲减','已收付 / 抵扣','当前未结','操作'],trades.map(row=>[esc(row.number),esc(row.date),esc(financeCompany(row)),esc(nameOf('projects',row.project_id)),esc(row.party),esc(labels[row.type]||row.type),format(row.gross),format(row.opening),format(row.returned),format(row.applied),format(row.balance),tradeButton(row)]))}<h3>收付款、抵扣和发票记录（${entries.length}条）</h3>${table(['单号','日期','公司','项目','往来单位','业务','金额','关联单据','备注'],entries.map(row=>[esc(row.number),esc(row.date),esc(financeCompany(row)),esc(nameOf('projects',row.project_id)),esc(row.party),esc(financeNames[row.kind]||row.kind),format(row.amount),row.allocations?.length?row.allocations.map(a=>esc(a.number)+'：'+format(a.amount)).join('<br>'):esc(data.trades.find(t=>t.id===row.trade_id)?.number||'—'),esc(row.remark)]))}`,'<button data-action="close-modal">关闭</button>');
}

async function renderFinance(content) {
  const [title,kinds]=financeViews[state.financeView]||financeViews.projects;
  const report=!kinds.length;
  const filters=state.financeFilters||{};
  const create=kinds.map(kind=>`<button class="primary" data-action="new-finance-entry" data-kind="${kind}">＋ ${kind==='invoice'?'登记发票':financeNames[kind]}</button>`).join('');
  const subtitle=report?'点击公司名称查看公司明细；点击往来单位或查看明细，核对对应项目的单据与收付款':'查询和维护本系统的财务业务单据';
  content.innerHTML=heading(title,subtitle,report?'':`<div class="btns">${create}</div>`)+
    queryControls(filters,{type:'finance',page:'finance'})+'<div id="finance-results" aria-live="polite"></div>';
  const result=$('#finance-results');
  const load=async filters=>{
    const data=await api(financeUrl+'?'+new URLSearchParams(filters));
    if(result!==$('#finance-results'))return;
    if(report){
      const parties=state.financeView==='parties';
      const rows=parties?data.report.party:data.report.project;
      const columns=[['sale','销售含税'],['purchase','采购含税'],['machinery','机械结算含税'],['receivable','未收'],['payable','未付'],
        ...(data.opening_date?[['opening_advance_received','期初预收剩余'],['opening_advance_paid','期初预付剩余']]:[]),
        ['receipt','收款'],['payment','付款'],['purchase_refund','供应商退款'],['sale_refund','退给客户'],['advance_receipt','预收'],['advance_payment','预付'],['offset_receipt','预收抵扣'],
        ['offset_payment','预付抵扣'],['expense','费用'],['income','其他收入'],['invoice','登记发票金额']];
      result.innerHTML=`<div class="notice info">日期筛选按业务单据日期。未收、未付显示所选范围当前的余额。${data.opening_date?`往来从 ${esc(data.opening_date)} 的期初余额接续。`:'历史购销单以原表待收付金额为起点，余额缺失的单据单列计数。'}</div>
        <section class="panel flush">${table(['公司','项目',...(parties?['往来单位']:[]),...columns.map(([,label])=>label),'余额缺失单据数','明细'],
          rows.map((row,index)=>[`<button class="link" data-finance-detail="${index}" data-finance-scope="company">${esc(financeCompany(row))}</button>`,esc(nameOf('projects',row.project_id)),...(parties?[`<button class="link" data-finance-detail="${index}" data-finance-scope="row">${esc(row.party)}</button>`]:[]),
            ...columns.map(([key])=>format(row[key])),row.unknown,`<button class="link" data-finance-detail="${index}" data-finance-scope="row">查看明细</button>`]))}</section>
        <details><summary>查看购销对账明细（${data.report.trades.length} 张）</summary><section class="panel flush">${table(
          ['单号','日期','类型','公司 / 项目','往来单位','来源','原含税金额','待收付起点','退货冲减','已收付 / 抵扣（扣退款）','当前未结','已登记发票'],
          data.report.trades.map(row=>[row.opening_balance?`<button class="link" data-route="opening">${esc(row.number)}</button>`:`<button class="link" data-action="${row.source_domain==='machinery'?'view-machine':row.historical?'view-imported-document':'stock-document'}" data-kind="settlements" data-id="${esc(row.source_id||row.id)}">${esc(row.number)}</button>`,
            esc(row.date),esc(labels[row.type]),esc(financeCompany(row)+' / '+nameOf('projects',row.project_id)),esc(row.party),
            row.opening_balance?tag('期初余额','blue'):row.historical?tag('历史导入','blue'):'本系统录入',format(row.gross),format(row.opening),
            format(row.returned),format(row.applied),format(row.balance),format(row.invoiced)]))}</section></details>`;
      result.onclick=event=>{const button=event.target.closest('[data-finance-detail]');if(!button)return;const row=rows[Number(button.dataset.financeDetail)];if(!row)return;showFinanceDetail(data,filters,{company:row.company_id,...(button.dataset.financeScope==='row'?{project:row.project_id,...(parties?{party:row.party}:{})}:{})});};
      return;
    }
    const matches=data.entries.filter(row=>kinds.includes(row.kind)&&filterDocuments([row],row.opening_balance?{...filters,from:''}:filters).length);
    const trades=new Map(data.trades.map(row=>[row.id,row.number]));
    const entries=new Map(data.entries.map(row=>[row.id,row.number]));
    result.innerHTML=`<p class="small muted">共 ${matches.length} 张单据</p><section class="panel flush">${table(
      ['单据编号','日期','类型','公司 / 项目','往来单位','金额',...(state.financeView==='advances'?['可抵扣余额']:[]),'关联购销 / 预收预付','账户 / 发票号','状态','操作'],
      matches.map(row=>[esc(row.number),esc(row.date),financeNames[row.kind],
        esc(financeCompany(row)+' / '+nameOf('projects',row.project_id)),esc(row.party),format(row.amount),
        ...(state.financeView==='advances'?[format(row.remaining)]:[]),
        row.allocations?.length?row.allocations.map(a=>esc(a.number||trades.get(a.trade_id)||a.trade_id)+'：'+format(a.amount)).join('<br>'):esc([trades.get(row.trade_id),entries.get(row.advance_id)].filter(Boolean).join(' / ')),
        esc(row.invoice_number||row.account),row.opening_balance?tag('期初余额','blue'):tag(row.voided?'已作废':'已登记',row.voided?'red':'green'),
        row.machine_payment_id?`<button class="link" data-action="view-machine" data-kind="payments" data-id="${esc(row.machine_payment_id)}">查看机械付款</button>`:row.opening_balance?'<button class="link" data-route="opening">查看期初</button>':row.voided?esc(row.remark):`<button class="link" data-action="edit-finance-entry" data-id="${esc(row.id)}">查看 / 修改</button>
          <button class="link" data-action="void-finance-entry" data-id="${esc(row.id)}" data-revision="${row.revision}">作废</button>`]))}</section>`;
  };
  bindQuery(async filters=>{state.financeFilters=filters;await load(filters);});
  await load(filters);
}

async function financeEntryEditor(id, newKind, preset={}) {
  const data=await api(financeUrl);
  const entry=id?data.entries.find(row=>row.id===id):preset;
  if(!entry||entry.voided||entry.opening_balance)throw new Error('财务单据无法修改');
  const kind=entry.kind||newKind;
  const invoice=kind==='invoice';
  const direction={receipt:'sale',payment:'purchase',offset_receipt:'sale',offset_payment:'purchase',purchase_refund:'purchase',sale_refund:'sale'}[kind];
  const refund=['purchase_refund','sale_refund'].includes(kind);
  const advanceKind={offset_receipt:'advance_receipt',offset_payment:'advance_payment'}[kind];
  const parties=[...new Set(data.parties)].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const choices=(items,selected,blank)=>options(items,selected,item=>item.name,blank);
  const configNotice=state.data.companies.length?'':'<div class="notice">请先在「系统 → 参数、备份与操作日志」的本方公司中新增公司。</div>';
  const linkControl=direction||invoice?`<label class="wide">${invoice?'关联购销单':'关联购销单或期初余额'} *<select name="trade_id" required></select></label>`:'';
  const advanceControl=advanceKind?'<label class="wide">抵扣来源 *<select name="advance_id" required></select></label>':'';
  formModal(entry.number?`${financeNames[kind]} ${entry.number}`:financeNames[kind],`${configNotice}<div id="finance-edit" class="form-grid">
    ${selectField('本方公司 *','company_id',state.data.companies,entry.company_id||state.data.companies[0]?.id,'required')}
    ${selectField('项目 *','project_id',state.data.projects,entry.project_id,'required')}
    ${field('业务日期 *','date',entry.date||localDate(),'type="date" required')}
    ${field('往来单位或费用对象 *','party',entry.party,'required maxlength="500" list="finance-parties"')}
    <datalist id="finance-parties">${parties.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
    ${field(invoice?'发票含税金额 *':'金额 *','amount',entry.amount,'inputmode="decimal" required maxlength="64"')}
    ${invoice?`<label>发票方向<select name="invoice_side" required>${choices([{id:'purchase',name:'进项发票'},{id:'sale',name:'销项发票'}],entry.invoice_side,'请选择')}</select></label>`:
      !advanceKind?field('资金账户或支付方式','account',entry.account,'maxlength="100"'):''}
    ${invoice?field('发票号码 *','invoice_number',entry.invoice_number,'required maxlength="100"'):''}
    ${invoice?field('发票税率 % *','invoice_tax_rate',entry.invoice_tax_rate??'','required inputmode="decimal"')+`<label class="wide">发票附件（PDF、PNG、JPG，最多4个，每个5 MB）<input type="file" id="invoice-files" multiple accept=".pdf,.png,.jpg,.jpeg"></label><div class="wide">${(entry.attachments||[]).map(f=>`<p><a href="/api/v1/invoice-attachments/${encodeURIComponent(f.id)}?account=${encodeURIComponent(accountId)}" target="_blank" rel="noopener">${esc(f.name)}</a> <label><input type="checkbox" name="remove_file_${esc(f.id)}">移除此附件</label></p>`).join('')}</div>`:''}
    ${linkControl}${advanceControl}${refund?'<label class="wide">关联退货单 *<select name="return_id" required></select></label><p class="footer-note wide">仅对已收付后产生的应退余额登记退款。负数未结余额表示需要退款；退款前请核对资金实际到账或付出。</p>':''}
    <label class="wide">备注<textarea name="remark" maxlength="2000">${esc(entry.remark)}</textarea></label>
    </div>`,async body=>{
      let attachments;
      if(invoice){
        attachments=(entry.attachments||[]).filter(f=>!body['remove_file_'+f.id]).map(f=>({id:f.id}));
        const files=[...$('#invoice-files').files];
        if(files.length+attachments.length>4)throw new Error('最多4个发票附件');
        for(const file of files){
          if(file.size>5*1024*1024)throw new Error('单个附件不能超过5 MB');
          const bytes=new Uint8Array(await file.arrayBuffer());let binary='';
          for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
          attachments.push({name:file.name,data:btoa(binary)});
        }
      }
      const allocations=['receipt','payment'].includes(kind)&&$('#receipt-allocations')?.dataset.active==='1'?[...document.querySelectorAll('[data-receipt-allocation]')].filter(el=>Number(el.value)>0).map(el=>({trade_id:el.dataset.receiptAllocation,amount:el.value})):undefined;
      return api(financeUrl,{...body,id:entry.id,revision:entry.revision,kind,attachments,allocations});
    });
  const form=$('#entry-form'), controls=form.elements;
  if(['receipt','payment'].includes(kind)){
    form.insertAdjacentHTML('beforeend','<div class="wide"><button type="button" id="auto-receipt">自动关联并分配收款</button><button type="button" id="single-receipt">改为关联单张</button><p>按同一公司、客户及所选项目查找未收销售单，按日期从早到晚分配，可逐单调整。</p><div id="receipt-allocations"></div></div>');
    if(kind==='payment'){
      $('#auto-receipt').textContent='自动关联并分配付款';
      $('#auto-receipt').parentElement.querySelector('p').textContent='按同一公司、供应商及所选项目查找未付采购单，按日期从早到晚分配，可逐单调整。';
    }
    const scale=value=>{const s=String(value??'0');if(!/^\d+(?:\.\d{1,8})?$/.test(s))throw new Error('请填写正数收款金额');const [a,b='']=s.split('.');return BigInt(a)*100000000n+BigInt(b.padEnd(8,'0'));};
    const display=n=>{const s=String(n%100000000n).padStart(8,'0').replace(/0+$/,'');return String(n/100000000n)+(s?'.'+s:'');};
    const clear=()=>{$('#receipt-allocations').innerHTML='';$('#receipt-allocations').dataset.active='0';controls.trade_id.disabled=false;controls.trade_id.required=true;};
    const draw=initial=>{
      try{
        let remaining=scale(controls.amount.value);const selected=initial?entry.allocations??[]:[];
        const rows=data.trades.filter(t=>t.type===(kind==='receipt'?'sale':'purchase')&&t.project_id===controls.project_id.value&&t.company_id===controls.company_id.value&&t.party===controls.party.value.trim()&&t.date.slice(0,10)<=controls.date.value&&t.balance!=null).map(t=>({...t,available:scale(t.balance.startsWith('-')?'0':t.balance)+(entry.allocations||[]).filter(a=>a.trade_id===t.id).reduce((s,a)=>s+scale(a.amount),0n)})).filter(t=>t.available>0n).sort((a,b)=>a.date.localeCompare(b.date)||a.number.localeCompare(b.number));
        if(!rows.length)throw new Error('所选往来单位和项目没有可关联的未结单据');
        const values=rows.map(t=>{let value=initial?scale(selected.find(a=>a.trade_id===t.id)?.amount??'0'):remaining<t.available?remaining:t.available;if(!initial)remaining-=value;return [esc(t.number),esc(labels[t.type])+(t.historical?' '+tag('历史导入','blue'):''),esc(nameOf('companies',t.company_id)),esc(nameOf('projects',t.project_id)),esc(t.party),esc(t.date),format(display(t.available)),`<input aria-label="${esc(t.number)}分配金额" data-receipt-allocation="${esc(t.id)}" value="${display(value)}" inputmode="decimal">`];});
        $('#receipt-allocations').innerHTML=table(['关联单据','类型','公司','项目','往来单位','日期','未结余额','本次分配'],values)+'<p id="allocation-total" role="status"></p>';$('#receipt-allocations').dataset.active='1';controls.trade_id.required=false;controls.trade_id.disabled=true;
        resizeAllocationTable($('#receipt-allocations'),`jxc-allocation-columns:${accountId}:${state.data.username}:${kind}`);
        const summarize=()=>{try{const total=[...document.querySelectorAll('[data-receipt-allocation]')].reduce((s,el)=>s+scale(el.value||'0'),0n),amount=scale(controls.amount.value);$('#allocation-total').textContent='分配合计：'+display(total)+(total===amount?'，与本次金额一致':'，与本次金额不一致，请调整');}catch(error){$('#allocation-total').textContent=error.message;}};
        $('#receipt-allocations').oninput=summarize;controls.amount.oninput=summarize;summarize();
      }catch(error){toast(error.message);}
    };
    $('#auto-receipt').onclick=()=>draw(false);$('#single-receipt').onclick=clear;
    form.addEventListener('change',event=>{if(['company_id','project_id','party','date'].includes(event.target.name))clear();});
    if(entry.allocations?.length)draw(true);
  }
  const sameScope=row=>row.project_id===controls.project_id.value&&
    (!row.company_id||row.company_id===controls.company_id.value)&&
    (!controls.party.value.trim()||row.party===controls.party.value.trim());
  function updateChoices(tradeId, advanceId) {
    if(controls.trade_id){
      const type=direction||controls.invoice_side.value;
      const matches=data.trades.filter(row=>row.type===type&&sameScope(row)&&
        (row.id===tradeId||(invoice?Number(row.gross)>Number(row.invoiced):refund?Number(row.balance)<0:Number(row.balance)>0)));
      controls.trade_id.innerHTML=choices(matches.map(row=>({id:row.id,
        name:`${row.number} · ${nameOf('companies',row.company_id)} · ${nameOf('projects',row.project_id)} · ${labels[row.type]||''} · ${row.date.slice(0,10)} · ${row.party} · ${invoice?'含税 '+format(row.gross):'未结 '+format(row.balance)}${row.historical?' · 历史导入':''}`})),tradeId,'选择关联单据');
    }
    if(controls.advance_id){
      const matches=data.entries.filter(row=>!row.voided&&row.kind===advanceKind&&sameScope(row)&&
        (row.id===advanceId||Number(row.remaining)>0));
      controls.advance_id.innerHTML=choices(matches.map(row=>({id:row.id,name:`${row.number} · ${row.party} · 可抵扣 ${format(row.remaining)}`})),advanceId,'选择预收或预付单');
    }
    if(controls.return_id){
      const chosen=controls.return_id.value||entry.return_id;
      const trade=data.trades.find(row=>row.id===controls.trade_id.value);
      controls.return_id.innerHTML=choices((trade?.returns||[]).map(row=>({id:row.id,name:`${row.number} · ${row.date} · 退货金额 ${format(row.gross)}`})),chosen,'选择退货单');
    }
  }
  form.onchange=event=>{
    if(event.target===controls.trade_id){
      const trade=data.trades.find(row=>row.id===controls.trade_id.value);
      if(trade&&!controls.party.value.trim())controls.party.value=trade.party;
    }
    updateChoices(controls.trade_id?.value,controls.advance_id?.value);
  };
  updateChoices(entry.trade_id,entry.advance_id);
  $('#modal').oncancel=async event=>{
    event.preventDefault();
    if(!modalDirty||await askConfirmation('财务单据修改尚未保存，继续关闭？'))$('#modal').close();
  };
}

async function renderPayablesOverview(content) {
  const saved=state.payablesFilters||{};
  const url=filters=>'/api/v1/balances-overview?'+new URLSearchParams(filters);
  const initial=await api(url(saved));
  content.innerHTML=heading('跨公司应收应付总览','切换应收或应付，查看各公司金额及合计')+`<div id="balances-notice" class="notice info"></div><section class="panel"><form id="payables-filter"><div class="toolbar"><label>查询类型<select name="direction" aria-label="查询类型"><option value="payable" ${initial.direction==='payable'?'selected':''}>应付</option><option value="receivable" ${initial.direction==='receivable'?'selected':''}>应收</option></select></label><span id="balance-direction-note" class="muted"></span></div><fieldset class="payables-companies"><legend>查询公司</legend><div>${initial.company_options.map(company=>`<label class="checkbox-label"><input type="checkbox" name="company" value="${esc(company.id)}" ${initial.filters.companies.includes(company.id)?'checked':''}>${esc(company.name)}</label>`).join('')}</div></fieldset><div class="document-query-fields"><label><span id="balance-party-label">往来单位</span><input name="party" list="payables-suppliers" value="${esc(initial.filters.party)}"></label><label>项目<select name="project"></select></label><label>单号<input name="number" value="${esc(initial.filters.number)}"></label><label>单据开始日期<input name="from" type="date" value="${esc(initial.filters.from)}"></label><label>单据结束日期<input name="to" type="date" value="${esc(initial.filters.to)}"></label><label>结算状态<select name="status">${[['unpaid','仍有未结金额'],['all','全部'],['settled','已结清'],['credit','有负余额']].map(([key,label])=>`<option value="${key}" ${initial.filters.status===key?'selected':''}>${label}</option>`).join('')}</select></label><button class="primary">查询</button><button type="button" id="payables-reset">重置</button></div><datalist id="payables-suppliers"></datalist><p id="payables-error" class="error" role="alert"></p></form></section><div id="payables-result"></div>`;
  const form=$('#payables-filter');let rows=[],requestVersion=0;
  const draw=data=>{
    rows=data.rows;
    const receivable=data.direction==='receivable',label=receivable?'应收':'应付',partyLabel=receivable?'客户':'供应商',docLabel=receivable?'销售':'采购',remaining=receivable?'未收':'未付';
    form.elements.direction.value=data.direction;
    $('#balance-party-label').textContent=partyLabel;
    form.elements.party.placeholder='输入'+partyLabel+'全称或关键词';form.elements.number.placeholder=docLabel+'单号';
    form.elements.status.querySelector('[value="unpaid"]').textContent=receivable?'仍有未收':'仍有未付';
    $('#balance-direction-note').textContent=receivable?'客户欠各公司的款':'各公司欠供应商的款';
    $('#balances-notice').textContent=`按${partyLabel}全称汇总，各公司分别计算。负余额单独列示，不自动抵减另一家公司余额；${receivable?'预收须核销后抵应收':'预付须核销后抵应付'}。日期筛选针对${docLabel}单据，显示当前${remaining}余额。`;
    const selectedProject=form.elements.project.value||data.filters.project;
    form.elements.project.innerHTML='<option value="">全部项目</option>'+(selectedProject&&!data.project_options.some(p=>p.name===selectedProject)?`<option value="${esc(selectedProject)}" selected>${esc(selectedProject)}（所选公司无此项目）</option>`:'')+data.project_options.map(project=>`<option value="${esc(project.name)}" ${project.name===selectedProject?'selected':''}>${esc(project.name)}</option>`).join('');
    $('#payables-suppliers').innerHTML=data.party_options.map(name=>`<option value="${esc(name)}"></option>`).join('');
    const money=(value,unknown)=>`${format(value)}${unknown?`<br><span class="small error">已知金额，另 ${unknown} 张余额缺失</span>`:''}`;
    $('#payables-result').innerHTML=`<div class="metrics">${[[data.totals.unknown?'已知'+label+'小计':'筛选范围'+label+'合计',format(data.totals.amount),'元'],['涉及'+partyLabel,data.totals.parties,'家'],[docLabel+'单据',data.totals.documents,'张'],['负余额（另列）',format(data.totals.credit),'不抵减其他公司余额']].map(([title,value,note])=>`<div class="metric"><div class="metric-label">${esc(title)}</div><div class="value">${esc(value)}</div><div class="description">${esc(note)}</div></div>`).join('')}</div>${data.totals.unknown?`<div class="notice">有 ${data.totals.unknown} 张单据未提供待${receivable?'收':'付'}款余额，本表保留已知小计，并逐行标出。</div>`:''}<section class="panel flush">${table([partyLabel+'全称',...data.companies.map(company=>(company.short_name||company.name)+label),'合计'+label,'负余额（另列）','单据数','操作'],rows.map((row,index)=>[esc(row.party),...row.breakdown.map(cell=>money(cell.amount,cell.unknown)),`<strong>${money(row.amount,row.unknown)}</strong>`,format(row.credit),row.document_count,`<button class="link" data-payable-supplier="${index}">查看明细</button>`]))}</section><p class="footer-note">合计只包含当前筛选范围内已确认归属的业务；应收和应付分别查询，不互相抵销。历史未分类资料继续保留，不计入本表。名称不同的${partyLabel}分别列示。</p>`;
    $('#payables-result').onclick=event=>{
      const index=event.target.closest('[data-payable-supplier]')?.dataset.payableSupplier;if(index===undefined)return;
      const row=rows[Number(index)];if(!row)return;
      modal(row.party+' · 跨公司'+label+'明细',`<p>本次筛选${label}合计：<strong>${format(row.amount)}</strong> 元；负余额另列：${format(row.credit)} 元。</p>${table(['公司','项目','单号','单据日期','来源','起始'+label,'退货冲减','已核销（扣退款）','当前'+remaining],row.documents.map(doc=>[esc(doc.company),esc(doc.project),esc(doc.number),esc(doc.date),esc(doc.opening_balance?'期初余额':doc.historical?'历史单据':'本系统单据'),format(doc.opening),format(doc.returned),format(doc.applied),doc.balance===null?tag('余额缺失','orange'):format(doc.balance)]))}<p class="footer-note">历史单据的起始${label}取原表待${receivable?'收':'付'}款金额，本系统后续${receivable?'收':'付'}款和抵扣按对应公司单据核销。金额为查询时的当前余额。</p>`,'<button data-action="close-modal">关闭</button>');
    };
  };
  const load=async filters=>{
    const version=++requestVersion;$('#payables-error').textContent='';
    try{const data=await api(url(filters));if(version!==requestVersion||form!==$('#payables-filter')||!$('#payables-result'))return;state.payablesFilters=filters;draw(data);}
    catch(error){if(version===requestVersion&&form===$('#payables-filter'))$('#payables-error').textContent=error.message;}
  };
  form.onsubmit=event=>{event.preventDefault();const fields=Object.fromEntries(new FormData(form)),companies=[...form.querySelectorAll('[name=company]:checked')].map(input=>input.value);if(!companies.length){$('#payables-error').textContent='请至少选择一家公司';return;}delete fields.company;load({...fields,companies:companies.join(',')});};
  form.elements.direction.onchange=()=>form.requestSubmit();
  $('#payables-reset').onclick=()=>{const direction=form.elements.direction.value;for(const input of form.querySelectorAll('[name=company]'))input.checked=true;for(const name of ['party','project','number','from','to'])form.elements[name].value='';form.elements.status.value='unpaid';load({direction});};
  draw(initial);
}

async function renderUnassigned(content) {
  const data=await api('/api/v1/company-unassigned');
  const preserved=state.data.history_policy?.mode==='preserve';
  content.innerHTML=heading(preserved?'历史未分类资料':'公司归属待确认',preserved?'旧资料原样保留，以后新增业务按公司分类':'系统主管跨公司核对区')+`<div class="notice">${preserved?'旧资料按原样保留，不再要求逐笔分类。以后新增业务按当前公司、项目和材料分类保存。':'此处保留原混合账套中尚未确认归属的资料，不属于亘旭已确认业务。'}常规单据查询、应收应付和录单选择均不包含这些未关联资料。</div><div class="toolbar"><input id="unassigned-query" type="search" placeholder="按单号或往来单位搜索" aria-label="搜索待确认资料"></div><h2>财务单据（${data.finance.length} 张）</h2><div id="unassigned-finance"></div><h2>未关联往来单位（${data.parties.length} 个）</h2><div id="unassigned-parties"></div>`;
  const draw=()=>{
    const query=$('#unassigned-query').value.trim().toLowerCase(),matches=values=>values.some(v=>String(v||'').toLowerCase().includes(query));
    $('#unassigned-finance').innerHTML=table(['单号','日期','类型','结算单位','原始金额','操作'],data.finance.filter(row=>matches([row.number,row.party])).map(row=>[esc(row.number),esc(row.date),esc(row.type),esc(row.party||'未填写'),format(row.amount),`<button class="link" data-unassigned-id="${esc(row.id)}">查看</button>`]));
    $('#unassigned-parties').innerHTML=table(['单位编号','单位全称','合作类型'],data.parties.filter(row=>matches([row.code,row.name])).map(row=>[esc(row.code),esc(row.name),esc((row.roles||[]).map(role=>partyRoleLabels[role]).join('、'))]));
  };
  $('#unassigned-query').oninput=draw;draw();
  $('#unassigned-finance').onclick=async event=>{
    const id=event.target.closest('[data-unassigned-id]')?.dataset.unassignedId;if(!id)return;
    try{const row=await api('/api/v1/company-unassigned/finance/'+encodeURIComponent(id));
      modal(row.number,`<div class="notice">${preserved?'历史未分类资料，仅作保留查询。':'公司归属待确认，仅作主管核对。'}</div>${table(['日期','类型','结算单位','原始金额','已分配','未分配'],[[esc(row.date),esc(row.type),esc(row.party||'未填写'),format(row.amount),format(row.assigned),format(row.unassigned)]] )}${row.source?`<p>来源：${esc(row.source.file)} · 第 ${esc(row.source.row)} 行</p>`:''}`,'<button data-action="close-modal">关闭</button>');
    }catch(error){toast(error.message);}
  };
}

function renderConsumption(content) {
  content.innerHTML=heading('项目材料耗用','按施工领料统计材料用量与已核算成本')+`<div class="notice info">采购入库保留库存，施工领料后才计入材料耗用。金额取库存平均成本；成本待核算的数量单独列出。不同材料单位不混加。</div><form id="consumption-filter" class="toolbar consumption-filters"><label>项目<select name="project">${options(state.data.projects,'',x=>x.name,'全部项目')}</select></label><label>开始日期<input type="date" name="from"></label><label>结束日期<input type="date" name="to"></label><label>领用班组<input name="team" placeholder="班组名称"></label><button class="primary">查询</button></form><div id="consumption-result"></div>`;
  const load=async()=>{
    try{
      const params=new URLSearchParams(new FormData($('#consumption-filter')));
      if(params.get('from')&&params.get('to')&&params.get('from')>params.get('to'))throw new Error('开始日期不能晚于结束日期');
      const result=await api('/api/v1/consumption?'+params);
      $('#consumption-result').innerHTML=`<p>已核算耗用成本合计：<strong>${format(result.total_cost)}</strong> 元</p><section class="panel flush">${table(['项目','班组','施工部位／用途','材料','规格','耗用数量','单位','已核算成本','成本待核算数量'],result.rows.map(row=>[esc(nameOf('projects',row.project_id)),esc(row.team),esc(row.location),esc(row.name),esc(row.spec),format(row.quantity,'quantity'),esc(row.unit),format(row.known_cost),format(row.pending_quantity,'quantity')]))}</section>`;
    }catch(error){toast(error.message);}
  };
  $('#consumption-filter').onsubmit=event=>{event.preventDefault();load();};load();
}

function simpleEditor(bucket,id) {
  const item=state.data[bucket].find(x=>x.id===id)||{};
  const title={projects:'项目资料',categories:'材料大类',companies:'本方公司'}[bucket];
  let content=(bucket==='projects'?'<p class="footer-note wide">新建项目进入新业务范围；原有项目保留为历史范围，仅由超级管理员维护。</p>':'')+field('名称 *','name',item.name,'required');
  if(bucket==='projects')content+=field('默认仓库名称','warehouse_name',item.warehouse_name||'项目仓库','required')+`<label>项目状态<select name="status">${['在建','收尾','已结束'].map(x=>`<option ${item.status===x?'selected':''}>${x}</option>`).join('')}</select></label>`;
  if(bucket!=='projects'&&!(bucket==='companies'&&state.data.account))content+=`<label>启用状态<select name="active"><option value="true" ${item.active!==false?'selected':''}>启用</option><option value="false" ${item.active===false?'selected':''}>停用</option></select></label>`;
  content+=`<label class="wide">备注<textarea name="remark">${esc(item.remark)}</textarea></label>`;
  formModal(title,`<div class="form-grid two">${content}</div>`,body=>api('/api/v1/'+bucket,{...body,id:item.id,active:body.active!=='false'}));
}
function personEditor(id) {
  const item=(state.data.personnel||[]).find(x=>x.id===id)||{};
  const projects=state.data.projects.map(p=>`<label class="checkbox-label"><input type="checkbox" name="person_project" value="${esc(p.id)}" ${(item.project_ids||[]).includes(p.id)?'checked':''}>${esc(p.name)}</label>`).join('');
  formModal('人员资料',`<div class="form-grid two">${field('姓名 *','name',item.name,'required')}${field('电话','phone',item.phone)}${field('岗位','role',item.role)}<label>状态<select name="active"><option value="true" ${item.active!==false?'selected':''}>启用</option><option value="false" ${item.active===false?'selected':''}>停用</option></select></label><div class="wide"><strong>负责项目</strong><div>${projects||'暂无项目'}</div></div><label class="wide">备注<textarea name="remark">${esc(item.remark)}</textarea></label></div>`,body=>api('/api/v1/personnel',{...body,id:item.id,active:body.active!=='false',project_ids:[...document.querySelectorAll('#entry-form [name="person_project"]:checked')].map(x=>x.value)}));
}
async function countEditor(count) {
  const locked=count.status!=='draft';
  modal(locked?'盘点记录':'填写盘点记录',`<p class="small muted">${esc(nameOf('companies',count.company_id))} · ${esc(nameOf('projects',count.project_id))} · 基准：${esc(dateTime(count.created_at))}</p><p class="small muted">空白表示不盘点该材料；有差异须填写原因。盘盈没有平均成本时须填写实际成本单价。</p><form id="count-form"><div class="table-wrap"><table><thead><tr><th>材料</th><th>单位</th><th>账面数量</th><th>实盘数量</th><th>差异数量</th><th>差异原因</th><th>盘盈成本单价</th></tr></thead><tbody>${count.lines.map((x,i)=>`<tr><td>${esc(x.code)} ${esc(x.name)}</td><td>${esc(x.unit)}</td><td>${esc(x.book)}</td><td><input data-count="actual" data-index="${i}" aria-label="${esc(x.name)}实盘数量" value="${esc(x.actual)}" ${locked?'disabled':''}></td><td data-count-diff="${i}">—</td><td><input data-count="reason" data-index="${i}" aria-label="${esc(x.name)}差异原因" value="${esc(x.reason)}" ${locked?'disabled':''}></td><td><input data-count="cost_price" data-index="${i}" aria-label="${esc(x.name)}盘盈成本单价" value="${esc(x.cost_price)}" placeholder="${x.average_cost===null?'请填写':esc(x.average_cost)}" ${locked?'disabled':''}></td></tr>`).join('')}</tbody></table></div></form>`,locked?'<button data-action="close-modal">关闭</button>':'<button data-action="close-modal">关闭</button><button id="count-save">保存盘点记录</button><button id="count-complete" class="primary">完成盘点</button>',()=>{
    const drawDiff=()=>{const parse=v=>{if(!/^-?\d+(?:\.\d{1,8})?$/.test(v))return null;const neg=v.startsWith('-'),parts=v.replace('-','').split('.');const n=BigInt(parts[0])*100000000n+BigInt((parts[1]||'').padEnd(8,'0'));return neg?-n:n;};count.lines.forEach((line,i)=>{const value=$(`#count-form [data-count="actual"][data-index="${i}"]`).value;const a=parse(value),b=parse(line.book);let display='—';if(a!==null&&b!==null){const diff=a-b,abs=diff<0n?-diff:diff;display=(diff<0n?'-':'')+String(abs/100000000n)+(abs%100000000n?'.'+String(abs%100000000n).padStart(8,'0').replace(/0+$/,''):'');} $(`#count-form [data-count-diff="${i}"]`).textContent=display;});};
    $('#count-form').onsubmit=event=>event.preventDefault();$('#count-form').addEventListener('input',drawDiff);drawDiff();
    $('#modal').oncancel=async event=>{event.preventDefault();if(modalDirty&&!await askConfirmation('盘点修改尚未保存，关闭后将丢失本次修改。继续关闭？'))return;$('#modal').close();};
    if(locked)return;
    const save=async action=>{const lines=count.lines.map(x=>({...x}));document.querySelectorAll('#count-form [data-count]').forEach(el=>{lines[Number(el.dataset.index)][el.dataset.count]=el.value;});
      try{await api(`/api/v1/counts/${count.id}/${action}`,{lines});modalDirty=false;publishDirty();$('#modal').close();await refresh();toast(action==='complete'?'盘点完成，库存已更新':'盘点草稿已保存');}catch(e){$('#modal-error').textContent=e.message;}};
    $('#count-save').onclick=()=>save('save');$('#count-complete').onclick=async()=>{if(await askConfirmation('完成盘点会按填写的实盘数量生成库存调整，继续吗？'))await save('complete');};
  });
}
function materialEditor(id,context={}) {
  const item=state.data.materials.find(x=>x.id===id)||{project_id:context.project_id,category_id:context.category_id,source_subcategory:context.subcategory};
  const unitList=()=>[...new Set([$('#entry-form').elements.unit.value.trim(),...$('#entry-form').elements.units_text.value.split(/[,，、\n]/).map(s=>s.trim())].filter(Boolean))];
  let prices=structuredClone(item.unit_prices||{});
  const collectPrices=()=>{document.querySelectorAll('[data-unit-price]').forEach(input=>{const unit=input.dataset.unitPrice;prices[unit]||={};prices[unit][input.dataset.side]=input.value;});};
  const renderUnitPrices=()=>{collectPrices();const units=unitList().filter(x=>x!==$('#entry-form').elements.unit.value.trim());$('#unit-prices').innerHTML=units.length?`<h3>其他单位参考价（选填、不含税）</h3>${units.map(u=>`<div class="form-grid"><label>单位<input value="${esc(u)}" readonly></label><label>参考进价<input data-unit-price="${esc(u)}" data-side="net_purchase" value="${esc(prices[u]?.net_purchase||'')}" inputmode="decimal"></label><label>参考售价<input data-unit-price="${esc(u)}" data-side="net_sale" value="${esc(prices[u]?.net_sale||'')}" inputmode="decimal"></label></div>`).join('')}`:'';};
  formModal('项目材料资料',`<div class="toolbar"><input type="search" id="catalog-q" placeholder="输入商品编号或名称，查找原商品"><button type="button" id="catalog-search">查询历史商品</button></div><div id="catalog-hits"></div><div class="form-grid">${selectField('所属项目 *','project_id',state.data.projects,item.project_id,'required')}${selectField('材料大类 *','category_id',state.data.categories.filter(x=>x.active||x.id===item.category_id),item.category_id,'required')}${field('商品编号 *','code',item.code,'required')}${field('名称 *','name',item.name,'required')}${field('规格','spec',item.spec)}${field('品牌','brand',item.brand)}${field('主要库存单位 *','unit',item.unit,'required')}${field('其他可选单位（逗号分隔）','units_text',(item.units||[]).filter(x=>x!==item.unit).join('，'),'placeholder="例如：根，捆，千克"')}${field('主单位参考不含税进价','net_purchase',item.net_purchase??'')}${field('主单位参考不含税售价','net_sale',item.net_sale??'')}${field('默认采购税率 %','purchase_tax',item.purchase_tax)}${field('默认销售税率 %','sale_tax',item.sale_tax)}<label>启用状态<select name="active"><option value="true" ${item.active!==false?'selected':''}>启用</option><option value="false" ${item.active===false?'selected':''}>停用</option></select></label></div><div id="unit-prices"></div><p class="footer-note">单位在这里维护，录单时下拉选择。每笔实际折算系数由材料员录入，不在档案假定固定重量。没有参考价可留空；零表示真实零价。</p>`,body=>{collectPrices();return api('/api/v1/materials',{...body,id:item.id,active:body.active!=='false',units:unitList(),unit_prices:prices});},context.onSaved);
  const form=$('#entry-form');
  form.elements.category_id.closest('label').insertAdjacentHTML('afterend',
    field('子分类（可选，用 / 分级）','source_subcategory',item.source_subcategory,'placeholder="例如：滇龙 / 管件" maxlength="520"'));
  form.elements.unit.onchange=renderUnitPrices;form.elements.units_text.onchange=renderUnitPrices;renderUnitPrices();
  $('#catalog-search').onclick=async()=>{try{const result=await api('/api/v1/catalog?q='+encodeURIComponent($('#catalog-q').value));state.catalogCache=result.items;$('#catalog-hits').innerHTML=table(['编号','名称','单位','操作'],result.items.slice(0,10).map((x,i)=>[esc(x.code),esc(x.name),esc(x.unit),`<button type="button" class="link" data-action="choose-catalog" data-index="${i}">选用</button>`]))+`<p class="small muted">匹配 ${result.total} 项，展示前 10 项</p>`;}catch(e){$('#modal-error').textContent=e.message;}};
}
function mapEditor(index) {
  const item=state.mappings[index];
  formModal('确认历史项目和材料大类',`<div class="notice info">原归属：${esc(item.source_group)}<br>只标记历史归属，不正式过账；相同原名称的购销档案一起更新。</div><div class="form-grid two">${selectField('目标项目 *','project_id',state.data.projects,item.project_id,'required')}${selectField('材料大类 *','category_id',state.data.categories.filter(x=>x.active),item.category_id,'required')}</div>`,body=>api('/api/v1/mapping',{...body,source_group:item.source_group}));
}
async function documentEditor(id) {
  if(embedded){const item=state.docs?.find(x=>x.id===id);if($('#modal').open)$('#modal').close();notify('open',{route:'entry:'+(item?.type||state.docType||'purchase'),documentId:id||''});return;}
  const item=state.docs?.find(x=>x.id===id);
  if($('#modal').open)$('#modal').close();
  state.entryDocument=item||null;
  if(item)state.docType=item.type;
  state.docType=state.docType||'purchase';state.module=state.docType;state.page='entry';
  await render();
}
function viewDocument(id) {
  const doc=state.docs.find(x=>x.id===id);
  if(!doc)throw new Error('单据不存在');
  if(doc.type==='transfer'){
    const moves=state.data.ledger.movements.filter(m=>m.document_id===doc.id);
    modal(doc.number,`<p>${esc(doc.date)} · ${esc(labels[doc.status])}</p><p>调出：${esc(nameOf('projects',doc.project_id))} → 调入：${esc(nameOf('projects',doc.target_project_id))}</p>${table(['调出材料','调出数量','调入材料','调入数量','成本'],doc.lines.map((l,i)=>[esc(state.data.materials.find(m=>m.id===l.source_material_id)?.name),esc(l.source_quantity)+' '+esc(l.source_unit),esc(state.data.materials.find(m=>m.id===l.target_material_id)?.name),esc(l.target_quantity)+' '+esc(l.target_unit),(()=>{const move=moves.find(m=>m.id===`${doc.id}:${i}:out`);return move?.cost_state==='complete'?format(move.known_cost):'待核算';})()]))}<p>${esc(doc.summary)}</p>`,`${doc.status==='posted'?`<button data-action="edit-transfer-draft" data-id="${esc(doc.id)}">直接修改</button><button data-action="delete-document" data-id="${esc(doc.id)}">删除到回收站</button><button data-action="reverse-document" data-id="${esc(doc.id)}">冲销并重开</button>`:''}<button data-action="print-document" data-id="${esc(doc.id)}">打印预览</button><button data-action="close-modal">关闭</button>`);
    return;
  }
  if(returnTypes.includes(doc.type)){returnsUI.view(doc);return;}
  const moves=state.data.ledger.movements.filter(m=>m.document_id===doc.id);
  modal(doc.number,`<div class="status-line">${tag(labels[doc.status],doc.status==='posted'?'green':'')}<span>${esc(labels[doc.type])}</span><span>${esc(doc.date)}</span><span>${esc(nameOf('projects',doc.project_id))}</span></div>${table(['材料','数量','录入单位','库存系数','计价数量','计价单位',doc.type==='other_in'?'实际成本单价':'不含税单价',doc.type==='other_in'?'入库成本':'不含税金额','税额'],doc.lines.map(x=>[esc(x.name??state.data.materials.find(m=>m.id===x.material_id)?.name),esc(x.quantity),esc(x.unit),esc(x.factor),esc(x.pricing_quantity),esc(x.price_unit),['issue','other_out'].includes(doc.type)?'—':esc(x.net_price),['issue','other_out'].includes(doc.type)?'按平均成本':esc(x.net),['purchase','sale'].includes(doc.type)?esc(x.tax):'—']))}${moves.length?`<h3 style="margin-top:20px">成本结转</h3>${table(['材料','已核算成本','待核算数量','状态'],moves.map(x=>[esc(state.data.materials.find(m=>m.id===x.material_id)?.name),esc(x.known_cost),esc(x.pending_quantity),tag(x.historical?'历史估算':x.cost_state==='pending'?'成本待核算':'已核算',x.cost_state==='pending'?'orange':'green')]))}`:''}<p class="footer-note">${['other_in','other_out'].includes(doc.type)?'出入库原因：'+esc(doc.summary)+'<br>':''}${esc(doc.remark)}<br>试用业务按确认过账顺序计算成本；当前不混入历史档案或期初库存。</p>`,`${!doc.count_id&&['draft','posted'].includes(doc.status)?`<button class="danger" data-action="delete-document" data-id="${doc.id}">删除到回收站</button>${doc.status==='posted'?`<button data-action="reverse-document" data-id="${doc.id}">冲销并重开</button>`:''}<button class="primary" data-action="edit-document" data-id="${doc.id}">直接修改</button>`:''}<button data-action="close-modal">关闭</button>`);
  if(['purchase','sale','issue'].includes(doc.type)&&doc.status==='posted')
    $('#modal .modal-footer').insertAdjacentHTML('afterbegin',`<button data-action="new-return" data-kind="${esc(doc.type)}" data-source-id="${esc(doc.id)}">${{purchase:'采购退货',sale:'销售退货',issue:'施工退料'}[doc.type]}</button>`);
  if(['purchase','sale','issue','other_in','other_out'].includes(doc.type)&&['draft','posted'].includes(doc.status))
    $('#modal .modal-footer').insertAdjacentHTML('afterbegin',`<button data-action="copy-document" data-id="${esc(doc.id)}">复制为新单</button>`);
  if(['purchase','sale','issue','other_in','other_out'].includes(doc.type))
    $('#modal .modal-footer').insertAdjacentHTML('afterbegin',`<button data-action="print-document" data-id="${esc(doc.id)}">打印预览</button>`);
  if(['purchase','sale'].includes(doc.type)&&doc.status==='posted'&&(state.data.role==='superadmin'||state.data.permissions.includes('finance'))){
    $('#modal .modal-footer').insertAdjacentHTML('afterbegin',`<button data-action="document-invoice" data-id="${esc(doc.id)}">关联发票 / 上传附件</button>`);
    api(financeUrl).then(data=>{
      if(!$('#modal').open||!$('#modal .modal-footer [data-action=document-invoice]')||$('#modal .modal-footer [data-action=document-invoice]').dataset.id!==doc.id)return;
      const rows=data.entries.filter(r=>r.kind==='invoice'&&r.trade_id===doc.id&&!r.voided);
      $('#modal .modal-body').insertAdjacentHTML('beforeend','<h3>关联发票</h3>'+table(['发票号码','含税金额','税率','附件','操作'],rows.map(r=>[esc(r.invoice_number),format(r.amount),r.invoice_tax_rate==null?'未填写':esc(r.invoice_tax_rate)+'%',(r.attachments||[]).map(f=>`<a target="_blank" rel="noopener" href="/api/v1/invoice-attachments/${encodeURIComponent(f.id)}?account=${encodeURIComponent(accountId)}">${esc(f.name)}</a>`).join('<br>'),`<button data-action="edit-finance-entry" data-kind="invoice" data-id="${esc(r.id)}">编辑</button>`])));
    }).catch(error=>toast(error.message));
  }
}
document.addEventListener('input',event=>{
  if(!embedded)return;const form=event.target.closest('form');if(!form||['document-form','auth-form','reauth-form','document-query','payables-filter','machinery-filter','report-filter'].includes(form.id))return;
  if(event.target.closest('#modal'))modalDirty=true;else pageDirty=true;publishDirty();
});
document.addEventListener('click',async event=>{
  if(!embedded)return;
  const target=event.target.closest('button');if(!target)return;
  try {
    if(target.dataset.module||target.dataset.route||target.dataset.page){
      if(embedded){notify('open',{route:target.dataset.route||target.dataset.page||'home'});return;}
      if(state.page==='entry'&&!await editor.canLeave())return;
      editor.discard();
      if(target.dataset.module){state.module=target.dataset.module;state.page='module';}
      else if(target.dataset.route){
        const [page,kind]=target.dataset.route.split(':');state.page=page;
        state.docType=['entry','documents','import','returns'].includes(page)?kind||'':null;
        if(page==='entry')state.entryDocument=null;
        if(page==='history'){state.historyKind=kind;state.archivePage=1;state.archiveQuery='';}
      }else{state.page=target.dataset.page;state.module=moduleOf(state.page);state.docType=null;}
      await render();return;
    }
    if(target.dataset.history){state.historyKind=target.dataset.history;state.archivePage=1;state.archiveQuery='';await renderHistory();return;}
    const action=target.dataset.action;const id=target.dataset.id;
    if(action==='close-modal'){
      const message=$('#history-edit')?'历史单据修改尚未保存，继续关闭？':$('#finance-edit')?'财务单据修改尚未保存，继续关闭？':$('#return-edit')?'退回单据修改尚未保存，继续关闭？':$('#user-edit')?'账号权限修改尚未保存，继续关闭？':$('#machinery-edit')?'机械记录修改尚未保存，继续关闭？':$('#count-form')?'盘点修改尚未保存，关闭后将丢失本次修改。继续关闭？':'';
      if(message&&modalDirty&&!await askConfirmation(message))return;
      $('#modal').close();
    }
    if(action==='logout'){if(state.page==='entry'&&!await editor.canLeave())return;editor.discard();await api('/api/v1/logout',{});await start();}
    if(action==='new-machine')await machineryUI.edit(target.dataset.kind);
    if(action==='edit-machine')await machineryUI.edit(target.dataset.kind,id);
    if(action==='view-machine')await machineryUI.show(target.dataset.kind,id);
    if(action==='void-machine')await machineryUI.voidRow(target.dataset.kind,id);
    if(action==='print-machine')notify('open-print',{documentId:id,machinery:true});
    if(action==='new-user'||action==='edit-user')await usersUI.edit(id);
    if(action==='new-project'||action==='edit-project')simpleEditor('projects',id);
    if(action==='new-category'||action==='edit-category')simpleEditor('categories',id);
    if(action==='new-company'||action==='edit-company')simpleEditor('companies',id);
    if(action==='new-person'||action==='edit-person')personEditor(id);
    if(action==='new-party'||action==='edit-party')partyEditor(state.partyDirectory.parties.find(p=>p.id===id));
    if(action==='new-party-category')partyCategoryEditor(target.dataset.role);
    if(action==='edit-party-category'){
      const category=state.partyDirectory.categories.find(c=>c.id===id);
      if(category)partyCategoryEditor(category.role,category);
    }
    if(action==='view-count')await countEditor(state.counts.find(x=>x.id===id));
    if(action==='edit-transfer-draft'){if($('#modal').open)$('#modal').close();notify('open',{route:'entry:transfer',documentId:id});}
    if(action==='new-material'||action==='edit-material'){
      const filter=state.materialFilters;
      materialEditor(id,{project_id:filter?.project,category_id:filter?.category,subcategory:filter?.path.join(' / ')});
    }
    if(action==='map-source')mapEditor(Number(target.dataset.index));
    if(action==='view-history')await viewHistory(id,true,target.dataset.kind==='finance');
    if(action==='view-imported-document')await viewHistory(id,false,target.dataset.kind==='finance');
    if(action==='edit-imported-document')await editHistoricalDocument(id,target.dataset.kind==='finance');
    if(action==='new-finance-entry'||action==='edit-finance-entry')await financeEntryEditor(id,target.dataset.kind);
    if(action==='document-invoice'){
      const doc=state.docs.find(d=>d.id===id);
      await financeEntryEditor(undefined,'invoice',{company_id:doc.company_id,project_id:doc.project_id,party:doc.party,trade_id:doc.id,invoice_side:doc.type,date:doc.date>localDate()?doc.date:localDate(),amount:doc.gross});
    }
    if(action==='new-return')await returnsUI.edit(target.dataset.kind,undefined,target.dataset.sourceId);
    if(action==='edit-return')await returnsUI.edit(null,id);
    if(action==='view-return')returnsUI.view(await returnsUI.find(id));
    if(action==='return-refund'){
      const doc=await returnsUI.find(id);
      await financeEntryEditor(undefined,target.dataset.kind+'_refund',{project_id:doc.project_id,company_id:doc.company_id,party:doc.party,trade_id:doc.return_original_id,return_id:doc.id});
    }
    if(action==='void-finance-entry'){
      if(!await askConfirmation('作废这张财务单据并更新相关余额？'))return;
      await api(financeUrl,{id,revision:Number(target.dataset.revision),void:true});
      await refresh();
      toast('财务单据已作废');
    }
    if(action==='history-prev'){state.archivePage--;await loadHistory();}
    if(action==='history-next'){state.archivePage++;await loadHistory();}
    if(action==='choose-catalog'){const item=state.catalogCache[Number(target.dataset.index)];const form=$('#entry-form');for(const key of ['code','name','brand','unit'])form.elements[key].value=item[key]||'';form.elements.spec.value=item.spec||'';form.elements.net_purchase.value=item.purchase_price??'';form.elements.net_sale.value=item.preset_sale_price??'';form.elements.unit.dispatchEvent(new Event('change'));$('#catalog-hits').innerHTML='';}
    if(action==='new-document'){state.docs=await api('/api/v1/documents');await documentEditor();}
    if(action==='view-document')viewDocument(id);
    if(action==='stock-document'){state.docs=await api('/api/v1/documents');viewDocument(id);}
    if(action==='edit-document')await documentEditor(id);
    if(action==='print-document'){
      notify('open-print',{documentId:id,historical:target.dataset.source==='history',
        finance:target.dataset.kind==='finance',original:target.dataset.original==='1'});
    }
    if(action==='copy-document'){
      const copy=await api(`/api/v1/documents/${id}/copy`,{});
      state.docs.push(copy);toast('已复制为新草稿，请核对后保存或过账');await documentEditor(copy.id);
    }
    if(['delete-document','restore-document','reverse-document'].includes(action)){
      const operation=action.split('-')[0];const message={delete:'删除到回收站，并重新计算库存与成本？',restore:'恢复该单据，并重新计算库存与成本？',reverse:'保留原单及冲销记录，并生成一张可编辑的新草稿？'}[operation];if(!await askConfirmation(message))return;await api(`/api/v1/documents/${id}/${operation}`,{revision:state.docs?.find(x=>x.id===id)?.revision});$('#modal').close();await refresh();toast('操作完成，已保留日志');
    }
  }catch(error){toast(error.message);}
});
async function start() {
  try {
    const status=await api('/api/v1/status');
    if(status.account&&!viewParameters.has('account')){viewParameters.set('account',status.account.id);history.replaceState(null,'',location.pathname+'?'+viewParameters);}
    document.title=status.account?status.account.name+' · 进销存':'建材进销存';
    if(status.username){
      if(status.account&&status.accounts?.length&&!status.accounts.some(account=>account.id===status.account.id)){location.href='/?account='+encodeURIComponent(status.accounts[0].id);return;}
      if(embedded){
        const route=routes.has(viewParameters.get('route'))?viewParameters.get('route'):'home';
        const [page,kind]=route.split(':');state.page=page;state.module=routes.get(route).module;
        state.docType=['entry','documents','import','returns'].includes(page)?kind||'':null;
        if(page==='finance')state.financeView=kind;
        if(page==='machinery')state.machineryView=kind;
        if(page==='reports')state.reportKind=kind;
        if(page==='history')state.historyKind=kind;
        if(page==='entry'&&viewParameters.get('document')){state.docs=await api(kind==='transfer'?'/api/v1/transfer-drafts':'/api/v1/documents');state.entryDocument=state.docs.find(x=>x.id===viewParameters.get('document'));if(!state.entryDocument)throw new Error('原单据不存在，请关闭此标签后重新查询');}
      }
      await refresh();return;
    }
    if(embedded){notify('session-expired');return;}
    const setup=!status.configured;
    $('#root').innerHTML=`<div class="login-page"><section class="login-art"><div class="brand"><div class="brand-symbol">材</div><div><strong>建材进销存</strong><small>PROJECT MATERIALS</small></div></div><div class="title"><small>OFFLINE WORKSPACE</small>材料有归属<br>项目有明细<p>采购 · 销售 · 领用 · 库存<br>项目独立核算，历史记录可追溯。</p></div><div class="small muted">本机离线运行 · 试用账套 v0.3</div></section><section class="login-form"><form id="auth-form"><h1>${setup?'设置主管账户':'账号登录'}</h1><p class="intro">${setup?'首次使用，请设置自己的登录密码和本方公司。':'使用自己的账号进入获授权的公司与项目。'}</p>${status.accounts?.length?`<label>公司账套<select id="login-account" aria-label="公司账套">${status.accounts.map(a=>`<option value="${a.id}" ${a.id===status.account.id?'selected':''}>${esc(a.name)} · ${esc(a.business_label)}</option>`).join('')}</select></label>`:''}${field('账号','username','材料主管','required autocomplete="username"')}${field('密码','password','','type="password" required minlength="8" autocomplete="'+(setup?'new-password':'current-password')+'"')}${setup&&!status.account?field('本方公司名称','company','','required placeholder="填写实际采购或销售主体"'):''}<div id="auth-error" class="error"></div><button class="primary">${setup?'建立试用账套':'登录工作区'}</button><p class="login-foot">历史导出仅用于档案查询与映射核对。当前试用库存不会把历史单据和期初余额重复计入。</p></form></section></div>`;
    if($('#login-account'))$('#login-account').onchange=event=>{location.href='/?account='+encodeURIComponent(event.target.value);};
    $('#auth-form').onsubmit=async event=>{event.preventDefault();const body=Object.fromEntries(new FormData(event.target));try{if(setup)await api('/api/v1/setup',body);await api('/api/v1/login',body);await refresh();}catch(e){$('#auth-error').textContent=e.message;}};
  }catch(error){$('#root').innerHTML=`<div class="panel" style="margin:50px"><h1>暂时无法连接本机服务</h1><p>${esc(error.message)}</p><p>请使用项目目录中的“启动系统”重新打开。</p></div>`;}
}
async function confirmWorkspaceReset(){
  if(!embedded)return true;
  const requestId=crypto.randomUUID();
  return new Promise(resolve=>{
    const listener=event=>{if(event.source!==window.parent||event.origin!==location.origin||event.data?.channel!=='jxc-workspace'||event.data.type!=='reset-decision'||event.data.requestId!==requestId)return;window.removeEventListener('message',listener);resolve(event.data.allowed===true);};
    window.addEventListener('message',listener);notify('request-reset',{requestId});
  });
}
async function reauthenticate(){
  if($('#reauth-form'))return;
  modal('登录已过期',`<form id="reauth-form"><p class="small muted">重新登录后可继续填写，各标签中的内容保留。</p>${field('账号','username',state.data.username,'required autocomplete="username"')}${field('密码','password','','type="password" required autocomplete="current-password"')}</form>`,'<button id="reauth-submit" class="primary">重新登录</button>');
  $('#reauth-submit').onclick=async()=>{
    const form=$('#reauth-form');if(!form.reportValidity())return;
    try{await api('/api/v1/login',Object.fromEntries(new FormData(form)));$('#modal').close();workspace?.resume();toast('已重新登录，原标签内容保留');}catch(e){$('#modal-error').textContent=e.message;}
  };
}
if(embedded)window.addEventListener('message',async event=>{
  if(event.origin!==location.origin||event.source!==window.parent||event.data?.channel!=='jxc-workspace')return;
  try{
    if(event.data.type==='data-changed'){stale=true;state.data=await api('/api/v1/bootstrap');}
    if(event.data.type==='activate'&&stale&&['home','stock','counts','transfer-drafts','documents','drafts','recycle','materials','master','companies','personnel','warehouses','mapping','party-directory','finance','consumption','company-unassigned','payables-overview','returns','users','machinery','reports'].includes(state.page)&&!modalDirty){stale=false;await refresh();}
  }catch(e){toast(e.message);}
});
start();

function applyRoleUI(){
  const data=state.data;if(!data||data.role==='superadmin')return;
  const allowed=key=>data.permissions.includes(key);
  const actions={
    'new-document':'create','copy-document':'create','new-return':'create','edit-document':'edit','edit-return':'edit',
    'delete-document':'delete','reverse-document':'delete','restore-document':'restore','print-document':'print',
    'new-project':'project','edit-project':'project','new-category':'master','edit-category':'master','new-material':'master','edit-material':'master',
    'new-party':'master','edit-party':'master','new-party-category':'master','edit-party-category':'master','new-person':'master','edit-person':'master',
    'new-finance-entry':'finance','edit-finance-entry':'finance','void-finance-entry':'finance','return-refund':'finance'
  };
  const routeSet=new Set(modulesFor(data.account,data).flatMap(module=>module.groups.flatMap(([,items])=>items.map(([,route])=>route))));
  for(const button of document.querySelectorAll('[data-route]'))if(!routeSet.has(button.dataset.route))button.hidden=true;
  for(const button of document.querySelectorAll('[data-action]')){
    const action=button.dataset.action,key=actions[action];if(key&&!allowed(key))button.hidden=true;
    if(action==='edit-document'&&data.role==='clerk'){
      const doc=state.docs?.find(doc=>doc.id===button.dataset.id);if(doc&&(doc.status!=='draft'||doc.created_by_id!==data.user_id))button.hidden=true;
    }
  }
  for(const [id,key]of [['post-document','post'],['batch-post','post'],['batch-delete','delete'],['batch-restore','restore'],['batch-print','print'],['document-export','export']]){
    const node=document.getElementById(id);if(node&&!allowed(key))node.hidden=true;
  }
  if(!allowed('post'))for(const option of document.querySelectorAll('select[name=status] option[value=posted]'))option.disabled=true;
  if(!allowed('master'))document.getElementById('pick-new')?.setAttribute('hidden','');
  document.getElementById('catalog-search')?.closest('.toolbar')?.setAttribute('hidden','');
  for(const button of document.querySelectorAll('[data-price]'))button.hidden=true;
}
new MutationObserver(applyRoleUI).observe(document.body,{childList:true,subtree:true});








