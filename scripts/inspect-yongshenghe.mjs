import{DatabaseSync}from'node:sqlite';
for(const file of ['data/trial.sqlite','data/accounts/xcsm/trial.sqlite','data/accounts/ssjz/trial.sqlite']){
 const db=new DatabaseSync(file,{readOnly:true}),rows=db.prepare('SELECT bucket,id,body FROM records').all().map(r=>({...r,v:JSON.parse(r.body)}));
 const projects=rows.filter(r=>r.bucket==='projects'&&/永胜河/.test(r.v.name));const ids=new Set(projects.map(r=>r.id));
 const counts={};for(const r of rows)if(ids.has(r.v.project_id)||ids.has(r.v.source_project_id)||ids.has(r.v.target_project_id))counts[r.bucket]=(counts[r.bucket]||0)+1;
 console.log(JSON.stringify({file,projects:projects.map(r=>({id:r.id,name:r.v.name})),counts,tables:['archive','catalog','finance','parties'].map(t=>({table:t,count:db.prepare('SELECT * FROM '+t).all().filter(r=>ids.has(r.project_id)||ids.has(JSON.parse(r.body).project_id)).length,text_matches:db.prepare('SELECT * FROM '+t).all().filter(r=>/永胜河/.test(r.body)).length}))}));db.close();
}
