import { dec, str } from './core.mjs';

export const allocationId = 'company-business-split-2026-11-19-v1';
export const materialOwner = {
  'CH1B-GC':'xcsm','CH1B-ssl':'gxsm',YLHSSL:'gxsm',YLHQTCL:'xcsm',XYLHLXHG:'xcsm',
  '永胜河':'xcsm',NKWLY:'gxsm',ZYYLXCL:'gxsm',YDST:'gxsm',GC001:'gxsm',GC002:'gxsm',WHCT:'xcsm',HHXZZTG:'xcsm',
};
export const storeOwner = {
  'YHIC-草海一标-002':'xcsm','YHIC-草海一标-001':'gxsm',
  'YHIC-运粮河-001':'xcsm','YHIC-运粮河-002':'gxsm','YHIC-运粮河-003':'xcsm','YHIC-运粮河-004':'gxsm',
  'YNKY-永胜河-001':'xcsm','YHIC5-农垦-001':'gxsm','YHIC8-中医院-001':'gxsm','YHIC8-云大-001':'gxsm',
  'CSCEC7-002':'xcsm','CSCEC7-001':'xcsm',
};
export const materialGroup = code => ['GC001','GC002'].includes(code)?code:String(code).replace(/-\d+$/,'');
const read=(snapshot,bucket)=>snapshot.records.filter(r=>r.bucket===bucket).map(r=>JSON.parse(r.body));
const getSetting=(snapshot,key)=>read(snapshot,'settings').find(r=>r.id===key);
const put=(snapshot,bucket,value)=>{
  snapshot.records=snapshot.records.filter(r=>r.bucket!==bucket||r.id!==value.id);
  snapshot.records.push({bucket,id:value.id,body:JSON.stringify(value)});
};
const replace=(snapshot,bucket,values)=>{
  snapshot.records=snapshot.records.filter(r=>r.bucket!==bucket);
  for(const value of values)put(snapshot,bucket,value);
};
const parse=r=>JSON.parse(r.body);
const sum=(rows,key)=>str(rows.reduce((total,r)=>total+dec(parse(r)[key]??'0'),0n));
const insist=(condition,message)=>{if(!condition)throw new Error(message);};

export function buildCompanyAllocation(sourceInput,targetInput,{cloudMixedToGx=false}={}) {
  insist(cloudMixedToGx,'须明确确认云大混合编号单据整单归亘旭');
  const source=structuredClone(sourceInput),target=structuredClone(targetInput);
  const old=getSetting(source,'company_business_split'),oldTarget=getSetting(target,'company_business_split');
  if(old||oldTarget){
    insist(old?.migration_id===allocationId&&oldTarget?.migration_id===allocationId,'发现不完整或不同版本的拆分记录，请先核对');
    return {already_applied:true,source,target,summary:old.summary};
  }
  insist(getSetting(source,'company_account')?.account_id==='gxsm'&&getSetting(target,'company_account')?.account_id==='xcsm','账套身份不正确');
  for(const bucket of ['documents','finance_entries','counts','transfer_drafts','history_document_edits']){
    insist(!read(source,bucket).length&&!read(target,bucket).length,'已有新增业务或修改记录，需先核对：'+bucket);
  }
  insist(!getSetting(source,'opening')&&!getSetting(target,'opening'),'已有期初余额，不能直接拆分');
  insist(!target.archive.length&&!target.catalog.length&&!target.finance.length&&!target.parties.length&&
    !read(target,'materials').length&&!read(target,'projects').length&&!read(target,'party_directory').length,'雄程不是空账套，已停止拆分');
  insist(!source.parties.length,'存在历史往来余额，须先确认归属');
  const owners={gxsm:source,xcsm:target};
  const companies=Object.fromEntries(Object.entries(owners).map(([code,s])=>{
    const c=read(s,'companies');insist(c.length===1&&c[0].code===code,'本方公司不正确');return [code,c[0].id];
  }));
  const materials=read(source,'materials'),projects=read(source,'projects'),stores=read(source,'legacy_store_mappings');
  const byCode=new Map(materials.map(m=>[m.code,m]));
  insist(byCode.size===materials.length,'发现重复材料编号，需逐项目核对');
  for(const m of materials)insist(materialOwner[materialGroup(m.code)],'未确认材料归属：'+m.code);
  for(const s of stores)insist(storeOwner[s.id],'未确认门店归属：'+s.id);
  for(const row of source.catalog)insist(materialOwner[materialGroup(parse(row).code??row.id)],'未确认商品归属：'+row.id);
  const archive={gxsm:[],xcsm:[]},finance={gxsm:[],xcsm:[]},cloudExceptions=[];
  for(const row of source.archive){
    const doc=parse(row),owner=storeOwner[doc.legacy_store_code];
    insist(owner,'单据门店不明确：'+doc.number);
    const codes=new Set(doc.lines.map(l=>materialOwner[materialGroup(l.code)]));
    insist([...codes].every(Boolean),'单据含未知编号：'+doc.number);
    if(codes.size>1||!codes.has(owner)){
      const exceptions=doc.lines.filter(l=>materialOwner[materialGroup(l.code)]!==owner);
      insist(owner==='gxsm'&&doc.legacy_store_code==='YHIC8-云大-001'&&exceptions.every(l=>l.code==='YLHQTCL-034'&&dec(l.gross??'0')===0n),
        '发现未确认的跨公司明细：'+doc.number);
      cloudExceptions.push(doc.number);
    }
    const current={...doc,company_id:companies[owner],allocation_status:'confirmed',
      company_allocation:{migration_id:allocationId,account_id:owner,basis:cloudExceptions.includes(doc.number)?'用户确认云大整单含红油漆归亘旭':'用户确认项目材料归属'}};
    archive[owner].push({...row,body:JSON.stringify(current)});
  }
  // Only exact project/customer aliases establish ownership for financial records.
  const aliases=new Map(stores.map(s=>[s.name,s]));
  const extraAliases={
    '新运粮河分洪工程砂石料水泥':'YHIC-运粮河-002',
    '云南省国家中医疫病防治中心项目':'YHIC8-中医院-001',
    '高原特色农副产品现代物流园（二期)工程':'YHIC5-农垦-001',
  };
  for(const [name,code] of Object.entries(extraAliases)){const s=stores.find(s=>s.id===code);if(s)aliases.set(name,s);}
  const pendingFinance=[];
  for(const row of source.finance){
    const doc=parse(row),store=aliases.get(doc.party),owner=store&&storeOwner[store.id];
    const current=owner?{...doc,project_id:store.project_id,company_id:companies[owner],allocation_status:'confirmed',
      company_allocation:{migration_id:allocationId,account_id:owner,basis:'结算单位明确对应已确认项目'}}
      :{...doc,company_id:null,allocation_status:'pending',company_allocation:{migration_id:allocationId,account_id:null,basis:'缺少项目或材料关联，暂存原账套待确认'}};
    finance[owner||'gxsm'].push({...row,body:JSON.stringify(current)});
    if(!owner)pendingFinance.push({id:doc.id,number:doc.number,date:doc.date,party:doc.party,type:doc.type,amount:doc.amount});
  }
  const originalDirectory=read(source,'party_directory');
  for(const [owner,snapshot] of Object.entries(owners)){
    snapshot.archive=archive[owner];snapshot.finance=finance[owner];
    snapshot.catalog=sourceInput.catalog.filter(r=>materialOwner[materialGroup(parse(r).code??r.id)]===owner);
    const ownedMaterials=materials.filter(m=>materialOwner[materialGroup(m.code)]===owner);
    const ownedStores=stores.filter(s=>storeOwner[s.id]===owner);
    const projectIds=new Set([...ownedMaterials.map(m=>m.project_id),...ownedStores.map(s=>s.project_id),...archive[owner].map(r=>r.project_id)]);
    replace(snapshot,'materials',ownedMaterials);
    replace(snapshot,'legacy_store_mappings',ownedStores);
    replace(snapshot,'projects',projects.filter(p=>projectIds.has(p.id)).map(p=>{
      const legacy=(p.legacy_stores||[]).filter(s=>storeOwner[s.code]===owner);
      return {...p,legacy_stores:legacy,allocation_original_remark:p.remark,remark:legacy.map(s=>s.code+' '+s.name).join('\n')};
    }));
    const names=new Set([...archive[owner],...finance[owner]].map(r=>parse(r).party).filter(Boolean));
    const partyIds=new Set(archive[owner].map(r=>parse(r).party_id).filter(Boolean));
    replace(snapshot,'party_directory',originalDirectory.filter(p=>names.has(p.name)||partyIds.has(p.id)||storeOwner[p.code]===owner||
      // Keep unused non-project contacts in the source; contacts carry no balances.
      (owner==='gxsm'&&!storeOwner[p.code]&&!Object.values(archive).flat().some(r=>parse(r).party_id===p.id))));
    for(const bucket of ['categories','party_categories','catalog_imports'])replace(snapshot,bucket,read(sourceInput,bucket));
    for(const key of ['precision','sources']){const setting=getSetting(sourceInput,key);if(setting)put(snapshot,'settings',setting);}
    put(snapshot,'settings',{id:'ledger',stocks:[],movements:[],revision:0});
    snapshot.records=snapshot.records.filter(r=>r.bucket!=='settings'||r.id!=='auto_backup_day');
  }
  const summary={
    migration_id:allocationId,cloud_whole_document_exceptions:cloudExceptions,pending_finance:pendingFinance.length,
    accounts:Object.fromEntries(Object.entries(owners).map(([owner,s])=>[owner,{
      materials:read(s,'materials').length,projects:read(s,'projects').length,parties:read(s,'party_directory').length,
      purchase:s.archive.filter(r=>r.kind==='purchase').length,sale:s.archive.filter(r=>r.kind==='sale').length,
      purchase_gross:sum(s.archive.filter(r=>r.kind==='purchase'),'gross'),sale_gross:sum(s.archive.filter(r=>r.kind==='sale'),'gross'),
      finance:s.finance.length,confirmed_finance:s.finance.filter(r=>parse(r).allocation_status==='confirmed').length,
    }]))};
  insist(source.archive.length+target.archive.length===sourceInput.archive.length,'购销单据数量不守恒');
  insist(source.catalog.length+target.catalog.length===sourceInput.catalog.length,'商品数量不守恒');
  insist(read(source,'materials').length+read(target,'materials').length===materials.length,'材料数量不守恒');
  insist(source.finance.length+target.finance.length===sourceInput.finance.length,'财务单据数量不守恒');
  for(const [owner,snapshot] of Object.entries(owners)){
    const projectIds=new Set(read(snapshot,'projects').map(p=>p.id));
    const directory=new Set(read(snapshot,'party_directory').map(p=>p.id));
    insist(read(snapshot,'materials').every(m=>projectIds.has(m.project_id)),'材料项目引用不完整');
    insist(snapshot.archive.every(r=>projectIds.has(r.project_id)&&(!parse(r).party_id||directory.has(parse(r).party_id))),'单据资料引用不完整');
    put(snapshot,'settings',{id:'company_business_split',migration_id:allocationId,account_id:owner,summary,pending_finance:owner==='gxsm'?pendingFinance.length:0});
  }
  return {already_applied:false,source,target,summary,pendingFinance};
}
