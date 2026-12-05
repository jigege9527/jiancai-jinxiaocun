const contains = (value, query) => String(value ?? '').toLowerCase().includes(query);

export function filterDocuments(documents, filters, materials = []) {
  const byId = new Map(materials.map(item => [item.id, item]));
  const number = (filters.number || '').trim().toLowerCase();
  const party = (filters.party || '').trim().toLowerCase();
  const material = (filters.material || '').trim().toLowerCase();
  const store = (filters.store || '').trim().toLowerCase();
  return documents.filter(doc => {
    const day = doc.date?.slice(0, 10);
    if ((filters.from && (!day || day < filters.from)) ||
        (filters.to && (!day || day > filters.to))) return false;
    if (filters.project && doc.project_id !== filters.project && doc.target_project_id !== filters.project) return false;
    if (filters.company && doc.company_id !== filters.company) return false;
    if (filters.status && doc.status !== filters.status) return false;
    if (filters.origin && (doc.status === 'historical' ? 'history' : 'local') !== filters.origin) return false;
    if (filters.type && doc.type !== filters.type) return false;
    if (number && !contains(doc.number, number)) return false;
    if (party && ![doc.party, doc.buyer, doc.team].some(value => contains(value, party))) return false;
    if (store && ![doc.source_group, doc.source_store, doc.legacy_store_code, doc.legacy_store_name]
      .some(value => contains(value, store))) return false;
    if (material && !(doc.lines || []).some(line => {
      const previous = byId.get(line.material_id);
      return [line.code || previous?.code, line.name || previous?.name, line.spec || previous?.spec]
        .some(value => contains(value, material));
    })) return false;
    if (filters.settlement) {
      const amount = doc.outstanding;
      if (amount == null || String(amount).trim() === '' || !Number.isFinite(Number(amount))) return false;
      if ((Number(amount) === 0) !== (filters.settlement === 'settled')) return false;
    }
    return true;
  });
}
