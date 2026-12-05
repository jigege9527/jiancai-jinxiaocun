export const SCALE = 100000000n;

export function dec(value) {
  const text = String(value ?? '').trim();
  if (!/^-?\d+(?:\.\d{1,8})?$/.test(text)) throw new Error('请输入数字，小数最多 8 位');
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = text.replace(/^-/, '').split('.');
  return (negative ? -1n : 1n) * (BigInt(whole) * SCALE + BigInt(fraction.padEnd(8, '0')));
}

export function str(value) {
  const sign = value < 0n ? '-' : '';
  const n = value < 0n ? -value : value;
  const fraction = String(n % SCALE).padStart(8, '0').replace(/0+$/, '');
  return sign + n / SCALE + (fraction ? '.' + fraction : '');
}

export function roundDiv(numerator, denominator) {
  if (denominator === 0n) throw new Error('计算基数不能为零');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const value = (n + d / 2n) / d;
  return negative ? -value : value;
}

export function multiply(a, b) { return roundDiv(a * b, SCALE); }

export function amount(quantity, netPrice, taxRate) {
  const net = multiply(dec(quantity), dec(netPrice));
  const tax = roundDiv(net * dec(taxRate), SCALE * 100n);
  return { net: str(net), tax: str(tax), gross: str(net + tax) };
}

// Trial ledger only. Historical archive rows never participate in this replay.
// Incoming stock first resolves earlier shortages; remaining stock uses moving average.
export function replay(documents, materials) {
  const lookup = new Map(materials.map(item => [item.id, item]));
  const stocks = new Map();
  const movements = [];
  const documentLookup = new Map(documents.map(doc=>[doc.id,doc]));
  const returned = new Map();
  for (const doc of [...documents].sort((a, b) => (a.posted_sequence ?? a.sequence) - (b.posted_sequence ?? b.sequence))) {
    if (doc.status !== 'posted' || !['opening', 'purchase', 'sale', 'issue', 'other_in', 'other_out','purchase_return','sale_return','issue_return'].includes(doc.type)) continue;
    const returning=['purchase_return','sale_return','issue_return'].includes(doc.type);
    const incoming=['opening','purchase','other_in','sale_return','issue_return'].includes(doc.type);
    doc.lines.forEach((line, index) => {
      const material = lookup.get(line.material_id);
      if (!material) throw new Error('找不到材料资料');
      if (material.project_id !== doc.project_id) throw new Error('材料与项目不一致');
      const quantity = returning ? dec(line.stock_quantity) : multiply(dec(line.quantity), dec(line.factor));
      if (quantity <= 0n) throw new Error('库存折算数量必须大于零');
      let originalMove, returnedBefore, returnKey;
      if(returning){
        const original=documentLookup.get(doc.return_original_id),lineIndex=original?.lines.findIndex(row=>row.line_id===line.return_line_id);
        const sourceLine=original?.lines[lineIndex];
        originalMove=movements.find(move=>move.document_id===original?.id&&move.id===`${original.id}:${lineIndex}`);
        if(!originalMove||original.type!=={purchase_return:'purchase',sale_return:'sale',issue_return:'issue'}[doc.type]||
            original.company_id!==doc.company_id||original.project_id!==doc.project_id||original.warehouse_id!==doc.warehouse_id||sourceLine.material_id!==line.material_id)
          throw Object.assign(new Error('退回单据必须关联同公司、项目、仓库和材料的已过账原单'),{userError:true});
        returnKey=originalMove.id;returnedBefore=returned.get(returnKey)||{quantity:0n,cost:0n};
        const full=dec(originalMove.quantity)<0n?-dec(originalMove.quantity):dec(originalMove.quantity);
        if(returnedBefore.quantity+quantity>full)throw Object.assign(new Error('累计退回库存数量超过原单'),{userError:true});
      }
      const key = `${doc.company_id}|${doc.project_id}|${doc.warehouse_id}|${material.id}`;
      if (!stocks.has(key)) stocks.set(key, {
        key, company_id: doc.company_id, project_id: doc.project_id,
        warehouse_id: doc.warehouse_id, material_id: material.id,
        quantity: 0n, cost: 0n, pending: [],
      });
      const stock = stocks.get(key);
      const move = {
        id: `${doc.id}:${index}`, document_id: doc.id, number: doc.number, date: doc.date,
        type: doc.type, material_id: material.id, project_id: doc.project_id,
        company_id: doc.company_id, unit: material.unit,
        quantity: str(incoming ? quantity : -quantity),
        known_cost: 0n, pending_quantity: 0n,
      };
      if (incoming) {
        const pricingQuantity = multiply(dec(line.quantity), dec(line.pricing_factor ?? '1'));
        let incomingCost = line.net !== undefined ? dec(line.net) : multiply(pricingQuantity, dec(line.net_price));
        if(returning){
          if(originalMove.pending_quantity>0n)throw Object.assign(new Error('原出库单成本待核算，请先补齐入库成本再退货或退料'),{userError:true});
          const full=-dec(originalMove.quantity),returnedQuantity=returnedBefore.quantity+quantity;
          incomingCost=(returnedQuantity===full?originalMove.known_cost:roundDiv(originalMove.known_cost*returnedQuantity,full))-returnedBefore.cost;
          returned.set(returnKey,{quantity:returnedQuantity,cost:returnedBefore.cost+incomingCost});
        }
        let remainingQuantity = quantity;
        let remainingCost = incomingCost;
        while (remainingQuantity > 0n && stock.pending.length) {
          const previous = stock.pending[0];
          const take = previous.pending_quantity < remainingQuantity ? previous.pending_quantity : remainingQuantity;
          const allocated = take === remainingQuantity ? remainingCost
            : roundDiv(remainingCost * take, remainingQuantity);
          previous.known_cost += allocated;
          previous.pending_quantity -= take;
          remainingQuantity -= take;
          remainingCost -= allocated;
          if (previous.pending_quantity === 0n) stock.pending.shift();
        }
        stock.quantity += quantity;
        stock.cost += remainingCost;
        move.known_cost = incomingCost;
      } else {
        const available = stock.quantity > 0n ? stock.quantity : 0n;
        const take = quantity < available ? quantity : available;
        const known = take === available && available > 0n ? stock.cost
          : available > 0n ? roundDiv(stock.cost * take, available) : 0n;
        stock.cost -= known;
        stock.quantity -= quantity;
        move.known_cost = known;
        move.pending_quantity = quantity - take;
        if (move.pending_quantity > 0n) stock.pending.push(move);
        if(returning)returned.set(returnKey,{quantity:returnedBefore.quantity+quantity,cost:0n});
      }
      movements.push(move);
    });
  }
  return {
    stocks: [...stocks.values()].map(stock => ({
      key: stock.key, company_id: stock.company_id, project_id: stock.project_id,
      warehouse_id: stock.warehouse_id, material_id: stock.material_id,
      quantity: str(stock.quantity), cost: str(stock.cost),
      average_cost: stock.quantity > 0n ? str(roundDiv(stock.cost * SCALE, stock.quantity)) : null,
      pending_quantity: str(stock.pending.reduce((sum, item) => sum + item.pending_quantity, 0n)),
      cost_state: stock.pending.length ? 'pending' : 'complete',
    })),
    movements: movements.map(move => ({ ...move, known_cost: str(move.known_cost),
      pending_quantity: str(move.pending_quantity),
      cost_state: move.pending_quantity > 0n ? 'pending' : 'complete',
    })),
  };
}
