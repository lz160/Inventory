import { useIms } from '../context/ImsContext';
import { canViewCostAndMargin } from '../core/auth/permissions';
import type { PurchaseItem } from '../utils/reconciliation';

export function useReceivingLocale() {
  const { lang, user } = useIms();
  return {
    lang,
    canViewCost: canViewCostAndMargin(user),
    productName: ({ name, chineseName }: Pick<PurchaseItem, 'name' | 'chineseName'>) =>
      lang === 'sk' ? name || chineseName : chineseName || name,
    tr: (zh: string, sk: string) => lang === 'sk' ? sk : zh,
  };
}
