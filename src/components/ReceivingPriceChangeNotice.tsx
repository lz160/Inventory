import { useReceivingLocale } from '../i18n/receiving';
import type { PurchaseItem } from '../utils/reconciliation';

export function ReceivingPriceChangeNotice({ item, discrepancy }: {
  item: Pick<PurchaseItem, 'previousStorePrice'>;
  discrepancy?: boolean;
}) {
  const { tr } = useReceivingLocale();
  if (item.previousStorePrice == null && !discrepancy) return null;
  return (
    <p className="inline-flex max-w-full rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-xs font-semibold text-red-800">
      {tr('价格需要调整', 'Treba upraviť cenu')}
    </p>
  );
}
