import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync('data/trial.sqlite',{readOnly:true});
const records=db.prepare('SELECT * FROM records').all().map(r=>({...r,v:JSON.parse(r.body)}));
const projects=records.filter(r=>r.bucket==='projects'&&/农垦|农垦/.test(r.body));
const ids=new Set(projects.map(r=>r.id));
console.log(JSON.stringify({projects:projects.map(r=>r.v),records:records.filter(r=>['history_document_edits','finance_entries','documents'].includes(r.bucket)&&ids.has(r.v.project_id)).map(r=>({bucket:r.bucket,...r.v})),archive:db.prepare('SELECT * FROM archive').all().filter(r=>ids.has(r.project_id)).map(r=>{let d=JSON.parse(r.body),edit=records.find(e=>e.bucket==='history_document_edits'&&e.id===r.id)?.v;return {...d,...edit,project_id:r.project_id};})}));
