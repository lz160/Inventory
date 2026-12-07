export const receivingLineTextFields = [
  { key: 'barcode', zh: '条码', sk: 'Čiarový kód', maxLength: 100, required: false },
  { key: 'name', zh: '品名', sk: 'Názov tovaru', maxLength: 500, required: true },
  { key: 'chineseName', zh: '中文品名', sk: 'Čínsky názov', maxLength: 500, required: false },
  { key: 'itemNo', zh: '货号', sk: 'Kód tovaru', maxLength: 200, required: false },
  { key: 'supplier', zh: '供应商', sk: 'Dodávateľ', maxLength: 255, required: false },
  { key: 'notes', zh: '备注', sk: 'Poznámka', maxLength: 2000, required: false },
] as const;

export const receivingLineNumberFields = [
  { key: 'seq', zh: '序号', sk: 'Poradové číslo', min: -2147483648, max: 2147483647, precision: 0 },
  { key: 'expectedQty', zh: '应收数量', sk: 'Očakávané množstvo', min: 0, max: 999999999999, precision: 6 },
  { key: 'receivedQty', zh: '实收数量', sk: 'Prijaté množstvo', min: 0, max: 999999999999, precision: 6 },
  { key: 'damagedQty', zh: '破损数量', sk: 'Poškodené množstvo', min: 0, max: 999999999999, precision: 6 },
  { key: 'unitPrice', zh: '单价 (€)', sk: 'Jednotková cena (€)', min: -999999999999, max: 999999999999, precision: 6 },
  { key: 'discountPrice', zh: '优惠价 (€)', sk: 'Zľavnená cena (€)', min: -999999999999, max: 999999999999, precision: 6 },
  { key: 'unitPrice2', zh: '成本 (€)', sk: 'Nákupná cena (€)', min: -999999999999, max: 999999999999, precision: 6 },
  { key: 'actualBilledPrice', zh: '实核单价 (€)', sk: 'Overená cena (€)', min: -999999999999, max: 999999999999, precision: 6 },
] as const;

type ReceivingNumberField = typeof receivingLineNumberFields[number];

export function isReceivingLineNumber(field: ReceivingNumberField, value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= field.min && value <= field.max && Number(value.toFixed(field.precision)) === value;
}

export function canEditPostedReceivingField(field: string) {
  return field === 'notes' || field === 'actualBilledPrice';
}
