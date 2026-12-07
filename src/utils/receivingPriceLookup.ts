import type { ReceivingPriceQuote } from '../modules/receiving/types';
import { imsFetch } from './imsApi';

export function isReceivingLookupBarcode(barcode: string) {
  return /^\d{1,13}$/.test(barcode);
}

export async function fetchReceivingPrices(barcodes: string[], storeId: number, signal: AbortSignal) {
  const matches = new Map<string, ReceivingPriceQuote>();
  for (let index = 0; index < barcodes.length; index += 2500) {
    const quotes = await imsFetch<ReceivingPriceQuote[]>('/api/receiving/prices', {
      method: 'POST',
      headers: { 'X-Store-Id': String(storeId) },
      signal,
      body: JSON.stringify({ barcodes: barcodes.slice(index, index + 2500) }),
    });
    for (const quote of quotes) matches.set(quote.barcode, quote);
  }
  return matches;
}
