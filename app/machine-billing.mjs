import { dec, str, roundDiv, SCALE, amount } from './core.mjs';

export function billingRules(rental){
  if(!['天','月'].includes(rental.unit))throw new Error('自动计费仅支持天或月');
  const quantity=roundDiv(dec(rental.minimum??'0'),1n);
  if(quantity<0n)throw new Error('保底数量不能为负');
  const basis=rental.month_basis??'calendar';
  if(!['calendar','fixed'].includes(basis))throw new Error('月折算方式不正确');
  const divisor=Number(rental.month_days??30);
  if(!Number.isInteger(divisor)||divisor<1||divisor>366)throw new Error('合同折算天数须为 1 至 366');
  const rate=dec(rental.standby_rate??'0');
  if(rate<0n||rate>dec('100'))throw new Error('停机计费比例须为 0 至 100');
  return {minimum:str(quantity),month_basis:basis,month_days:divisor,standby_rate:str(rate)};
}

export function calendarCharge(rental,from,to,ranges=[]){
  const rules=billingRules(rental);
  const dates=Date.parse(to)-Date.parse(from);
  if(!Number.isFinite(dates)||dates<0||dates>3660*86400000)throw new Error('自动结算期间须在 3661 天以内');
  const stopped=new Set();
  if(!Array.isArray(ranges)||ranges.length>50)throw new Error('停机期间最多 50 段');
  for(const range of ranges){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(range.from??'')||!/^\d{4}-\d{2}-\d{2}$/.test(range.to??'')||Number.isNaN(Date.parse(range.from))||new Date(range.from).toISOString().slice(0,10)!==range.from||new Date(range.to).toISOString().slice(0,10)!==range.to)throw new Error('停机日期不正确');
    if(range.from<from||range.to>to)throw new Error('停机期间必须包含在本次结算期间内');
    if(range.to<range.from)throw new Error('停机结束日期不能早于开始日期');
    for(let t=Date.parse(range.from);t<=Date.parse(range.to);t+=86400000){if(stopped.has(t))throw new Error('停机期间不能重叠');stopped.add(t);}
  }
  const groups=new Map();
  for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000){
    const month=new Date(t).toISOString().slice(0,7);
    const counts=groups.get(month)??{normal:0,stopped:0};
    counts[stopped.has(t)?'stopped':'normal']++;groups.set(month,counts);
  }
  const lines=[];
  const add=(date,slot,q,net)=>{
    if(q===0n)return;
    const tax=roundDiv(net*dec(rental.tax_rate),100n*SCALE);
    lines.push({id:`calendar-${lines.length}`,number:'自动计费',date,quantity:str(q),slot,unit:rental.unit,rate:rental.rate,tax_rate:rental.tax_rate,net:str(net),tax:str(tax),gross:str(net+tax)});
  };
  for(const [month,counts]of groups){
    const denominator=rental.unit==='天'?1:rules.month_basis==='fixed'?rules.month_days:new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).getUTCDate();
    add(month+'-01',`正常 ${counts.normal} 天`,roundDiv(BigInt(counts.normal)*SCALE,BigInt(denominator)),roundDiv(BigInt(counts.normal)*dec(rental.rate),BigInt(denominator)));
    add(month+'-01',`停机 ${counts.stopped} 天 × ${rules.standby_rate}%`,roundDiv(BigInt(counts.stopped)*dec(rules.standby_rate),BigInt(denominator)*100n),roundDiv(BigInt(counts.stopped)*dec(rules.standby_rate)*dec(rental.rate),BigInt(denominator)*100n*SCALE));
  }
  const total=lines.reduce((s,l)=>s+dec(l.quantity),0n);
  if(dec(rules.minimum)>total){
    const target=dec(amount(rules.minimum,rental.rate,'0').net),current=lines.reduce((s,l)=>s+dec(l.net),0n);
    add(to,'补足本期保底',dec(rules.minimum)-total,target>current?target-current:0n);
  }
  return {quantity:str(lines.reduce((s,l)=>s+dec(l.quantity),0n)),net:str(lines.reduce((s,l)=>s+dec(l.net),0n)),tax:str(lines.reduce((s,l)=>s+dec(l.tax),0n)),gross:str(lines.reduce((s,l)=>s+dec(l.gross),0n)),lines,stop_ranges:ranges,rules};
}
