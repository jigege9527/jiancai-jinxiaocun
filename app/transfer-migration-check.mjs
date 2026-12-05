import { replay } from './core.mjs';
import { adaptTransferLedger } from './transfer-ledger-adapter.mjs';

// Compare the old posting-order ledger with the proposed business-date ledger
// before enabling transfer replay. An unresolved amount cannot be established
// as equivalent, so the migration must be reviewed rather than guessed.
export function checkTransferMigration(documents, materials) {
  const oldLedger = replay(documents, materials);
  const nextLedger = adaptTransferLedger(documents, materials);
  const nextMoves = new Map(nextLedger.movements.map(m => [m.id, m]));
  const nextStocks = new Map(nextLedger.stocks.map(s => [s.key, s]));
  const issues=[];
  for (const old of oldLedger.movements) {
    const next=nextMoves.get(old.id);
    if (!next) { issues.push({kind:'missing_movement',id:old.id,number:old.number}); continue; }
    if (old.cost_state!=='complete' || next.cost_state!=='complete') {
      issues.push({kind:'pending_cost',id:old.id,number:old.number}); continue;
    }
    if (old.quantity!==next.quantity || old.known_cost!==next.known_cost)
      issues.push({kind:'movement_changed',id:old.id,number:old.number,before:old.known_cost,after:next.known_cost});
  }
  for (const old of oldLedger.stocks) {
    const next=nextStocks.get(old.key);
    if (!next || old.quantity!==next.quantity || (old.cost_state==='complete' && next.cost_state==='complete' && old.cost!==next.cost))
      issues.push({kind:'stock_changed',id:old.key,before:old.cost,after:next?.cost??null});
  }
  return { safe:issues.length===0, issues };
}
