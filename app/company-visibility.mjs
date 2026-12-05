export function belongsToCompany(record, account, companyIds) {
  if (!record) return false;
  if (!account) return true;
  if (record.allocation_status === 'pending') return false;
  const assigned = record.company_allocation?.account_id;
  if (assigned && assigned !== account.id) return false;
  if (record.company_id && !companyIds.has(record.company_id)) return false;
  return true;
}

export function relatedDirectory(parties, { account, companyIds, split, records, stores }) {
  const visible = parties.filter(party => belongsToCompany(party, account, companyIds));
  if (!account || !split) return visible;
  const names = new Set(records.map(record => record.party).filter(Boolean));
  const ids = new Set(records.map(record => record.party_id).filter(Boolean));
  const storeNames = new Set(stores.map(store => store.name));
  return visible.filter(party => companyIds.has(party.company_id) || names.has(party.name) || ids.has(party.id) || storeNames.has(party.name));
}

export function relatedCategories(categories, records, ids, account, companyIds, split) {
  if (!account || !split) return categories;
  const used = new Set(records.flatMap(ids).filter(Boolean));
  return categories.filter(category => belongsToCompany(category, account, companyIds) &&
    (used.has(category.id) || companyIds.has(category.company_id)));
}
