export const threePartCompany = {
  name: '云南亘旭商贸有限责任公司',
  address: '云南省昆明市官渡区广福路银海樱花语A1地块A幢3层310室',
  phone: '18184832343',
};

const escape = value => String(value ?? '').replace(/[&<>"']/g,
  char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const fields = ['name', 'spec', 'unit', 'quantity', 'remark'];
const rowsPerPage = 3;

// Keep wrapped cells within the height of one printed row; spill long text into continuation rows.
function cellParts(value) {
  const parts = [];
  let line = '', width = 0;
  for (const char of String(value ?? '').replace(/\r\n?/g,'\n')) {
    const size = char.codePointAt(0) > 255 ? 2 : 1;
    if (char === '\n' || width + size > 19) {
      parts.push(line);
      line = '';
      width = 0;
    }
    if (char !== '\n') {
      line += char;
      width += size;
    }
  }
  parts.push(line);
  const chunks = [];
  for (let index=0;index<parts.length;index+=2) chunks.push(parts.slice(index,index+2).join('\n'));
  return chunks;
}

function quantityText(lines) {
  const units = new Map();
  for (const line of lines) {
    const match = /^([+-]?)(\d*)(?:\.(\d+))?$/.exec(String(line.quantity ?? '').trim());
    if (!match || (!match[2] && !match[3])) continue;
    const [,sign,whole,fraction=''] = match;
    const unit = line.unit || '';
    const item = units.get(unit) || { digits: 0, amount: 0n };
    const digits = Math.max(item.digits,fraction.length);
    const scaled = BigInt((whole || '0')+fraction.padEnd(digits,'0'));
    const amount = item.amount * 10n ** BigInt(digits-item.digits) + (sign==='-'?-scaled:scaled);
    units.set(unit,{digits,amount});
  }
  return [...units].map(([unit,{digits,amount}]) => {
    const sign=amount<0n?'-':'';
    const absolute=(amount<0n?-amount:amount).toString().padStart(digits+1,'0');
    const fraction=digits?absolute.slice(-digits).replace(/0+$/,''):'';
    const whole=digits?absolute.slice(0,-digits):absolute;
    return sign+whole+(fraction?'.'+fraction:'')+(units.size>1&&unit?' '+unit:'');
  }).join('\n');
}

export function renderThreePartPrint(doc,data,settings) {
  const historical=Boolean(doc.kind);
  const sale=(doc.kind||doc.type)==='sale';
  const title=sale?'销售出库单':'采购入库单';
  const partyLabel=sale?'购买单位':'供货单位';
  const party=historical&&sale&&!doc.revision?doc.buyer||doc.party:doc.party;
  const status=historical?(settings.original?'历史导入 · 原始导出':'历史导入')
    :({draft:'草稿 · 未过账',deleted:'已删除',reversed:'已冲销'})[doc.status]||'';
  const lines=doc.lines.map(line=>{
    const material=historical?{}:data.materials.find(item=>item.id===line.material_id)||{};
    return {...line,name:line.name??material.name,spec:line.spec??material.spec,
      remark:line.remark??line.raw?.['明细备注']};
  });
  const printable=lines.flatMap((line,index)=>{
    const cells=fields.map(key=>cellParts(line[key]));
    return Array.from({length:Math.max(...cells.map(cell=>cell.length))},(_,part)=>({
      number:part?'续':index+1, source:part?null:line, values:cells.map(cell=>cell[part]||''),
    }));
  });
  const pages=Math.max(1,Math.ceil(printable.length/rowsPerPage));
  const sameUnit=new Set(lines.map(line=>line.unit||'')).size<=1;
  const labelSale=sale?'客户':'供货方';
  const date=historical||!doc.created_at?String(doc.date??'').slice(0,10)
    :new Date(doc.created_at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  return Array.from({length:pages},(_,page)=>{
    const rows=printable.slice(page*rowsPerPage,(page+1)*rowsPerPage);
    const grand=pages===1||(page===pages-1&&sameUnit);
    const total=quantityText(grand?lines:rows.map(row=>row.source).filter(Boolean));
    const body=rows.map(row=>`<tr><td>${row.number}</td>${row.values.map(cell=>`<td><div>${escape(cell)}</div></td>`).join('')}</tr>`).join('');
    return `<article class="sheet tri-page">
      <h1 class="tri-title">${escape(settings.company)}${title}</h1>
      <div class="tri-head">
        <div>${partyLabel}：${escape(party)}</div>
        <div>单据编号：${escape(doc.number)}</div>
        <div>录单时间：${escape(date)}</div>
      </div>
      <div class="tri-legend"><span>${status}</span><span>白：存根　红：${labelSale}　黄：财务</span></div>
      <table class="tri-grid"><thead><tr>${['行号','商品名称','规格','单位','数量','明细备注'].map(label=>`<th>${label}</th>`).join('')}</tr></thead>
      <tbody>${body}</tbody><tfoot><tr><td>${grand?'合计':'本页小计'}</td><td></td><td></td><td></td><td>${escape(total)}</td><td></td></tr></tfoot></table>
      <div class="tri-footer">
        <div><div>制单人：${escape(settings.maker)}</div><div>地址：${escape(settings.address)}</div><div>联系电话：${escape(settings.phone)}</div></div>
        <div class="tri-sign"><div>收货人签字：</div><div>收货日期：</div></div>
      </div>
      <div class="tri-page-number">${page+1}/${pages}</div>
    </article>`;
  }).join('');
}

// Capture the same line wrapping, positions and grid shown in the browser preview.
export function captureThreePartPages(preview) {
  const mm = pixels => Math.round(pixels * 25.4 / 96 * 1000) / 1000;
  return [...preview.querySelectorAll('.tri-page')].map(page => {
    const bounds = page.getBoundingClientRect();
    const box = rect => ({
      x: mm(rect.left - bounds.left), y: mm(rect.top - bounds.top),
      w: mm(rect.width), h: mm(rect.height),
    });
    const cells = [...page.querySelectorAll('.tri-grid th,.tri-grid td')].map(cell => box(cell.getBoundingClientRect()));
    const text = [];
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim()) continue;
      const style = getComputedStyle(node.parentElement);
      const size = mm(Number.parseFloat(style.fontSize)), bold = Number(style.fontWeight) >= 600;
      let end = 0, runStart = 0, rowTop;
      const emit = stop => {
        if (stop <= runStart) return;
        range.setStart(node,runStart);
        range.setEnd(node,stop);
        const value = node.data.slice(runStart,stop);
        const rect = box(range.getBoundingClientRect());
        if (value.trim() && rect.w > 0 && rect.h > 0) text.push({ ...rect, value, size, bold });
      };
      for (const character of node.data) {
        const start = end;
        end += character.length;
        range.setStart(node,start);
        range.setEnd(node,end);
        const rect = range.getBoundingClientRect();
        if (character === '\n') {
          emit(start);
          runStart = end;
          rowTop = undefined;
        } else if (rect.height > 0) {
          if (rowTop !== undefined && Math.abs(rect.top-rowTop) > 0.5) {
            emit(start);
            runStart = start;
          }
          rowTop = rect.top;
        }
      }
      emit(end);
    }
    return { cells, text };
  });
}
