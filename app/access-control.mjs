import crypto from 'node:crypto';

export const permissionLabels={reports:'业务统计报表',profit:'销售毛利及项目经营',machine:'维护机械及租赁',machine_log:'登记机械台班',machine_settle:'机械费用结算',view:'查询新业务',create:'新增单据与导入草稿',edit:'修改单据',post:'单据过账',delete:'删除与冲销',restore:'恢复单据',print:'打印单据',export:'导出',master:'维护材料及往来资料',project:'新建及维护项目',count:'盘点',finance:'财务收付及对账'};
export const roleLabels={superadmin:'超级管理员',supervisor:'材料主管',clerk:'材料员'};
export const roleDefaults={supervisor:['reports','profit','machine','machine_log','machine_settle','view','create','edit','post','delete','restore','print','export','master','count'],clerk:['machine_log','view','create','edit','print']};
export const denied=message=>{throw Object.assign(new Error(message),{userError:true,httpStatus:403});};
export const publicUser=row=>({id:row.id,username:row.username,role:row.role,active:row.active,grants:row.grants,permissions:row.permissions,revision:row.revision});
const admin=username=>({username,role:'superadmin',permissions:Object.keys(permissionLabels),grants:null});
export function createAccessControl({getDb,accounts,getProjects,sessions}){
  const users=()=>getDb().prepare("SELECT body FROM records WHERE bucket='users'").all().map(row=>JSON.parse(row.body));
  const auth=()=>{const row=getDb().prepare("SELECT body FROM records WHERE bucket='settings' AND id='auth'").get();return row?JSON.parse(row.body):null;};
  const validPassword=password=>typeof password==='string'&&password.length>=8&&password.length<=200;
  const verify=(password,row)=>typeof password==='string'&&password.length<=200&&crypto.timingSafeEqual(crypto.scryptSync(password,row.salt,64),Buffer.from(row.hash,'hex'));
  function resolve(session){
    if(!session)return null;
    if(!session.user_id)return admin(session.username);
    const row=users().find(row=>row.id===session.user_id);
    return row?.active&&row.revision===session.user_revision?publicUser(row):null;
  }
  function authenticate(username,password){
    const primary=auth();if(primary&&username===primary.username&&verify(password,primary))return admin(primary.username);
    const row=users().find(row=>row.username===username&&row.active);
    return row&&verify(password,row)?publicUser(row):null;
  }
  function catalog(){return {primary_username:auth()?.username,users:users().map(publicUser),roles:roleLabels,permission_labels:permissionLabels,defaults:roleDefaults,accounts,
    projects:getProjects().filter(project=>project.business_scope==='current')};}
  function save(input){
    const previous=input.id?users().find(row=>row.id===input.id):null;
    if(input.id&&(!previous||input.revision!==previous.revision))throw Object.assign(new Error('账号已变更，请刷新后重试'),{userError:true});
    const username=String(input.username??'').trim();
    if(!username||username.length>60||username===auth()?.username||users().some(row=>row.id!==previous?.id&&row.username===username))throw Object.assign(new Error('账号名称为空、过长或已存在'),{userError:true});
    if(!Object.hasOwn(roleDefaults,input.role))throw Object.assign(new Error('请选择材料主管或材料员角色'),{userError:true});
    const permissions=input.permissions??roleDefaults[input.role];
    if(!Array.isArray(permissions)||permissions.some(key=>!Object.hasOwn(permissionLabels,key))||!permissions.includes('view'))throw new Error('权限配置不正确，须保留查询权限');
    if(input.role==='clerk'&&permissions.some(key=>['post','delete','restore','project','count','finance','machine','machine_settle','profit'].includes(key)))throw new Error('材料员仅维护本人草稿；过账、删除、盘点、项目及财务由主管处理');
    if(!Array.isArray(input.grants)||!input.grants.length)throw new Error('请至少授权一家公司和项目范围');
    const projects=getProjects(),seen=new Set();
    const grants=input.grants.map(grant=>{
      if(!grant||!accounts.some(a=>a.id===grant.account_id)||seen.has(grant.account_id))throw new Error('公司授权不存在或重复');seen.add(grant.account_id);
      if(grant.projects==='*')return {account_id:grant.account_id,projects:'*'};
      if(!Array.isArray(grant.projects)||!grant.projects.length||grant.projects.some(id=>!projects.some(project=>project.account_id===grant.account_id&&project.id===id&&project.business_scope==='current')))throw new Error('只能授权所选公司的新业务项目');
      return {account_id:grant.account_id,projects:[...new Set(grant.projects)]};
    });
    if(!previous&&!validPassword(input.password)||input.password&&!validPassword(input.password))throw new Error('请设置 8 至 200 位密码');
    const credentials=input.password?(()=>{const salt=crypto.randomBytes(16).toString('hex');return {salt,hash:crypto.scryptSync(input.password,salt,64).toString('hex')};})():{salt:previous.salt,hash:previous.hash};
    const row={id:previous?.id??crypto.randomUUID(),username,role:input.role,active:input.active!==false,grants,permissions:[...new Set(permissions)],...credentials,revision:(previous?.revision??0)+1};
    getDb().prepare("INSERT OR REPLACE INTO records VALUES ('users',?,?)").run(row.id,JSON.stringify(row));
    for(const [key,session]of sessions)if(session.user_id===row.id)sessions.delete(key);
    return publicUser(row);
  }
  function changeOwn(identity,input){
    const primary=identity.role==='superadmin',old=primary?auth():users().find(u=>u.id===identity.id&&u.active);
    const fail=message=>{throw Object.assign(new Error(message),{userError:true});};
    if(!old||!verify(input.current_password,old))fail('当前密码不正确');
    const username=String(input.username??old.username).trim();
    if(!username||username.length>60||users().some(u=>u.id!==old.id&&u.username===username)||!primary&&auth()?.username===username)fail('账号名称为空、过长或已被使用');
    const password=input.new_password;
    if(password&&!validPassword(password))fail('新密码须为 8 至 200 位');
    if(password!==input.confirm_password)fail('两次新密码不一致');
    let credentials={salt:old.salt,hash:old.hash};
    if(password){const salt=crypto.randomBytes(16).toString('hex');credentials={salt,hash:crypto.scryptSync(password,salt,64).toString('hex')};}
    const row={...old,username,...credentials,...(!primary?{revision:old.revision+1}:{})};
    getDb().prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(primary?'settings':'users',row.id,JSON.stringify(row));
    for(const [key,session]of sessions)if(primary?!session.user_id:session.user_id===old.id)sessions.delete(key);
    return {username,reauthenticate:true};
  }
  return {resolve,authenticate,catalog,save,changeOwn};
}

export function visibleAccounts(user,accounts){return user.role==='superadmin'?accounts:accounts.filter(account=>user.grants.some(grant=>grant.account_id===account.id));}
export const can=(user,permission)=>user?.role==='superadmin'||Boolean(user?.permissions.includes(permission));

// Positive list: staff cannot access legacy archives, global balances, backups, audit, configuration or future endpoints.
export function authorizeRoute({user,accountId,path,method,body,getDocument}){
  if(user.role==='superadmin')return;
  if(!user.grants.some(grant=>grant.account_id===accountId))denied('该账号没有此公司的权限');
  const require=permission=>{if(!can(user,permission))denied('当前账号没有此操作权限');};
  if(method==='GET'){
    if(path.startsWith('/api/v1/invoice-attachments/'))return require('finance');
    if(path==='/api/v1/contract-links')return require('view');
    if(path==='/api/v1/print-settings')return require('print');
    if(path==='/api/v1/print-settings')return require('print');
    if(path==='/api/v1/transfer-drafts'||path==='/api/v1/transfer-migration-check')return require('view');
    const report=/^\/api\/v1\/reports\/([^/]+)(\/export)?$/.exec(path);
    if(report){require('reports');if(['sales','projects'].includes(report[1]))require('profit');if(report[2])require('export');return;}
    if(path.startsWith('/api/v1/report-previews/')){require('reports');return require('print');}
    if(path==='/api/v1/machinery'){if(!['machine','machine_log','machine_settle'].some(key=>can(user,key)))denied('没有机械模块权限');return;}
    if(path==='/api/v1/machinery/export'){require('machine_log');return require('export');}
    if(/^\/api\/v1\/machinery\/settlements\/[^/]+$/.test(path)){require('machine_settle');return require('print');}
    if(path==='/api/v1/document-export')return require('export');
    if(['/api/v1/bootstrap','/api/v1/party-directory','/api/v1/documents','/api/v1/returns','/api/v1/returns/sources','/api/v1/ledger','/api/v1/consumption','/api/v1/reference-price'].includes(path))return require('view');
    if(path==='/api/v1/counts')return require('count');
    if(path==='/api/v1/finance-workspace')return require('finance');
    if(path.startsWith('/api/v1/print/batches/'))return require('print');
    denied('此功能仅限超级管理员或未向当前账号开放');
  }
  if(method!=='POST')denied('没有此操作权限');
  if(path==='/api/v1/machinery/preview')return require('machine_settle');
  if(path==='/api/v1/report-previews'){require('reports');return require('print');}
  const machine=/^\/api\/v1\/machinery\/(assets|rentals|logs|settlements|payments|funds|expenses)$/.exec(path);
  if(machine){
    require({assets:'machine',rentals:'machine',logs:'machine_log',settlements:'machine_settle',payments:'machine_settle',funds:'machine_settle',expenses:'machine_settle'}[machine[1]]);
    if(machine[1]==='payments')require('finance');
    if(machine[1]==='funds'||machine[1]==='expenses'){require('finance');require('post');}
    if(machine[1]==='funds'){require('finance');require('post');}
    if(body?.void)require('delete');
    if(machine[1]!=='assets'&&machine[1]!=='payments'&&['active','closed','confirmed','posted'].includes(body?.status))require('post');
    return;
  }
  if(path==='/api/v1/projects')return require('project');
  if(path==='/api/v1/transfer-drafts'){require(body?.id?'edit':'create');return;}
  if(/^\/api\/v1\/transfer-drafts\/[^/]+\/post$/.test(path))return require('post');
  if(/^\/api\/v1\/transfers\/[^/]+$/.test(path)){require('post');return require('edit');}
  if(['/api/v1/materials','/api/v1/categories','/api/v1/personnel','/api/v1/party-directory','/api/v1/party-categories'].includes(path))return require('master');
  if(path==='/api/v1/finance-workspace')return require('finance');
  if(/^\/api\/v1\/counts(?:\/[^/]+\/(?:save|complete))?$/.test(path)){require('count');if(path.endsWith('/complete'))require('post');return;}
  if(path==='/api/v1/print/batches'){
    require('print');if(body?.items?.some(item=>item.historical))denied('材料岗位不能打印历史业务');return;
  }
  // Native printing accepts captured page images; restrict it to the administrator until signed jobs are used.
  if(path==='/api/v1/documents'||path==='/api/v1/returns'){
    const old=body?.id?getDocument(body.id):null;
    require(old?'edit':'create');
    if(body?.status==='posted'||old?.status==='posted')require('post');
    if(user.role==='clerk'&&old&&(old.status!=='draft'||old.created_by_id!==user.id))denied('材料员只能修改本人创建的草稿');
    return;
  }
  if(path==='/api/v1/documents/batch'){
    require({post:'post',delete:'delete',restore:'restore'}[body?.operation]||'__invalid');return;
  }
  const action=/^\/api\/v1\/documents\/([^/]+)\/(copy|delete|restore|reverse)$/.exec(path);
  if(action)return require({copy:'create',delete:'delete',restore:'restore',reverse:'delete'}[action[2]]);
  if(['/api/v1/import-documents/preview','/api/v1/import-documents/commit'].includes(path))return require('create');
  denied('此功能仅限超级管理员或未向当前账号开放');
}
