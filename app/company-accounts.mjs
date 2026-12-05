import path from 'node:path';
import { supplierPayables } from './supplier-payables.mjs';
import { createAccessControl } from './access-control.mjs';

export const companyAccounts = [
  { id: 'gxsm', name: '云南亘旭商贸', business_type: 'trade', business_label: '建材批发销售' },
  { id: 'xcsm', name: '云南雄程商贸', business_type: 'trade', business_label: '建材批发销售' },
  { id: 'ssjz', name: '云南署舜建筑', business_type: 'construction', business_label: '劳务施工及材料耗用' },
];

// One supervisor login, separate databases; every browser tab pins its own account.
export function createCompanySuite(createApplication, options = {}) {
  const root = options.root ?? process.cwd();
  const dataDir = options.dataDir ?? path.join(root, 'data');
  const backupDir = options.backupDir ?? path.join(root, 'backups');
  const applications = new Map();
  const sessions = new Map();
  const accessControl=createAccessControl({getDb:()=>applications.get('gxsm').db,accounts:companyAccounts,sessions,
    getProjects:()=>[...applications].flatMap(([account_id,app])=>app.db.prepare("SELECT body FROM records WHERE bucket='projects'").all().map(row=>({...JSON.parse(row.body),account_id})))});
  const getLoginAuth = () => {
    const row=applications.get('gxsm')?.db.prepare("SELECT body FROM records WHERE bucket='settings' AND id='auth'").get();
    return row?JSON.parse(row.body):null;
  };
  try {
    for (const account of companyAccounts) {
      const primary = applications.get('gxsm');
      const auth = primary?.db.prepare("SELECT body FROM records WHERE bucket='settings' AND id='auth'").get();
      applications.set(account.id, createApplication({ ...options, root, account, accounts: companyAccounts,
        sessions, sessionCookie:'jxc_session_suite', getLoginAuth,accessControl,
        getSupplierPayables:filters=>supplierPayables([...applications.values()].map(app=>app.payablesSnapshot()),filters),
        workspacePreferencesPath:options.workspacePreferencesPath??path.join(dataDir,'workspace-preferences.json'),
        dataDir: account.id === 'gxsm' ? dataDir : path.join(dataDir, 'accounts', account.id),
        backupDir: account.id === 'gxsm' ? backupDir : path.join(backupDir, account.id),
        emptyAccount: account.id !== 'gxsm', initialAuth: auth ? JSON.parse(auth.body) : null,
      }));
    }
  } catch (error) {
    for (const app of applications.values()) app.close();
    throw error;
  }
  return {
    applications,
    handler(request, response) {
      const query = new URL(request.url, 'http://127.0.0.1').searchParams.get('account');
      const header = request.headers['x-jxc-account'];
      const key = header ?? query ?? 'gxsm';
      if (!applications.has(key) || (header && query && header !== query)) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ error: '账套不正确，请重新选择公司账套' }));
        return;
      }
      const pathname=new URL(request.url,'http://127.0.0.1').pathname;
      // Credentials are managed by the primary account for the whole workspace.
      const application=['/api/v1/login','/api/v1/setup'].includes(pathname)?applications.get('gxsm'):applications.get(key);
      return application.handler(request, response);
    },
    close() { sessions.clear(); for (const app of applications.values()) app.close(); },
  };
}
