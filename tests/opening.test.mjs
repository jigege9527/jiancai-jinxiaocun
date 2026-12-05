import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server.mjs';

test('opening snapshots carry exact stock cost and four balances without counting archive again',async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jxc-opening-'));
  const seed=path.join(temporary,'seed.json');
  const old={id:'old:purchase',number:'OLD-1',kind:'purchase',party:'测试单位',date:'2026-10-10 09:00:00',
    source_group:'新运粮河分洪工程其他耗材',outstanding:'50',gross:'100',lines:[]};
  fs.writeFileSync(seed,JSON.stringify({catalog:[],history:[old],parties:[],finance:[],sources:[]}));
  const app=createApplication({dataDir:path.join(temporary,'data'),backupDir:path.join(temporary,'backups'),seedPath:seed});
  const server=http.createServer(app.handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function request(route,body,status=200){
    const response=await fetch(base+'/api/v1/'+route,{method:body?'POST':'GET',
      headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data;
  }
  try{
    const user={company:'测试公司',username:'期初测试主管',password:'Local-opening-test'};
    await request('setup',user);
    await request('login',user);
    const {companies,projects,categories}=await request('bootstrap');
    const company=companies[0],project=projects[0];
    const material=await request('materials',{project_id:project.id,category_id:categories[0].id,code:'M-01',name:'钢材',unit:'吨'});
    const customer=await request('party-categories',{name:'客户',role:'customer'});
    const supplier=await request('party-categories',{name:'供应商',role:'supplier'});
    await request('party-directory',{code:'D-001',name:'测试单位',roles:['customer','supplier'],
      category_ids:{customer:customer.id,supplier:supplier.id}});
    const common={公司:company.name,项目:project.name};
    const stock={...common,仓库:project.warehouse_name,材料编号:material.code,主要单位:'吨',期初数量:'10',期初成本金额:'123.45'};
    const party={...common,往来单位编号:'D-001',应收:'80',应付:'50',预收:'15',预付:'20'};
    const input={date:'2026-11-01',stock:[stock],parties:[party]};
    const invalid=await request('opening/preview',{...input,stock:[stock,{...stock},{...stock,主要单位:'件'}]});
    assert.equal(invalid.errors.length,2);
    const tooEarly=await request('opening/preview',{...input,date:'2026-10-10'});
    assert.equal(tooEarly.issues.length,1);
    const preview=await request('opening/preview',input);
    assert.deepEqual(preview.errors,[]);
    assert.equal(preview.summary.totals.advance_paid,'20');
    assert.equal(preview.summary.comparison[0].difference_payable,'0');
    assert.equal((await request('opening')).opening,null);
    await request('opening/commit',{...input,digest:'wrong'},400);
    const committed=await request('opening/commit',{...input,digest:preview.digest});
    assert.ok(fs.existsSync(path.join(temporary,'backups',committed.opening.backup)));
    await request('opening/commit',{...input,digest:preview.digest});
    let ledger=await request('ledger');
    assert.equal(ledger.movements.length,1);
    assert.equal(ledger.movements[0].type,'opening');
    assert.equal(ledger.stocks[0].cost,'123.45');
    const doc={company_id:company.id,project_id:project.id,date:'2026-11-01',type:'sale',status:'posted',party:'测试单位',
      invoice_required:false,lines:[{material_id:material.id,unit:'吨',quantity:'2',net_price:'20',tax_rate:'0'}]};
    await request('documents',{...doc,date:'2026-10-30'},400);
    await request('documents',doc);
    ledger=await request('ledger');
    assert.equal(ledger.stocks[0].quantity,'8');
    assert.equal(ledger.stocks[0].cost,'98.76');
    let finance=await request('finance-workspace');
    assert.ok(!finance.trades.some(row=>row.id===old.id));
    assert.equal((await request('archive/'+encodeURIComponent(old.id))).number,old.number);
    const payable=finance.trades.find(row=>row.type==='purchase'&&row.opening_balance);
    const advance=finance.entries.find(row=>row.kind==='advance_payment'&&row.opening_balance);
    assert.equal(payable.balance,'50');
    assert.equal(advance.remaining,'20');
    await request('finance-workspace',{company_id:company.id,project_id:project.id,date:'2026-11-01',party:'测试单位',
      kind:'offset_payment',trade_id:payable.id,advance_id:advance.id,amount:'10'});
    finance=await request('finance-workspace');
    assert.equal(finance.trades.find(row=>row.id===payable.id).balance,'40');
    assert.equal(finance.report.party[0].opening_advance_paid,'10');
    assert.equal(finance.report.party[0].opening_advance_received,'15');
    assert.equal(finance.report.party[0].advance_payment,'0');
  }finally{
    await new Promise(resolve=>server.close(resolve));
    app.close();
  }
});
