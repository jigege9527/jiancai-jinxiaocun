import http from 'node:http';
import path from 'node:path';
import { createApplication } from '../app/server.mjs';

const root = process.cwd();
const app = createApplication({ root, dataDir: path.join(root,'test-output','ui-data'), backupDir:path.join(root,'test-output','ui-backups') });
const server = http.createServer(app.handler);
const base='http://127.0.0.1:18733';
await new Promise(resolve=>server.listen(18733,'127.0.0.1',resolve));
const status=await (await fetch(base+'/api/v1/status')).json();
if(!status.configured)await fetch(base+'/api/v1/setup',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({username:'界面测试主管',password:'ui-check-local-only',company:'界面测试公司（独立测试账套）'})});
console.log('独立界面测试服务已启动：'+base);
process.on('SIGINT',()=>server.close(()=>{app.close();process.exit(0);}));
