import { randomUUID } from 'node:crypto';

export const partyRoles = ['customer', 'supplier'];
export const partyFields = ['contact', 'phone', 'mobile', 'email', 'address', 'tax_id', 'bank', 'bank_account', 'remark'];
const clean = value => String(value ?? '').trim();
const invalid = message => { throw Object.assign(new Error(message), { userError: true }); };

export function validatePartyCategory(input, categories, previous = null) {
  const name = clean(input.name);
  if (!name || name.length > 100) invalid('请填写 1 至 100 字的分类名称');
  const role = previous?.role ?? input.role;
  if (!partyRoles.includes(role)) invalid('请选择客户或供应商');
  if (categories.some(row => row.role === role && row.id !== previous?.id && row.name === name)) invalid('该一级分类下已有同名二级分类');
  return { id: previous?.id ?? randomUUID(), role, name };
}

export function validateParty(input, parties, categories, previous = null) {
  const code = clean(input.code), name = clean(input.name);
  if (!code || code.length > 100 || !name || name.length > 300) invalid('请填写单位编号和全称（编号最多 100 字，全称最多 300 字）');
  if (parties.some(row => row.id !== previous?.id && row.code.toLowerCase() === code.toLowerCase())) invalid('单位编号已存在');
  if (!Array.isArray(input.roles) || !input.roles.length || input.roles.some(role => !partyRoles.includes(role))) invalid('请勾选客户或供应商，可同时选择');
  const roles = partyRoles.filter(role => input.roles.includes(role));
  const category_ids = {};
  for (const role of roles) {
    const categoryId = input.category_ids?.[role];
    if (!categoryId) continue;
    if (!categories.some(row => row.role === role && row.id === categoryId)) invalid('请选择对应合作类型下的二级分类');
    category_ids[role] = categoryId;
  }
  return { id: previous?.id ?? randomUUID(), code, name, roles, category_ids, active: input.active !== false,
    ...Object.fromEntries(partyFields.map(field => [field, clean(input[field]).slice(0, 1000)])) };
}

export function importPartyDirectory(db, rows) {
  if (!Array.isArray(rows) || !rows.length) invalid('未读到往来单位明细');
  const load = bucket => db.prepare('SELECT body FROM records WHERE bucket=?').all(bucket).map(row => JSON.parse(row.body));
  const insert = db.prepare('INSERT INTO records(bucket,id,body) VALUES (?,?,?)');
  const add = (bucket, row) => insert.run(bucket, row.id, JSON.stringify(row));
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  try {
    const parties = load('party_directory'), categories = load('party_categories');
    const codes = new Set();
    let imported = 0, skipped = 0, newCategories = 0;
    for (const row of rows) {
      const code = clean(row.code).toLowerCase(), role = row.roles?.[0];
      if (codes.has(code)) invalid('源表有重复的单位编号');
      codes.add(code);
      let category = categories.find(item => item.role === role && item.name === clean(row.category));
      if (clean(row.category) && !category) {
        category = validatePartyCategory({ role, name: row.category }, categories);
        add('party_categories', category);
        categories.push(category);
        newCategories++;
      }
      const existing = parties.find(item => item.code.toLowerCase() === code);
      if (existing) {
        if (existing.name !== clean(row.name) || !existing.roles.includes(role) ||
            (existing.category_ids[role] || '') !== (category?.id || '')) invalid(`单位编号 ${row.code} 对应的档案或分类已有不同内容`);
        skipped++;
        continue;
      }
      const party = validateParty({ ...row, category_ids: category ? { [role]: category.id } : {} }, parties, categories);
      add('party_directory', party);
      parties.push(party);
      imported++;
    }
    if (imported) {
      const event = { id: randomUUID(), at: new Date().toISOString(), username: '本机导入', action: '导入客户供应商', imported, newCategories };
      add('audit', event);
    }
    db.exec('COMMIT');
    return { imported, skipped, newCategories };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
