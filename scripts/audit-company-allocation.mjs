import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dec, str } from '../app/core.mjs';

// Read-only review. No account assignments or business records are changed.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const db=new DatabaseSync(path.join(root,'data','trial.sqlite'),{readOnly:true});
try {
  const records=b=>db.prepare('SELECT body FROM records WHERE bucket=?').all(b).map(r=>JSON.parse(r.body));
  const projects=new Map(records('projects').map(p=>[p.id,p.name]));
  const materials=records('materials');
  const edits=new Map(records('history_document_edits').map(e=>[e.id,e]));
  const docs=db.prepare('SELECT * FROM archive ORDER BY date,number').all().map(r=>({...JSON.parse(r.body),project_id:r.project_id,category_id:r.category_id,...edits.get(r.id)}));
  const groupOf=code=>['GC001','GC002'].includes(code)?code:String(code).replace(/-\d+$/,'');
  const definitions=[
    ['CH1B-GC','草海一标','钢材及配套材料'],['CH1B-ssl','草海一标','砂石料'],
    ['YLHSSL','新运粮河','砂石料'],['YLHQTCL','新运粮河','其他材料'],['XYLHLXHG','新运粮河','螺旋焊管'],
    ['', '新运粮河','安全文明施工'],['永胜河','永胜河','项目材料'],['NKWLY','农垦','防火门、卷帘门等'],
    ['ZYYLXCL','云南省中医院','零星材料'],['YDST','云南大学呈贡校区','食堂零星材料'],
    ['GC001','云南大学呈贡校区','钢材'],['GC002','云南大学呈贡校区','钢材'],
    ['WHCT','武汉长投生态中心','管材（铸铁管、塑料管等）'],['HHXZZTG','斗南花卉小镇','管材（铸铁管、塑料管等）'],
  ];
  const groups=definitions.map(([code,project,label],i)=>({n:i+1,code,project,label,materials:materials.filter(m=>groupOf(m.code)===code),purchase:new Set(),sale:new Set(),pGross:0n,sGross:0n,missing:0}));
  const lookup=new Map(groups.filter(g=>g.code).map(g=>[g.code,g]));
  const mixed=[];
  for(const doc of docs){
    const codes=new Set();
    for(const line of doc.lines){
      const code=groupOf(line.code),g=lookup.get(code);
      if(!g)throw new Error('未列出的材料编号组：'+line.code);
      codes.add(code);g[doc.kind].add(doc.id);
      if(line.gross===null||line.gross===undefined||line.gross==='')g.missing++;
      else g[doc.kind==='purchase'?'pGross':'sGross']+=dec(line.gross);
    }
    if(codes.size>1)mixed.push({doc,codes:[...codes]});
  }
  const table=(headers,rows)=>'| '+headers.join(' | ')+' |\n| '+headers.map(()=> '---').join(' | ')+' |\n'+rows.map(r=>'| '+r.join(' | ')+' |').join('\n');
  const money=v=>Number(str(v)).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const fullProject=g=>g.materials[0]?projects.get(g.materials[0].project_id):'云南建投一公司新运粮河项目';
  const lines=[
    '# 商贸业务归属待确认清单',
    '',
    '原账套名称为亘旭，但实际混有亘旭和雄程业务。以下只整理待确认归属，未移动或重新认定业务。署舜保持空账套。',
    '',
    `现有材料 ${materials.length} 项，采购 ${docs.filter(d=>d.kind==='purchase').length} 张，销售 ${docs.filter(d=>d.kind==='sale').length} 张。`,
    '',
    '请按编号填写归属“云南亘旭商贸”或“云南雄程商贸”。同组如果也混有两家公司，可标“混合”，再逐笔确认。',
    '',
    table(['序号','核算项目','材料业务','编号组','材料档案数','涉及采购单','涉及销售单','归属公司'],groups.map(g=>[g.n,fullProject(g),g.label,g.code||'暂无对应材料编号',g.materials.length,g.purchase.size,g.sale.size,'待确认'])),
    '',
    '采购、销售张数按本组出现的材料统计，同一张混合单可能同时计入两组，不能直接合计这两列。没有单据的组表示本次导入没有该组购销业务，不代表实际从未经营。材料大类沿用之前确认结果。',
    '',
    '## 金额参考',
    '',
    '金额单位为元，按导入单据明细的含税金额汇总，仅用于识别业务范围。保留真实零金额；这些数字不是库存余额、公司利润或待收付款余额。',
    '',
    table(['序号','编号组','采购明细含税金额','销售明细含税金额'],groups.map(g=>[g.n,g.code||'安全文明施工',money(g.pGross),money(g.sGross)])),
    '',
    '## 混合编号单据',
    '',
    table(['类型','单号','单据所属项目','涉及编号组'],mixed.map(({doc,codes})=>[doc.kind==='purchase'?'采购':'销售',doc.number,projects.get(doc.project_id)||doc.legacy_store_name,codes.join('、')])),
    '',
    '其中 7 张云大项目单据引用了 YLHQTCL-034“红油漆”（该行含税金额均为 0）。另外 1 张云大销售单同时含 YDST 和 GC002。先确认业务主体；若混合组分属不同公司，需进一步确认整单归属或拆分明细，不能只按编号整单搬移。',
    '',
    '## 财务单据待确认范围',
    '',
    '财务导出未提供逐笔项目、材料或购销核销关系，不能仅凭往来单位名称自动确定公司。项目类收款可在业务归属确认后再核对，供应商付款、运输费用、其他收入及会计凭证仍需单独确认。',
    '',
  ];
  const finance=db.prepare('SELECT body FROM finance').all().map(r=>{const d=JSON.parse(r.body);return {...d,...edits.get('finance:'+d.id)};});
  const counterparties=new Map();
  for(const row of finance){const k=row.party||'未填写往来单位';const g=counterparties.get(k)||{count:0,types:new Map()};g.count++;g.types.set(row.type,(g.types.get(row.type)||0)+1);counterparties.set(k,g);}
  lines.push(table(['往来单位／对象','单据数量','类型'],[...counterparties].map(([name,g])=>[name,g.count,[...g.types].map(([type,count])=>type.replace('财务-','')+' '+count+' 张').join('、')])),'',`财务单据合计 ${finance.length} 张。其中 45 张会计凭证未填写往来单位，货拉拉费用单 35 张，需另行确认所属公司。`,'');
  const output=path.join(root,'reports','商贸业务归属待确认-2026-11-19.md');
  fs.writeFileSync(output,lines.join('\n'));
  console.log(JSON.stringify({materials:materials.length,documents:docs.length,finance:finance.length,groups:groups.length,mixed:mixed.length,report:output}));
}finally{db.close();}
