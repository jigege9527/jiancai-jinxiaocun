export function createUsersUI({api,esc,table,heading,formModal,field,refresh}){
  let data;
  const $=selector=>document.querySelector(selector);
  async function render(content){
    data=await api('/api/v1/users');
    content.innerHTML=heading('账号及项目权限','由超级管理员维护账号，权限变更后需重新登录','<button class="primary" data-action="new-user">＋ 新增账号</button>')+
      `<div class="notice info">当前超级管理员：${esc(data.primary_username)}。保留全部公司、新旧业务及历史单据管理权限。材料主管、材料员只处理授权的新业务项目；原有项目不进入他们的工作区。</div>`+
      `<section class="panel flush">${table(['账号','角色','公司 / 项目','状态','操作'],data.users.map(user=>[esc(user.username),esc(data.roles[user.role]),
        user.grants.map(grant=>esc(data.accounts.find(a=>a.id===grant.account_id)?.name)+'：'+(grant.projects==='*'?'全部新业务项目（含以后新增）':grant.projects.map(id=>esc(data.projects.find(p=>p.id===id&&p.account_id===grant.account_id)?.name||'项目已调整')).join('、'))).join('<br>'),
        user.active?'启用':'停用',`<button class="link" data-action="edit-user" data-id="${esc(user.id)}">编辑权限 / 重设密码</button>`]))}</section>`;
  }
  async function edit(id){
    data=await api('/api/v1/users');const user=data.users.find(user=>user.id===id)||{role:'clerk',active:true,grants:[],permissions:data.defaults.clerk};
    formModal(id?'编辑账号':'新增账号',`<div class="form-grid" id="user-edit">
      ${field('登录账号 *','username',user.username,'required maxlength="60" autocomplete="off"')}
      <label>角色<select name="role"><option value="clerk" ${user.role==='clerk'?'selected':''}>材料员</option><option value="supervisor" ${user.role==='supervisor'?'selected':''}>材料主管</option></select></label>
      ${field(id?'新密码（留空保持原密码）':'密码 *','password','','type="password" minlength="8" maxlength="200" autocomplete="new-password" '+(id?'':'required'))}
      <label>状态<select name="active"><option value="true" ${user.active?'selected':''}>启用</option><option value="false" ${!user.active?'selected':''}>停用</option></select></label></div>
      <h3>公司及项目范围</h3><p class="small muted">“全部新业务项目”会包含以后新建的项目；选择指定项目时须逐项勾选。历史项目不在授权列表内。</p>
      ${data.accounts.map(account=>{
        const grant=user.grants.find(grant=>grant.account_id===account.id),projects=data.projects.filter(project=>project.account_id===account.id);
        return `<fieldset class="panel"><legend><label class="checkbox-label"><input type="checkbox" data-grant="${esc(account.id)}" ${grant?'checked':''}>${esc(account.name)}</label></legend>
          <label>项目范围<select data-scope="${esc(account.id)}"><option value="all" ${grant?.projects==='*'?'selected':''}>全部新业务项目</option><option value="selected" ${grant&&grant.projects!=='*'?'selected':''}>指定项目</option></select></label>
          <div class="btns">${projects.map(project=>`<label class="checkbox-label"><input type="checkbox" data-project-account="${esc(account.id)}" value="${esc(project.id)}" ${Array.isArray(grant?.projects)&&grant.projects.includes(project.id)?'checked':''}>${esc(project.name)}</label>`).join('')||'<span class="small muted">暂无新业务项目，可先授权全部新业务项目。</span>'}</div></fieldset>`;
      }).join('')}
      <h3>操作权限</h3><div id="user-permissions" class="form-grid">${Object.entries(data.permission_labels).map(([key,label])=>`<label class="checkbox-label"><input type="checkbox" data-permission="${key}" ${user.permissions.includes(key)?'checked':''}>${esc(label)}</label>`).join('')}</div>
      <p class="footer-note">材料员只能修改本人草稿；不能过账、删除、恢复、盘点、管理项目或处理财务。账号管理、历史资料、全公司总览和备份恢复由超级管理员保留。</p>`,async body=>{
        const grants=[...document.querySelectorAll('[data-grant]:checked')].map(input=>({account_id:input.dataset.grant,projects:
          document.querySelector(`[data-scope="${input.dataset.grant}"]`).value==='all'?'*':[...document.querySelectorAll(`[data-project-account="${input.dataset.grant}"]:checked`)].map(p=>p.value)}));
        return api('/api/v1/users',{...body,id:user.id,revision:user.revision,active:body.active==='true',grants,permissions:[...document.querySelectorAll('[data-permission]:checked')].map(input=>input.dataset.permission)});
      },refresh);
    const limitRole=reset=>{
      const role=$('#entry-form').elements.role.value;
      for(const input of document.querySelectorAll('[data-permission]')){
        const key=input.dataset.permission;if(reset)input.checked=data.defaults[role].includes(key);
        input.disabled=key==='view'||role==='clerk'&&['post','delete','restore','project','count','finance','machine','machine_settle','profit'].includes(key);
        if(role==='clerk'&&input.disabled&&key!=='view')input.checked=false;
      }
    };
    $('#entry-form').elements.role.onchange=()=>limitRole(true);limitRole(false);
  }
  return {render,edit};
}
