// One compact rail; each module opens a grouped menu in the workspace.
export const modules = [
  { id: 'data', icon: '▤', name: '资料', groups: [
    ['基础资料', [
      ['材料信息', 'materials'], ['材料分类', 'materials:categories'], ['往来单位', 'party-directory'], ['项目信息', 'master'],
      ['仓库信息', 'warehouses'], ['本方公司', 'companies'], ['人员信息', 'personnel'],
    ]],
  ] },
  { id: 'purchase', icon: '⇥', name: '采购', groups: [
    ['采购业务', [['新增采购入库单', 'entry:purchase'], ['批量导入采购单', 'import:purchase'], ['采购退货单', 'returns:purchase'], ['采购单据查询', 'documents:purchase']]],
    ['价格与历史', [['历史进价与比价', 'prices'], ['历史采购档案', 'history:purchase']]],
    ['采购统计', [['商品采购统计', 'reports:purchase'], ['采购明细查询', 'documents:purchase']]],
  ] },
  { id: 'sale', icon: '▥', name: '销售', groups: [
    ['销售业务', [['新增销售出库单', 'entry:sale'], ['批量导入销售单', 'import:sale'], ['销售退货单', 'returns:sale'], ['销售单据查询', 'documents:sale']]],
    ['销售统计', [['客户历史售价', 'reports:sale-prices'], ['销售及毛利统计', 'reports:sales'], ['历史销售档案', 'history:sale']]],
  ] },
  { id: 'issue', icon: '↗', name: '施工领用', groups: [
    ['领退料业务', [['新增施工领料单', 'entry:issue'], ['施工退料单', 'returns:issue'], ['领退料查询', 'documents:issue']]],
    ['领用统计', [['项目材料耗用', 'consumption']]],
  ] },
  {id:'machinery',icon:'⚒',name:'机械',groups:[['机械业务',[['机械档案','machinery:assets'],['机械租赁与进退场','machinery:rentals'],['机械台班登记','machinery:logs'],['机械费用结算','machinery:settlements'],['机械付款','machinery:payments'],['押金与预付款','machinery:funds'],['维修与油耗','machinery:expenses']]]]},
  { id: 'inventory', icon: '▦', name: '库存', groups: [
    ['库存业务', [['库存查询与流水', 'stock'], ['调拨单', 'documents:transfer'], ['新增调拨单', 'entry:transfer'], ['调拨草稿查询', 'transfer-drafts'], ['其他入库', 'entry:other_in'], ['其他出库', 'entry:other_out'], ['其他入库单查询', 'documents:other_in'], ['其他出库单查询', 'documents:other_out']]],
    ['盘点', [['新增盘点', 'counts'], ['盘点记录', 'counts']]],
    ['库存统计', [['库存变动统计', 'reports:stock']]],
  ] },
  { id: 'finance', icon: '¥', name: '财务', groups: [
    ['财务业务', [['财务单据查询', 'documents:finance'], ['收款单', 'finance:receipts'], ['付款单', 'finance:payments'], ['预收预付及抵扣', 'finance:advances'], ['费用／其他收入', 'finance:flows']]],
    ['往来与发票', [['往来账查询', 'finance:parties'], ['跨公司应收应付总览', 'payables-overview'], ['发票登记', 'finance:invoices'], ['项目对账', 'finance:projects']]],
    ['历史资料', [['历史往来余额', 'history:parties'], ['历史财务单据', 'history:finance']]],
  ] },
  { id: 'overview', icon: '◫', name: '综合', groups: [
    ['业务汇总', [['工作台', 'home'], ['单据中心', 'documents'], ['草稿中心', 'drafts'], ['项目材料经营汇总', 'reports:projects']]],
    ['历史与迁移', [['历史资料查询', 'history:purchase'], ['迁移映射核查', 'mapping'], ['期初导入与核对', 'opening']]],
  ] },
  { id: 'system', icon: '⚙', name: '系统', groups: [
    ['配置与维护', [['参数、备份与操作日志', 'settings'], ['单据回收站', 'recycle'], ['历史未分类资料（主管）', 'company-unassigned'], ['打印模板', 'print-settings']]],
    ['账号与接口', [['我的账号与密码', 'my-account'], ['账号及项目权限', 'users'], ['OA／财务接口', null]]],
  ] },
];
export const moduleOf = page => ({ materials: 'data', master: 'data', warehouses: 'data', companies: 'data', personnel:'data', 'party-directory':'data',
  users:'system','company-unassigned':'system', 'payables-overview':'finance', prices: 'purchase', stock: 'inventory', settings: 'system', recycle: 'system', mapping: 'overview',
  documents: 'overview', drafts: 'overview', home: 'overview' }[page] || 'overview');

const baseModulesFor = account => modules.filter(m=>account?.business_type!=='construction'||m.id!=='sale').map(m=>
  m.id==='system'&&account?.id!=='gxsm'?{...m,groups:m.groups.map(([title,items])=>[title,items.filter(([,route])=>route!=='company-unassigned')])}:m);

export function modulesFor(account,identity){
  const base=baseModulesFor(account);if(!identity||identity.role==='superadmin')return base;
  const allowed=new Set(['my-account','home','documents','drafts','materials','materials:categories','party-directory','master','warehouses','personnel','stock','consumption']);
  if(['machine','machine_log','machine_settle'].some(key=>identity.permissions.includes(key))){allowed.add('machinery:assets');allowed.add('machinery:rentals');}
  if(identity.permissions.includes('machine_log'))allowed.add('machinery:logs');
  if(identity.permissions.includes('machine_settle'))allowed.add('machinery:settlements');
  if(identity.permissions.includes('machine_settle')&&identity.permissions.includes('finance'))allowed.add('machinery:payments');
  if(identity.permissions.includes('machine_settle')&&identity.permissions.includes('finance'))allowed.add('machinery:funds');
  if(identity.permissions.includes('machine_settle')&&identity.permissions.includes('finance'))allowed.add('machinery:expenses');
  if(identity.permissions.includes('reports')){for(const kind of ['purchase','sale-prices','stock'])allowed.add('reports:'+kind);if(identity.permissions.includes('profit'))for(const kind of ['sales','projects'])allowed.add('reports:'+kind);}
  if(identity.permissions.includes('restore'))allowed.add('recycle');
  if(identity.permissions.includes('count'))allowed.add('counts');
  allowed.add('documents:transfer');allowed.add('transfer-drafts');
  if(identity.permissions.includes('create'))allowed.add('entry:transfer');
  if(identity.permissions.includes('finance'))for(const kind of ['receipts','payments','advances','flows','invoices','parties','projects'])allowed.add('finance:'+kind);
  for(const kind of ['purchase','sale','issue','other_in','other_out']){allowed.add('documents:'+kind);if(identity.permissions.includes('create'))allowed.add('entry:'+kind);}
  for(const kind of ['purchase','sale','issue'])allowed.add('returns:'+kind);
  if(identity.permissions.includes('create'))for(const kind of ['purchase','sale'])allowed.add('import:'+kind);
  return base.map(module=>({...module,groups:module.groups.map(([title,items])=>[title,items.filter(([,route])=>allowed.has(route))]).filter(([,items])=>items.length)})).filter(module=>module.groups.length);
}


