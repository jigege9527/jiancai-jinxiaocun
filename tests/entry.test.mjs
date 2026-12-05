import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLine } from '../app/public/entry.js';

test('grid preview uses actual quantity, stock conversion, independent price unit and editable tax', () => {
  const row={quantity:'100',unit:'根',factor:'0.0246',price_unit:'吨',net_price:'3350',tax_rate:'13'};
  assert.deepEqual(calculateLine(row,'吨'),{pricing_quantity:'2.46',stock_quantity:'2.46',gross_price:'3785.5',net:'8241',tax:'1071.33',gross:'9312.33'});
  assert.equal(calculateLine({...row,tax_rate:'9'},'吨').gross,'8982.69');
  assert.equal(calculateLine({...row,price_unit:'根',net_price:'80'},'吨').net,'8000');
  assert.equal(calculateLine({...row,price_unit:'捆',pricing_factor:'0.1',net_price:'800'},'吨').net,'8000');
  assert.equal(calculateLine({...row,net_price:'0'},'吨').gross,'0');
  assert.deepEqual(calculateLine({...row,price_unit:'根',net_price:'',tax_rate:''},'吨',true),{pricing_quantity:'100',stock_quantity:'2.46'});
  assert.throws(()=>calculateLine({...row,factor:''},'吨'),/数字/);
  assert.throws(()=>calculateLine({...row,tax_rate:'101'},'吨'),/税率/);
});

test('grid preview keeps eight-place coefficients and does not derive totals from rounded gross unit price', () => {
  const row={quantity:'3',unit:'根',factor:'0.00000001',price_unit:'根',net_price:'0.33333333',tax_rate:'13'};
  const result=calculateLine(row,'吨');
  assert.equal(result.stock_quantity,'0.00000003');assert.equal(result.net,'0.99999999');assert.equal(result.gross,'1.12999999');
});
