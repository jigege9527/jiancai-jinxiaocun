import { modules, modulesFor, moduleOf } from './navigation.js';

export const routes = new Map(modules.flatMap(module=>module.groups.flatMap(([,items])=>items
  .filter(([,route])=>route).map(([title,route])=>[route,{title,module:module.id}]))));
routes.set('home',{title:'首页',module:'overview'});
routes.set('print',{title:'打印预览',module:'overview'});
const entryTitles={purchase:'采购入库',sale:'销售出库',issue:'施工领料',other_in:'其他入库',other_out:'其他出库',transfer:'调拨草稿'};

// Each entry is independent; reference pages and an existing document are reused.
export class TaskList {
  constructor(){this.items=[{id:'home',route:'home',title:'首页',module:'overview',dirty:false,busy:false}];this.active='home';this.sequence=0;}
  open(route,documentId='',options={}){
    if(!routes.has(route))throw new Error('功能入口不存在');
    const print=route==='print';
    const preview=print?{ historical:options.historical===true,...(options.machinery===true?{machinery:true}:{}),...(options.report===true?{report:true}:{}),
      finance:options.historical===true&&options.finance===true, original:options.historical===true&&options.original===true,
      batch:typeof options.batch==='string'?options.batch:'' }:null;
    const existing=!print&&this.items.find(item=>item.route===route&&
      (!route.startsWith('entry:')||documentId&&item.documentId===documentId));
    if(existing){this.active=existing.id;return {task:existing,created:false};}
    const descriptor=routes.get(route),number=++this.sequence;
    const task={id:'task-'+number,route,documentId,title:route.startsWith('entry:')?`${entryTitles[route.split(':')[1]]}${documentId?' · 修改':' '+number}`:descriptor.title,
      module:descriptor.module,dirty:false,busy:false};
    if(print){
      task.preview=preview;task.originId=options.originId;
      task.module=this.items.find(item=>item.id===options.originId)?.module??task.module;
    }
    this.items.push(task);this.active=task.id;return {task,created:true};
  }
  remove(id){
    const index=this.items.findIndex(item=>item.id===id);if(index<0||id==='home')return false;
    const [removed]=this.items.splice(index,1);
    if(this.active===id)this.active=(this.items.find(item=>item.id===removed.originId)??this.items[Math.min(index,this.items.length-1)]).id;
    return true;
  }
}

export function createWorkspace({esc,toast,onLogout,onExpired,account=null,accounts=[],identity=null}) {
  const modules=modulesFor(account,identity);
  const model=new TaskList();let timer,hideTimer,hovered='',destroyed=false,changeVersion=0;
  const frames=new Map(),root=()=>document.querySelector('#root');
  const tabBySource=source=>model.items.find(item=>frames.get(item.id)?.contentWindow===source);
  function drawTabs(){
    const strip=document.querySelector('#task-tabs');if(!strip)return;
    strip.innerHTML=model.items.map(task=>`<div class="task-tab ${task.id===model.active?'active':''}" role="presentation"><button role="tab" aria-selected="${task.id===model.active}" aria-controls="pane-${task.id}" data-task="${task.id}"><span>${esc(task.title)}</span>${task.dirty?'<span class="unsaved-dot" title="尚未保存">●</span>':''}${task.busy?'<small>保存中</small>':''}</button>${task.id==='home'?'':`<button class="task-close" data-close-task="${task.id}" aria-label="关闭 ${esc(task.title)}">×</button>`}</div>`).join('');
    for(const [id,frame]of frames){frame.hidden=id!==model.active;frame.setAttribute('aria-hidden',String(id!==model.active));}
    const active=model.items.find(item=>item.id===model.active);
    document.querySelectorAll('.nav-button[data-module]').forEach(button=>{button.classList.toggle('active',button.dataset.module===active?.module);});
    strip.querySelector(`[data-task="${model.active}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function activate(id){
    const task=model.items.find(item=>item.id===id);if(!task)return;
    model.active=id;hideMenu();drawTabs();frames.get(id)?.contentWindow?.postMessage({channel:'jxc-workspace',type:'activate',version:changeVersion},location.origin);
  }
  function open(route,documentId='',options={}){
    const {task,created}=model.open(route,documentId,options);
    if(created){
      const frame=document.createElement('iframe');frame.className='task-frame';frame.id='pane-'+task.id;frame.title=task.title;frame.dataset.task=task.id;
      const parameters=new URLSearchParams({embedded:'1'});
      if(account)parameters.set('account',account.id);
      if(task.preview){
        if(task.preview.batch)parameters.set('batch',task.preview.batch);
        else parameters.set('id',documentId);
        if(task.preview.historical)parameters.set('source','history');
        if(task.preview.machinery)parameters.set('source','machinery');
        if(task.preview.report)parameters.set('source','report');
        if(task.preview.finance)parameters.set('kind','finance');
        if(task.preview.original)parameters.set('original','1');
      }else{
        parameters.set('route',route);
        if(documentId)parameters.set('document',documentId);
      }
      frames.set(task.id,frame);document.querySelector('#task-panels').append(frame);
      frame.src=(task.preview?'/print.html?':'/?')+parameters;
    }
    activate(task.id);return task;
  }
  function decision(message,accept='放弃并关闭'){
    return new Promise(resolve=>{
      const dialog=document.createElement('dialog');dialog.className='workspace-confirm';
      dialog.innerHTML=`<div class="modal-head"><h2>未保存的工作</h2></div><div class="modal-body"><p>${esc(message)}</p></div><div class="modal-footer"><button data-cancel-decision>继续编辑</button><button class="danger" data-accept-decision>${esc(accept)}</button></div>`;
      document.body.append(dialog);
      let done=false;const finish=value=>{if(done)return;done=true;dialog.close();dialog.remove();resolve(value);};
      dialog.querySelector('[data-cancel-decision]').onclick=()=>finish(false);
      dialog.querySelector('[data-accept-decision]').onclick=()=>finish(true);
      dialog.oncancel=event=>{event.preventDefault();finish(false);};dialog.showModal();dialog.querySelector('[data-cancel-decision]').focus();
    });
  }
  async function close(id,force=false){
    const task=model.items.find(item=>item.id===id);if(!task||id==='home')return false;
    if(task.busy){toast('这张单据正在保存，请稍候再关闭。');return false;}
    if(!force&&task.dirty&&!await decision(`“${task.title}”尚未保存，确定关闭并放弃本次修改？`))return false;
    frames.get(id)?.remove();frames.delete(id);model.remove(id);drawTabs();activate(model.active);return true;
  }
  function hideMenu(){clearTimeout(timer);clearTimeout(hideTimer);hovered='';const menu=document.querySelector('#hover-menu');if(menu){menu.hidden=true;menu.innerHTML='';}document.querySelectorAll('[aria-expanded="true"]').forEach(x=>x.setAttribute('aria-expanded','false'));}
  function showMenu(id,button){
    clearTimeout(timer);clearTimeout(hideTimer);const module=modules.find(m=>m.id===id);if(!module)return;
    const menu=document.querySelector('#hover-menu');hovered=id;
    const bounds=button.getBoundingClientRect(),sidebar=document.querySelector('.sidebar').getBoundingClientRect();
    menu.innerHTML=`<div class="hover-menu-heading"><strong>${esc(module.name)}</strong><button data-hide-menu aria-label="收起功能菜单">×</button></div><div class="hover-menu-groups" style="--menu-columns:${Math.min(3,module.groups.length)}">${module.groups.map(([name,items])=>`<section class="menu-column"><h2>${esc(name)}</h2>${items.map(([label,route])=>`<button role="menuitem" ${route?`data-open-route="${route}"`:'disabled'}><span class="menu-glyph">${route?'▧':'·'}</span><span>${esc(label)}</span>${route?'':'<small>待开发</small>'}</button>`).join('')}</section>`).join('')}</div>`;
    menu.hidden=false;menu.style.left=sidebar.right+'px';menu.style.width=Math.min(1100,window.innerWidth-sidebar.right-16)+'px';
    menu.style.maxHeight=Math.max(160,window.innerHeight-24)+'px';menu.style.top=Math.max(12,Math.min(bounds.top,window.innerHeight-menu.offsetHeight-12))+'px';
    document.querySelectorAll('[data-module]').forEach(x=>x.setAttribute('aria-expanded',String(x.dataset.module===id)));
  }
  const scheduleHide=()=>{clearTimeout(hideTimer);hideTimer=setTimeout(hideMenu,220);};
  async function receive(event){
    if(destroyed||event.origin!==location.origin||event.data?.channel!=='jxc-workspace')return;
    const task=tabBySource(event.source);if(!task)return;const message=event.data;
    if(message.type==='dirty'){task.dirty=message.value===true;drawTabs();}
    if(message.type==='busy'){task.busy=message.value===true;drawTabs();}
    if(message.type==='open'&&message.route!=='print'&&routes.has(message.route))open(message.route,typeof message.documentId==='string'?message.documentId:'');
    if(message.type==='open-print'&&typeof message.documentId==='string'&&message.documentId&&task.route!=='print'){
      open('print',message.documentId,{report:message.report,machinery:message.machinery,historical:message.historical,finance:message.finance,original:message.original,originId:task.id});
    }
    if(message.type==='open-print-batch'&&/^[-a-f0-9]{36}$/i.test(message.batch??'')&&task.route!=='print'){
      open('print','',{batch:message.batch,originId:task.id});
    }
    if(message.type==='close-print'&&task.route==='print')await close(task.id);
    if(message.type==='finished'){
      const wasActive=model.active===task.id;
      task.dirty=false;task.busy=false;await close(task.id,true);
      if(wasActive&&message.kind==='transfer')open('transfer-drafts');
      else if(wasActive&&['purchase','sale','issue','other_in','other_out'].includes(message.kind))open('documents:'+message.kind);
      else if(!wasActive)toast(`${task.title}已处理，当前标签保持不变`);
    }
    if(message.type==='data-changed'){
      changeVersion++;
      for(const [id,frame]of frames)if(id!==task.id)frame.contentWindow?.postMessage({channel:'jxc-workspace',type:'data-changed',version:changeVersion},location.origin);
    }
    if(message.type==='ready'&&message.documentNumber){task.title=(task.route==='print'?'打印预览 · ':'')+message.documentNumber;frames.get(task.id).title=task.title;drawTabs();}
    if(message.type==='session-expired')await onExpired();
    if(message.type==='request-reset'){
      const saving=model.items.some(item=>item.busy);if(saving)toast('有单据正在保存，请完成后再恢复备份。');
      const allowed=!saving&&(!model.items.some(item=>item.dirty)||await decision('恢复备份会重新载入所有标签，尚未保存的内容将被放弃，继续？','继续恢复'));
      event.source.postMessage({channel:'jxc-workspace',type:'reset-decision',requestId:message.requestId,allowed},location.origin);
    }
    if(message.type==='reset'){model.items.forEach(item=>{item.dirty=false;item.busy=false;});location.reload();}
  }
  const beforeUnload=event=>{if(model.items.some(task=>task.dirty||task.busy)){event.preventDefault();event.returnValue='';}};
  const resize=()=>hideMenu();
  window.addEventListener('message',receive);window.addEventListener('beforeunload',beforeUnload);window.addEventListener('resize',resize);
  function mount(username){
    root().innerHTML=`<div class="layout multitask-layout"><aside class="sidebar"><button class="brand brand-home" data-open-route="home"><div class="brand-symbol">材</div><strong>建材进销存</strong></button>${modules.map(m=>`<button class="nav-button" data-module="${m.id}" aria-haspopup="menu" aria-expanded="false"><span>${m.icon}</span><span>${m.name}</span></button>`).join('')}<div class="sidebar-foot">离线试用版 v0.3<br>悬停菜单 · 多标签工作区</div></aside><div class="workspace"><header class="topbar"><span class="label account-heading">${esc(account?.name||'建材进销存')} · ${esc(account?.business_label||'多任务工作区')}</span><div class="user-pill">${account?`<label class="account-switch">公司账套<select id="workspace-account" aria-label="切换公司账套">${accounts.map(a=>`<option value="${a.id}" ${a.id===account.id?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label>`:''}<span class="offline">本机离线运行</span><span class="avatar">${identity?.role==='clerk'?'员':'主'}</span><span>${esc(identity?.role_label||'超级管理员')}</span><span>${esc(username)}</span><button class="link" id="workspace-logout">退出</button></div></header><div class="task-tabs" id="task-tabs" role="tablist" aria-label="已打开的业务标签"></div><div class="task-panels" id="task-panels"></div></div><div class="hover-menu" id="hover-menu" role="menu" aria-label="功能菜单" hidden></div></div>`;
    const switcher=document.querySelector('#workspace-account');
    if(switcher)switcher.onchange=async()=>{
      const selected=switcher.value;switcher.value=account.id;
      if(selected===account.id)return;
      if(model.items.some(t=>t.busy)){toast('有单据正在保存，请稍候再切换公司。');return;}
      if(model.items.some(t=>t.dirty)&&!await decision('还有未保存的业务标签，切换公司会放弃这些修改，继续？','切换公司'))return;
      model.items.forEach(t=>t.dirty=false);location.assign('/?account='+encodeURIComponent(selected));
    };
    const sidebar=document.querySelector('.sidebar'),menu=document.querySelector('#hover-menu');
    sidebar.onpointerover=event=>{
      const button=event.target.closest('[data-module]');if(!button||button.contains(event.relatedTarget))return;
      clearTimeout(timer);clearTimeout(hideTimer);timer=setTimeout(()=>showMenu(button.dataset.module,button),100);
    };
    sidebar.onpointerleave=()=>{clearTimeout(timer);scheduleHide();};
    sidebar.onfocusin=event=>{const button=event.target.closest('[data-module]');if(button)showMenu(button.dataset.module,button);};
    menu.onpointerenter=()=>clearTimeout(hideTimer);menu.onpointerleave=scheduleHide;
    root().onclick=async event=>{
      const button=event.target.closest('button');if(!button)return;
      if(button.dataset.module){showMenu(button.dataset.module,button);return;}
      if(button.dataset.openRoute){open(button.dataset.openRoute);return;}
      if(button.dataset.task){activate(button.dataset.task);return;}
      if(button.dataset.closeTask){await close(button.dataset.closeTask);return;}
      if(button.hasAttribute('data-hide-menu'))hideMenu();
      if(button.id==='workspace-logout'){
        if(model.items.some(task=>task.busy)){toast('有单据正在保存，请稍候再退出。');return;}
        if(model.items.some(task=>task.dirty)&&!await decision('还有未保存的业务标签，退出将放弃这些修改，继续？','退出登录'))return;
        model.items.forEach(task=>task.dirty=false);await onLogout();
      }
    };
    root().onkeydown=event=>{
      if(event.key==='Escape')hideMenu();
      if(event.target.getAttribute('role')==='tab'&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
        event.preventDefault();let index=model.items.findIndex(x=>x.id===model.active);
        index=event.key==='Home'?0:event.key==='End'?model.items.length-1:(index+(event.key==='ArrowRight'?1:-1)+model.items.length)%model.items.length;
        activate(model.items[index].id);document.querySelector(`[data-task="${model.active}"]`)?.focus();
      }
    };
    const home=document.createElement('iframe');home.className='task-frame';home.id='pane-home';home.title='首页';frames.set('home',home);document.querySelector('#task-panels').append(home);home.src='/?embedded=1&route=home'+(account?'&account='+account.id:'');drawTabs();
  }
  return {mount,resume(){for(const frame of frames.values())frame.contentWindow?.postMessage({channel:'jxc-workspace',type:'activate',version:changeVersion},location.origin);},destroy(){destroyed=true;hideMenu();for(const frame of frames.values())frame.remove();frames.clear();window.removeEventListener('message',receive);window.removeEventListener('beforeunload',beforeUnload);window.removeEventListener('resize',resize);root().onclick=null;root().onkeydown=null;}};
}
