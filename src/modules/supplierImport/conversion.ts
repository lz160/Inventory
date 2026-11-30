import * as XLSX from 'xlsx';
import { PURCHASE_IMPORT_HEADERS, type PurchaseItem } from '../../utils/reconciliation';

export type Column = 'name' | 'nameSk' | 'cost' | 'discount' | 'barcode' | 'quantity' | 'itemNo';
export type Mapping = Partial<Record<Column, number>>;
export type Format = 'standard' | 'delivery' | 'combined' | 'legacy' | 'manual';
export interface Source {
  name: string;
  rows: string[][];
  scanned?: boolean;
}
export interface Rule {
  format: Format;
  header: number;
  columns: Mapping;
}
export interface DraftLine {
  id: string;
  source: string;
  originalName: string;
  name: string;
  chinese: string;
  cost: string;
  discount: string;
  barcode: string;
  quantity: string;
  itemNo: string;
  generated: boolean;
  needsTranslation?: boolean;
  scanned?: boolean;
}
export interface ConversionConfig {
  multiplier: number;
  rounding: number;
  prefix: string;
  categories: string[];
  aliases: Record<string, string>;
}
export const defaults: ConversionConfig = {
  multiplier: 2.46, rounding: 1, prefix: '3322',
  categories: ['假花', '水杯', '杯子', '发夹', '玩具', '袜子', '雨伞', '毛巾', '收纳盒'],
  aliases: { TT: 'JEWA.SRO' },
};
export const columnNames: Record<Column, string> = {
  name: '源品名 / 中文描述', nameSk: '斯语品名（如有）', cost: '单价2来源', discount: '优惠价（如有）',
  barcode: '条码', quantity: '数量', itemNo: '货号',
};
const aliases: Record<Column, string[]> = {
  name: ['品名','名称','产品名1','货品名称','商品名称','nazov','názov','termeknev','název'],
  nameSk: ['产品名2','斯洛伐克语','斯语'],
  cost: ['单价2','售价','cenapozlava','cenapozľava','折扣价','优惠价','采购价'],
  discount: ['优惠价','折扣价','cenapozlava','cenapozľava'],
  barcode: ['条码','商品条码','barcode','ean','eancode'],
  quantity: ['数量','mnozstvo','množstvo','qty','quantity','mennyiség'],
  itemNo: ['货号','产品货号','商品货号','kod','kód','sku','itemno'],
};
function normalize(value: string) {
  return value.toLowerCase().replace(/[\s_：:]/g, '');
}
const han = /\p{Script=Han}/u;

export function identify(source: Source): Rule | null {
  for (const [header, row] of source.rows.slice(0, 15).entries()) {
    const labels = row.map(normalize);
    const columns: Mapping = {};
    for (const [key, options] of Object.entries(aliases) as [Column, string[]][]) {
      const index = options.map((label) => labels.indexOf(normalize(label))).find((i) => i >= 0);
      if (index !== undefined) columns[key] = index;
    }
    if (columns.name === undefined || columns.quantity === undefined) continue;
    const samples = source.rows.slice(header + 1, header + 7).map((r) => r[columns.name!] || '');
    const legacy = samples.some((s) => s.includes('/') && han.test(s));
    if (legacy) return { format: 'legacy', header, columns: { ...columns, cost: undefined } };
    if (columns.cost === undefined) continue;
    let format: Format = 'manual';
    if (labels.some((s) => ['pcena', '原价'].includes(s)) && columns.discount !== undefined) {
      format = 'standard';
      columns.cost = columns.discount;
    } else if (labels.includes('产品名1') && labels.includes('售价')) {
      format = samples.some((s) => han.test(s.split(/[-–]/, 1)[0]) && /[-–]\s*[a-z]/i.test(s))
        ? 'combined' : 'delivery';
      if (format === 'delivery' && columns.nameSk === undefined) return null;
    } else if (PURCHASE_IMPORT_HEADERS.every((label, i) => labels[i] === normalize(label))) {
      format = 'standard';
    }
    if (format !== 'manual') return { format, header, columns };
  }
  return null;
}

export function readWorkbook(buffer: ArrayBuffer, filename: string): Source[] {
  const book = XLSX.read(buffer, { type: 'array', sheetRows: 2530 });
  if (book.SheetNames.length > 20) throw new Error('单个 Excel 最多处理 20 张工作表。');
  let rowCount = 0;
  return book.SheetNames.flatMap((sheet) => {
    const worksheet = book.Sheets[sheet];
    const bounds = worksheet['!fullref'] ?? worksheet['!ref'];
    if (!bounds) return [];
    const range = XLSX.utils.decode_range(bounds);
    if (range.e.r >= 2530 || range.e.c >= 80) throw new Error('Excel 范围过大，请删除多余行列或拆分文件。');
    const rows = XLSX.utils.sheet_to_json<string[]>(worksheet, {
      header: 1, raw: false, defval: '', blankrows: false,
    }).map((row) => row.map((value) => String(value ?? '').trim()));
    rowCount += rows.length;
    if (rowCount > 2530) throw new Error('单个 Excel 最多处理 2530 行。');
    return rows.length ? [{ name: book.SheetNames.length > 1 ? `${filename} / ${sheet}` : filename, rows }] : [];
  });
}

export function readNumber(raw: string): number | null {
  let value = raw.trim().replace(/[\s\u00a0€$]/g, '').replace(/^(?:EUR|HUF|FT|CZK|KČ|PLN|ZŁ|USD)|(?:EUR|HUF|FT|CZK|KČ|PLN|ZŁ|USD)$/gi, '').replace(/−/g, '-');
  if (!value) return null;
  if (value.includes(',') && value.includes('.')) {
    value = value.lastIndexOf(',') > value.lastIndexOf('.')
      ? value.replace(/\./g, '').replace(',', '.') : value.replace(/,/g, '');
  } else if (value.includes(',')) {
    value = value.replace(',', '.');
  }
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function uppercaseFirst(value: string) {
  return value ? value[0].toLocaleUpperCase('sk') + value.slice(1) : value;
}

export function classify(value: string, categories: string[]) {
  const simplified = value.replace(/(?:灰色|白色|黑色|红色|蓝色|塑料|木质|金属|大号|小号)/g, '');
  return [...categories].sort((a, b) => b.length - a.length).find((word) => simplified.includes(word)) || '';
}

export function draftRows(source: Source, rule: Rule, config: ConversionConfig): DraftLine[] {
  const use = (row: string[], column: Column) => row[rule.columns[column] ?? -1]?.trim() || '';
  return source.rows.slice(rule.header + 1).flatMap((row, index) => {
    const original = use(row, 'name');
    const quantity = use(row, 'quantity');
    const cost = use(row, 'cost');
    if (!original && !quantity && !cost) return [];
    if (normalize(original) === normalize(source.rows[rule.header]?.[rule.columns.name ?? -1] || '') &&
      normalize(quantity) === normalize(source.rows[rule.header]?.[rule.columns.quantity ?? -1] || '')) return [];
    if (original && /^(合计|总计|spolu|celkom|total)\s*[:：]?$/i.test(original)) return [];
    let name = use(row, 'nameSk') || original;
    let categoryInput = original;
    if (rule.format === 'combined') {
      const split = original.search(/[-–]/);
      if (split >= 0) {
        categoryInput = original.slice(0, split);
        name = original.slice(split + 1);
      }
    } else if (rule.format === 'legacy') {
      name = original.split('/')[0].replace(/\s*\d+\s*$/, '');
    }
    const itemNo = use(row, 'itemNo');
    const barcode = use(row, 'barcode') || (rule.format === 'combined' ? itemNo : '');
    return [{
      id: crypto.randomUUID(), source: `${source.name} · ${rule.header + index + 2}`,
      originalName: original, name: uppercaseFirst(name.replace(/\p{Script=Han}+/gu, '').replace(/\s+/g, ' ').trim()),
      chinese: classify(categoryInput, config.categories), cost, discount: use(row, 'discount'),
      quantity, itemNo, barcode, generated: false, scanned: source.scanned,
      needsTranslation: !use(row, 'nameSk') && (/[^\s]*[őűřů]/i.test(name) || han.test(name)),
    }];
  });
}

export function draftPrice(line: DraftLine, perEur: number, config: ConversionConfig) {
  const rawCost = readNumber(line.cost);
  const cost = rawCost === null || !Number.isFinite(perEur) || perEur <= 0 ? null : rawCost / perEur;
  if (cost === null) return { cost: null, retail: null };
  const factor = 10 ** config.rounding;
  const scaled = cost * config.multiplier * factor;
  const nearest = Math.round(scaled);
  const stable = Math.abs(scaled - nearest) <= Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4
    ? nearest : Math.ceil(scaled);
  return { cost, retail: stable / factor };
}

export function fillBarcodes(lines: DraftLine[], prefix: string, remembered: Record<string, string>) {
  const used = new Set(lines.map((line) => line.barcode).filter(Boolean));
  const rememberedCodes = new Set(Object.values(remembered));
  return lines.map((line) => {
    const digits = 13 - prefix.length;
    if (line.scanned && !/^\d{13}$/.test(line.barcode)) return line;
    if (digits <= 0 || !/^\d+$/.test(prefix) || /^\d{13}$/.test(line.barcode)) return line;
    if (line.barcode && (!/^\d+$/.test(line.barcode) || line.barcode.length > 12 ||
      !/^\d+$/.test(line.itemNo) || line.itemNo.length > digits)) return line;
    let barcode = /^\d{13}$/.test(remembered[line.itemNo] || '') ? remembered[line.itemNo] : '';
    barcode ||= line.barcode ? prefix + line.itemNo.padStart(digits, '0') : '';
    while (!barcode) {
      const random = crypto.getRandomValues(new Uint32Array(2));
      const suffix = ((BigInt(random[0]) << 32n) | BigInt(random[1])).toString().slice(-digits).padStart(digits, '0');
      const candidate = prefix + suffix;
      if (!used.has(candidate) && !rememberedCodes.has(candidate)) barcode = candidate;
    }
    used.add(barcode);
    return { ...line, barcode, generated: true };
  });
}

export function blockingIssues(line: DraftLine, duplicates: Set<string>, perEur: number, config: ConversionConfig) {
  const issues = [];
  const { cost, retail } = draftPrice(line, perEur, config);
  if (!line.name.trim() || han.test(line.name)) issues.push('核对斯语品名');
  if (!/^\d{13}$/.test(line.barcode)) issues.push('条码须为 13 位数字');
  if (duplicates.has(line.barcode)) issues.push('条码重复');
  if (readNumber(line.quantity) === null) issues.push('核对数量');
  if (cost === null || cost <= 0 || retail === null || !Number.isFinite(retail)) issues.push('核对单价2及汇率');
  if (line.discount.trim() && readNumber(line.discount) === null) issues.push('核对优惠价');
  return issues;
}

function convertedDiscount(line: DraftLine, perEur: number) {
  const discount = readNumber(line.discount);
  return discount === null ? null : discount / perEur;
}

export type PriceMatch = { barcode: string; price: number | null; name: string | null; ambiguous?: boolean };

export function exportWorkbook(lines: DraftLine[], supplier: string, config: ConversionConfig,
  perEur: number, match: ReadonlyMap<string, PriceMatch>, audit: boolean) {
  const headers = [...PURCHASE_IMPORT_HEADERS];
  if (audit) headers.splice(4, 0, 'X');
  const data = lines.map((line) => {
    const { cost, retail } = draftPrice(line, perEur, config);
    const old = match.get(line.barcode)?.price;
    const difference = old != null && retail != null && Math.abs(old - retail) > 0.000001;
    const row = ['', line.name, line.chinese, retail, convertedDiscount(line, perEur), line.barcode,
      readNumber(line.quantity), line.itemNo, cost, supplier];
    if (audit) row.splice(4, 0, difference ? old : null);
    return row;
  });
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...data]);
  lines.forEach((line, i) => {
    const row = i + 2;
    const price = sheet[`D${row}`];
    price.z = '0.00';
    if (audit) {
      price.f = `ROUNDUP(J${row}*${config.multiplier},${config.rounding})`;
      sheet[`J${row}`].z = ';;;';
      if (sheet[`E${row}`]) sheet[`E${row}`].z = '0.00';
    }
    for (const col of audit ? ['G','I'] : ['F','H']) if (sheet[`${col}${row}`]) sheet[`${col}${row}`].z = '@';
  });
  sheet['!cols'] = headers.map((name) => ({ wch: name === '品名' ? 34 : name === '条码' ? 18 : 13 }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, audit ? '价格核对' : '货单');
  return book;
}

export function receivingItems(lines: DraftLine[], supplier: string, perEur: number, config: ConversionConfig): PurchaseItem[] {
  return lines.map((line, index) => {
    const { cost, retail } = draftPrice(line, perEur, config);
    const discount = convertedDiscount(line, perEur) ?? 0;
    return {
      id: line.id, seq: index + 1, name: line.name, chineseName: line.chinese,
      unitPrice: retail!, unitPrice2: cost!, discountPrice: discount, barcode: line.barcode,
      expectedQty: readNumber(line.quantity)!, itemNo: line.itemNo, supplier,
      receivedQty: 0, damagedQty: 0, actualBilledPrice: discount > 0 ? discount : retail!, notes: '',
    };
  });
}


export function workbookBytes(book: XLSX.WorkBook, audit: boolean, count: number): ArrayBuffer {
  const bytes = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  if (!audit || count === 0) return bytes;
  const cfb: typeof XLSX.CFB = XLSX.CFB || Reflect.get(XLSX, 'default')?.CFB;
  const zip = cfb.read(new Uint8Array(bytes), { type: 'array' });
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  function change(path: string, replace: (xml: string) => string) {
    const file = cfb.find(zip, '/' + path);
    const xml = decoder.decode(file.content);
    const updated = replace(xml);
    if (updated === xml) throw new Error('无法设置 Excel 比价格式。');
    file.content = encoder.encode(updated);
    file.size = file.content.length;
  }
  change('xl/styles.xml', xml => xml.replace('<dxfs count="0"/>',
    '<dxfs count="1"><dxf><font><color rgb="FF008000"/></font></dxf></dxfs>'));
  const rule = `<conditionalFormatting sqref="E2:E${count + 1}"><cfRule type="expression" dxfId="0" priority="1">`
    + '<formula>AND(ISNUMBER(E2),D2&lt;E2)</formula></cfRule></conditionalFormatting>';
  change('xl/worksheets/sheet1.xml', xml => xml.replace(/(<pageMargins\b|<ignoredErrors\b|<\/worksheet>)/, rule + '$1'));
  return new Uint8Array(cfb.write(zip, { fileType: 'zip', type: 'array', compression: true })).buffer;
}
