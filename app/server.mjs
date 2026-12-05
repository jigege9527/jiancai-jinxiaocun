import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { amount, dec, str, multiply, roundDiv, SCALE, replay } from './core.mjs';
import { validateTransfer } from './transfer-validation.mjs';
import { adaptTransferLedger } from './transfer-ledger-adapter.mjs';
import { checkTransferMigration } from './transfer-migration-check.mjs';
import { linkedLedger, checkLinkedMigration, verifyCountFences } from './linked-ledger.mjs';
import { prepareDocumentImport } from './document-import.mjs';
import { validateParty, validatePartyCategory } from './party-directory.mjs';
import { filterDocuments } from './public/document-filter.js';
import { historyDocumentSummary, validateHistoryEdit } from './history-document.mjs';
import { financeReport, financeTypes, tradeBalances, validateFinance, withAdvanceBalances } from './finance.mjs';
import { queueThreePartPrint, threePartPrinter, validThreePartPages } from './local-print.mjs';
import { belongsToCompany, relatedDirectory, relatedCategories } from './company-visibility.mjs';
import { createCompanySuite } from './company-accounts.mjs';
import { openingFinance, openingStockDocuments, prepareOpening, summarizeOpening } from './opening.mjs';
import { returnTypes, isReturn, activeReturns, validateReturnLinks, prepareReturn, returnAvailability, attachReturnCredits } from './returns.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createAccessControl, visibleAccounts, authorizeRoute, denied, can, roleLabels } from './access-control.mjs';
import { machineKinds, machineBucket, machineryBalances, prepareMachinery } from './machinery.mjs';
import { buildReport, reportCsv } from './reports.mjs';
import { printKinds, defaultPrintSettings, validatePrintSettings } from './print-settings.mjs';
import { contractReference } from './contract-links.mjs';
import { historicalStock } from './history-stock.mjs';
import { prepareInvoiceFiles } from './invoice-files.mjs';


const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES = new Set(['purchase', 'sale', 'issue', 'other_in', 'other_out']);
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const text = (value, max = 500) => String(value ?? '').trim().slice(0, max);
const fail = message => { throw Object.assign(new Error(message), { userError: true }); };

export function createApplication(options = {}) {
  const serviceBuild = fs.readdirSync(HERE).filter(name => name.endsWith('.mjs')).sort()
    .map(name => crypto.createHash('sha256').update(fs.readFileSync(path.join(HERE, name))).digest('hex')).join('');
  const root = options.root ?? path.resolve(HERE, '..');
  const dataDir = options.dataDir ?? path.join(root, 'data');
  const backupDir = options.backupDir ?? path.join(root, 'backups');
  const historyPolicy = () => {
    try {
      const preferences=JSON.parse(fs.readFileSync(options.workspacePreferencesPath??path.join(dataDir,'workspace-preferences.json'),'utf8'));
      const policy=preferences.historical_allocation;
      if(policy?.mode==='preserve')return {mode:'preserve',effective_date:policy.effective_date,remind:false};
    } catch { /* Existing installations keep their current review mode until configured. */ }
    return {mode:'review',remind:true};
  };
  const sendToPrinter = options.sendToPrinter ?? (job => queueThreePartPrint(root, job));
  let printing = false;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'trial.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS records(bucket TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(bucket,id));
    CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS archive(id TEXT PRIMARY KEY,kind TEXT,number TEXT,date TEXT,party TEXT,source_group TEXT,project_id TEXT,category_id TEXT,body TEXT);
    CREATE INDEX IF NOT EXISTS archive_kind_date ON archive(kind,date);
    CREATE TABLE IF NOT EXISTS parties(id TEXT PRIMARY KEY,body TEXT);
    CREATE TABLE IF NOT EXISTS finance(id TEXT PRIMARY KEY,body TEXT);`);
  const all = bucket => db.prepare('SELECT body FROM records WHERE bucket=?').all(bucket).map(r => JSON.parse(r.body));
  const get = (bucket, key) => {
    if(typeof key!=='string'||!key)return null;
    const record = db.prepare('SELECT body FROM records WHERE bucket=? AND id=?').get(bucket, key);
    return record ? JSON.parse(record.body) : null;
  };
  let stampRecord=(bucket,value)=>value;
  const put = (bucket, value) => {Object.assign(value,stampRecord(bucket,value));return db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(bucket, value.id, JSON.stringify(value));};
  const remove = (bucket, key) => db.prepare('DELETE FROM records WHERE bucket=? AND id=?').run(bucket, key);
  const transaction = callback => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = callback(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const log = (action, data, username) => put('audit', { id: id(), at: now(), action, username, ...data });
  if (!get('settings', 'initialized')) transaction(() => {
    put('settings', { id: 'schema', version: 1, application: 'project-materials-trial' });
    put('settings', { id: 'precision', amount: 2, quantity: 2, price: 2, factor: 2, tax: 2 });
    if (!options.emptyAccount) {
    put('projects', { id: 'proj_xylh', name: '新运粮河分洪工程', warehouse_id: 'wh_xylh', warehouse_name: '项目仓库', status: '在建', remark: '按已确认的旧资料归属建立' });
    put('categories', { id: 'cat_sand', name: '砂石料', active: true });
    put('categories', { id: 'cat_misc', name: '其他耗材', active: true });
    const seedPath = options.seedPath ?? path.join(root, 'seed', 'history.json');
    if (fs.existsSync(seedPath)) {
      const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      for (const item of seed.catalog) db.prepare('INSERT INTO catalog VALUES (?,?)').run(item.id, JSON.stringify(item));
      for (const item of seed.parties) db.prepare('INSERT INTO parties VALUES (?,?)').run(item.id, JSON.stringify(item));
      for (const item of seed.finance) db.prepare('INSERT INTO finance VALUES (?,?)').run(item.id, JSON.stringify(item));
      const knownAliases = new Set(['新运粮河分洪工程库房材料', '新运粮河分洪工程其他耗材', '西山区新运粮河分洪工程砂石料']);
      for (const item of seed.history) {
        const mapped = knownAliases.has(item.source_group);
        const category = mapped ? item.source_group.includes('砂石料') ? 'cat_sand' : 'cat_misc' : null;
        db.prepare('INSERT INTO archive VALUES (?,?,?,?,?,?,?,?,?)').run(item.id, item.kind, item.number, item.date,
          item.party, item.source_group, mapped ? 'proj_xylh' : null, category, JSON.stringify(item));
      }
      put('settings', { id: 'sources', items: seed.sources, loaded_at: now() });
    }
    }
    if (options.initialAuth) put('settings', options.initialAuth);
    put('settings', { id: 'initialized', at: now() });
  });
  const account = options.account ?? null;
  const sessionCookie = options.sessionCookie ?? (account ? `jxc_session_${account.id}` : 'jxc_session');
  const sessions = options.sessions ?? new Map();
  const requestContext=new AsyncLocalStorage();
  const actor=()=>requestContext.getStore();
  const localAccounts=options.accounts??[{id:account?.id??'local',name:account?.name??'本账套'}];
  const accessControl=options.accessControl??createAccessControl({getDb:()=>db,accounts:localAccounts,sessions,
    getProjects:()=>all('projects').map(project=>({...project,account_id:account?.id??'local'}))});
  const limited=()=>actor()&&actor().role!=='superadmin';
  const allowedProjects=()=>{
    const grant=actor()?.grants?.find(grant=>grant.account_id===(account?.id??'local'));
    return new Set(all('projects').filter(project=>project.business_scope==='current'&&grant&&(grant.projects==='*'||grant.projects.includes(project.id))).map(project=>project.id));
  };
  const companyIds = () => new Set(all('companies').filter(c=>!account||c.code===account.id).map(c=>c.id));
  const companyScoped = rows => { const ids=companyIds(); return rows.filter(row=>belongsToCompany(row,account,ids)); };
  const companyRecords=bucket=>companyScoped(all(bucket));
  const scoped = rows => {
    const owned=companyScoped(rows);if(!limited())return owned;
    const ids=allowedProjects();
    return owned.filter(row=>(row.source_project_id||row.target_project_id)?ids.has(row.source_project_id??row.project_id)&&ids.has(row.target_project_id):row.project_id?ids.has(row.project_id):get('projects',row.id)?ids.has(row.id):
      row.business_scope==='current'&&(!row.project_ids?.length||row.project_ids.some(id=>ids.has(id))));
  };
  const owns = row => Boolean(row)&&scoped([row]).length===1;
  stampRecord=(bucket,value)=>{
    if(!actor()||!['projects','categories','materials','personnel','party_directory','party_categories','documents','finance_entries','counts','transfer_drafts',...machineKinds.map(machineBucket)].includes(bucket))return value;
    const previous=get(bucket,value.id),project=get('projects',value.project_id??value.source_project_id);
    return {...value,business_scope:previous?.business_scope??(previous?'historical':(project?project.business_scope??'historical':'current')),
      created_by_id:previous?.created_by_id??(previous?'legacy':actor().id??'superadmin')};
  };
  const scopedRecords = bucket => bucket==='companies'&&account?all(bucket).filter(c=>companyIds().has(c.id)):scoped(all(bucket));
  const scopedGet = (bucket,key) => {const row=get(bucket,key);return (bucket==='companies'&&account?companyIds().has(key):owns(row))?row:null;};
  const financeArchive = () => {
    const edits=new Map(all('history_document_edits').map(edit=>[edit.id,edit]));
    return db.prepare('SELECT body FROM finance').all().map(row=>{const doc=JSON.parse(row.body);return {...doc,...edits.get('finance:'+doc.id),id:doc.id};});
  };
  const directoryData = () => {
    const ids=companyIds(),split=Boolean(get('settings','company_business_split'));
    const records=[...purchaseSalesHistory(),...scoped(financeArchive()),...scopedRecords('documents'),...scopedRecords('finance_entries')];
    const parties=relatedDirectory(all('party_directory'),{account,companyIds:ids,split,records,stores:scopedRecords('legacy_store_mappings')});
    const visible=limited()?parties.filter(p=>p.created_by_id===actor().id||p.project_ids?.some(id=>allowedProjects().has(id))||records.some(row=>row.party===p.name)):parties;
    return {parties:visible,categories:relatedCategories(limited()?scopedRecords('party_categories'):all('party_categories'),visible,p=>Object.values(p.category_ids||{}),account,ids,limited()||split)};
  };
  const ledgerView = () => {
    const ledger=get('settings','ledger')??{stocks:[],movements:[]};
    return {...ledger,stocks:scoped(ledger.stocks),movements:scoped(ledger.movements)};
  };
  const printBatches = new Map();
  const reportPreviews=new Map();
  function businessReport(kind,filters,session){
    const edits=new Map(all('history_document_edits').map(row=>[row.id,row]));
    const history=limited()?[]:scoped(db.prepare("SELECT * FROM archive WHERE kind IN ('purchase','sale')").all().map(row=>({...archiveRow(row),...edits.get(row.id),id:row.id,kind:row.kind})));
    return buildReport(kind,{projects:scopedRecords('projects'),materials:materialLookup(),documents:scopedRecords('documents'),ledger:ledgerView(),history,
      trades:financeTrades(),entries:financeEntriesWithOpening(),machinery:scopedRecords('machine_settlements')},filters,
      {history:session.role==='superadmin',profit:can(session,'profit'),finance:can(session,'finance'),machinery:can(session,'machine_settle')});
  }
  function getPrintBatch(key, sessionToken) {
    const batch=printBatches.get(key);
    if(!batch||batch.sessionToken!==sessionToken||batch.expires<Date.now())fail('批量打印预览已过期，请重新勾选单据');
    return batch;
  }
  function printDocument(selection) {
    if(!selection||typeof selection.id!=='string'||selection.id.length>250)fail('打印单据编号不正确');
    if(selection.historical){
      const finance=selection.finance===true;
      const row=finance?db.prepare('SELECT body FROM finance WHERE id=?').get(selection.id)
        :db.prepare("SELECT * FROM archive WHERE id=? AND kind IN ('purchase','sale')").get(selection.id);
      if(!row)fail('历史打印单据不存在，请刷新后重试');
      const original=finance?{...JSON.parse(row.body),kind:'finance'}:archiveRow(row);
      const edits=get('history_document_edits',finance?'finance:'+selection.id:selection.id);
      if(!owns({...original,...edits}))fail('该单据不属于当前公司已确认业务');
      return selection.original===true?original:{...original,...edits,id:selection.id};
    }
    const doc=get('documents',selection.id);
    if(!owns(doc)||!(TYPES.has(doc.type)||isReturn(doc)||doc.type==='transfer'))fail('所选单据暂不支持批量打印');
    return doc;
  }
  const token = request => new RegExp(`(?:^|;\\s*)${sessionCookie}=([^;]+)`).exec(request.headers.cookie ?? '')?.[1];
  const user = request => {
    const session = sessions.get(token(request));
    const identity=session&&session.expires>Date.now()?accessControl.resolve(session):null;
    return identity?{...session,...identity}:null;
  };
  const archiveRow = row => ({ ...JSON.parse(row.body), project_id: row.project_id, category_id: row.category_id });
  function purchaseSalesHistory(full=false) {
    if(limited()&&!full)return [];
    if(limited()&&!full)return [];
    const edits = new Map(all('history_document_edits').map(edit => [edit.id, edit]));
    return (full?companyScoped:scoped)(db.prepare("SELECT * FROM archive WHERE kind IN ('purchase','sale')").all()
      .map(row=>({...archiveRow(row),...edits.get(row.id),id:row.id})))
      .map(row=>historyDocumentSummary(row));
  }
  function financeTrades(full=false) {
    const fields = ({ id, type, number, date, party, project_id, company_id, gross, outstanding }) =>
      ({ id, type, number, date, party, project_id, company_id, gross, outstanding });
    const opening = get('settings','opening');
    return attachReturnCredits((full?companyScoped:scoped)([
      ...companyRecords('documents').filter(doc => doc.status === 'posted' && ['purchase','sale'].includes(doc.type)).map(fields),
      ...companyRecords('machine_settlements').filter(row=>row.status==='posted').map(row=>({...fields(row),id:'machinery:'+row.id,type:'machinery',source_id:row.id,source_domain:'machinery'})),
      ...(!limited()||full?(opening ? openingFinance(opening).trades : purchaseSalesHistory(full).map(doc => ({ ...fields(doc), historical: true }))):[]),
    ]),companyRecords('documents'));
  }
  const financeEntriesWithOpening = (full=false) => (full?companyScoped:scoped)([...all('finance_entries'),...openingFinance(get('settings','opening')).advances]);
  function payablesSnapshot(){
    const company=scopedRecords('companies')[0];
    return {account:{id:account?.id??'local',name:company?.name??account?.name??'本账套',short_name:account?.name??company?.name??'本账套'},
      projects:scopedRecords('projects'),trades:financeTrades(),entries:financeEntriesWithOpening()};
  }
  function checkFinancialLinks() {
    const entries = financeEntriesWithOpening(true);
    if (entries.length) validateFinance(entries, financeTrades(true), fail);
  }
  function checkOpeningDate(date) {
    const cutoff=get('settings','opening')?.date;
    if(cutoff&&date<cutoff)fail(`过账或登记日期须为期初切换日 ${cutoff} 或之后`);
  }
  const materialLookup = () => scopedRecords('materials');
  function ledgerDocuments(transfer) {
    const opening=companyScoped(openingStockDocuments(get('settings','opening'))),business=companyRecords('documents');
    if(!transfer||!opening.length)return [...opening,...business];
    return [
      ...opening.map((doc,i)=>({...doc,posted_sequence:i+1})),
      ...business.map(doc=>({...doc,posted_sequence:(doc.posted_sequence??doc.sequence)+opening.length})),
    ];
  }
  function updateLedger(username, cause) {
    const previous = get('settings', 'ledger') ?? { stocks: [], movements: [] };
    const transfer = Boolean(get('settings', 'transfer_ledger_enabled'));
    const projects=get('settings','transfer_ledger_v2')?.project_ids??[];
    const documents=ledgerDocuments(transfer||projects.length>0);
    validateReturnLinks(documents);
    if(transfer&&activeReturns(documents).some(doc=>doc.status==='posted'))fail('调拨实验模式暂不支持退货过账，请先关闭调拨实验模式');
    const ledger = projects.length ? linkedLedger(documents,companyRecords('materials'),projects) : transfer ? adaptTransferLedger(documents, companyRecords('materials')) : replay(documents, companyRecords('materials'));
    if(projects.length)verifyCountFences(ledger,companyRecords('counts').filter(c=>projects.includes(c.project_id)),documents);
    ledger.revision = (previous.revision ?? 0) + (JSON.stringify(previous.movements)===JSON.stringify(ledger.movements) ? 0 : 1);
    const previousMoves = new Map(previous.movements.map(move => [move.id, move]));
    for (const move of ledger.movements) {
      const old = previousMoves.get(move.id);
      if (old && (old.known_cost !== move.known_cost || old.pending_quantity !== move.pending_quantity || old.cost_state !== move.cost_state)) {
        put('cost_adjustments', { id: id(), at: now(), username, cause, movement: move.id,
          document: move.number, before: old, after: move });
      }
    }
    const currentMoves = new Set(ledger.movements.map(move => move.id));
    for (const old of previous.movements) if (!currentMoves.has(old.id)) {
      put('cost_adjustments', { id: id(), at: now(), username, cause, movement: old.id,
        document: old.number, before: old, after: null });
    }
    put('settings', { id: 'ledger', ...ledger, at: now() });
    return ledger;
  }
  function protectReturnSource(doc){
    if(activeReturns(scopedRecords('documents')).some(row=>row.return_original_id===doc.id))fail('该原单已关联退货或退料，请先处理关联退回单据再修改原单');
  }
  function validateDocument(input, old, username) {
    if(account&&!input.company_id)input={...input,company_id:[...companyIds()][0]};
    if (!TYPES.has(input.type)) fail('单据类型不正确');
    const trade = ['purchase', 'sale'].includes(input.type);
    const costOut = ['issue', 'other_out'].includes(input.type);
    if (['other_in', 'other_out'].includes(input.type) && !text(input.summary)) fail('请填写出入库原因');
    const project = get('projects', input.project_id);
    if (!owns(project) || !scopedGet('companies', input.company_id)) fail('请选择项目和材料所属公司');
    if (!['draft', 'posted'].includes(input.status)) fail('单据状态不正确');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? '')) fail('请填写业务日期');
    if(input.status==='posted')checkOpeningDate(input.date);
    if (trade && typeof input.invoice_required !== 'boolean') fail('请明确选择需开票或不需开票');
    if (trade && !text(input.party)) fail('请填写供应商或客户');
    if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 200) fail('材料明细需为 1 至 200 行');
    let net = 0n, tax = 0n, gross = 0n;
    const lines = input.lines.map((source, index) => {
      const material = get('materials', source.material_id);
      if (!owns(material) || material.project_id !== project.id) fail('明细材料必须属于所选项目');
      const candidate = source.line_id ? old?.lines.find(line => line.line_id === source.line_id)
        : old?.lines[index]?.line_id ? null : old?.lines[index];
      const oldLine = candidate?.material_id === material.id ? candidate : null;
      if (material.active === false && !oldLine) fail('该材料已停用，请选择启用材料');
      const quantity = dec(source.quantity);
      const unit = text(source.unit, 40);
      if (quantity <= 0n || !unit) fail('请填写大于零的数量和单位');
      const mainUnit = oldLine?.main_unit ?? material.unit;
      const units = new Set([...(material.units ?? [material.unit]), ...(oldLine ? [oldLine.unit, oldLine.price_unit] : [])]);
      if (!units.has(unit)) fail('录入单位必须先在材料档案中设置');
      const factor = unit === mainUnit ? '1' : str(dec(source.factor));
      if (dec(factor) <= 0n) fail('请填写正数库存折算系数');
      const priceUnit = text(source.price_unit || unit, 40);
      if (!units.has(priceUnit)) fail('计价单位必须先在材料档案中设置');
      const pricingFactor = priceUnit === unit ? '1' : priceUnit === mainUnit ? factor : str(dec(source.pricing_factor));
      if (dec(pricingFactor) <= 0n) fail('计价折算系数必须大于零');
      const price = costOut ? '0' : str(dec(source.net_price));
      const rate = trade ? str(dec(source.tax_rate)) : '0';
      if (dec(price) < 0n || dec(rate) < 0n || dec(rate) > 100n * 100000000n) fail('价格不得为负，税率应在 0 至 100 之间');
      const pricingQuantity = str(multiply(quantity, dec(pricingFactor)));
      const sums = amount(pricingQuantity, price, rate);
      const grossPrice = str(dec(price) + roundDiv(dec(price) * dec(rate), SCALE * 100n));
      net += dec(sums.net); tax += dec(sums.tax); gross += dec(sums.gross);
      const measurements = (source.measurements ?? []).filter(item => text(item.quantity) || text(item.unit)).map(item => {
        if (!text(item.unit) || dec(item.quantity) < 0n) fail('辅助计量请填写完整数量和单位');
        if (!units.has(text(item.unit, 40)) && !oldLine?.measurements?.some(measure => measure.unit === text(item.unit, 40))) fail('辅助单位必须先在材料档案中设置');
        return { quantity: str(dec(item.quantity)), unit: text(item.unit, 40) };
      });
      return { line_id: oldLine?.line_id ?? id(), material_id: material.id, code: oldLine?.code ?? material.code, name: oldLine?.name ?? material.name,
        spec: oldLine?.spec ?? material.spec, category_id: oldLine?.category_id ?? material.category_id,
        category_name: oldLine?.category_name ?? get('categories', material.category_id)?.name ?? '', main_unit: mainUnit,
        quantity: str(quantity), unit, factor,
        price_unit: priceUnit, pricing_factor: pricingFactor, pricing_quantity: pricingQuantity,
        net_price: price, gross_price: grossPrice, tax_rate: rate, ...sums, measurements,
        remark: text(source.remark), batch: text(source.batch),
        production_date: text(source.production_date, 20), expiry_date: text(source.expiry_date, 20) };
    });
    const sequence = old?.sequence ?? Math.max(0, ...all('documents').map(d => d.sequence)) + 1;
    const prefix = { purchase: 'RK', sale: 'XS', issue: 'LY', other_in: 'QTRK', other_out: 'QTCK' }[input.type];
    const postedSequence = input.status === 'posted'
      ? old?.posted_sequence ?? Math.max(0, ...all('documents').map(d => d.posted_sequence ?? 0)) + 1 : null;
    return { id: old?.id ?? id(), sequence, posted_sequence: postedSequence, number: old?.number ?? `${prefix}-${input.date.replaceAll('-', '')}-${String(sequence).padStart(5, '0')}`,
      type: input.type, status: input.status, project_id: project.id, company_id: input.company_id,contract_ref:contractReference(input,old),
      warehouse_id: project.warehouse_id, date: input.date, party: text(input.party),
      invoice_required: trade ? input.invoice_required : null,
      invoice_state: trade ? (input.invoice_required ? '未开票' : '不需开票') : null,
      handler: text(input.handler), receiver: text(input.receiver), team: text(input.team), location: text(input.location),
      agent: text(input.agent), summary: text(input.summary), phone: text(input.phone), address: text(input.address),
      remark: text(input.remark), lines, net: str(net), tax: str(tax), gross: str(gross),
      created_at: old?.created_at ?? now(), created_by: old ? old.created_by : username,
      updated_at: now(), related_original: old?.related_original ?? null };
  }
  const TABLES = ['records', 'catalog', 'archive', 'parties', 'finance'];
  function backupBytes() {
    const tables = Object.fromEntries(TABLES.map(name => [name, db.prepare(`SELECT * FROM ${name}`).all()]));
    const loginAuth=options.getLoginAuth?.();
    if(loginAuth){
      tables.records=tables.records.filter(row=>row.bucket!=='settings'||row.id!=='auth');
      tables.records.push({bucket:'settings',id:'auth',body:JSON.stringify(loginAuth)});
    }
    return gzipSync(Buffer.from(JSON.stringify({ format: 'JXC_TRIAL_BACKUP', version: 1, created_at: now(), ...(account ? { account_id: account.id, account_name: account.name } : {}), tables })));
  }
  function saveBackup(prefix) {
    const filename = `${prefix}-${account ? account.id + '-' : ''}${now().replace(/[:.]/g, '-')}.jxc-backup.gz`;
    const bytes = backupBytes();
    fs.writeFileSync(path.join(backupDir, filename), bytes);
    put('settings', { id: 'last_backup', filename, at: now(), success: true });
    return { filename, bytes };
  }
  let closed = false;
  function ensureAccountCompany() {
    const companies = all('companies');
    if (companies.length > 1) fail('当前资料含多家公司，需先确认旧资料归属后再拆分账套');
    const old = companies[0];
    put('companies', { ...old, id: old?.id ?? 'company_' + account.id,
      name: old?.name ?? (account.id === 'gxsm' ? '云南亘旭商贸有限责任公司' : account.name),
      code: account.id, business_type: account.business_type, active: true });
    put('settings', { ...account, id: 'company_account', account_id: account.id });
  }
  if (account) {
    const assigned = get('settings', 'company_account');
    if (assigned && assigned.account_id !== account.id) fail('账套归属与数据库不一致');
    if (!assigned) {
      saveBackup('分公司账套启用前备份');
      transaction(() => { ensureAccountCompany(); log('启用独立公司账套', { account_id: account.id }, '系统'); });
    }
  }

  async function readBody(request, raw = false) {
    if(bodyCache.has(request)){const value=bodyCache.get(request);if(raw)return value;try{return value.length?JSON.parse(value.toString('utf8')):{};}catch{fail('请求格式不正确');}}
    const chunks = []; let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > (raw?256:32) * 1024 * 1024) fail(raw?'备份文件超过 256 MB':'文件或请求超过 32 MB');
      chunks.push(chunk);
    }
    const value = Buffer.concat(chunks);
    bodyCache.set(request,value);
    if (raw) return value;
    try { return value.length ? JSON.parse(value.toString('utf8')) : {}; }
    catch { fail('请求格式不正确'); }
  }
  const json = (response, status, value, extra = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    response.end(JSON.stringify(value));
  };
  const bodyCache=new WeakMap();
  const handleRequest = async (request, response) => {
    try {
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('X-Frame-Options', 'SAMEORIGIN');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) return json(response, 403, { error: '仅允许本机访问' });
      const url = new URL(request.url, `http://${request.headers.host}`);
      const pathname = url.pathname;
      if (pathname === '/api/health') return json(response, 200, { application: 'project-materials-trial', version: '0.3.0', build: serviceBuild });
      if (request.method !== 'GET') {
        if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return json(response, 403, { error: '请求来源不正确' });
        if (!request.headers.origin && request.headers['sec-fetch-site'] === 'cross-site') return json(response, 403, { error: '请求来源不正确' });
      }
      if (pathname === '/api/v1/status') {
        const session = user(request);
        return json(response, 200, { configured: Boolean(options.getLoginAuth ? options.getLoginAuth() : get('settings', 'auth')), username: session?.username ?? null, role:session?.role,account, accounts:session?visibleAccounts(session,localAccounts):localAccounts });
      }
      if (pathname === '/api/v1/setup' && request.method === 'POST') {
        if (get('settings', 'auth')) fail('主管账号已经设置');
        const body = await readBody(request);
        if (String(body.password ?? '').length < 8 || String(body.password).length > 200) fail('请设置 8 至 200 位密码');
        if (!account && !text(body.company)) fail('请填写首个本方公司名称');
        const salt = crypto.randomBytes(16).toString('hex');
        const auth = { id: 'auth', username: text(body.username || '材料主管', 60), salt,
          hash: crypto.scryptSync(body.password, salt, 64).toString('hex') };
        transaction(() => {
          put('settings', auth);
          if (!account) put('companies', { id: id(), name: text(body.company), active: true });
          log('设置主管账户', {}, auth.username);
        });
        return json(response, 200, { ok: true });
      }
      if (pathname === '/api/v1/login' && request.method === 'POST') {
        const body = await readBody(request);
        const identity=accessControl.authenticate(body.username,body.password);
        if (!identity) {
          return json(response, 401, { error: '账号或密码不正确' });
        }
        const value = crypto.randomBytes(32).toString('hex');
        sessions.set(value, { username:identity.username,user_id:identity.id,user_revision:identity.revision,expires: Date.now() + 8 * 3600 * 1000 });
        return json(response, 200, { ok: true }, { 'Set-Cookie': `${sessionCookie}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800` });
      }
      if (pathname.startsWith('/api/')) {
        const session = user(request);
        if (!session) return json(response, 401, { error: '请先登录主管账户' });
        const username = session.username;
        if (pathname === '/api/v1/logout' && request.method === 'POST') {
          sessions.delete(token(request));
          return json(response, 200, { ok: true }, { 'Set-Cookie': `${sessionCookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
        }
        if(pathname==='/api/v1/my-account'&&request.method==='POST'){
          const body=await readBody(request);
          const result=accessControl.changeOwn(session,body);
          log('修改本人账号密码',{username:result.username},username);
          return json(response,200,result);
        }
        if(pathname==='/api/v1/users'){
          if(session.role!=='superadmin')denied('只有超级管理员可以管理账号及权限');
          if(request.method==='GET')return json(response,200,accessControl.catalog());
          if(request.method==='POST'){
            const body=await readBody(request);let saved;
            try{saved=accessControl.save(body);}catch(error){if(error.userError)throw error;fail(error.message);}
            log('保存账号及权限',{user:saved},username);return json(response,200,saved);
          }
          return json(response,405,{error:'不支持此操作'});
        }
        authorizeRoute({user:session,accountId:account?.id??'local',path:pathname,method:request.method,
          body:request.method==='POST'&&session.role!=='superadmin'?await readBody(request):undefined,getDocument:key=>get('documents',key)});
        const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
        if (get('settings', 'auto_backup_day')?.value !== day) {
          try { saveBackup('自动备份'); put('settings', { id: 'auto_backup_day', value: day }); }
          catch { put('settings', { id: 'last_backup', at: now(), success: false, error: '自动备份失败，请检查保存目录' }); }
        }
        if (pathname === '/api/v1/company-unassigned' && request.method === 'GET') {
          if(account?.id!=='gxsm')fail('请在系统主管的公司归属待确认页面查看');
          const visible=new Set(directoryData().parties.map(p=>p.id));
          return json(response,200,{finance:financeArchive().filter(doc=>doc.allocation_status==='pending'),
            parties:all('party_directory').filter(p=>!visible.has(p.id)&&!p.company_id&&!p.company_allocation?.account_id),context:'跨公司归属待确认，不属于本公司常规业务'});
        }
        if (pathname.startsWith('/api/v1/company-unassigned/finance/') && request.method === 'GET') {
          if(account?.id!=='gxsm')fail('请在系统主管的公司归属待确认页面查看');
          const key=decodeURIComponent(pathname.slice('/api/v1/company-unassigned/finance/'.length));
          const doc=financeArchive().find(doc=>doc.id===key&&doc.allocation_status==='pending');
          if(!doc)fail('待确认单据不存在');
          return json(response,200,doc);
        }
        if (pathname === '/api/v1/party-directory' && request.method === 'GET') {
          return json(response, 200, directoryData());
        }
        if (['/api/v1/party-directory', '/api/v1/party-categories'].includes(pathname) && request.method === 'POST') {
          const body = await readBody(request);
          const category = pathname.endsWith('party-categories');
          const bucket = category ? 'party_categories' : 'party_directory';
          const result = transaction(() => {
            const previous = body.id ? get(bucket, body.id) : null;
            if (body.id && (!previous||!owns(previous)||(!category&&!directoryData().parties.some(p=>p.id===body.id)))) fail('记录不存在或不属于本公司，请刷新后重试');
            const categories = all('party_categories');
            const row = category
              ? validatePartyCategory(body, categories, previous)
              : validateParty(body, all(bucket), categories, previous);
            if(account)row.company_id=[...companyIds()][0];
            put(bucket, row);
            log(category ? '保存往来单位分类' : '保存往来单位档案', { record_id: row.id, name: row.name }, username);
            return row;
          });
          return json(response, 200, result);
        }
        if(pathname==='/api/v1/history-stock'&&request.method==='GET'){
          if(limited())denied('历史库存估算仅向超级管理员开放');
          const edits=new Map(all('history_document_edits').map(r=>[r.id,r]));
          const docs=scoped(db.prepare("SELECT * FROM archive WHERE kind IN ('purchase','sale')").all().map(r=>({...archiveRow(r),...edits.get(r.id)})));
          return json(response,200,historicalStock(docs,materialLookup()));
        }
        if (pathname === '/api/v1/bootstrap') {
          const history=limited()?[]:scoped(db.prepare('SELECT * FROM archive').all().map(archiveRow)),materials=materialLookup();
          const split=get('settings','company_business_split');
          return json(response, 200, { username, role:session.role,user_id:session.id,role_label:roleLabels[session.role],permissions:session.permissions,account, accounts:visibleAccounts(session,localAccounts), projects: scopedRecords('projects'),
            categories:relatedCategories(limited()?scopedRecords('categories'):all('categories'),materials,m=>[m.category_id],account,companyIds(),limited()||Boolean(split)),
            companies: scopedRecords('companies'), materials, personnel: scopedRecords('personnel'), precision: get('settings', 'precision'),
            history_policy:historyPolicy(),
            company_split:!limited()&&split?{migration_id:split.migration_id,account_id:account?.id,pending_finance:split.pending_finance,counts:split.summary?.accounts?.[account?.id]}:null,
            stats: { catalog: scoped(db.prepare('SELECT body FROM catalog').all().map(row=>JSON.parse(row.body))).length,
              history_purchase: history.filter(d=>d.kind==='purchase').length,history_sale:history.filter(d=>d.kind==='sale').length,
              historical_lines:history.reduce((sum,doc)=>sum+doc.lines.length,0),pending_mappings:history.filter(d=>!d.project_id).length,
              finance:scoped(financeArchive()).length,parties:scoped(db.prepare('SELECT body FROM parties').all().map(row=>JSON.parse(row.body))).length },
            ledger: ledgerView(), opening_date: get('settings','opening')?.date,
            last_backup:limited()?null:get('settings', 'last_backup'), sources: limited()?[]:get('settings', 'sources')?.items ?? [] });
        }
        const reportAction=/^\/api\/v1\/reports\/([^/]+)(\/export)?$/.exec(pathname);
        if(reportAction&&request.method==='GET'){
          const report=businessReport(reportAction[1],Object.fromEntries(url.searchParams),session);
          if(reportAction[2]){
            response.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="business-report.csv"','Cache-Control':'no-store'});return response.end(reportCsv(report));
          }
          return json(response,200,report);
        }
        if(pathname==='/api/v1/report-previews'&&request.method==='POST'){
          const input=await readBody(request);
          if(!input||typeof input!=='object'||Array.isArray(input))fail('报表预览参数不正确');
          const report=businessReport(input.kind,input.filters||{},session),key=id();
          for(const [key,preview]of reportPreviews)if(preview.expires<Date.now())reportPreviews.delete(key);
          while(reportPreviews.size>=20)reportPreviews.delete(reportPreviews.keys().next().value);
          reportPreviews.set(key,{report,sessionToken:token(request),expires:Date.now()+30*60*1000});return json(response,200,{id:key,rows:report.rows.length});
        }
        if(pathname.startsWith('/api/v1/report-previews/')&&request.method==='GET'){
          const preview=reportPreviews.get(pathname.slice('/api/v1/report-previews/'.length));
          if(!preview||preview.expires<Date.now()||preview.sessionToken!==token(request))fail('报表打印预览已失效，请重新生成');
          return json(response,200,{...preview.report,report_snapshot:true,type:'report',company_id:[...companyIds()][0]});
        }
        const machineRecords=(full=false)=>Object.fromEntries(machineKinds.map(kind=>[kind,(full?companyRecords:scopedRecords)(machineBucket(kind))]));
        if(pathname==='/api/v1/machinery'&&request.method==='GET'){
          const records=machineRecords();
          return json(response,200,{...records,settlements:can(session,'machine_settle')?machineryBalances(records):[],payments:can(session,'finance')?records.payments:[],expenses:can(session,'finance')?records.expenses:[],funds:can(session,'finance')?records.funds.map(f=>({...f,remaining:['deposit','advance'].includes(f.operation)&&f.status==='posted'?str(dec(f.amount)-records.funds.filter(u=>u.source_id===f.id&&u.status==='posted').reduce((s,u)=>s+dec(u.amount),0n)):null})):[]});
        }
        const machinePrint=/^\/api\/v1\/machinery\/settlements\/([^/]+)$/.exec(pathname);
        if(machinePrint&&request.method==='GET'){
          const row=machineryBalances(machineRecords()).find(row=>row.id===machinePrint[1]);if(!row)fail('机械结算单不存在或不在授权范围');
          return json(response,200,row);
        }
        if(pathname==='/api/v1/machinery/export'&&request.method==='GET'){
          const rows=scopedRecords('machine_logs');const filters=Object.fromEntries(url.searchParams);
          const selected=filterDocuments(rows,filters).filter(row=>(filters.status||row.status!=='voided')&&(!filters.keyword||[row.number,row.asset_code,row.asset_name].some(value=>String(value||'').includes(filters.keyword))));
          const lines=[['单号','日期','项目','机械编号','机械名称','出租方','班次','数量','单位','单价','不含税','税额','含税','状态','操作人','施工部位','备注'],...selected.map(row=>[row.number,row.date,get('projects',row.project_id)?.name,row.asset_code,row.asset_name,row.party,row.slot,row.quantity,row.unit,row.rate,row.net,row.tax,row.gross,row.status,row.operator,row.worksite,row.remark])];
          const cell=value=>{let text=String(value??'');if(/^[=+@\t\r]/.test(text)||/^-(?!\d+(?:\.\d+)?$)/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
          response.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="machinery-logs.csv"','Cache-Control':'no-store'});return response.end('\ufeff'+lines.map(row=>row.map(cell).join(',')).join('\r\n'));
        }
        if(pathname==='/api/v1/machinery/preview'&&request.method==='POST'){
          const input=await readBody(request);
          if(!scopedGet('machine_rentals',input.rental_id))fail('租赁不存在或不在授权项目');
          const old=input.id?scopedGet('machine_settlements',input.id):null;
          const result=prepareMachinery('settlements',{...input,status:'draft'},{records:machineRecords(true),old,username,userId:session.id??'superadmin',accountId:account?.id??'local',companyId:[...companyIds()][0]});
          return json(response,200,result);
        }
        const machineAction=/^\/api\/v1\/machinery\/(assets|rentals|logs|settlements|payments|funds|expenses)$/.exec(pathname);
        if(machineAction&&request.method==='POST'){
          const input=await readBody(request),kind=machineAction[1];
          if(!input||typeof input!=='object'||Array.isArray(input))fail('机械记录格式不正确');
          const saved=transaction(()=>{
            const requestKey=input.request_id;
            const digest=crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
            if(requestKey){
              if(!/^[-a-f0-9]{36}$/i.test(requestKey))fail('请求编号不正确');
              const repeated=get('machine_requests',requestKey);
              if(repeated){
                if(repeated.kind!==kind||repeated.user_id!==(session.id??'superadmin')||repeated.digest!==digest||!owns(get(machineBucket(kind),repeated.record_id)))fail('请求编号已使用或权限已变化');
                return repeated.result;
              }
            }
            const old=input.id?get(machineBucket(kind),input.id):null;
            if(input.id&&!owns(old))fail('机械记录不存在或不在授权项目');
            if(session.role==='clerk'&&old&&(old.status!=='draft'||old.created_by_id!==session.id))denied('材料员只能修改本人台班草稿');
            if(!input.void){
              const reference={rentals:['machine_assets','asset_id'],logs:['machine_rentals','rental_id'],settlements:['machine_rentals','rental_id'],payments:['machine_settlements','settlement_id']}[kind];
              if(reference&&!owns(get(reference[0],input[reference[1]])))fail('关联机械业务不存在或不在授权项目');
            }
            if(input.company_id&&!companyIds().has(input.company_id))fail('机械业务公司与当前账套不一致');
            const row=prepareMachinery(kind,input,{records:machineRecords(true),old,username,userId:session.id??'superadmin',accountId:account?.id??'local',companyId:[...companyIds()][0]??input.company_id});
            if(!owns(get('projects',row.project_id)))fail('请选择授权项目');
            if(kind!=='assets'&&row.status!=='draft')checkOpeningDate(row.date);
            put(machineBucket(kind),row);
            if(kind==='payments'){
              const key='machine-payment:'+row.id,previous=get('finance_entries',key);
              if(row.status==='voided'&&!previous)fail('关联财务付款缺失，请检查原始资料');
              const entry=previous?{...previous,voided:row.status==='voided',revision:previous.revision+1,updated_at:now()}:
                {id:key,sequence:Math.max(0,...all('finance_entries').map(row=>row.sequence||0))+1,number:row.number,date:row.date,kind:'payment',company_id:row.company_id,project_id:row.project_id,party:row.party,amount:row.amount,account:row.account,
                  trade_id:'machinery:'+row.settlement_id,machine_payment_id:row.id,remark:row.remark,voided:false,revision:1,updated_at:now()};
              put('finance_entries',entry);
            }
            if(kind==='funds'){
              const key='machine-fund:'+row.id,previous=get('finance_entries',key);
              if(row.status==='voided'&&!previous)fail('关联资金记录缺失');
              const entry=previous?{...previous,voided:row.status==='voided',revision:previous.revision+1,updated_at:now()}:
                {id:key,sequence:Math.max(0,...all('finance_entries').map(r=>r.sequence||0))+1,number:row.number,date:row.date,
                  kind:['deposit','advance'].includes(row.operation)?'advance_payment':row.operation==='offset'?'offset_payment':'advance_payment_refund',
                  company_id:row.company_id,project_id:row.project_id,party:row.party,amount:row.amount,account:row.account,
                  trade_id:row.operation==='offset'?'machinery:'+row.settlement_id:'',advance_id:row.source_id?'machine-fund:'+row.source_id:'',machine_fund_id:row.id,machine_fund_type:row.operation,
                  remark:row.remark,voided:false,revision:1,updated_at:now()};
              put('finance_entries',entry);
            }
            if(kind==='expenses'){
              const key='machine-expense:'+row.id;
              const previous=get('finance_entries',key);
              const entry=previous?{...previous,voided:row.status==='voided',revision:previous.revision+1,updated_at:now()}:
                {id:key,sequence:Math.max(0,...all('finance_entries').map(r=>r.sequence||0))+1,number:row.number,date:row.date,kind:'expense',company_id:row.company_id,project_id:row.project_id,party:row.party,amount:row.gross,account:row.account,machine_expense_id:row.id,remark:(row.expense_type==='fuel'?'机械油耗':'机械维修')+' '+row.asset_name+' '+row.remark,voided:false,revision:1,updated_at:now()};
              put('finance_entries',entry);
            }
            checkFinancialLinks();log(input.void?'作废机械业务':old?'修改机械业务':'新增机械业务',{kind,before:old,after:row},username);
            if(requestKey)put('machine_requests',{id:requestKey,kind,user_id:session.id??'superadmin',digest,record_id:row.id,result:row});
            return row;
          });
          return json(response,200,saved);
        }
        if (pathname === '/api/v1/opening' && request.method === 'GET') {
          const original=get('settings','opening');
          const opening=original?{...original,stock:scoped(original.stock),parties:scoped(original.parties)}:null;
          if(opening)opening.summary=summarizeOpening(opening,purchaseSalesHistory());
          return json(response,200,{opening});
        }
        if (['/api/v1/opening/preview','/api/v1/opening/commit'].includes(pathname) && request.method === 'POST') {
          const input=await readBody(request);
          const commit=pathname.endsWith('/commit');
          const prepare=()=>{
            let batch;
            try{batch=prepareOpening(input,{companies:scopedRecords('companies'),projects:scopedRecords('projects'),materials:materialLookup(),parties:directoryData().parties});}
            catch(error){fail(error.message);}
            const history=purchaseSalesHistory();
            const latestArchive=history.reduce((latest,row)=>row.date?.slice(0,10)>latest?row.date.slice(0,10):latest,'');
            const issues=[];
            if(batch.date<=latestArchive)issues.push(`切换日期须晚于最后一张已导入的历史购销单（${latestArchive}）`);
            const earlier=scopedRecords('documents').filter(doc=>doc.status==='posted'&&doc.date<batch.date);
            const finance=scopedRecords('finance_entries').filter(row=>!row.voided);
            if(earlier.length)issues.push(`有 ${earlier.length} 张本系统已过账单据早于切换日，请先核对切换日期和业务归属`);
            if(finance.some(row=>row.date<batch.date))issues.push('已有切换日前登记的财务单据，请先核对切换日期和业务归属');
            const oldIds=new Set(history.map(doc=>doc.id));
            if(finance.some(row=>oldIds.has(row.trade_id)))issues.push('已有本系统财务单据关联历史购销单，请先核对并处理这些关联');
            const summary=summarizeOpening(batch,history);
            const digest=crypto.createHash('sha256').update(JSON.stringify({date:batch.date,stock:batch.stock,parties:batch.parties,summary})).digest('hex');
            return {batch,digest,issues,summary};
          };
          if(!commit){
            if(get('settings','opening'))fail('本账套已经完成期初入账');
            const {batch,digest,issues,summary}=prepare();
            return json(response,200,{digest,errors:batch.errors,issues,summary,stock:batch.stock,parties:batch.parties});
          }
          const opened=transaction(()=>{
            const existing=get('settings','opening');
            if(existing){
              if(input?.digest===existing.digest)return existing;
              fail('本账套已经完成期初入账');
            }
            const {batch,digest,issues,summary}=prepare();
            if(batch.errors.length||issues.length)fail('存在校验错误，请修正后重新预览');
            if(input.digest!==digest)fail('表格或档案资料已变化，请重新预览');
            const backup=saveBackup('期初入账前备份');
            const row={id:'opening',date:batch.date,stock:batch.stock,parties:batch.parties,digest,
              summary,backup:backup.filename,at:now(),username};
            put('settings',row);
            checkFinancialLinks();
            updateLedger(username,'期初入账');
            log('期初入账',{date:row.date,stock:row.stock.length,parties:row.parties.length,backup:row.backup},username);
            return row;
          });
          return json(response,200,{opening:opened});
        }
        if (['/api/v1/projects', '/api/v1/categories', '/api/v1/companies', '/api/v1/materials', '/api/v1/personnel'].includes(pathname) && request.method === 'POST') {
          const bucket = pathname.split('/').at(-1); const body = await readBody(request);
          const existing = body.id ? get(bucket, body.id) : null;
          if(limited()&&bucket==='projects'&&!existing&&actor().grants.find(grant=>grant.account_id===(account?.id??'local'))?.projects!=='*')denied('新建项目需要授权本公司的全部新业务项目范围');
          if (body.id && !scopedGet(bucket,body.id)) fail('记录不存在或不属于本公司');
          if (account && bucket === 'companies' && !existing) fail('每个账套只保留本公司，请通过顶部切换公司账套');
          if (account && bucket === 'companies' && body.active === false) fail('不能停用当前账套的本方公司');
          let record;
          if (bucket === 'materials') {
            if (!scopedGet('projects', body.project_id) || !scopedGet('categories', body.category_id)) fail('请选择项目和材料大类');
            if (!text(body.name) || !text(body.unit) || !text(body.code)) fail('材料编号、名称、主要库存单位必填');
            if (all('materials').some(m => m.id !== body.id && m.project_id === body.project_id && m.code === text(body.code))) fail('该项目已存在此商品编号');
            if (existing && ['unit', 'project_id'].some(key => existing[key] !== body[key]) && all('documents').some(d => d.lines.some(l => l.material_id === existing.id))) fail('该材料已有单据，请保留原项目及主要单位');
            if (body.units !== undefined && (!Array.isArray(body.units) || body.units.length > 20)) fail('材料单位最多设置 20 种');
            const subcategoryInput = body.source_subcategory ?? existing?.source_subcategory ?? '';
            const subcategories = String(subcategoryInput).split(/[\/／]/).map(part => part.trim()).filter(Boolean);
            if (subcategories.length > 5 || subcategories.some(part => part.length > 100))
              fail('子分类最多 5 级，每级最多 100 字');
            const units = [...new Set([text(body.unit, 40), ...(body.units ?? existing?.units ?? []).map(value => text(value, 40))].filter(Boolean))];
            const optionalPrice = value => {
              if (value === '' || value === null || value === undefined) return '';
              const number = dec(value); if (number < 0n) fail('参考单价不能为负'); return str(number);
            };
            const optionalRate = value => {
              if (value === '' || value === null || value === undefined) return '';
              const number = dec(value); if (number < 0n || number > 100n * SCALE) fail('税率应在 0 至 100 之间'); return str(number);
            };
            const unitPrices = {};
            for (const unit of units) {
              const values = body.unit_prices?.[unit] ?? existing?.unit_prices?.[unit] ?? {};
              unitPrices[unit] = { net_purchase: optionalPrice(values.net_purchase), net_sale: optionalPrice(values.net_sale) };
            }
            unitPrices[text(body.unit, 40)] = { net_purchase: optionalPrice(body.net_purchase), net_sale: optionalPrice(body.net_sale) };
            record = { ...existing, id: body.id ?? id(), project_id: body.project_id, category_id: body.category_id,
              code: text(body.code), name: text(body.name), spec: text(body.spec), brand: text(body.brand), unit: text(body.unit, 40),
              source_subcategory: subcategories.join(' / '),
              units, unit_prices: unitPrices,
              net_purchase: optionalPrice(body.net_purchase), net_sale: optionalPrice(body.net_sale),
              purchase_tax: optionalRate(body.purchase_tax), sale_tax: optionalRate(body.sale_tax), active: body.active !== false };
          } else if (bucket === 'personnel') {
            if (!text(body.name)) fail('姓名必填');
            if (!Array.isArray(body.project_ids) || body.project_ids.some(projectId => !scopedGet('projects', projectId))) fail('请选择有效项目');
            record = { ...existing, id: body.id ?? id(), name: text(body.name, 100), phone: text(body.phone, 100),
              role: text(body.role, 100), project_ids: [...new Set(body.project_ids)], active: body.active !== false, remark: text(body.remark) };
          } else {
            if (!text(body.name)) fail('名称必填');
            if (all(bucket).some(x => x.id !== body.id && x.name === text(body.name))) fail('名称已存在');
            record = { ...existing, id: body.id ?? id(), name: text(body.name), active: body.active !== false, remark: text(body.remark) };
            if (bucket === 'projects') Object.assign(record, { warehouse_id: existing?.warehouse_id ?? id(),
              warehouse_name: text(body.warehouse_name || existing?.warehouse_name || '项目仓库'), status: text(body.status || existing?.status || '在建') });
          }
          if (bucket === 'companies' && account) Object.assign(record, { code: account.id, business_type: account.business_type });
          if(account)record.company_id=[...companyIds()][0];
          transaction(() => { put(bucket, record); log(existing ? '修改资料' : '新增资料', { bucket, before: existing, after: record }, username); });
          return json(response, 200, record);
        }
        if(pathname==='/api/v1/print-settings'&&request.method==='GET'){
          return json(response,200,{items:Object.keys(printKinds).map(kind=>({...defaultPrintSettings(kind),...get('settings','print_'+kind),kind,revision:get('settings','print_'+kind)?.revision??0}))});
        }
        if(pathname==='/api/v1/print-settings'&&request.method==='POST'){
          const body=await readBody(request);let result;
          transaction(()=>{
            const old=get('settings','print_'+body.kind);
            if(body.revision!==(old?.revision??0))fail('模板已被修改，请刷新后再保存');
            let settings;
            try{settings=validatePrintSettings({...body,...(body.reset?defaultPrintSettings(body.kind):{})});}catch(error){fail(error.message);}
            result={...settings,kind:body.kind,revision:(old?.revision??0)+1,updated_at:now()};
            put('settings',{...result,id:'print_'+body.kind});
            log(body.reset?'恢复默认打印模板':'修改打印模板',{before:old,after:result},username);
          });return json(response,200,result);
        }
        if(pathname==='/api/v1/contract-links'&&request.method==='GET'){
          const sources=[...scopedRecords('documents').map(row=>({row,domain:'document'})),...(can(session,'finance')?scopedRecords('finance_entries').map(row=>({row,domain:'finance'})):[]),...(can(session,'machine')?scopedRecords('machine_rentals').map(row=>({row,domain:'rental'})):[])];
          const external=url.searchParams.get('external_id'),number=url.searchParams.get('number'),project=url.searchParams.get('project');
          return json(response,200,sources.filter(({row})=>row.contract_ref&&(!external||row.contract_ref.external_id===external)&&(!number||row.contract_ref.number===number)&&(!project||row.project_id===project)).map(({row,domain})=>({domain,id:row.id,number:row.number,date:row.date,status:row.status,project_id:row.project_id,company_id:row.company_id,contract_ref:row.contract_ref})));
        }
        const invoiceFile=/^\/api\/v1\/invoice-attachments\/([^/]+)$/.exec(pathname);
        if(invoiceFile&&request.method==='GET'){
          const file=get('invoice_attachments',invoiceFile[1]);
          if(!file||!(file.document_id?scopedGet('documents',file.document_id):scopedGet('finance_entries',file.invoice_id)))fail('发票附件不存在或不在授权范围');
          response.writeHead(200,{'Content-Type':file.mime,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.name),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
          return response.end(Buffer.from(file.data,'base64'));
        }
        if (pathname === '/api/v1/precision' && request.method === 'POST') {
          // Display precision is independent of the selected print template.
          const body = await readBody(request); const value = { id: 'precision' };
          for (const key of ['amount', 'quantity', 'price', 'factor', 'tax']) {
            if (!Number.isInteger(body[key]) || body[key] < 0 || body[key] > 8) fail('精度请选择 0 至 8 位');
            value[key] = body[key];
          }
          transaction(() => { log('修改精度', { before: get('settings', 'precision'), after: value }, username); put('settings', value); });
          return json(response, 200, value);
        }
        // Drafts are retained independently and cannot affect the ledger.
        // Posting will be exposed only when linked-cost replay is integrated.
        if (pathname === '/api/v1/transfer-drafts' && request.method === 'GET')
          return json(response, 200, scopedRecords('transfer_drafts').sort((a,b)=>b.updated_at.localeCompare(a.updated_at)));
        if (pathname === '/api/v1/transfer-drafts' && request.method === 'POST') {
          const body=await readBody(request);let record;
          transaction(()=>{
            const previous=body.id?get('transfer_drafts',body.id):null;
            if(body.id&&!owns(previous))fail('调拨草稿不存在或不属于本公司');
            if(previous && previous.status!=='draft')fail('该调拨草稿已过账，不能重复保存');
            if(previous&&body.revision!==(previous.revision??0))fail('调拨草稿已变更，请刷新后重试');
            if(actor()?.role==='clerk'&&previous&&previous.created_by_id!==actor().id)denied('材料员只能修改本人调拨草稿');
            if(!/^\d{4}-\d{2}-\d{2}$/.test(body.date??''))fail('请填写业务日期');
            let verified;
            try { verified=validateTransfer(body,{companies:scopedRecords('companies'),projects:scopedRecords('projects'),materials:materialLookup()}); }
            catch(error) { fail(error.message); }
            record={...verified,id:previous?.id??id(),date:body.date,summary:text(body.summary),remark:text(body.remark),
              status:'draft',revision:(previous?.revision??0)+1,created_at:previous?.created_at??now(),updated_at:now(),created_by:previous?.created_by??username};
            put('transfer_drafts',record);log(previous?'修改调拨草稿':'新增调拨草稿',{before:previous,after:record},username);
          });return json(response,200,record);
        }
        // Enabled only in isolated integration tests until editing, reversal,
        // recovery and the user-facing workflow have passed acceptance.
        const transferPost = /^\/api\/v1\/transfer-drafts\/([^/]+)\/post$/.exec(pathname);
        if(pathname==='/api/v1/transfer-migration-check'&&request.method==='GET'&&options.enableTransferPosting!==true){
          const existing=get('settings','transfer_ledger_v2')?.project_ids??[];
          const requested=[url.searchParams.get('source'),url.searchParams.get('target')];
          if(requested.some(p=>!scopedGet('projects',p)))fail('请选择有权限的调出、调入项目');
          const added=requested.filter(p=>!existing.includes(p));
          const result=checkLinkedMigration(ledgerDocuments(true),companyRecords('materials'),added);
          return json(response,200,{...result,enabled:existing.length>0});
        }
        if(transferPost&&request.method==='POST'&&options.enableTransferPosting!==true){
          const body=await readBody(request);let document;
          transaction(()=>{
            const draft=scopedGet('transfer_drafts',transferPost[1]);
            if(!draft||draft.status!=='draft')fail('调拨草稿不存在或已过账');
            if(body.revision!==draft.revision)fail('调拨草稿已变更，请刷新后重试');
            let verified;
            try{verified=validateTransfer(draft,{companies:scopedRecords('companies'),projects:scopedRecords('projects'),materials:materialLookup()});}
            catch(error){fail(error.message);}
            if(Number.isNaN(Date.parse(draft.date))||new Date(draft.date).toISOString().slice(0,10)!==draft.date)fail('请填写有效日期');
            checkOpeningDate(draft.date);
            const previous=get('settings','transfer_ledger_v2')?.project_ids??[];
            const added=[verified.source_project_id,verified.target_project_id].filter(p=>!previous.includes(p));
            const migration=checkLinkedMigration(ledgerDocuments(true),companyRecords('materials'),added);
            if(!migration.safe)fail('调拨将改变原账成本或原账尚有待核算成本，请先核对：'+migration.issues.map(x=>x.number??x.id).slice(0,3).join('、'));
            const docs=all('documents'),sequence=Math.max(0,...docs.map(d=>d.sequence??0))+1;
            document={...verified,id:draft.id,sequence,posted_sequence:Math.max(0,...docs.map(d=>d.posted_sequence??0))+1,
              number:`${account?account.id+'-':''}DB-${draft.date.replaceAll('-','')}-${String(sequence).padStart(5,'0')}`,
              type:'transfer',status:'posted',revision:draft.revision+1,project_id:verified.source_project_id,warehouse_id:verified.source_warehouse_id,
              date:draft.date,summary:draft.summary,remark:draft.remark,created_at:draft.created_at,created_by:draft.created_by,
              lines:verified.lines.map(line=>({...line,material_id:line.source_material_id,factor:line.source_factor}))};
            put('documents',document);put('transfer_drafts',{...draft,status:'posted',revision:draft.revision+1,document_id:document.id});
            put('settings',{id:'transfer_ledger_v2',version:2,project_ids:[...new Set([...previous,...added])],cost_order:'business_date'});
            updateLedger(username,document.number);log('调拨过账',{after:document},username);
          });
          return json(response,200,document);
        }
        const transferEdit=/^\/api\/v1\/transfers\/([^/]+)$/.exec(pathname);
        if(transferEdit&&request.method==='POST'){
          const body=await readBody(request);let document;
          transaction(()=>{
            const old=scopedGet('documents',transferEdit[1]);
            if(!old||old.type!=='transfer'||old.status!=='posted')fail('调拨单不存在或不是已过账状态');
            if(body.revision!==old.revision)fail('调拨单已变更，请刷新后重试');
            let verified;
            try{verified=validateTransfer(body,{companies:scopedRecords('companies'),projects:scopedRecords('projects'),materials:materialLookup()});}
            catch(error){fail(error.message);}
            if(verified.company_id!==old.company_id||verified.source_project_id!==old.project_id||verified.target_project_id!==old.target_project_id)fail('已过账调拨不能更换公司或项目，请冲销重开');
            if(!/^\d{4}-\d{2}-\d{2}$/.test(body.date)||Number.isNaN(Date.parse(body.date))||new Date(body.date).toISOString().slice(0,10)!==body.date)fail('请填写有效日期');
            checkOpeningDate(body.date);
            document={...old,...verified,date:body.date,summary:text(body.summary),updated_at:now(),revision:old.revision+1,
              lines:verified.lines.map(l=>({...l,material_id:l.source_material_id,factor:l.source_factor}))};
            put('documents',document);
            put('transfer_drafts',{...get('transfer_drafts',old.id),...verified,date:body.date,summary:document.summary,revision:document.revision,status:'posted'});
            updateLedger(username,document.number);log('修改调拨单',{before:old,after:document},username);
          });return json(response,200,document);
        }
        if (pathname==='/api/v1/transfer-migration-check' && request.method==='GET' && options.enableTransferPosting===true) {
          if(get('settings','transfer_ledger_enabled'))return json(response,200,{enabled:true,safe:true,issues:[]});
          const result=checkTransferMigration(ledgerDocuments(true),materialLookup());
          const completedCounts=all('counts').filter(c=>c.status==='completed').length;
          return json(response,200,{...result,safe:result.safe&&completedCounts===0,completed_counts:completedCounts,enabled:false});
        }
        if (transferPost && request.method === 'POST' && options.enableTransferPosting === true) {
          const body=await readBody(request); let document;
          transaction(()=>{
            const draft=get('transfer_drafts',transferPost[1]);
            if(!owns(draft)||draft.status!=='draft')fail('调拨草稿不存在或已过账');
            if(body.id && body.id!==draft.id)fail('调拨草稿编号不一致');
            let verified;
            try { verified=validateTransfer({...draft,...body},{companies:scopedRecords('companies'),projects:scopedRecords('projects'),materials:materialLookup()}); }
            catch(error) { fail(error.message); }
            const date=body.date??draft.date;
            if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) fail('请填写有效的业务日期');
            checkOpeningDate(date);
            if(all('counts').some(c=>c.status==='completed')) fail('现有盘点记录需要先完成日期重放兼容验证');
            const docs=all('documents');
            if(!get('settings','transfer_ledger_enabled')) {
              const migration=checkTransferMigration(ledgerDocuments(true),materialLookup());
              if(!migration.safe)fail('切换调拨成本计算会改变原账成本或存在待核算成本，请先核对历史单据');
            }
            const sequence=Math.max(0,...docs.map(d=>d.sequence??0))+1;
            const postedSequence=Math.max(0,...docs.map(d=>d.posted_sequence??0))+1;
            document={id:draft.id,sequence,posted_sequence:postedSequence,number:`DB-${date.replaceAll('-','')}-${String(sequence).padStart(5,'0')}`,
              type:'transfer',status:'posted',date,company_id:verified.company_id,project_id:verified.source_project_id,
              warehouse_id:verified.source_warehouse_id,target_project_id:verified.target_project_id,target_warehouse_id:verified.target_warehouse_id,
              summary:text(body.summary??draft.summary),remark:text(body.remark??draft.remark),created_at:draft.created_at,updated_at:now(),created_by:draft.created_by,
              lines:verified.lines.map(line=>({...line,material_id:line.source_material_id,factor:line.source_factor}))};
            put('documents',document);
            put('transfer_drafts',{...draft,...verified,date,status:'posted',updated_at:now(),document_id:document.id});
            put('settings',{id:'transfer_ledger_enabled',enabled_at:now()});
            updateLedger(username,document.number);
            log('调拨过账',{after:document},username);
          });
          return json(response,200,document);
        }
        if (pathname === '/api/v1/counts' && request.method === 'GET') return json(response, 200, scopedRecords('counts').sort((a,b)=>b.created_at.localeCompare(a.created_at)));
        if (pathname === '/api/v1/counts' && request.method === 'POST') {
          const body=await readBody(request), project=get('projects',body.project_id), company=get('companies',body.company_id);
          if(!owns(project)||!scopedGet('companies',company?.id)) fail('请选择公司和项目');
          const ledger=get('settings','ledger') ?? {stocks:[],movements:[]};
          if((get('settings','transfer_ledger_v2')?.project_ids??[]).includes(project.id)&&ledger.movements.some(m=>m.project_id===project.id&&m.date>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})))fail('该项目有未来日期库存业务，请核对日期后再盘点');
          const relevant=ledger.movements.filter(m=>m.company_id===company.id&&m.project_id===project.id);
          const fingerprint=crypto.createHash('sha256').update(JSON.stringify(relevant)).digest('hex');
          const materials=materialLookup().filter(m=>m.project_id===project.id&&m.active!==false);
          if(!materials.length) fail('该项目没有启用的材料');
          const record={id:id(),company_id:company.id,project_id:project.id,warehouse_id:project.warehouse_id,status:'draft',created_at:now(),created_by:username,fingerprint,ledger_revision:ledger.revision??0,
            lines:materials.map(m=>{const stock=ledger.stocks.find(s=>s.company_id===company.id&&s.project_id===project.id&&s.warehouse_id===project.warehouse_id&&s.material_id===m.id);return {material_id:m.id,code:m.code,name:m.name,unit:m.unit,book:stock?.quantity??'0',average_cost:stock?.average_cost??null,actual:'',reason:'',cost_price:''};})};
          transaction(()=>{put('counts',record);log('新建盘点草稿',{count_id:record.id},username);});return json(response,200,record);
        }
        const countAction=/^\/api\/v1\/counts\/([^/]+)\/(save|complete)$/.exec(pathname);
        if(countAction && request.method==='POST') {
          const body=await readBody(request);let result;
          transaction(()=>{
            const record=get('counts',countAction[1]);if(!owns(record)||record.status!=='draft') fail('盘点草稿不存在或已完成');
            if(!Array.isArray(body.lines)||body.lines.length!==record.lines.length) fail('盘点明细不完整');
            const submitted=new Map(body.lines.map(x=>[x.material_id,x]));
            if(submitted.size!==record.lines.length) fail('盘点明细重复或缺失');
            record.lines=record.lines.map(line=>{const input=submitted.get(line.material_id);if(!input)fail('盘点明细不完整');
              const actual=text(input.actual), cost=text(input.cost_price), reason=text(input.reason);
              if(actual!==''&&dec(actual)<0n)fail('实盘数量不能为负');
              if(cost!==''&&dec(cost)<0n)fail('盘盈成本不能为负');
              return {...line,actual:actual===''?'':str(dec(actual)),reason,cost_price:cost===''?'':str(dec(cost))};});
            if(countAction[2]==='complete'){
              const ledger=get('settings','ledger') ?? {stocks:[],movements:[]};
              const fingerprint=crypto.createHash('sha256').update(JSON.stringify(ledger.movements.filter(m=>m.company_id===record.company_id&&m.project_id===record.project_id))).digest('hex');
              if(fingerprint!==record.fingerprint || (ledger.revision??0)!==record.ledger_revision)fail('盘点期间库存流水或成本已变化，请重新新建盘点并核对');
              const counted=record.lines.filter(line=>line.actual!=='');if(!counted.length)fail('请至少填写一项实盘数量');
              const project=get('projects',record.project_id);const created=[];
              record.count_date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
              record.fence_sequence=Math.max(0,...all('documents').map(d=>d.posted_sequence??0))+1;
              for(const line of counted){const diff=dec(line.actual)-dec(line.book);if(diff===0n)continue;if(!line.reason)fail('有差异的材料必须填写原因');
                const price=diff>0n?(line.cost_price!==''?line.cost_price:line.average_cost):'0';if(diff>0n&&price===null)fail('盘盈材料缺少平均成本，请填写实际成本单价');
                const input={type:diff>0n?'other_in':'other_out',status:'posted',company_id:record.company_id,project_id:record.project_id,date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),summary:'盘点调整：'+line.reason,lines:[{material_id:line.material_id,quantity:str(diff>0n?diff:-diff),unit:line.unit,factor:'1',price_unit:line.unit,net_price:price,tax_rate:'0'}]};
                const doc=validateDocument(input,null,username);doc.count_id=record.id;put('documents',doc);created.push(doc.id);
              }
              record.status='completed';record.completed_at=now();record.completed_by=username;record.adjustment_ids=created;updateLedger(username,'盘点:'+record.id);
            }
            record.updated_at=now();put('counts',record);log(countAction[2]==='save'?'保存盘点草稿':'完成盘点',{count_id:record.id},username);result=record;
          });return json(response,200,result);
        }
        if (pathname === '/api/v1/catalog') {
          const q = text(url.searchParams.get('q')).toLowerCase();
          let items = scoped(db.prepare('SELECT body FROM catalog').all().map(row => JSON.parse(row.body)));
          if (q) items = items.filter(item => `${item.code} ${item.name} ${item.brand}`.toLowerCase().includes(q));
          return json(response, 200, { total: items.length, items: items.slice(0, 150) });
        }
        if (pathname === '/api/v1/reference-price' && request.method === 'GET') {
          const material = get('materials', url.searchParams.get('material'));
          const type = url.searchParams.get('type');
          const unit = text(url.searchParams.get('unit'), 40);
          if (!owns(material) || !['purchase', 'sale'].includes(type)) fail('请选择材料及购销类型');
          const project = url.searchParams.get('project'); const company = url.searchParams.get('company');
          const party = text(url.searchParams.get('party')); const date = url.searchParams.get('date');
          const exclude = url.searchParams.get('exclude');
          const history = scopedRecords('documents').filter(doc => doc.status === 'posted' && doc.id !== exclude && doc.type === type &&
            doc.project_id === project && doc.company_id === company && doc.party === party && (!date || doc.date <= date))
            .sort((a, b) => b.date.localeCompare(a.date) || b.sequence - a.sequence)
            .flatMap(doc => doc.lines.filter(line => line.material_id === material.id && line.price_unit === unit)
              .map(line => ({ price: line.net_price, number: doc.number, date: doc.date })));
          const key = type === 'purchase' ? 'net_purchase' : 'net_sale';
          const fallback = material.unit_prices?.[unit]?.[key] ?? (unit === material.unit ? material[key] : '');
          return json(response, 200, { price: history[0]?.price ?? fallback ?? '',
            source: history.length ? '最近成交价' : fallback !== '' && fallback != null ? '档案参考价' : '暂无参考价', history: history.slice(0, 30) });
        }
        if (pathname === '/api/v1/archive') {
          const q = text(url.searchParams.get('q')); const kind = url.searchParams.get('kind');
          const project = url.searchParams.get('project'); const pending = url.searchParams.get('pending') === '1';
          let items = scoped(db.prepare('SELECT * FROM archive ORDER BY date DESC,number DESC').all().map(archiveRow));
          if (kind) items = items.filter(item => item.kind === kind);
          if (project) items = items.filter(item => item.project_id === project);
          if (pending) items = items.filter(item => !item.project_id);
          if (q) items = items.filter(item => `${item.number} ${item.party} ${item.source_group} ${item.lines.map(l => `${l.code} ${l.name}`).join(' ')}`.includes(q));
          const filters = Object.fromEntries(['from','to','number','party','material','store','settlement'].map(key => [key, text(url.searchParams.get(key))]));
          if (filters.from && filters.to && filters.from > filters.to) fail('开始日期不能晚于结束日期');
          items = filterDocuments(items, filters);
          const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
          return json(response, 200, { total: items.length,
            items: items.slice((page - 1) * 30, page * 30).map(({ raw, lines, ...item }) => ({ ...item, line_count: lines.length })) });
        }
        if (pathname.startsWith('/api/v1/archive/')) {
          const key = decodeURIComponent(pathname.slice('/api/v1/archive/'.length));
          const row = db.prepare('SELECT * FROM archive WHERE id=?').get(key);
          if (!row||!owns(archiveRow(row))) fail('历史单据不存在或不属于本公司');
          return json(response, 200, archiveRow(row));
        }
        if (pathname === '/api/v1/mappings') {
          const groups=new Map();
          for(const row of scoped(db.prepare('SELECT * FROM archive').all().map(archiveRow))){const key=JSON.stringify([row.source_group,row.kind,row.project_id,row.category_id]);const item=groups.get(key)||{source_group:row.source_group,kind:row.kind,project_id:row.project_id,category_id:row.category_id,count:0};item.count++;groups.set(key,item);}
          return json(response,200,[...groups.values()].sort((a,b)=>a.source_group.localeCompare(b.source_group)));
        }
        if (pathname === '/api/v1/mapping' && request.method === 'POST') {
          const body = await readBody(request);
          if (!scopedGet('projects', body.project_id) || !scopedGet('categories', body.category_id)) fail('请选择项目与材料大类');
          transaction(() => {
            const before = db.prepare('SELECT id,project_id,category_id FROM archive WHERE source_group=?').all(body.source_group);
            db.prepare('UPDATE archive SET project_id=?,category_id=? WHERE source_group=?').run(body.project_id, body.category_id, body.source_group);
            checkFinancialLinks();
            log('确认历史项目映射', { source_group: body.source_group, before, project_id: body.project_id, category_id: body.category_id }, username);
          });
          return json(response, 200, { ok: true });
        }
        if (pathname === '/api/v1/prices') {
          const q = text(url.searchParams.get('q')); const project = url.searchParams.get('project');
          const includeZero = url.searchParams.get('zero') === '1'; const items = [];
          for (const row of db.prepare("SELECT * FROM archive WHERE kind='purchase' ORDER BY date DESC").all()) {
            const doc = archiveRow(row);
            if (!owns(doc)||(project && doc.project_id !== project)) continue;
            for (const line of doc.lines) {
              if (!includeZero && (line.net_price === null || /^-?0(?:\.0*)?$/.test(line.net_price))) continue;
              if (q && !`${line.code} ${line.name}`.includes(q)) continue;
              items.push({ ...line, gross_price: line.raw?.['折后含税单价'] ?? null,
                source_group: doc.source_group, project_id: doc.project_id,
                party: doc.party, date: doc.date, number: doc.number, document_id: doc.id });
            }
          }
          return json(response, 200, { total: items.length, items: items.slice(0, 250) });
        }
        if (pathname === '/api/v1/parties' || pathname === '/api/v1/finance') {
          const table = pathname.endsWith('parties') ? 'parties' : 'finance';
          const q = text(url.searchParams.get('q')); const type = url.searchParams.get('type');
          let items = table==='finance'?scoped(financeArchive()):scoped(db.prepare('SELECT body FROM parties').all().map(row=>JSON.parse(row.body)));
          if (q) items = items.filter(item => `${item.name ?? ''} ${item.party ?? ''} ${item.number ?? ''}`.includes(q));
          if (type) items = items.filter(item => item.type === type);
          return json(response, 200, { total: items.length, items });
        }
        if (['/api/v1/payables-overview','/api/v1/balances-overview'].includes(pathname)) {
          if(request.method!=='GET')return json(response,405,{error:'总览仅支持查询'});
          if(!options.getSupplierPayables)fail('请从公司账套入口使用跨公司应收应付总览');
          const filters=Object.fromEntries(['direction','companies','party','supplier','customer','project','number','from','to','status'].filter(key=>url.searchParams.has(key)).map(key=>[key,url.searchParams.get(key)]));
          return json(response,200,options.getSupplierPayables(filters));
        }
        if (pathname === '/api/v1/finance-workspace' && request.method === 'GET') {
          const entries = financeEntriesWithOpening().sort((a,b) => b.date.localeCompare(a.date) || (b.sequence??0) - (a.sequence??0));
          const trades = tradeBalances(financeTrades(), entries.filter(row => !row.voided));
          const filters = Object.fromEntries(['from','to','company','project','party'].map(key => [key,text(url.searchParams.get(key))]));
          if (filters.from && filters.to && filters.from > filters.to) fail('开始日期不能晚于结束日期');
          const report = financeReport(trades, entries, filters);
          return json(response, 200, { entries: withAdvanceBalances(entries), trades, report,
            opening_date:get('settings','opening')?.date,parties: directoryData().parties.map(row => row.name) });
        }
        if (pathname === '/api/v1/finance-workspace' && request.method === 'POST') {
          const input = await readBody(request);
          if (!input || typeof input !== 'object' || Array.isArray(input)) fail('财务单据格式不正确');
          if(account&&!input.company_id)input.company_id=[...companyIds()][0];
          const saved = transaction(() => {
            const old = input.id ? get('finance_entries', input.id) : null;
            if(old?.inline_document_id)fail('此发票随单保存，请打开关联采购或销售单修改'); if(old?.machine_expense_id||old?.machine_expense_id||old?.machine_fund_id||old?.machine_payment_id||String(input.advance_id||'').startsWith('machine-fund:')||String(input.trade_id||'').startsWith('machinery:'))fail('机械资金请在机械模块登记或作废，避免重复计算');
            if (input.id && (!owns(old) || old.voided || input.revision !== old.revision)) fail('单据已变更，请刷新后重试');
            if (input.void && !old) fail('单据不存在');
            let row;
            if (input.void) {
              row = { ...old, voided: true };
            } else {
              if (!Object.hasOwn(financeTypes,input.kind) || (old && old.kind !== input.kind)) fail('财务单据类型不正确');
              if (!scopedGet('companies',input.company_id) || !owns(get('projects',input.project_id))) fail('请选择公司和项目');
              const day = text(input.date,20);
              const parsed = new Date(day);
              if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== day) fail('请选择有效业务日期');
              checkOpeningDate(day);
              const money = dec(text(input.amount,64));
              if (money <= 0n) fail('金额必须大于零');
              if(['receipt','payment','offset_receipt','offset_payment'].includes(input.kind)&&!(input.allocations||input.auto_allocate)){
                const trade=tradeBalances(financeTrades(),financeEntriesWithOpening().filter(row=>!row.voided&&row.id!==old?.id)).find(doc=>doc.id===input.trade_id);
                if(trade?.balance!=null){
                  const remaining=dec(trade.balance),limit=old&&old.trade_id===input.trade_id&&dec(old.amount)>remaining?dec(old.amount):remaining;
                  if(money>limit)fail('金额超过退货及已收付后当前可结算余额');
                }
              }
              const party = text(input.party);
              if (!party) fail('请填写往来单位或费用对象');
              const invoice = input.kind === 'invoice';
              const invoiceNumber = invoice ? text(input.invoice_number,100) : '';
              let invoiceRate=null;
              if(invoice&&input.invoice_tax_rate!==undefined&&input.invoice_tax_rate!==''){
                invoiceRate=str(dec(input.invoice_tax_rate));
                if(dec(invoiceRate)<0n||dec(invoiceRate)>dec('100'))fail('发票税率须为 0 至 100');
              }else if(invoice)invoiceRate=old?.invoice_tax_rate??null;
              if (invoice && (!invoiceNumber || !['purchase','sale'].includes(input.invoice_side))) fail('请填写发票号码并选择进项或销项');
              const sequence = old?.sequence ?? Math.max(0, ...all('finance_entries').map(entry => entry.sequence)) + 1;
              row = {
                id: old?.id ?? id(), sequence, number: old?.number ?? 'CW-' + String(sequence).padStart(6,'0'),
                date: day, kind: input.kind, project_id: input.project_id, company_id: input.company_id,
                party, amount: str(money),
                trade_id: ['receipt','payment','offset_receipt','offset_payment','invoice','purchase_refund','sale_refund'].includes(input.kind) ? text(input.trade_id,250) : '',
                return_id:['purchase_refund','sale_refund'].includes(input.kind)?text(input.return_id,250):'',
                advance_id: ['offset_receipt','offset_payment'].includes(input.kind) ? text(input.advance_id,250) : '',
                invoice_number: invoiceNumber, invoice_side: invoice ? input.invoice_side : '',
                ...(invoice?{invoice_tax_rate:invoiceRate,invoice_net:invoiceRate===null?null:str(roundDiv(money*100n*SCALE,100n*SCALE+dec(invoiceRate))),invoice_tax:invoiceRate===null?null:str(money-roundDiv(money*100n*SCALE,100n*SCALE+dec(invoiceRate)))}:{}),
                account: text(input.account,100), remark: text(input.remark,2000), voided: false,contract_ref:contractReference(input,old),
              };
            }
            row.revision = (old?.revision ?? 0) + 1;
            if(['receipt','payment'].includes(row.kind)&&!input.void&&(input.auto_allocate||input.allocations)){
              const trades=tradeBalances(financeTrades(),financeEntriesWithOpening().filter(e=>!e.voided&&e.id!==old?.id));
              const candidates=trades.filter(t=>t.type===(row.kind==='receipt'?'sale':'purchase')&&t.company_id===row.company_id&&t.project_id===row.project_id&&t.party===row.party&&t.date.slice(0,10)<=row.date&&t.balance!==null&&dec(t.balance)>0n).sort((a,b)=>a.date.localeCompare(b.date)||a.number.localeCompare(b.number));
              let allocations=input.allocations;
              if(input.auto_allocate){let remaining=dec(row.amount);allocations=[];for(const t of candidates){const take=remaining<dec(t.balance)?remaining:dec(t.balance);if(take>0n)allocations.push({trade_id:t.id,amount:str(take)});remaining-=take;if(!remaining)break;}if(remaining>0n)fail('金额超过所选项目往来单位的未结余额，多余款项请登记预收或预付款');}
              if(!Array.isArray(allocations)||!allocations.length||allocations.length>100||new Set(allocations.map(a=>a.trade_id)).size!==allocations.length)fail('请关联1至100张不同单据');
              let total=0n;
              row.allocations=allocations.map(a=>{const trade=candidates.find(t=>t.id===a.trade_id),money=dec(a.amount);if(!trade||money<=0n||money>dec(trade.balance))fail('关联单据不属于所选客户项目、已结清或分配超过未收金额');total+=money;return {trade_id:trade.id,number:trade.number,amount:str(money)};});
              if(total!==dec(row.amount))fail('各单据分配金额合计必须等于本次收付款金额');
              row.trade_id='';
            }
            if(row.kind==='invoice'&&!input.void){
              const previous=all('invoice_attachments').filter(f=>f.invoice_id===row.id);
              let files;try{files=prepareInvoiceFiles(input.attachments,previous);}catch(error){fail(error.message);}
              for(const file of previous)if(!files.some(f=>f.id===file.id))remove('invoice_attachments',file.id);
              for(const file of files)put('invoice_attachments',{...file,invoice_id:row.id});
              row.attachments=files.map(({data,invoice_id,...meta})=>meta);
            }
            row.updated_at = now();
            put('finance_entries', row);
            checkFinancialLinks();
            log(input.void?'作废财务单据':old?'修改财务单据':'登记财务单据',{ before: old, after: row },username);
            return row;
          });
          return json(response,200,saved);
        }
        if (pathname === '/api/v1/print/three-part' && request.method === 'POST') {
          const job = await readBody(request);
          if (!job || !validThreePartPages(job.pages)) {
            fail('三联打印内容超出纸张或格式无效，请检查预览。');
          }
          let name;
          if(job.batch){
            const batch=getPrintBatch(job.batch,token(request));
            if(batch.documents.some(doc=>!['purchase','sale'].includes(doc.kind||doc.type)))fail('三联批打请选择采购或销售单据');
            name='批量三联单-'+batch.documents.length+'张';
          }else{
            const source=printDocument(job);
            if(!['purchase','sale'].includes(source.kind||source.type))fail('未找到可打印的购销单据。');
            name=String(source.number);
          }
          if (printing) return json(response, 409, { error: '上一张单据正在提交，请稍后再打。' });
          printing = true;
          try {
            await sendToPrinter({ name: name.slice(0,120), pages: job.pages });
            return json(response, 200, { ok: true, printer: threePartPrinter });
          } catch (error) {
            return json(response, 503, { error: error.message });
          } finally { printing = false; }
        }
        if(pathname==='/api/v1/print/batches'&&request.method==='POST'){
          const body=await readBody(request);
          if(!Array.isArray(body?.items)||!body.items.length||body.items.length>100)fail('每批请选择 1 至 100 张单据');
          const keys=body.items.map(row=>JSON.stringify([row?.id,Boolean(row?.historical),Boolean(row?.finance)]));
          if(new Set(keys).size!==keys.length)fail('同一张单据重复选择');
          const documents=body.items.map(printDocument);
          for(const [key,batch] of printBatches)if(batch.expires<Date.now())printBatches.delete(key);
          const key=id();
          printBatches.set(key,{documents,sessionToken:token(request),expires:Date.now()+30*60*1000});
          return json(response,200,{batch:key,count:documents.length});
        }
        if(pathname.startsWith('/api/v1/print/batches/')&&request.method==='GET'){
          const batch=getPrintBatch(pathname.slice('/api/v1/print/batches/'.length),token(request));
          return json(response,200,{documents:batch.documents});
        }
        const historyAction = /^\/api\/v1\/historical-documents\/(finance\/)?([^/]+)$/.exec(pathname);
        if (historyAction && ['GET', 'POST'].includes(request.method)) {
          const finance = Boolean(historyAction[1]);
          const key = decodeURIComponent(historyAction[2]);
          const editKey = finance ? 'finance:' + key : key;
          const input = request.method === 'POST' ? await readBody(request) : null;
          const readCurrent = () => {
            const row = finance
              ? db.prepare('SELECT body FROM finance WHERE id=?').get(key)
              : db.prepare("SELECT * FROM archive WHERE id=? AND kind IN ('purchase','sale')").get(key);
            if (!row) fail('历史单据不存在');
            const original = finance ? { ...JSON.parse(row.body), kind: 'finance' } : archiveRow(row);
            const current={ revision: 0, ...original, ...get('history_document_edits', editKey), id: key };
            if(!owns(current))fail('历史单据不存在或尚未确认属于本公司');
            if (url.searchParams.get('original') === '1' && request.method === 'GET') return original;
            return current;
          };
          if (request.method === 'GET') return json(response, 200, readCurrent());
          const updated = transaction(() => {
            const current = readCurrent();
            if (input?.revision !== current.revision) fail('这张单据已更新，请重新打开后修改');
            const changes = validateHistoryEdit(input, current, scopedGet, fail);
            const edit = { ...changes, id: editKey, revision: current.revision + 1, updated_at: now() };
            put('history_document_edits', edit);
            if (!finance) checkFinancialLinks();
            const before = Object.fromEntries(Object.keys(changes).map(field => [field, current[field]]));
            log('修改历史导入单据', { document_id: key, number: current.number, before, after: edit }, username);
            return { ...current, ...edit, id: key };
          });
          return json(response, 200, updated);
        }
        if(pathname==='/api/v1/returns/sources'&&request.method==='GET'){
          const type=url.searchParams.get('type');
          if(!['purchase','sale','issue'].includes(type))fail('退回原单类型不正确');
          const documents=scopedRecords('documents');
          return json(response,200,documents.filter(doc=>doc.type===type&&doc.status==='posted'&&!doc.count_id)
            .map(doc=>({...doc,lines:returnAvailability(doc,documents,url.searchParams.get('exclude'))})).sort((a,b)=>b.sequence-a.sequence));
        }
        if(pathname==='/api/v1/returns'&&request.method==='GET'){
          const type=url.searchParams.get('type');
          if(type&&!Object.hasOwn(returnTypes,type))fail('退回单据类型不正确');
          return json(response,200,scopedRecords('documents').filter(doc=>isReturn(doc)&&(!type||doc.type===type)).sort((a,b)=>b.sequence-a.sequence));
        }
        if(pathname==='/api/v1/returns'&&request.method==='POST'){
          const input=await readBody(request);
          if(!input||typeof input!=='object'||Array.isArray(input))fail('退回单据格式不正确');
          const saved=transaction(()=>{
            const old=input.id?scopedGet('documents',input.id):null;
            if(input.id&&(!old||input.revision!==old.revision))fail('退回单据已变更，请刷新后重试');
            if(!owns(get('documents',input.return_original_id)))fail('原单不存在或不在授权项目范围');
            const doc=prepareReturn(input,{documents:companyRecords('documents'),old,username});
            if(doc.status==='posted')checkOpeningDate(doc.date);
            put('documents',doc);checkFinancialLinks();updateLedger(username,doc.number);
            log(old?'修改退回单据':'新增退回单据',{before:old,after:doc},username);
            return doc;
          });
          return json(response,200,saved);
        }
        if(pathname==='/api/v1/document-export'&&request.method==='GET'){
          const filters=Object.fromEntries(url.searchParams),type=filters.kind;delete filters.kind;
          if(filters.from&&filters.to&&filters.from>filters.to)fail('开始日期不能晚于结束日期');
          const docs=filterDocuments(scopedRecords('documents').filter(doc=>(doc.status!=='deleted'||filters.status==='deleted')&&(!type||doc.type===type||doc.type===type+'_return')),filters,materialLookup());
          const labels={purchase:'采购入库',sale:'销售出库',issue:'施工领料',purchase_return:'采购退货',sale_return:'销售退货',issue_return:'施工退料',other_in:'其他入库',other_out:'其他出库'};
          const rows=[['单据编号','日期','类型','项目','往来单位','班组','状态','关联原单','材料编号','材料名称','规格','数量','单位','不含税金额','税额','含税金额','备注']];
          for(const doc of docs)for(const line of doc.lines||[])rows.push([doc.number,doc.date,labels[doc.type]||doc.type,get('projects',doc.project_id)?.name,doc.party,doc.team,
            {draft:'草稿',posted:'已过账',reversed:'已冲销'}[doc.status]||doc.status,doc.return_original_number,line.code,line.name,line.spec,line.quantity,line.unit,line.net,line.tax,line.gross,line.remark||doc.remark]);
          const cell=value=>{let text=String(value??'');if(/^[=+@\t\r]/.test(text)||/^-(?!\d+(?:\.\d+)?$)/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
          const csv='\ufeff'+rows.map(row=>row.map(cell).join(',')).join('\r\n');
          response.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="documents.csv"','Cache-Control':'no-store'});return response.end(csv);
        }
        if (pathname === '/api/v1/documents' && request.method === 'GET') {
          const documents = scopedRecords('documents').sort((a, b) => b.sequence - a.sequence);
          if (url.searchParams.get('include_history') !== '1') return json(response, 200, documents);
          const edits = new Map(all('history_document_edits').map(edit => [edit.id, edit]));
          const history = purchaseSalesHistory();
          const financeHistory = limited()?[]:scoped(financeArchive()).map(doc=>historyDocumentSummary({...doc,kind:'finance'}));
          const financeEntries = (can(session,'finance')?scopedRecords('finance_entries'):[]).filter(row => !row.voided).map(row => ({
            ...row, type: 'finance', status: 'posted', gross: row.amount, document_label: financeTypes[row.kind],
          }));
          return json(response, 200, [...documents, ...history, ...financeHistory, ...financeEntries]
            .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))));
        }
        if (['/api/v1/import-documents/preview','/api/v1/import-documents/commit'].includes(pathname) && request.method==='POST') {
          const body=await readBody(request), committing=pathname.endsWith('/commit');
          if(committing && !/^[a-f0-9-]{36}$/i.test(body.batch_id??''))fail('导入批次编号不正确');
          const existing=committing?get('import_batches',body.batch_id):null;
          if(existing)return json(response,200,{...existing,repeated:true});
          let inputs;
          try { inputs=prepareDocumentImport(body,{companies:scopedRecords('companies'),projects:scopedRecords('projects'),materials:materialLookup()}); }
          catch(error) { fail(error.message); }
          const validate=input=>{try{return validateDocument(input,null,username);}catch(error){fail(`单据分组“${input.source}”：${error.message}`);}};
          if(!committing){inputs.forEach(validate);return json(response,200,{count:inputs.length,line_count:body.rows.length,groups:inputs.map(x=>({source:x.source,date:x.date,party:x.party,line_count:x.lines.length}))});}
          let result;
          transaction(()=>{
            const created=inputs.map(input=>{const doc=validate(input);doc.import_batch_id=body.batch_id;doc.import_group=input.source;put('documents',doc);return doc;});
            result={id:body.batch_id,type:body.type,count:created.length,document_ids:created.map(d=>d.id),at:now()};
            put('import_batches',result);log('批量导入单据草稿',{batch_id:result.id,type:body.type,count:result.count,document_ids:result.document_ids},username);
          });
          return json(response,200,result);
        }
        const copyAction=/^\/api\/v1\/documents\/([^/]+)\/copy$/.exec(pathname);
        if(copyAction && request.method==='POST') {
          const original=get('documents',copyAction[1]);
          if(!owns(original) || !TYPES.has(original.type) || !['draft','posted'].includes(original.status))fail('该单据不能复制');
          let copy;
          transaction(()=>{
            copy=validateDocument({...original,id:undefined,status:'draft',date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),
              lines:original.lines.map(({line_id,...line})=>line)},null,username);
            copy.copied_from=original.id;
            put('documents',copy);
            log('复制单据生成草稿',{original_id:original.id,after:copy},username);
          });
          return json(response,200,copy);
        }
        if (pathname === '/api/v1/documents' && request.method === 'POST') {
          const body = await readBody(request); const old = body.id ? get('documents', body.id) : null;
          if (body.id && (!owns(old) || ['deleted', 'reversed'].includes(old.status))) fail('该单据不能直接修改');
          if (old?.count_id) fail('盘点生成的调整单不可单独修改');
          if(old)protectReturnSource(old);
          if (old && old.type !== body.type) fail('不能改变已有单据的类型');
          const doc = validateDocument(body, old, username);
          transaction(() => {
            const invoice=body.inline_invoice===undefined?old?.inline_invoice:body.inline_invoice;
            const key='document-invoice:'+doc.id,previous=get('finance_entries',key);
            if(invoice||old?.inline_invoice){
              if(!can(session,'finance'))denied('随单登记发票需要财务权限');
              if(!['purchase','sale'].includes(doc.type))fail('此单据不支持随单发票');
              if(!invoice){
                doc.inline_invoice=null;
                if(previous)put('finance_entries',{...previous,voided:true,revision:previous.revision+1});
                doc.inline_invoice=null;
              }else{
                const rate=dec(invoice.tax_rate),money=dec(invoice.amount);
                if(!text(invoice.number)||rate<0n||rate>dec('100')||money<=0n)fail('请填写发票号码、正数金额和0至100的税率');
                const filesBefore=(old?.inline_invoice?.attachments||[]).map(f=>get('invoice_attachments',f.id));
                let files;try{files=prepareInvoiceFiles(invoice.attachments,filesBefore);}catch(error){fail(error.message);}
                for(const file of files)put('invoice_attachments',{...file,document_id:doc.id});
                for(const file of filesBefore)if(!files.some(f=>f.id===file.id))remove('invoice_attachments',file.id);
                doc.inline_invoice={number:text(invoice.number,100),amount:str(money),tax_rate:str(rate),attachments:files.map(({data,document_id,invoice_id,...f})=>f)};
                if(doc.status==='posted')put('finance_entries',{id:key,sequence:previous?.sequence??Math.max(0,...all('finance_entries').map(r=>r.sequence||0))+1,number:previous?.number??'FP-'+doc.number,kind:'invoice',company_id:doc.company_id,project_id:doc.project_id,party:doc.party,date:doc.date,amount:str(money),invoice_side:doc.type,trade_id:doc.id,invoice_number:text(invoice.number,100),invoice_tax_rate:str(rate),invoice_net:str(roundDiv(money*100n*SCALE,100n*SCALE+rate)),invoice_tax:str(money-roundDiv(money*100n*SCALE,100n*SCALE+rate)),attachments:doc.inline_invoice.attachments,inline_document_id:doc.id,voided:false,revision:(previous?.revision??0)+1,updated_at:now()});
              }
            }
            put('documents', doc);checkFinancialLinks();updateLedger(username, doc.number);log(old?'直接修改单据':'新增单据',{before:old,after:doc},username);
          });
          return json(response, 200, doc);
        }
        if(pathname==='/api/v1/documents/batch'&&request.method==='POST'){
          const body=await readBody(request);
          if(!['post','delete','restore'].includes(body?.operation)||!Array.isArray(body.items)||
              !body.items.length||body.items.length>100||!/^[-a-f0-9]{36}$/i.test(body.request_id??''))fail('批量操作参数不正确');
          if(body.items.some(item=>!item||typeof item.id!=='string'||typeof item.updated_at!=='string'||typeof item.status!=='string'))fail('所选单据资料不完整，请刷新后重试');
          if(new Set(body.items.map(item=>item?.id)).size!==body.items.length)fail('同一张单据重复选择');
          const digest=crypto.createHash('sha256').update(JSON.stringify({operation:body.operation,items:body.items})).digest('hex');
          const result=transaction(()=>{
            const previous=get('document_batch_operations',body.request_id);
            if(previous){
              if(previous.digest!==digest)fail('批量请求编号重复，请刷新后重试');
              return {...previous,repeated:true};
            }
            const changes=[];
            for(const item of body.items){
              const old=get('documents',item?.id); if(old?.inline_invoice&&body.operation==='post')fail('含发票的草稿请打开单据后过账');
              if(!owns(old)||(old.updated_at||'')!==item.updated_at||old.status!==item.status||(old.type==='transfer'&&old.revision!==item.revision))fail('所选单据已变更，请刷新后重新勾选');
              if(old.count_id||(!TYPES.has(old.type)&&!isReturn(old)&&old.type!=='transfer'))fail(`单据 ${old.number} 无法单独进行此批量操作`);
              if(old.type==='transfer'&&body.operation==='post')fail('调拨草稿请在调拨页面核对后过账');
              let doc;
              if(body.operation==='post'){
                if(old.status!=='draft')fail(`单据 ${old.number} 不是草稿`);
                doc={...old,...(isReturn(old)?prepareReturn({...old,status:'posted'},{old,documents:companyRecords('documents'),username}):validateDocument({...old,status:'posted'},old,username))};
                checkOpeningDate(doc.date);
              }else if(body.operation==='delete'){
                if(!['draft','posted'].includes(old.status))fail(`单据 ${old.number} 当前无法删除`);
                doc={...old,previous_status:old.status,status:'deleted',deleted_at:now(),updated_at:now()};
              }else{
                if(old.status!=='deleted')fail(`单据 ${old.number} 不在回收站`);
                doc={...old,status:old.previous_status??'draft',updated_at:now()};
                delete doc.deleted_at;
                if(doc.status==='posted')checkOpeningDate(doc.date);
              }
              if(isReturn(doc)&&body.operation!=='post')doc.revision=(old.revision??0)+1;
              if(doc.type==='transfer'){
                doc.revision=(old.revision??0)+1;
                put('transfer_drafts',{...get('transfer_drafts',doc.id),status:doc.status,revision:doc.revision});
              }
              put('documents',doc);
              changes.push({before:old,after:doc});
            }
            checkFinancialLinks();
            updateLedger(username,'批量'+body.operation);
            const record={id:body.request_id,digest,operation:body.operation,count:changes.length,at:now()};
            put('document_batch_operations',record);
            log({post:'批量草稿过账',delete:'批量删除单据至回收站',restore:'批量恢复单据'}[body.operation],{request_id:body.request_id,changes},username);
            return record;
          });
          return json(response,200,result);
        }
        const action = /^\/api\/v1\/documents\/([^/]+)\/(delete|restore|reverse)$/.exec(pathname);
        if (action && request.method === 'POST') {
          const doc = get('documents', action[1]); if (!owns(doc)) fail('单据不存在');
          if(doc.type==='transfer'&&options.enableTransferPosting!==true){
            const body=await readBody(request);
            if(body.revision!==doc.revision)fail('调拨单已变更，请刷新后重试');
          }
          if (doc.count_id) fail('盘点生成的调整单不可单独操作');
          if(isReturn(doc)&&action[2]==='reverse')fail('退回单据请使用删除到回收站；核对关联退款后可恢复');
          let replacement = null;
          transaction(() => {
            const before = structuredClone(doc);
            if (action[2] === 'delete') {
              if (doc.status === 'reversed' || doc.status === 'deleted') fail('该单据已冲销或删除');
              doc.previous_status = doc.status; doc.status = 'deleted'; doc.deleted_at = now();
            } else if (action[2] === 'restore') {
              if (doc.status !== 'deleted') fail('单据不在回收站');
              doc.status = doc.previous_status ?? 'draft'; delete doc.deleted_at;
              if(doc.status==='posted')checkOpeningDate(doc.date);
            } else {
              protectReturnSource(doc);
              if (doc.status !== 'posted') fail('只能冲销生效单据');
              doc.status = 'reversed';
              const reverse = { id: id(), at: now(), original_id: doc.id, original_number: doc.number,
                number: `CX-${doc.number}`, original_snapshot: before, reason: '冲销重开' };
              put('reversals', reverse);
              if (doc.type === 'transfer') {
                const originalDraft=get('transfer_drafts',doc.id);
                if(!originalDraft)fail('调拨原始资料不存在，无法重开');
                replacement={...originalDraft,id:id(),status:'draft',created_at:now(),updated_at:now(),created_by:username,related_original:doc.id};
                delete replacement.document_id;
                put('transfer_drafts',replacement);
              } else {
                replacement = validateDocument({ ...before, status: 'draft' }, null, username);
                replacement.related_original = doc.id;
                put('documents', replacement);
              }
              doc.reversal_id = reverse.id;
            }
            if(isReturn(doc))doc.revision=(before.revision??0)+1;
            if(doc.type==='transfer'){
              doc.revision=(before.revision??0)+1;
              const draft=get('transfer_drafts',doc.id);
              put('transfer_drafts',{...draft,status:doc.status,revision:doc.revision});
            }
            doc.updated_at = now(); put('documents', doc); checkFinancialLinks();
            updateLedger(username, `${action[2]}:${doc.number}`);
            log({ delete: '删除单据至回收站', restore: '恢复单据', reverse: '冲销并生成重开草稿' }[action[2]], { before, after: doc, replacement_id: replacement?.id }, username);
          });
          return json(response, 200, { document: doc, replacement });
        }
        if (pathname === '/api/v1/consumption') {
          const documents = new Map(scopedRecords('documents').map(doc=>[doc.id,doc]));
          const groups = new Map();
          for (const move of ledgerView().movements) {
            if (!['issue','issue_return'].includes(move.type)) continue;
            const doc = documents.get(move.document_id);
            if (!doc || doc.status !== 'posted') continue;
            if (url.searchParams.get('project') && move.project_id !== url.searchParams.get('project')) continue;
            if (url.searchParams.get('from') && move.date < url.searchParams.get('from')) continue;
            if (url.searchParams.get('to') && move.date > url.searchParams.get('to')) continue;
            if (url.searchParams.get('team') && !(doc.team ?? '').includes(url.searchParams.get('team'))) continue;
            const material = get('materials', move.material_id);
            const key = JSON.stringify([move.project_id,doc.team,doc.location,move.material_id,move.unit]);
            const row = groups.get(key) ?? { project_id:move.project_id, team:doc.team||'', location:doc.location||'',
              material_id:move.material_id, name:material?.name||'', spec:material?.spec||'', unit:move.unit,
              quantity:0n, known_cost:0n, pending_quantity:0n };
            row.quantity -= dec(move.quantity); row.known_cost += (move.type==='issue_return'?-1n:1n)*dec(move.known_cost); row.pending_quantity += dec(move.pending_quantity);
            groups.set(key,row);
          }
          const rows = [...groups.values()].map(row=>({...row,quantity:str(row.quantity),known_cost:str(row.known_cost),pending_quantity:str(row.pending_quantity)}));
          return json(response,200,{rows,total_cost:str([...groups.values()].reduce((sum,row)=>sum+row.known_cost,0n))});
        }
        if (pathname === '/api/v1/ledger') return json(response, 200, ledgerView());
        if (pathname === '/api/v1/audit') return json(response, 200, { operations: all('audit').sort((a, b) => b.at.localeCompare(a.at)).slice(0, 300), adjustments: all('cost_adjustments').reverse().slice(0, 300), reversals: all('reversals') });
        if (pathname === '/api/v1/backup' && request.method === 'GET') {
          const result = saveBackup('手动备份'); log('手动备份', { filename: result.filename }, username);
          response.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="backup-${account ? account.id+'-' : ''}${Date.now()}.jxc-backup.gz"` });
          return response.end(result.bytes);
        }
        if (pathname === '/api/v1/restore' && request.method === 'POST') {
          const bytes = await readBody(request, true); let value;
          try { value = JSON.parse(gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8')); }
          catch { fail('无法读取备份文件'); }
          if (value.format !== 'JXC_TRIAL_BACKUP' || value.version !== 1 || !value.tables) fail('备份版本或类型不匹配');
          if (account && (value.account_id ? value.account_id !== account.id : account.id !== 'gxsm')) fail('备份所属公司与当前账套不一致，请切换到对应账套恢复');
          for (const name of TABLES) if (!Array.isArray(value.tables[name])) fail('备份内容不完整');
          if (!value.tables.records.some(row => row.bucket === 'settings' && row.id === 'auth')) fail('备份缺少主管账户');
          const accountRecord = value.tables.records.find(row=>row.bucket==='settings'&&row.id==='company_account');
          if (accountRecord && JSON.parse(accountRecord.body).account_id !== account?.id) fail('备份账套标记不匹配');
          const before = saveBackup('恢复前备份');
          transaction(() => {
            for (const name of TABLES) {
              const columns = db.prepare(`PRAGMA table_info(${name})`).all().map(c => c.name);
              db.exec(`DELETE FROM ${name}`);
              const insert = db.prepare(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
              for (const row of value.tables[name]) insert.run(...columns.map(column => row[column] ?? null));
            }
            const schema = get('settings', 'schema');
            if (schema?.application !== 'project-materials-trial' || schema.version !== 1) fail('备份结构不兼容');
            if (account) ensureAccountCompany();
            updateLedger(username, '恢复备份');
            log('恢复备份', { backup_created_at: value.created_at, before_backup: before.filename }, username);
          });
          sessions.clear();
          return json(response, 200, { ok: true, message: options.getLoginAuth?'恢复完成，请使用系统主管账户重新登录':'恢复完成，请使用备份中的主管账户重新登录' }, { 'Set-Cookie': `${sessionCookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
        }
        return json(response, 404, { error: '接口不存在' });
      }
      if (request.method !== 'GET') return json(response, 405, { error: '不支持此操作' });
      const files = { '/': 'index.html', '/app.js': 'app.js', '/print-settings-ui.js':'print-settings-ui.js', '/returns-ui.js':'returns-ui.js', '/users-ui.js':'users-ui.js', '/machinery-ui.js':'machinery-ui.js', '/reports-ui.js':'reports-ui.js', '/style.css': 'style.css', '/entry.js': 'entry.js', '/navigation.js': 'navigation.js', '/workspace.js': 'workspace.js', '/document-import.js':'document-import.js', '/document-filter.js':'document-filter.js', '/document-totals.js':'document-totals.js', '/print.html':'print.html', '/print.js':'print.js', '/print.css':'print.css', '/three-part-print.js':'three-part-print.js' };
      const file = files[pathname];
      if (!file) return json(response, 404, { error: '页面不存在' });
      response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css; charset=utf-8' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      response.end(fs.readFileSync(path.join(root, 'app', 'public', file)));
    } catch (error) {
      if (error.userError || error.message?.includes('请输入数字') || error.message?.includes('基数')) return json(response, error.httpStatus??400, { error: error.message });
      console.error(new Date().toISOString(), error.message);
      return json(response, 500, { error: '操作未完成，数据已回滚。请检查输入或查看运行日志。' });
    }
  };
  const handler=(request,response)=>requestContext.run(user(request),()=>handleRequest(request,response));
  return { handler, db, payablesSnapshot, close() { if (!closed) { db.close(); closed = true; } } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const application = createCompanySuite(createApplication, { root: path.resolve(HERE, '..') });
  const server = http.createServer(application.handler);
  const port = Number(process.env.JXC_PORT || 18732);
  server.listen(port, '127.0.0.1', () => console.log(`建材进销存离线试用版 http://127.0.0.1:${port}`));
  const stop = () => server.close(() => { application.close(); process.exit(0); });
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}








