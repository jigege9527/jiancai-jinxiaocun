import { dec, roundDiv, SCALE, str } from './core.mjs';
import { previewTransferLedger } from './transfer-preview.mjs';

// Compatibility layer for isolated testing. It must not be used for posting
// until the database and UI handle unknown values and linked operations.
export function adaptTransferLedger(documents, materials) {
  const result = previewTransferLedger(documents, materials);
  const materialById = new Map(materials.map(item => [item.id, item]));
  const stockByPool = new Map(result.stocks.map(stock => [stock.pool, stock]));
  const warehousesByPool = new Map();
  for (const row of result.warehouses) {
    const rows = warehousesByPool.get(row.pool) ?? [];
    rows.push(row);
    warehousesByPool.set(row.pool, rows);
  }
  // Cost belongs to the project pool, not to an individual warehouse. Until
  // the UI can display a separate project total, reject ambiguous breakdowns.
  if ([...warehousesByPool.values()].some(rows => rows.length !== 1))
    throw new Error('多仓项目成本汇总尚未适配，不能按仓库展示成本');
  const stocks = result.warehouses.map(row => {
    const [company_id, project_id, material_id] = JSON.parse(row.pool);
    const stock = stockByPool.get(row.pool);
    const quantity = dec(row.quantity);
    const complete = stock.state === 'complete';
    return {
      key: `${company_id}|${project_id}|${row.warehouse}|${material_id}`,
      company_id, project_id, warehouse_id: row.warehouse, material_id,
      quantity: row.quantity, cost: complete ? stock.cost : null,
      average_cost: complete && quantity > 0n ? str(roundDiv(dec(stock.cost) * SCALE, quantity)) : null,
      pending_quantity: stock.shortage_quantity,
      cost_state: stock.state,
    };
  });
  const metadata = new Map();
  for (const doc of documents) {
    if (doc.status !== 'posted') continue;
    for (const [index, line] of doc.lines.entries()) {
      const base = `${doc.id}:${index}`;
      const add = (key, materialId, projectId) => metadata.set(key, {
        document_id: doc.id, number: doc.number, date: doc.date, type: doc.type,
        material_id: materialId, project_id: projectId, company_id: doc.company_id,
        unit: materialById.get(materialId)?.unit ?? '',
      });
      if (doc.type === 'transfer') {
        add(`${base}:out`, line.material_id, doc.project_id);
        add(`${base}:in`, line.target_material_id, doc.target_project_id);
      } else add(base, line.material_id, doc.project_id);
    }
  }
  const movements = result.movements.map(move => ({
    id: move.id, ...metadata.get(move.id), warehouse_id: move.warehouse,
    quantity: move.quantity,
    known_cost: move.state === 'complete' ? move.cost : (move.known_cost ?? null),
    // An unresolved upstream allocation has no reliable quantity to report.
    pending_quantity: move.state === 'complete' ? '0' : null,
    cost_state: move.state,
  }));
  return { stocks, movements };
}
