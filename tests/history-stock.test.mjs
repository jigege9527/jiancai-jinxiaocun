import test from'node:test';import assert from'node:assert/strict';import{historicalStock}from'../app/history-stock.mjs';
test('historical stock nets purchases and sales using exact project material and unit mappings',()=>{
 const materials=[{id:'m',code:'M',project_id:'p',company_id:'c',unit:'米'}];
 const doc=(id,kind,quantity,extra={})=>({id,kind,project_id:'p',company_id:'c',lines:[{code:'M',quantity,unit:'米'}],...extra});
 const result=historicalStock([doc('p','purchase','10'),doc('s','sale','3'),doc('r','sale','1',{type:'销售退货'}),doc('bad','purchase','2',{lines:[{code:'M',unit:'吨',quantity:'2'}]})],materials);
 assert.equal(result.stocks[0].quantity,'8');assert.equal(result.stocks[0].cost,null);assert.equal(result.unmatched,1);assert.equal(result.movements.length,3);
});
