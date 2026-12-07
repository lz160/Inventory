import { useReceivingLocale } from '../i18n/receiving';

export function ReceivingNewProductBadge() {
  const { tr } = useReceivingLocale();
  return <span className="inline-flex rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-semibold text-indigo-800">
    {tr('新货', 'Nový tovar')}
  </span>;
}
