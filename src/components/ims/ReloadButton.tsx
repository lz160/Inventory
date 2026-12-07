import { RefreshCw } from 'lucide-react';
import { useIms } from '../../context/ImsContext';

export function ReloadButton() {
  const { lang } = useIms();
  return (
    <button
      type="button"
      aria-label={lang === 'zh' ? '刷新' : 'Obnoviť'}
      onClick={() => window.location.reload()}
      className="inline-flex shrink-0 self-stretch items-center rounded-lg border border-slate-300 bg-white px-2.5 text-indigo-600 hover:bg-slate-50"
    >
      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}
