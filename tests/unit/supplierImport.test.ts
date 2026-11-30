import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  blockingIssues, defaults, draftPrice, draftRows, exportWorkbook, fillBarcodes, identify,
  readNumber, readWorkbook, receivingItems, workbookBytes, type Source,
} from '../../src/modules/supplierImport/conversion';

test('supplier formats select discounted cost, delivery retail and the correct name', () => {
  const standard: Source = {name:'standard', rows:[['Nazov','pcena','cenapozlava','barcode','mnozstvo'],['Pohár','9','2,5','0012345678912','-2']]};
  const rule=identify(standard)!;
  assert.equal(rule.format,'standard');
  const [row]=draftRows(standard,rule,defaults);
  assert.equal(row.cost,'2,5');
  assert.equal(draftPrice(row,1,defaults).retail,6.2);
  assert.equal(readNumber(row.quantity),-2);
  const source={name:'delivery', rows:[['NO','产品货号','条码','产品名1','产品名2','数量','单价','售价','总价'],
    ['1','01021','0012345678912','灰色假花','umele kvety','2','3','1.2','6']]};
  const [delivery]=draftRows(source,identify(source)!,defaults);
  assert.equal(delivery.name,'Umele kvety');
  assert.equal(delivery.chinese,'假花');
  assert.equal(delivery.cost,'1.2');
  const joined={name:'joined', rows:[['产品货号','产品名1','数量','售价'],['78313','假花-umele kvety 灰色','1','1.2']]};
  const [merged]=fillBarcodes(draftRows(joined,identify(joined)!,defaults),'3322',{});
  assert.equal(merged.itemNo,'78313');
  assert.equal(merged.barcode,'3322000078313');
  assert.equal(merged.name,'Umele kvety');
  const legacy={name:'old.xls',rows:[['货品名称','数量','单位'],['Umelé kvety 55/12ks/假花','1','0012345678912']]};
  assert.equal(identify(legacy)?.format,'legacy');
  assert.equal(identify(legacy)?.columns.cost,undefined);
});

test('xlsx round-trip preserves ten columns, identifiers and returns; eleven columns include price formula and green rule', () => {
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    ['序号','品名','中文','单价','优惠价','条码','数量','货号','单价2','供应商'],
    ['', 'Pohár','杯子',4,null,'0012345678912',-1.5,'0002',1.5,'JEWA.SRO'],
  ]),'test');
  const [source]=readWorkbook(XLSX.write(book,{type:'array',bookType:'xlsx'}),'test.xlsx');
  const rows=draftRows(source,identify(source)!,defaults);
  assert.deepEqual(blockingIssues(rows[0],new Set(),1,defaults),[]);
  const matches=new Map([['0012345678912',{barcode:'0012345678912',price:8,name:'Pohár'}]]);
  for(const audit of [false,true]) {
    const bytes=workbookBytes(exportWorkbook(rows,'JEWA.SRO',defaults,1,matches,audit),audit,rows.length);
    const workbook=XLSX.read(bytes,{type:'array',cellNF:true});
    const sheet=workbook.Sheets[workbook.SheetNames[0]];
    assert.equal(sheet[audit?'G2':'F2'].v,'0012345678912');
    assert.equal(sheet[audit?'H2':'G2'].v,-1.5);
    assert.equal(sheet[audit?'I2':'H2'].v,'0002');
    assert.equal(sheet.D2.v,3.7);
    if (audit) {
      assert.equal(sheet.D2.f,'ROUNDUP(J2*2.46,1)');
      assert.equal(sheet.E2.v,8);
      assert.equal(sheet.J2.z,';;;');
      const cfb: typeof XLSX.CFB = XLSX.CFB || Reflect.get(XLSX, 'default')?.CFB;
      const zip=cfb.read(new Uint8Array(bytes),{type:'array'});
      assert.match(new TextDecoder().decode(cfb.find(zip,'/xl/worksheets/sheet1.xml').content), /conditionalFormatting/);
      assert.match(new TextDecoder().decode(cfb.find(zip,'/xl/styles.xml').content), /FF008000/);
    }
  }
});

test('foreign currency conversion applies to cost and discount in both output paths', () => {
  const source = { name: 'supplier', rows: [
    ['Nazov', 'pcena', 'cenapozlava', 'Barcode', 'Mnozstvo'],
    ['Pohár', '2000 HUF', '1000 HUF', '0012345678912', '3'],
  ] };
  const rows = draftRows(source, identify(source)!, defaults);
  const [line] = receivingItems(rows, 'Example', 400, defaults);
  assert.equal(line.unitPrice2, 2.5);
  assert.equal(line.discountPrice, 2.5);
  assert.equal(line.actualBilledPrice, 2.5);
  const book = exportWorkbook(rows, 'Example', defaults, 400, new Map(), true);
  assert.equal(book.Sheets[book.SheetNames[0]].F2.v, 2.5);
  assert.equal(readNumber('2,5 zł'), 2.5);
  assert.equal(readNumber('USD 12.5'), 12.5);
});

test('oversized workbook range is rejected before rectangular expansion', () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['品名','数量']]);
  sheet['!ref'] = 'A1:XFD2';
  XLSX.utils.book_append_sheet(book,sheet,'Sheet');
  const bytes = XLSX.write(book,{type:'array',bookType:'xlsx'});
  assert.throws(()=>readWorkbook(bytes,'test.xlsx'), /Excel 范围过大/);
});
