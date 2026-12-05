import { dec, str } from './core.mjs';
import { tradeBalances } from './finance.mjs';

const fail=message=>{throw Object.assign(new Error(message),{userError:true});};
const clean=value=>String(value??'').trim();
function date(value){
  const text=clean(value);if(!text)return '';
  const parsed=new Date(text);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(text)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==text)fail('请填写有效的单据日期');
  return text;
}

// Balances are calculated separately per account before the counterparty totals are combined.
export function counterpartyBalances(snapshots,input={}){
  const direction=clean(input.direction)||'payable';
  if(!['payable','receivable'].includes(direction))fail('请选择应收或应付');
  const receivable=direction==='receivable',tradeType=receivable?'sale':'purchase',partyKey=receivable?'customer':'supplier';
  const allAccounts=snapshots.map(snapshot=>snapshot.account);
  const companyCodes=input.companies===undefined?allAccounts.map(a=>a.id):clean(input.companies).split(',').filter(Boolean);
  if(!companyCodes.length||companyCodes.some(code=>!allAccounts.some(a=>a.id===code)))fail('请选择有效的公司');
  const companies=allAccounts.filter(a=>companyCodes.includes(a.id));
  const partyFilter=clean(input.party??input[partyKey]).slice(0,300),query=partyFilter.toLowerCase();
  const project=clean(input.project).slice(0,500),number=clean(input.number).slice(0,150).toLowerCase();
  const from=date(input.from),to=date(input.to),status=clean(input.status)||'unpaid';
  if(from&&to&&from>to)fail('开始日期不能晚于结束日期');
  if(!['all','unpaid','settled','credit'].includes(status))fail('欠款状态筛选不正确');
  const names=new Set(),projectOptions=new Map(),groups=new Map();
  for(const snapshot of snapshots){
    if(!companyCodes.includes(snapshot.account.id))continue;
    const account=snapshot.account,projects=new Map(snapshot.projects.map(p=>[p.id,p.name]));
    const entries=snapshot.entries.filter(entry=>!entry.voided);
    const trades=tradeBalances(snapshot.trades.filter(doc=>doc.type===tradeType||!receivable&&doc.type==='machinery'),entries);
    for(const doc of trades){
      const party=clean(doc.party);if(!party)continue;
      names.add(party);
      const projectName=projects.get(doc.project_id)||'未指定项目';
      if(!projectOptions.has(projectName))projectOptions.set(projectName,new Set());
      projectOptions.get(projectName).add(account.id);
      const day=doc.date?.slice(0,10)||'';
      if(query&&!party.toLowerCase().includes(query)||project&&projectName!==project||number&&!clean(doc.number).toLowerCase().includes(number)||from&&day<from||to&&day>to)continue;
      if(!groups.has(party))groups.set(party,{party,accounts:new Map(),documents:[]});
      const group=groups.get(party);
      if(!group.accounts.has(account.id))group.accounts.set(account.id,{account_id:account.id,company:account.name,balance:0n,unknown:0,documents:0});
      const cell=group.accounts.get(account.id);cell.documents++;
      if(doc.balance===null)cell.unknown++;else cell.balance+=dec(doc.balance);
      group.documents.push({account_id:account.id,company:account.name,id:doc.id,number:doc.number,date:doc.date,
        project:projectName,party,[partyKey]:party,gross:doc.gross??null,opening:doc.opening,returned:doc.returned,refunded:doc.refunded,applied:doc.applied,balance:doc.balance,
        historical:Boolean(doc.historical),opening_balance:Boolean(doc.opening_balance)});
    }
  }
  const rows=[];
  for(const group of groups.values()){
    let amount=0n,credit=0n,unknown=0;
    const breakdown=companies.map(account=>{
      const cell=group.accounts.get(account.id)||{account_id:account.id,company:account.name,balance:0n,unknown:0,documents:0};
      const owed=cell.balance>0n?cell.balance:0n,overpaid=cell.balance<0n?cell.balance:0n;
      amount+=owed;credit+=overpaid;unknown+=cell.unknown;
      return {...cell,balance:str(cell.balance),amount:str(owed),[direction]:str(owed),credit:str(overpaid)};
    });
    if(status==='unpaid'&&amount===0n&&!unknown||status==='settled'&&(amount!==0n||credit!==0n||unknown)||status==='credit'&&credit===0n)continue;
    rows.push({party:group.party,[partyKey]:group.party,amount:str(amount),[direction]:str(amount),credit:str(credit),unknown,breakdown,
      document_count:group.documents.length,documents:group.documents.sort((a,b)=>String(b.date).localeCompare(String(a.date))||a.company.localeCompare(b.company,'zh-CN'))});
  }
  rows.sort((a,b)=>dec(a.amount)===dec(b.amount)?a.party.localeCompare(b.party,'zh-CN'):dec(a.amount)>dec(b.amount)?-1:1);
  const partyOptions=[...names].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const totalAmount=str(rows.reduce((n,row)=>n+dec(row.amount),0n));
  return {direction,companies,company_options:allAccounts,party_options:partyOptions,[partyKey+'_options']:partyOptions,
    project_options:[...projectOptions].map(([name,accounts])=>({name,accounts:[...accounts]})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')),
    filters:{direction,companies:companies.map(a=>a.id),party:partyFilter,[partyKey]:partyFilter,project,number,from,to,status},rows,
    totals:{amount:totalAmount,[direction]:totalAmount,credit:str(rows.reduce((n,row)=>n+dec(row.credit),0n)),
      unknown:rows.reduce((n,row)=>n+row.unknown,0),parties:rows.length,[receivable?'customers':'suppliers']:rows.length,documents:rows.reduce((n,row)=>n+row.document_count,0)}};
}

// Preserve the original API for callers that default to payables.
export const supplierPayables=counterpartyBalances;
