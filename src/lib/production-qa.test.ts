import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import ExcelJS from 'exceljs';
import { preferredHosts, rankSearchResults } from './tools/search-ranking';
import { settings, browserHosts } from './browser/settings';
import { browserInstructions, permittedOrigin, preferredBrowserTool } from './browser/routing';
import { DEFAULT_BRANDING } from './docgen/branding';
import { inspect } from './artifact-preview/validation';
import { generatePdf } from './docgen/pdf-builder';
import { verifyPdfDelivery, validDocumentReceipt } from './docgen/delivery';
import { generateXlsx } from './xlsxgen/xlsx-builder';

test('both admin forms accept the same roots without expanding paths or credentials', () => {
  const hosts = 'https://bbc.simper.net/, https://www.gamingboardbahamas.com/';
  const cfg = settings({allowlist:hosts});
  assert.equal(settings(cfg,true).allowlist,'bbc.simper.net, www.gamingboardbahamas.com');
  assert.deepEqual(browserHosts(hosts),browserHosts(cfg.allowlist));
  assert.deepEqual(browserHosts('*.Example.org, https://example.org/, example.org'),['*.example.org','example.org']);
  for (const bad of ['https://site.test/path', 'https://user:p@site.test/', 'https://site.test/?id=10',
      'https://site.test:3000','*','site.test#comment','https://*.site.test']) {
    assert.throws(()=>browserHosts(bad));
    assert.throws(()=>settings({...cfg,allowlist:bad},true));
  }
  assert.throws(()=>permittedOrigin('https://www.jilling.net/',browserHosts(hosts)));
});

test('explicit Cloud never prefers extraction while Auto still can', () => {
  const names = ['browser_task_start','web_search','web_extract'];
  const query = 'Read https://site.test/';
  assert.equal(preferredBrowserTool(query,'cloud',false,names),'browser_task_start');
  assert.equal(preferredBrowserTool(query,'cloud',false,names.slice(1)),undefined);
  assert.equal(preferredBrowserTool(query,'auto',false,names),'web_extract');
  assert.match(browserInstructions('cloud',false),/Never switch/);
});

test('PDF is one page, persisted, readable and specific to the new output', async t => {
  const root = await mkdtemp(join(tmpdir(),'pilot-pdf-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path = join(root,'brief.pdf');
  const {buffer:bytes,pageCount} = await generatePdf({title:'Workshop Brief',branding:DEFAULT_BRANDING,
    content:'Harbour Workshop starts at 10 am. Clay 12, Ink unconfirmed, Wood 18.\n\nSource https://example.test/'});
  assert.equal(pageCount,1);
  assert.equal(await inspect(bytes,'pdf'),1);
  const expected = {thread:'demo',filename:'brief.pdf',path,bytes,id:12};
  const row = {id:12,thread_id:'demo',filename:'brief.pdf',file_type:'pdf',file_size:bytes.length,filepath:path};
  await assert.rejects(verifyPdfDelivery(row,expected));
  await writeFile(path,bytes);
  await verifyPdfDelivery(row,expected);
  for (const patch of [{id:11,file_type:'xlsx'},{file_type:'xlsx'},{thread_id:'other'},{file_size:0}])
    await assert.rejects(verifyPdfDelivery({...row,...patch},expected));
  await writeFile(path,Buffer.alloc(bytes.length));
  await assert.rejects(verifyPdfDelivery(row,expected));
  const receipt = {id:12,fileType:'pdf',fileSize:bytes.length,filename:'brief.pdf',downloadUrl:'/api/documents/12/download'};
  assert.ok(validDocumentReceipt(receipt));
  for (const patch of [{id:0},{downloadUrl:''},{fileType:'xlsx'},{fileSize:0},{id:11}])
    assert.equal(validDocumentReceipt({...receipt,...patch}),false);
});

test('direct XLSX preserves an exact text value, blanks and numeric prices',async()=>{
  const {buffer}=await generateXlsx({filename:'brief.xlsx',sheets:[{name:'Data',headers:['Class','Price','Code'],
    rows:[['Clay',12,''],['Ink',null,''],['Wood',18,'=2+3']]}]});
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const data=workbook.getWorksheet('Data')!;
  assert.equal(data.getCell('B2').value,12);
  assert.equal(data.getCell('B3').value,null);
  assert.equal(data.getCell('B4').value,18);
  assert.equal(data.getCell('C4').value,'=2+3');
  assert.equal(data.getCell('C4').formula,undefined);
});

test('primary evidence is stable and rejects misleading suffixes',()=>{
  const links=['https://w3.org.other.test/','https://unrelated.test','https://www.w3.org/TR/WCAG22/'].map(url=>({url}));
  assert.deepEqual(rankSearchResults(links, preferredHosts('official WCAG 2.2')),[links[2],links[0],links[1]]);
  assert.deepEqual(rankSearchResults(links, preferredHosts('compare two articles')),links);
  assert.deepEqual(preferredHosts('site:example.test official news'),['example.test']);
});
