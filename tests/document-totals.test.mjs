import test from'node:test';import assert from'node:assert/strict';import{documentTotals}from'../app/public/document-totals.js';
test('query totals keep eight-place amounts exact and separate status and document kind',()=>{
 const rows=[{type:'sale',status:'posted',net:'0.00000001',tax:'0',gross:'0.00000001'},{type:'sale',status:'posted',net:'2.1',tax:'0',gross:'2.1'},{type:'sale',status:'draft',gross:'100'},{type:'sale_return',status:'posted',gross:'5'},{type:'sale',status:'posted',gross:null}];
 const totals=documentTotals(rows);assert.equal(totals.length,3);assert.equal(totals[0].fields.gross.value,'2.10000001');assert.equal(totals[0].fields.gross.missing,1);assert.equal(totals[1].fields.gross.value,'100.00000000');
});
