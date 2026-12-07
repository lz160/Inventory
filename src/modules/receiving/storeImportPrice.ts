export function isStoreImportPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && value <= 999999999999 && Number(value.toFixed(6)) === value;
}

export function parseStoreImportPrice(value: string): number | null | undefined {
  const input = value.trim();
  if (!input) return null;
  if (!/^(?:[0-9]+(?:[.,][0-9]{1,6})?|[.,][0-9]{1,6})$/.test(input)) return undefined;
  const price = Number(input.replace(',', '.'));
  return isStoreImportPrice(price) ? price : undefined;
}
