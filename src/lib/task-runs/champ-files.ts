import type { Report } from './champ';
import { finding } from './champ-report';

async function pdf(report:Report) {
  const {default:PDFDocument}=await import('pdfkit');
  const doc=new PDFDocument({size:'A4',margin:42,autoFirstPage:false});
  const chunks:Buffer[]=[];
  const ready=new Promise<Buffer>((resolve,reject)=>{
    doc.on('data',(b:Buffer)=>chunks.push(b));
    doc.on('end',()=>resolve(Buffer.concat(chunks)));
    doc.on('error',reject);
  });
  doc.addPage();
  doc.fillColor('#16645d').fontSize(11).text('CHAMP    /    PRIVATE BRIEF                                         01    FINDINGS');
  doc.moveDown().fillColor('#173146').fontSize(16).text(report.brief.objective,{height:70,ellipsis:true});
  doc.fontSize(10).text(report.coverage+' coverage   /   '+report.change+'   /   '+new Date(report.created).toISOString(),42,144);
  report.sources.forEach(({evidence:e},i)=>{
    const y=176+i*60;
    doc.font('Helvetica-Bold').fontSize(10).text('['+(i+1)+']  '+(e.title || e.heading || new URL(e.url).hostname),42,y,
      {width:510,height:13,ellipsis:true});
    doc.font('Helvetica').fontSize(9).text(finding(e),42,y+15,{height:41,width:510,ellipsis:true});
  });
  doc.addPage();
  doc.fillColor('#16645d').fontSize(11).text('CHAMP    /    PRIVATE BRIEF                                         02    SOURCES');
  doc.moveDown().fillColor('#173146').fontSize(12).text(report.term?'Search phrase — '+report.term:'Public page checks');
  report.sources.forEach(({at,evidence:e},i)=>{
    const y=122+i*65;
    doc.fillColor('#173146').fontSize(10).text('['+(i+1)+']  '+new Date(at).toISOString()+'   /   '+(e.comparison || e.status)+'   /   depth '+e.depth,42,y);
    doc.fillColor('#1760a8').fontSize(9).text(e.url,42,y+15,{link:e.url,width:510,height:40,ellipsis:true});
  });
  doc.end();
  return ready;
}

async function workbook(report:Report) {
  const {default:ExcelJS}=await import('exceljs');
  const book=new ExcelJS.Workbook();
  const sheet=book.addWorksheet('Sources',{views:[{state:'frozen',ySplit:1}]});
  sheet.columns=['Source','Checked (UTC)','Status','Depth','Title','Finding'].map((header,i)=>({header,width:[52,28,14,9,38,68][i]}));
  sheet.getRow(1).font={bold:true};
  for (const {at,evidence:e} of report.sources) {
    const row=sheet.addRow([{text:e.url,hyperlink:e.url},new Date(at).toISOString(),e.comparison || e.status,e.depth,e.title || e.heading,finding(e)]);
    row.alignment={wrapText:true,vertical:'top'};
    row.height=100;
  }
  const tenders=report.sources.flatMap(s=>s.evidence.tenders??[]);
  if (tenders.length) {
    const items=book.addWorksheet('TCI tenders',{views:[{state:'frozen',ySplit:1}]});
    items.columns=['Reference','Comparison','Notice and closing details','Source'].map((header,i)=>({header,width:[18,18,105,42][i]}));
    items.getRow(1).font={bold:true};
    for (const item of tenders) {
      const row=items.addRow([item.reference,item.comparison,item.notice,{text:'View tender',hyperlink:item.url}]);
      row.alignment={wrapText:true,vertical:'top'};
    }
  }
  const opportunities=report.sources.flatMap(s=>s.evidence.opportunities??[]);
  if(opportunities.length) {
    const items=book.addWorksheet('Open opportunities');
    items.columns=['Reference','Opportunity','Closes (UTC)','Source'].map((header,i)=>({header,width:[32,80,26,54][i]}));
    for(const item of opportunities) {
      const url='https://bahamas.bonfirehub.com/opportunities/'+item.id;
      items.addRow([item.reference,item.name,item.closes,{text:url,hyperlink:url}]);
    }
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function slides(report:Report) {
  const {default:PptxGenJS}=await import('pptxgenjs');
  const selection=await (await import('../design-library/store')).selection('champ',{title:'Executive report',slides:[]});
  const brief=selection?.layouts.find(d=>d.id==='decision-brief');
  const deck=new PptxGenJS();
  deck.layout='LAYOUT_WIDE';
  deck.title='Champ private brief';
  for (const [i,{at,evidence:e}] of report.sources.entries()) {
    const page=deck.addSlide();
    if(brief && selection){
      const {accent,ink}=selection.pack.tokens;
      const {ratio,gap}=await import('../design-library/catalog');
      const cut=13.33*ratio(brief),gutter=gap(brief);
      page.addText('CHAMP   /   '+(e.comparison||report.change).toUpperCase()+'   /   SOURCE '+(i+1),
        {x:.7,y:.45,w:12,h:.5,fontSize:14,color:accent});
      page.addText(e.title||e.heading||new URL(e.url).hostname,
        {x:.7,y:1.1,w:cut-.85,h:4.9,fontSize:brief.heading+3,bold:true,color:ink,fit:'shrink'});
      page.addShape('line',{x:cut,y:1.15,w:0,h:4.85,line:{color:accent,width:1}});
      page.addText(finding(e),{x:cut+gutter,y:1.1,w:12.65-cut-gutter,h:4.9,fontSize:19,color:ink,fit:'shrink'});
      page.addText(new URL(e.url).hostname+'  /  '+new Date(at).toISOString(),
        {x:.7,y:6.3,w:12,h:.6,fontSize:13,hyperlink:{url:e.url}});
      continue;
    }
    page.addText('CHAMP     /     '+(e.comparison || report.change).toUpperCase()+'     /     SOURCE '+(i+1),{x:0.8,y:0.5,w:11,h:0.5,fontSize:14,color:'16645D'});
    page.addText(e.title || e.heading || new URL(e.url).hostname,{x:0.8,y:1.2,w:11,h:1.4,fontSize:28,bold:true,fit:'shrink'});
    page.addText(finding(e),{x:0.8,y:2.7,w:11,h:3.2,fontSize:20,fit:'shrink'});
    page.addText(new URL(e.url).hostname+'  /  '+new Date(at).toISOString(),{x:0.8,y:6.3,w:11,h:0.6,fontSize:13,hyperlink:{url:e.url}});
  }
  return await deck.write({outputType:'nodebuffer'}) as Buffer;
}

export async function download(report:Report,format:string) {
  const file=(bytes:Buffer,type:string,ext:string)=>new Response(new Uint8Array(bytes),{headers:{
    'Content-Type':type,'Content-Disposition':'attachment; filename="champ-'+report.id+'.'+ext+'"',
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  }});
  if (format==='mermaid') return file(Buffer.from((await import('./champ-visuals')).mermaidReport(report)),'text/plain; charset=utf-8','mmd');
  if (format==='infographic') return file(await (await import('./champ-infographic')).infographic(report),'image/png','png');
  if (format==='pdf') return file(await pdf(report),'application/pdf','pdf');
  if (format==='xlsx') return file(await workbook(report),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','xlsx');
  if (format==='slides') return file(await slides(report),'application/vnd.openxmlformats-officedocument.presentationml.presentation','pptx');
  if (format==='podcast' && report.audio) return file(report.audio,'audio/wav','wav');
  return new Response(null,{status:404});
}
