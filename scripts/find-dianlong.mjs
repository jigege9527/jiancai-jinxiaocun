import {DatabaseSync}from'node:sqlite';
for(const file of ['data/trial.sqlite','data/accounts/xcsm/trial.sqlite','data/accounts/ssjz/trial.sqlite']){
 const db=new DatabaseSync(file,{readOnly:true});
 const records=db.prepare('SELECT bucket,id,body FROM records').all();
 const parties=records.filter(r=>r.bucket==='party_directory'&&/滇龙/.test(r.body)).map(r=>JSON.parse(r.body));
 const result=[];
 for(const table of ['archive','finance','parties'])for(const row of db.prepare('SELECT * FROM '+table).all()){
  const v=JSON.parse(row.body);
  if(/滇龙/.test(row.body))result.push({table,id:row.id,project_id:row.project_id??v.project_id,number:v.number,party:v.party,type:v.type,source_group:v.source_group,date:v.date,gross:v.gross,amount:v.amount,paid:v.paid,outstanding:v.outstanding,matches_in_lines:(v.lines||[]).filter(l=>/滇龙/.test(JSON.stringify(l))).map(l=>({code:l.code,name:l.name,quantity:l.quantity,gross:l.gross}))});
 }
 console.log(JSON.stringify({file,parties,result}));db.close();
}
