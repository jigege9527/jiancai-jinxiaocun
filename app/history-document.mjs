const lineText = ['code', 'name', 'spec', 'unit', 'remark'];
const lineNumbers = ['quantity', 'net_price', 'tax_rate', 'net', 'tax', 'gross'];
const numberLabels = {
  quantity: '数量', net_price: '不含税单价', tax_rate: '税率', net: '不含税金额',
  tax: '税额', gross: '含税金额', paid: '已收付金额', outstanding: '待收付金额',
  amount: '单据金额', assigned: '已分配金额', unassigned: '未分配金额',
};

export function historyDocumentSummary(original, edit) {
  const current = { ...original, ...edit };
  const { id } = original;
  const { kind, number, date, party, project_id, company_id, gross, outstanding,
    source_group, source_store, legacy_store_code, legacy_store_name, lines } = current;
  if (kind === 'finance') return {
    id, number, date, party, project_id, company_id, gross: current.amount, type: kind,
    status: 'historical', document_label: current.type, allocation_status: current.allocation_status,
  };
  return {
    id, number, date, party, project_id, company_id, gross, outstanding, type: kind,
    status: 'historical', source_group, source_store, legacy_store_code, legacy_store_name,
    lines: lines.map(({ code, name, spec }) => ({ code, name, spec })),
  };
}

export function validateHistoryEdit(input, current, lookup, fail) {
  const date = input.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.test(date)) {
    fail('请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss 格式填写日期');
  }
  const day = date.slice(0, 10);
  const parsed = new Date(day);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) fail('业务日期无效');

  function string(value, label, limit) {
    if (value == null) return '';
    if (typeof value !== 'string' || value.length > limit) fail(`${label}最多填写 ${limit} 字`);
    return value.trim();
  }
  function numeric(value, key, labelPrefix = '') {
    const label = labelPrefix + numberLabels[key];
    const number = string(value, label, 64);
    if (!number) return null;
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(number)) fail(`${label}请输入数字`);
    return number;
  }
  function reference(bucket, key, label) {
    const value = string(input[key], label, 100) || null;
    if (value && value !== current[key] && !lookup(bucket, value)) fail(`请选择有效的${label}`);
    return value;
  }
  const header = {
    date: date.replace('T', ' '),
    party: string(input.party, '往来单位', 500),
    project_id: reference('projects', 'project_id', '项目'),
    company_id: reference('companies', 'company_id', '公司'),
    remark: string(input.remark, '备注', 2000),
  };
  if (current.kind === 'finance') return {
    ...header, amount: numeric(input.amount, 'amount'), assigned: numeric(input.assigned, 'assigned'),
    unassigned: numeric(input.unassigned, 'unassigned'),
  };
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 1000) {
    fail('历史单据需保留至少 1 行明细，最多 1000 行');
  }
  const lines = input.lines.map((row, index) => {
    const prefix = `第 ${index + 1} 行`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail(`${prefix}明细格式不正确`);
    const result = Object.fromEntries(lineText.map(key => [key, string(row[key], prefix + '材料资料', 500)]));
    if (!result.code && !result.name) fail(`${prefix}请填写商品编号或名称`);
    for (const key of lineNumbers) result[key] = numeric(row[key], key, prefix);
    return result;
  });
  return {
    ...header,
    gross: numeric(input.gross, 'gross'),
    paid: numeric(input.paid, 'paid'),
    outstanding: numeric(input.outstanding, 'outstanding'),
    lines,
  };
}
