import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarCharge } from '../app/machine-billing.mjs';
import { prepareMachinery } from '../app/machinery.mjs';

test('monthly calendar, fixed divisor, standby and minimum charges are explicit',()=>{
  const rental={unit:'月',rate:'3000',tax_rate:'0',minimum:'0',standby_rate:'50'};
  assert.equal(calendarCharge(rental,'2026-02-01','2026-02-28').net,'3000');
  assert.equal(calendarCharge({...rental,month_basis:'fixed',month_days:30},'2026-11-01','2026-11-15').net,'1500');
  const ranges=[{from:'2026-11-01',to:'2026-11-02'}];
  assert.equal(calendarCharge(rental,'2026-11-01','2026-11-30',ranges).net,'2900');
  // Eight-place quantity rounding is retained; minimum tops up the precise quantity.
  assert.equal(calendarCharge({...rental,minimum:'1'},'2026-11-01','2026-11-30',ranges).net,'3000');
  assert.throws(()=>calendarCharge(rental,'2026-11-01','2026-11-30',ranges.concat(ranges)),/重叠/);
});

test('automatic leases cannot double bill or be voided below posted settlements',()=>{
  const records={assets:[{id:'a',project_id:'p',code:'A',name:'挖掘机',enabled:true}],rentals:[],logs:[],settlements:[],payments:[]};
  const save=(kind,input,old)=>{const row=prepareMachinery(kind,input,{records,old,username:'测试',accountId:'gxsm',companyId:'c'});records[kind]=[...records[kind].filter(r=>r.id!==row.id),row];return row;};
  const rental=save('rentals',{asset_id:'a',unit:'月',rate:'3000',tax_rate:'0',billing_mode:'calendar',party:'出租方',start:'2026-11-01',date:'2026-11-01',status:'active'});
  assert.throws(()=>save('logs',{date:'2026-11-02',rental_id:rental.id,quantity:'1',slot:'白班',status:'confirmed'}),/自动/);
  const settlement=save('settlements',{date:'2026-11-30',from:'2026-11-01',to:'2026-11-30',rental_id:rental.id,status:'posted'});
  assert.equal(settlement.net,'3000');
  assert.throws(()=>save('settlements',{date:'2026-11-30',from:'2026-11-15',to:'2026-11-30',rental_id:rental.id,status:'posted'}),/重复/);
  assert.throws(()=>save('rentals',{...rental,void:true},rental),/已有结算/);
  assert.throws(()=>save('rentals',{...rental,end:'2026-11-10',status:'closed'},rental),/早于/);
});
