export function contractReference(input,old){
  const keys=['contract_number','contract_title','oa_contract_id','oa_contract_url'];
  if(input.contract_ref===undefined&&!keys.some(k=>Object.hasOwn(input,k)))return old?.contract_ref??null;
  if(input.contract_ref===null&&!keys.some(k=>Object.hasOwn(input,k)))return null;
  const previous=input.contract_ref??old?.contract_ref??{};
  const raw=keys.some(k=>Object.hasOwn(input,k))?{number:input.contract_number??previous.number,title:input.contract_title??previous.title,external_id:input.oa_contract_id??previous.external_id,url:input.oa_contract_url??previous.url}:input.contract_ref;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Object.assign(new Error('合同引用格式不正确'),{userError:true});
  const take=(key,max)=>{const s=String(raw[key]??'').trim();if(s.length>max)throw Object.assign(new Error('合同字段过长'),{userError:true});return s;};
  const number=take('number',150),title=take('title',300),external_id=take('external_id',200),url=take('url',1000);
  if(!number&&!title&&!external_id&&!url)return null;
  if(url){let parsed;try{parsed=new URL(url);}catch{throw Object.assign(new Error('OA合同地址不正确'),{userError:true});}if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password)throw Object.assign(new Error('OA合同地址须为普通网页地址'),{userError:true});}
  return {version:1,source:external_id?'oa':'manual',external_id,number,title,url};
}
