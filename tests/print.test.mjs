import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPrintDocument } from '../app/public/print.js';

const data={companies:[{id:'c',name:'测试公司'}],projects:[{id:'p',name:'测试项目'}],materials:[{id:'m',name:'测试材料'}]};
const purchase={type:'purchase',status:'posted',number:'RK-TEST',date:'2026-11-16',company_id:'c',project_id:'p',party:'供应商',net:'123.45',tax:'16.05',gross:'139.5',lines:[{material_id:'m',code:'A',name:'测试材料',quantity:'1',unit:'吨',price_unit:'吨',net_price:'123.45',net:'123.45',tax_rate:'13',tax:'16.05',gross:'139.5'}]};
test('print contains the selected document and marks drafts',()=>{
  const output=renderPrintDocument({...purchase,status:'draft'},data,{});
  for(const text of ['测试公司','采购入库单','RK-TEST','测试项目','供应商','测试材料','123.45','草稿 · 未过账'])assert.ok(output.includes(text),text);
});
test('hiding prices and amounts also removes tax and totals without changing source',()=>{
  const before=JSON.stringify(purchase),output=renderPrintDocument(purchase,data,{money:false,tax:true});
  assert.ok(!output.includes('123.45'));assert.ok(!output.includes('139.5'));assert.ok(!output.includes('16.05'));assert.ok(!output.includes('税额'));
  assert.equal(JSON.stringify(purchase),before);
});
test('tax and signatures can be hidden separately and user text is escaped',()=>{
  const output=renderPrintDocument({...purchase,remark:'<img src=x onerror=alert(1)>'},data,{tax:false,sign:false});
  assert.ok(!output.includes('税额'));assert.ok(!output.includes('签字'));assert.ok(!output.includes('<img'));assert.ok(output.includes('&lt;img'));
  assert.throws(()=>renderPrintDocument({...purchase,type:'transfer'},data),/暂不支持/);
});
test('historical purchase uses exported values and labels the original copy',()=>{
  const old={kind:'purchase',type:'采购-采购入库单',number:'旧单-01',party:'旧供货单位',
    gross:'139.50',paid:'100',outstanding:'39.50',lines:purchase.lines};
  const output=renderPrintDocument(old,data,{tax:false,original:true});
  assert.match(output,/历史导入 · 原始导出/);
  assert.match(output,/旧单-01/);
  assert.match(output,/待付款：39\.50/);
  assert.doesNotMatch(output,/税额|计价单位/);
  assert.doesNotMatch(renderPrintDocument(old,data,{money:false}),/39\.50|123\.45/);
});
test('historical finance prints signed amounts and keeps document type escaped',()=>{
  const old={kind:'finance',type:'财务-付款单<img>',number:'旧财务-01',party:'供应商',
    amount:'-100',assigned:'-75',unassigned:'-25.00'};
  const output=renderPrintDocument(old,data);
  assert.match(output,/付款单&lt;img&gt;/);
  assert.match(output,/未分配金额：-25\.00/);
  assert.doesNotMatch(renderPrintDocument(old,data,{money:false}),/-25\.00/);
});
