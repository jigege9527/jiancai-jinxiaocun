import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApplication } from '../app/server.mjs';

test('offline API: auth, actual unit conversion, cost backfill, edits, recycle, reversal and backup restore', async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'jxc-test-'));
  const seed = path.join(temporary, 'seed.json');
  fs.writeFileSync(seed, JSON.stringify({ catalog: [], history: [], parties: [], finance: [], sources: [] }));
  const app = createApplication({ root: process.cwd(), dataDir: path.join(temporary,'data'), backupDir: path.join(temporary,'backups'), seedPath: seed });
  const server = http.createServer(app.handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const request = async (route, body, extra = {}) => {
    const response = await fetch(base+route, { method:body===undefined?'GET':'POST',
      headers:{ Cookie:cookie, Origin:base, ...(body===undefined?{}:{'Content-Type':'application/json'}), ...extra.headers },
      body:body===undefined?undefined:JSON.stringify(body) });
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return { status:response.status, body:await response.json() };
  };
  try {
    assert.equal((await request('/api/v1/bootstrap')).status,401);
    assert.equal((await request('/api/v1/party-directory')).status,401);
    for(const route of ['/app.js','/entry.js','/navigation.js','/workspace.js','/document-filter.js']){
      const asset=await fetch(base+route);assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/javascript/);
    }
    const framedPage=await fetch(base+'/?embedded=1&route=entry:purchase');
    assert.equal(framedPage.headers.get('x-frame-options'),'SAMEORIGIN');
    assert.match(framedPage.headers.get('content-security-policy'),/frame-ancestors 'self'/);
    assert.equal((await request('/api/v1/setup',{username:'试用测试主管',password:'local-test-password',company:'测试公司'})).status,200);
    assert.equal((await request('/api/v1/login',{username:'试用测试主管',password:'wrong-password'})).status,401);
    assert.equal((await request('/api/v1/login',{username:'试用测试主管',password:'local-test-password'})).status,200);
    const archiveInsert=app.db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)');
    for(const [number,date,party,project,outstanding] of [
      ['RK-001','2026-10-21 23:59:59','测试供货单位','proj_xylh','25'],
      ['RK-002','2026-10-22 00:00:00','测试供货单位','proj_xylh','25'],
      ['RK-003','2026-10-21 17:00:00','测试供货单位','proj_xylh','0'],
      ['RK-004','2026-10-21 17:00:00','其他单位','proj_xylh','25'],
      ['RK-005','2026-10-21 17:00:00','测试供货单位','other','25'],
      ['RK-006','2026-10-21 17:00:00','测试供货单位','proj_xylh',null],
    ]){
      const doc={id:number,number,date,party,kind:'purchase',source_group:'测试仓库',outstanding,gross:'100',lines:[{code:'GX-001',name:'测试管',spec:'DN300'}]};
      archiveInsert.run(number,'purchase',number,date,party,doc.source_group,project,null,JSON.stringify(doc));
    }
    const archiveFilters=new URLSearchParams({kind:'purchase',from:'2026-10-21',to:'2026-10-21',party:'供货',project:'proj_xylh',material:'dn300',number:'rk-00',store:'测试仓库',settlement:'outstanding'});
    const filteredArchive=await request('/api/v1/archive?'+archiveFilters);
    assert.equal(filteredArchive.body.total,1);
    assert.equal(filteredArchive.body.items[0].number,'RK-001');
    archiveFilters.set('settlement','settled');
    const settledArchive=await request('/api/v1/archive?'+archiveFilters);
    assert.deepEqual(settledArchive.body.items.map(x=>x.number),['RK-003']);
    archiveFilters.set('from','2026-10-22');
    assert.equal((await request('/api/v1/archive?'+archiveFilters)).status,400);
    const historicalUrl = '/api/v1/historical-documents/RK-001';
    const combinedUrl = '/api/v1/documents?include_history=1';
    const original = (await request('/api/v1/archive/RK-001')).body;
    const historical = (await request(historicalUrl)).body;
    assert.equal(historical.revision, 0);
    const initialLedger = (await request('/api/v1/bootstrap')).body.ledger;
    assert.equal((await request(combinedUrl)).body.length, 6);
    const correction = { ...historical, number: '不得改动原单号', date: '2026-10-20 13:00:00',
      party: '更正后的供货单位', gross: '-70.1234', outstanding: '-25',
      lines: [{ ...historical.lines[0], name: '更正后的材料', quantity: '-2', gross: '-70.1234' }] };
    assert.equal((await request(historicalUrl, { ...correction, date: '2026-02-30' })).status, 400);
    assert.equal((await request(historicalUrl, { ...correction, lines: [{ quantity: '10' }] })).status, 400);
    const saved = await request(historicalUrl, correction);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.revision, 1);
    assert.equal(saved.body.lines[0].gross, '-70.1234');
    assert.equal((await request(historicalUrl, correction)).status, 400);
    const historicalRow = (await request(combinedUrl)).body.find(doc => doc.number === 'RK-001');
    assert.equal(historicalRow.status, 'historical');
    assert.equal(historicalRow.type, 'purchase');
    assert.equal(historicalRow.party, '更正后的供货单位');
    assert.equal(historicalRow.lines[0].name, '更正后的材料');
    assert.deepEqual((await request('/api/v1/archive/RK-001')).body, original);
    assert.deepEqual((await request('/api/v1/documents')).body, []);
    assert.deepEqual((await request('/api/v1/bootstrap')).body.ledger, initialLedger);
    const financeOriginal = { id:'CW-TEST', number:'CW-TEST', date:'2026-10-22 09:00:00', party:'测试供货单位',
      type:'财务-付款单', amount:'-20.50', assigned:'-15', unassigned:'-5.50' };
    app.db.prepare('INSERT INTO finance VALUES (?,?)').run(financeOriginal.id,JSON.stringify(financeOriginal));
    const financeHistoryUrl='/api/v1/historical-documents/finance/CW-TEST';
    const importedFinance=(await request(financeHistoryUrl)).body;
    assert.equal((await request(financeHistoryUrl,{...importedFinance,amount:'-22.50'})).status,200);
    assert.equal((await request(financeHistoryUrl+'?original=1')).body.amount,'-20.50');
    const financeSummary = (await request(combinedUrl)).body.find(row=>row.number==='CW-TEST');
    assert.equal(financeSummary.gross,'-22.50');
    assert.equal(financeSummary.id,financeOriginal.id);

    const financeRoute='/api/v1/finance-workspace';
    const financeCompany=(await request('/api/v1/bootstrap')).body.companies[0].id;
    const scope={company_id:financeCompany,project_id:'proj_xylh',date:'2026-10-22',party:'测试供货单位'};
    const advance=await request(financeRoute,{...scope,kind:'advance_payment',amount:'10'});
    assert.equal(advance.status,200);
    const offset={...scope,kind:'offset_payment',trade_id:'RK-002',advance_id:advance.body.id,amount:'6'};
    const offsetSaved=await request(financeRoute,offset);
    assert.equal(offsetSaved.status,200);
    assert.equal((await request(financeRoute,{...offset,amount:'5'})).status,400);
    const payment={...scope,kind:'payment',trade_id:'RK-002',amount:'20'};
    assert.equal((await request(financeRoute,payment)).status,400);
    assert.equal((await request(financeRoute,{...payment,amount:'19'})).status,200);
    const invoice={...scope,kind:'invoice',invoice_side:'purchase',invoice_number:'FP-100',trade_id:'RK-002',amount:'50'};
    assert.equal((await request(financeRoute,invoice)).status,200);
    assert.equal((await request(financeRoute,invoice)).status,400);
    const balances=(await request(financeRoute)).body.trades.find(doc=>doc.id==='RK-002');
    assert.equal(balances.balance,'0');
    assert.equal(balances.invoiced,'50');
    assert.equal((await request(financeRoute,{id:advance.body.id,revision:advance.body.revision,void:true})).status,400);
    assert.equal((await request(financeRoute,{id:offsetSaved.body.id,revision:offsetSaved.body.revision,void:true})).status,200);
    assert.equal((await request(financeRoute,{id:advance.body.id,revision:advance.body.revision,void:true})).status,200);
    assert.equal((await request(financeRoute)).body.trades.find(doc=>doc.id==='RK-002').balance,'6');
    assert.deepEqual((await request('/api/v1/bootstrap')).body.ledger, initialLedger);
    const customerGroup=await request('/api/v1/party-categories',{name:'建设单位',role:'customer'});
    const supplierGroup=await request('/api/v1/party-categories',{name:'钢材',role:'supplier'});
    assert.equal(customerGroup.status,200);
    assert.equal(supplierGroup.status,200);
    const dual={code:'DW-01',name:'测试往来单位',roles:['customer','supplier'],category_ids:{
      customer:customerGroup.body.id,supplier:supplierGroup.body.id
    }};
    assert.equal((await request('/api/v1/party-directory',{...dual,category_ids:{customer:supplierGroup.body.id}})).status,400);
    assert.equal((await request('/api/v1/party-directory',{...dual,short_name:'忽略此字段'})).status,200);
    assert.equal((await request('/api/v1/party-directory',{...dual,code:'dw-01'})).status,400);
    const directory=(await request('/api/v1/party-directory')).body;
    assert.equal(directory.parties.length,1);
    assert.deepEqual(directory.parties[0].roles,dual.roles);
    assert.deepEqual(directory.parties[0].category_ids,dual.category_ids);
    assert.equal('short_name' in directory.parties[0],false);
    assert.equal((await request('/api/v1/categories',{name:'不应创建'},{headers:{Origin:'http://untrusted.example'}})).status,403);
    let bootstrap=(await request('/api/v1/bootstrap')).body;
    const company=bootstrap.companies[0].id;
    assert.equal((await request('/api/v1/personnel',{name:'',project_ids:[]})).status,400);
    assert.equal((await request('/api/v1/personnel',{name:'测试人员',project_ids:['invalid']})).status,400);
    const person=(await request('/api/v1/personnel',{name:'测试人员',phone:'123',role:'材料员',project_ids:['proj_xylh'],active:true})).body;
    assert.deepEqual(person.project_ids,['proj_xylh']);
    assert.equal((await request('/api/v1/personnel',{...person,active:false})).body.active,false);
    assert.equal((await request('/api/v1/bootstrap')).body.personnel.find(p=>p.id===person.id).active,false);
    const material=(await request('/api/v1/materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'TEST-001',name:'测试钢筋',spec:'HRB400E',unit:'吨',units:['吨','根','捆'],unit_prices:{根:{net_purchase:'80',net_sale:'100'}},net_purchase:'3350',net_sale:'4000',purchase_tax:'13',sale_tax:'13',source_subcategory:'钢材／钢筋'})).body;
    assert.ok(material.id);
    assert.equal(material.source_subcategory,'钢材 / 钢筋');
    assert.equal((await request('/api/v1/bootstrap')).body.materials.find(x=>x.id===material.id).source_subcategory,'钢材 / 钢筋');
    assert.deepEqual(material.units,['吨','根','捆']);
    const reference=async (overrides={})=>(await request('/api/v1/reference-price?'+new URLSearchParams({material:material.id,type:'purchase',unit:'吨',project:'proj_xylh',company,party:'测试供应商',date:'2026-10-21',...overrides}))).body;
    assert.equal((await reference()).price,'3350');
    assert.equal((await reference({unit:'根'})).price,'80');
    assert.equal((await reference({unit:'捆'})).price,'');
    const common={company_id:company,project_id:'proj_xylh',date:'2026-10-21',party:'测试供应商',invoice_required:true,
      lines:[{material_id:material.id,quantity:'100',unit:'根',factor:'0.0246',price_unit:'吨',net_price:'3350',tax_rate:'13'}]};
    assert.equal((await request('/api/v1/documents',{...common,type:'purchase',status:'posted',lines:[{...common.lines[0],unit:'箱'}]})).status,400);
    assert.equal((await request('/api/v1/documents',{...common,type:'purchase',status:'posted',lines:[{...common.lines[0],price_unit:'箱'}]})).status,400);
    assert.equal((await request('/api/v1/documents',{...common,type:'purchase',status:'posted',lines:[{...common.lines[0],measurements:[{quantity:'1',unit:'箱'}]}]})).status,400);
    const draft=(await request('/api/v1/documents',{...common,type:'issue',status:'draft'})).body;
    assert.equal((await request('/api/v1/ledger')).body.stocks.length,0);
    const issued=(await request('/api/v1/documents',{...draft,status:'posted'})).body;
    let ledger=(await request('/api/v1/ledger')).body;
    assert.equal(ledger.stocks[0].quantity,'-2.46');assert.equal(ledger.movements[0].cost_state,'pending');
    const purchase=(await request('/api/v1/documents',{...common,type:'purchase',status:'posted'})).body;
    assert.equal(purchase.net,'8241');assert.equal(purchase.gross,'9312.33');assert.equal(purchase.lines[0].pricing_quantity,'2.46');assert.equal(purchase.lines[0].gross_price,'3785.5');
    ledger=(await request('/api/v1/ledger')).body;
    assert.equal(ledger.stocks[0].quantity,'0');assert.equal(ledger.movements.find(x=>x.document_id===issued.id).known_cost,'8241');
    const edited=(await request('/api/v1/documents',{...purchase,lines:[{...purchase.lines[0],net_price:'4000'}]})).body;
    assert.equal(edited.net,'9840');
    assert.equal((await reference()).price,'4000');
    assert.equal((await reference({exclude:purchase.id})).price,'3350');
    assert.equal((await reference({party:'另一供应商'})).price,'3350');
    assert.equal((await reference({date:'2026-10-20'})).price,'3350');
    assert.equal((await reference({type:'sale'})).price,'4000');
    const updatedMaterial=(await request('/api/v1/materials',{...material,spec:'HRB500E',purchase_tax:'9'})).body;
    assert.equal(updatedMaterial.spec,'HRB500E');
    const snapshot=(await request('/api/v1/documents',{...edited,lines:[{...edited.lines[0],spec:'伪造规格',name:'伪造名称',tax_rate:'6'}]})).body;
    assert.equal(snapshot.lines[0].spec,'HRB400E');assert.equal(snapshot.lines[0].name,'测试钢筋');assert.equal(snapshot.lines[0].tax_rate,'6');
    assert.equal(snapshot.lines[0].line_id,edited.lines[0].line_id);
    assert.equal((await request('/api/v1/bootstrap')).body.materials[0].purchase_tax,'9');
    assert.equal((await request('/api/v1/materials',{...updatedMaterial,unit:'千克'})).status,400);
    const twoLineDraft=(await request('/api/v1/documents',{...common,type:'purchase',status:'draft',lines:[common.lines[0],common.lines[0]]})).body;
    assert.notEqual(twoLineDraft.lines[0].line_id,twoLineDraft.lines[1].line_id);
    await request('/api/v1/materials',{...updatedMaterial,spec:'新规格'});
    const removedLine=(await request('/api/v1/documents',{...twoLineDraft,lines:[twoLineDraft.lines[1]]})).body;
    assert.equal(removedLine.lines[0].line_id,twoLineDraft.lines[1].line_id);
    assert.equal(removedLine.lines[0].spec,'HRB500E');
    assert.equal((await request('/api/v1/ledger')).body.movements.find(x=>x.document_id===issued.id).known_cost,'9840');
    await request(`/api/v1/documents/${purchase.id}/delete`,{});
    assert.equal((await request('/api/v1/ledger')).body.stocks[0].quantity,'-2.46');
    await request(`/api/v1/documents/${purchase.id}/restore`,{});
    assert.equal((await request('/api/v1/ledger')).body.stocks[0].quantity,'0');
    const reversed=(await request(`/api/v1/documents/${purchase.id}/reverse`,{})).body;
    assert.equal(reversed.document.status,'reversed');assert.equal(reversed.replacement.status,'draft');
    assert.equal((await request('/api/v1/ledger')).body.stocks[0].quantity,'-2.46');
    await request('/api/v1/documents',{...reversed.replacement,status:'posted'});
    assert.equal((await request('/api/v1/ledger')).body.stocks[0].quantity,'0');
    const audit=(await request('/api/v1/audit')).body;
    assert.ok(audit.adjustments.length>=3);assert.equal(audit.reversals.length,1);
    assert.equal((await request('/api/v1/precision',{amount:2,quantity:4,price:8,factor:8,tax:2})).status,200);
    const backupResponse=await fetch(base+'/api/v1/backup',{headers:{Cookie:cookie}});
    assert.equal(backupResponse.status,200);const backup=await backupResponse.arrayBuffer();
    await request(`/api/v1/documents/${issued.id}/delete`,{});
    assert.equal((await request('/api/v1/ledger')).body.stocks[0].quantity,'2.46');
    const restore=await fetch(base+'/api/v1/restore',{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/octet-stream'},body:backup});
    assert.equal(restore.status,200);assert.equal((await request('/api/v1/bootstrap')).status,401);
    await request('/api/v1/login',{username:'试用测试主管',password:'local-test-password'});
    bootstrap=(await request('/api/v1/bootstrap')).body;
    assert.equal(bootstrap.ledger.stocks[0].quantity,'0');assert.equal(bootstrap.precision.factor,8);
    const invalid=await fetch(base+'/api/v1/restore',{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/octet-stream'},body:new Uint8Array([1,2,3])});
    assert.equal(invalid.status,400);assert.equal((await request('/api/v1/ledger')).body.stocks[0].quantity,'0');
    assert.ok(fs.readdirSync(path.join(temporary,'backups')).some(name=>name.startsWith('恢复前备份')));
    const otherMaterial=(await request('/api/v1/materials',{project_id:'proj_xylh',category_id:'cat_misc',code:'OTHER-01',name:'其他出入库测试',unit:'吨',units:['吨']})).body;
    const other={company_id:company,project_id:'proj_xylh',date:'2026-10-21',summary:'报损',lines:[{material_id:otherMaterial.id,quantity:'2',unit:'吨',factor:'1',price_unit:'吨'}]};
    assert.equal((await request('/api/v1/documents',{...other,summary:'',type:'other_out',status:'posted'})).status,400);
    assert.equal((await request('/api/v1/documents',{...other,type:'other_in',status:'posted',lines:[{...other.lines[0],net_price:''}]})).status,400);
    const outgoing=(await request('/api/v1/documents',{...other,type:'other_out',status:'draft'})).body;
    assert.equal((await request('/api/v1/ledger')).body.stocks.some(x=>x.material_id===otherMaterial.id),false);
    const posted=(await request('/api/v1/documents',{...outgoing,status:'posted'})).body;
    ledger=(await request('/api/v1/ledger')).body;
    assert.equal(ledger.stocks.find(x=>x.material_id===otherMaterial.id).quantity,'-2');
    assert.equal(ledger.movements.find(x=>x.document_id===posted.id).pending_quantity,'2');
    const incoming=(await request('/api/v1/documents',{...other,summary:'回收',type:'other_in',status:'posted',lines:[{...other.lines[0],quantity:'3',net_price:'10'}]})).body;
    ledger=(await request('/api/v1/ledger')).body;
    assert.equal(ledger.stocks.find(x=>x.material_id===otherMaterial.id).quantity,'1');
    assert.equal(ledger.stocks.find(x=>x.material_id===otherMaterial.id).cost,'10');
    assert.equal(ledger.movements.find(x=>x.document_id===posted.id).known_cost,'20');
    assert.equal(incoming.invoice_required,null);
    assert.equal((await request('/api/v1/documents',{...incoming,type:'purchase'})).status,400);
    await request(`/api/v1/documents/${incoming.id}/delete`,{});
    assert.equal((await request('/api/v1/ledger')).body.movements.find(x=>x.document_id===posted.id).pending_quantity,'2');
    await request(`/api/v1/documents/${incoming.id}/restore`,{});
    assert.equal((await request('/api/v1/ledger')).body.movements.find(x=>x.document_id===posted.id).known_cost,'20');
    const zero=(await request('/api/v1/documents',{...other,summary:'赠送',type:'other_in',status:'posted',lines:[{...other.lines[0],quantity:'1',net_price:'0'}]})).body;
    assert.equal(zero.net,'0');assert.equal(zero.lines[0].net_price,'0');
    const count=(await request('/api/v1/counts',{company_id:company,project_id:'proj_xylh'})).body;
    const countLine=count.lines.find(x=>x.material_id===otherMaterial.id);
    assert.equal(countLine.book,'2');
    const countLines=count.lines.map(x=>x.material_id===otherMaterial.id?{...x,actual:'3',reason:'盘盈'}:x);
    assert.equal((await request(`/api/v1/counts/${count.id}/save`,{lines:countLines})).status,200);
    assert.equal((await request('/api/v1/ledger')).body.stocks.find(x=>x.material_id===otherMaterial.id).quantity,'2');
    const completed=(await request(`/api/v1/counts/${count.id}/complete`,{lines:countLines})).body;
    assert.equal(completed.status,'completed');assert.equal(completed.adjustment_ids.length,1);
    assert.equal((await request('/api/v1/ledger')).body.stocks.find(x=>x.material_id===otherMaterial.id).quantity,'3');
    assert.equal((await request(`/api/v1/documents/${completed.adjustment_ids[0]}/delete`,{})).status,400);
    assert.equal((await request(`/api/v1/counts/${count.id}/complete`,{lines:countLines})).status,400);
    const stale=(await request('/api/v1/counts',{company_id:company,project_id:'proj_xylh'})).body;
    await request('/api/v1/documents',{...other,type:'other_out',status:'posted'});
    assert.equal((await request(`/api/v1/counts/${stale.id}/complete`,{lines:stale.lines.map(x=>({...x,actual:x.book}))})).status,400);
    const destination=(await request('/api/v1/projects',{name:'调拨测试目标'})).body;
    const destinationMaterial=(await request('/api/v1/materials',{project_id:destination.id,category_id:'cat_misc',code:'TRANSFER',name:'调入材料',unit:'吨',units:['吨']})).body;
    const transfer={date:'2026-10-21',company_id:company,source_project_id:'proj_xylh',target_project_id:destination.id,
      lines:[{source_material_id:otherMaterial.id,target_material_id:destinationMaterial.id,quantity:'1',source_factor:'1',target_factor:'1',mapping_confirmed:true}]};
    const ledgerBefore=JSON.stringify((await request('/api/v1/ledger')).body);
    assert.equal((await request('/api/v1/transfer-drafts',{...transfer,lines:[{...transfer.lines[0],mapping_confirmed:false}]})).status,400);
    const transferDraft=(await request('/api/v1/transfer-drafts',transfer)).body;
    assert.equal(transferDraft.status,'draft');assert.equal(transferDraft.lines[0].target_material_id,destinationMaterial.id);
    assert.equal((await request('/api/v1/transfer-drafts')).body.some(x=>x.id===transferDraft.id),true);
    assert.equal((await request('/api/v1/transfer-drafts',{...transfer,id:transferDraft.id,revision:transferDraft.revision,summary:'已修改'})).body.summary,'已修改');
    assert.equal(JSON.stringify((await request('/api/v1/ledger')).body),ledgerBefore);
    const transferBackup=await (await fetch(base+'/api/v1/backup',{headers:{Cookie:cookie}})).arrayBuffer();
    await request('/api/v1/transfer-drafts',{...transfer,id:transferDraft.id,summary:'备份后修改'});
    const transferRestore=await fetch(base+'/api/v1/restore',{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/octet-stream'},body:transferBackup});
    assert.equal(transferRestore.status,200);
    await request('/api/v1/login',{username:'试用测试主管',password:'local-test-password'});
    assert.equal((await request('/api/v1/transfer-drafts')).body.find(x=>x.id===transferDraft.id).summary,'已修改');
  } finally {
    await new Promise(resolve=>server.close(resolve));app.close();
    const checked=path.resolve(temporary);
    assert.ok(checked.startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(checked).startsWith('jxc-test-'));
    fs.rmSync(checked,{recursive:true,force:true});
  }
});
