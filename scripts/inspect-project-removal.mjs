import {DatabaseSync} from 'node:sqlite';
for(const file of ['data/trial.sqlite','data/accounts/xcsm/trial.sqlite','data/accounts/ssjz/trial.sqlite']){
 const db=new DatabaseSync(file,{readOnly:true});
 const records=db.prepare('SELECT bucket,body FROM records').all().map(r=>({...r,value:JSON.parse(r.body)}));
 const ids=new Set(records.filter(r=>r.bucket==='projects'&&r.value.name.includes('建投一公司')).map(r=>r.value.id));
 const counts={};for(const r of records)if(ids.has(r.value.project_id)||ids.has(r.value.id))counts[r.bucket]=(counts[r.bucket]||0)+1;
 console.log(JSON.stringify({file,counts,settings:records.filter(r=>r.bucket==='settings'&&['opening','transfer_ledger_v2'].includes(r.value.id)).map(r=>r.value),tables:['archive','catalog','finance','parties'].map(t=>({table:t,count:db.prepare('SELECT * FROM '+t).all().filter(r=>ids.has(r.project_id)||ids.has(JSON.parse(r.body).project_id)||/草海|运粮河/.test(JSON.stringify(JSON.parse(r.body)))).length}))}));db.close();
}
