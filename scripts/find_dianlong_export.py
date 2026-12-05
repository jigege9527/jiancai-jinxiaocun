import json, zipfile
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
path=Path(r'C:\Users\猛货\Desktop\进销存\采购单据查询-2026-10-21-142437.xlsx')
docs=[]
with zipfile.ZipFile(path) as z:
 strings=[]
 if 'xl/sharedStrings.xml' in z.namelist():
  strings=[''.join(t.text or '' for t in x.findall('.//s:t',ns)) for x in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('s:si',ns)]
 root=ET.fromstring(z.read('xl/worksheets/sheet1.xml'))
 current=None
 for r in root.findall('.//s:sheetData/s:row',ns):
  row=[None]*40
  for c in r.findall('s:c',ns):
   col=0
   for a in ''.join(a for a in c.get('r') if a.isalpha()): col=col*26+ord(a)-64
   v=c.find('s:v',ns)
   value=v.text if v is not None else ''.join(t.text or '' for t in c.findall('.//s:t',ns))
   if c.get('t')=='s': value=strings[int(value)]
   if col<=len(row): row[col-1]=value
  if row[2] and row[2] != '单据编号':
   current={'number':row[2],'party':row[6],'store':row[7],'project':row[9],'gross':row[11],'codes':[]}
   docs.append(current)
  if current and row[15]: current['codes'].append(row[15])
matches=[d for d in docs if '滇龙' in str(d['party']) or '滇隆' in str(d['party'])]
flowers=[d for d in docs if '花卉' in str(d['project']) or any(c.startswith('HHXZ') for c in d['codes'])]
print(json.dumps({'total':len(docs),'supplier_count':len(matches),'supplier_projects':dict(Counter(d['project'] for d in matches)),'flower_purchase_count':len(flowers),'flower_suppliers':dict(Counter(d['party'] for d in flowers))},ensure_ascii=False))


