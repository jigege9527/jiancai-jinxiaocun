import { dec, str } from './core.mjs';

export const financeTypes = {
  receipt: '收款单', payment: '付款单', advance_receipt: '预收单', advance_payment: '预付单',
  offset_receipt: '预收抵扣', offset_payment: '预付抵扣', expense: '费用单',
  income: '其他收入单', invoice: '发票登记',
  purchase_refund:'供应商退款', sale_refund:'客户退款',
  advance_payment_refund:'预付款或押金退回',
};
const settlementTypes = new Set(['receipt', 'payment', 'offset_receipt', 'offset_payment']);
const refundTypes=new Set(['purchase_refund','sale_refund']);
export function settlementEntries(entries){return entries.flatMap(row=>['receipt','payment'].includes(row.kind)&&row.allocations?.length?row.allocations.map((a,i)=>({...row,id:row.id+':'+i,trade_id:a.trade_id,amount:a.amount,allocations:undefined,parent_receipt_id:row.id})): [row]);}
const sameParty = (a, b) => a.party === b.party && a.project_id === b.project_id &&
  (!b.company_id || a.company_id === b.company_id);
const total = (rows, match) => rows.reduce((sum, row) => match(row) ? sum + dec(row.amount) : sum, 0n);
function optionalAmount(value) {
  try { return value == null || value === '' ? null : dec(value); }
  catch { return null; }
}

export function tradeBalances(trades, entries) {
  entries=settlementEntries(entries);
  return trades.map(doc => {
    const base = optionalAmount(doc.historical || doc.opening_balance ? doc.outstanding : doc.gross);
    const applied = total(entries, row => row.trade_id === doc.id && settlementTypes.has(row.kind));
    const refunded=total(entries,row=>row.trade_id===doc.id&&refundTypes.has(row.kind));
    const returned=optionalAmount(doc.returned)??0n;
    const invoiced = total(entries, row => row.trade_id === doc.id && row.kind === 'invoice');
    return {
      ...doc, opening: base === null ? null : str(base), applied: str(applied-refunded), returned:str(returned),refunded:str(refunded),
      balance: base === null ? null : str(base - returned - applied + refunded), invoiced: str(invoiced),
    };
  });
}

export function withAdvanceBalances(entries) {
  const used = new Map();
  for (const row of entries) {
    if (!row.voided && row.advance_id) used.set(row.advance_id, (used.get(row.advance_id) ?? 0n) + dec(row.amount));
  }
  return entries.map(row => ['advance_receipt','advance_payment'].includes(row.kind)
    ? { ...row, remaining: row.voided ? null : str(dec(row.amount) - (used.get(row.id) ?? 0n)) }
    : row);
}

export function financeReport(trades, entries, filters) {
  const matches = row => (!filters.project || row.project_id === filters.project)
    && (!filters.company || row.company_id === filters.company)
    && (!filters.party || String(row.party ?? '').toLowerCase().includes(filters.party.toLowerCase()))
    && (!filters.from || row.opening_balance || row.date.slice(0,10) >= filters.from)
    && (!filters.to || row.date.slice(0,10) <= filters.to);
  const selectedTrades = trades.filter(matches);
  const selectedEntries = entries.filter(row => !row.voided && matches(row));
  const moneyFields = ['machinery','sale','purchase','receivable','payable','receipt','payment','advance_receipt',
    'advance_payment','offset_receipt','offset_payment','expense','income','invoice','opening_advance_received','opening_advance_paid','purchase_refund','sale_refund','advance_payment_refund'];
  const advances = new Map(withAdvanceBalances(entries).filter(row=>row.opening_balance).map(row=>[row.id,row.remaining]));
  function grouped(by) {
    const groups = new Map();
    function group(record) {
      const key = JSON.stringify([record.company_id || '', record.project_id || '', by === 'party' ? record.party || '' : '']);
      if (!groups.has(key)) groups.set(key, {
        company_id: record.company_id, project_id: record.project_id,
        party: by === 'party' ? record.party : '', unknown: 0,
        ...Object.fromEntries(moneyFields.map(field => [field, 0n])),
      });
      return groups.get(key);
    }
    for (const trade of selectedTrades) {
      const row = group(trade);
      row[trade.type] += (optionalAmount(trade.gross) ?? 0n)-(optionalAmount(trade.returned)??0n);
      if (trade.balance == null) row.unknown++;
      else row[trade.type === 'sale' ? 'receivable' : 'payable'] += dec(trade.balance);
    }
    for (const entry of selectedEntries) {
      const row=group(entry);
      if(entry.opening_balance)row[entry.kind==='advance_receipt'?'opening_advance_received':'opening_advance_paid']+=dec(advances.get(entry.id));
      else row[entry.kind]+=dec(entry.amount);
    }
    return [...groups.values()].map(row => ({
      ...row, ...Object.fromEntries(moneyFields.map(field => [field,str(row[field])])),
    }));
  }
  return { party: grouped('party'), project: grouped('project'), trades: selectedTrades };
}

export function validateFinance(records, trades, fail) {
  records=settlementEntries(records);
  const active = records.filter(row => !row.voided);
  const byId = new Map(active.map(row => [row.id, row]));
  const byTrade = new Map(trades.map(doc => [doc.id, doc]));
  const invoices = new Set(), offsets = new Map(), settled = new Map(), invoiced = new Map();
  const refunds=new Map(),refundsByReturn=new Map();
  for (const row of active) {
    const advanceType = { offset_receipt: 'advance_receipt', offset_payment: 'advance_payment',advance_payment_refund:'advance_payment' }[row.kind];
    if (advanceType) {
      const advance = byId.get(row.advance_id);
      if (!advance || advance.kind !== advanceType || !sameParty(row, advance) || row.date < advance.date) {
        fail('抵扣须选择同公司、项目和往来单位的有效预收或预付单据');
      }
      const used = (offsets.get(advance.id) ?? 0n) + dec(row.amount);
      if (used > dec(advance.amount)) fail('累计抵扣超过预收或预付余额');
      offsets.set(advance.id, used);
    }
    if (row.kind === 'invoice') {
      const key = JSON.stringify([row.company_id, row.invoice_side, row.party, row.invoice_number.toLowerCase()]);
      if (invoices.has(key)) fail('同公司和往来单位已有该发票号码');
      invoices.add(key);
    }
    if (!settlementTypes.has(row.kind) && !refundTypes.has(row.kind) && row.kind !== 'invoice') continue;
    const trade = byTrade.get(row.trade_id);
    const type = row.kind === 'invoice' ? row.invoice_side : ['receipt', 'offset_receipt','sale_refund'].includes(row.kind) ? 'sale' : 'purchase';
    if (!trade || (trade.type !== type && !(type==='purchase'&&trade.type==='machinery')) || (row.kind === 'invoice' && trade.opening_balance) || !sameParty(row, trade) || row.date < trade.date.slice(0, 10)) {
      fail('关联单据须属于同一公司、项目、往来单位，且业务日期不能晚于本单日期');
    }
    if(refundTypes.has(row.kind)){
      const returned=trade.returns?.find(doc=>doc.id===row.return_id);
      if(!returned||row.date<returned.date)fail('退款须关联该购销原单有效的退货单，日期不能早于退货日期');
      const used=(refundsByReturn.get(returned.id)??0n)+dec(row.amount);
      if(used>dec(returned.gross))fail('累计退款超过关联退货单金额');
      refundsByReturn.set(returned.id,used);
      refunds.set(trade.id,(refunds.get(trade.id)??0n)+dec(row.amount));
      continue;
    }
    const isInvoice = row.kind === 'invoice';
    const limit = optionalAmount((trade.historical && !isInvoice) || trade.opening_balance ? trade.outstanding : trade.gross);
    const amounts = isInvoice ? invoiced : settled;
    const used = (amounts.get(trade.id) ?? 0n) + dec(row.amount);
    if (limit === null || used > limit) fail(isInvoice ? '累计登记金额超过关联单据含税金额' : '累计收付及抵扣超过关联单据待收付金额');
    amounts.set(trade.id, used);
  }
  for(const [tradeId,refunded] of refunds){
    const trade=byTrade.get(tradeId),base=optionalAmount(trade.historical||trade.opening_balance?trade.outstanding:trade.gross);
    const credit=(settled.get(tradeId)??0n)-(base-(optionalAmount(trade.returned)??0n));
    if(refunded>credit)fail('退款超过该原单退货后的应退余额，请核对收付款及退货金额');
  }
}

