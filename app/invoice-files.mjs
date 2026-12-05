import { createHash, randomUUID } from 'node:crypto';
export function prepareInvoiceFiles(input,oldFiles=[]){
  if(input===undefined)return oldFiles;
  if(!Array.isArray(input)||input.length>4)throw new Error('每张发票最多上传 4 个附件');
  return input.map(file=>{
    if(file?.id){const old=oldFiles.find(f=>f.id===file.id);if(!old)throw new Error('附件不属于本张发票');return old;}
    if(typeof file?.data!=='string'||!file.data||!/^[A-Za-z0-9+/]*={0,2}$/.test(file.data))throw new Error('附件内容不正确');
    const bytes=Buffer.from(file.data,'base64');
    if(!bytes.length||bytes.length>5*1024*1024)throw new Error('单个附件不能超过 5 MB');
    const pdf=bytes.subarray(0,5).toString()==='%PDF-',png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),jpg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
    if(!pdf&&!png&&!jpg)throw new Error('附件只支持 PDF、PNG、JPG');
    const name=String(file.name??'发票附件').replace(/[\x00-\x1f/\\]/g,'_').slice(0,150);
    return {id:randomUUID(),name,size:bytes.length,mime:pdf?'application/pdf':png?'image/png':'image/jpeg',sha256:createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')};
  });
}
