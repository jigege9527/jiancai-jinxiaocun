const decimal=value=>{const text=String(value??'');if(!/^-?\d+(?:\.\d{1,8})?$/.test(text))return null;const [a,b='']=text.replace(/^-/,'').split('.');return (text.startsWith('-')?-1n:1n)*(BigInt(a)*100000000n+BigInt(b.padEnd(8,'0')));};
const plain=n=>(n<0n?'-':'')+String((n<0n?-n:n)/100000000n)+'.'+String((n<0n?-n:n)%100000000n).padStart(8,'0');
export function documentTotals(documents){
 const groups=new Map();
 for(const doc of documents){
  const kind=doc.document_label||doc.type,key=[doc.status,kind].join('|');
  if(!groups.has(key))groups.set(key,{kind,status:doc.status,isFinance:doc.type==='finance',count:0,fields:{}});
  const group=groups.get(key);group.count++;
  const fields=doc.type==='finance'?['gross']:['issue','issue_return','other_out','transfer'].includes(doc.type)?[]:['net','tax','gross'];
  for(const field of fields){const entry=group.fields[field]??={value:0n,missing:0};const value=decimal(doc[field]);if(value===null)entry.missing++;else entry.value+=value;}
 }
 return [...groups.values()].map(g=>({...g,fields:Object.fromEntries(Object.entries(g.fields).map(([k,v])=>[k,{value:plain(v.value),missing:v.missing}]))}));
}
