import { useEffect, useState } from 'react';
import { useIms } from '../../context/ImsContext';

export function StoreReadStatus({ source, timestamp, loading, failed, empty, retry }: {
  source: 'inventory' | 'low-stock' | 'sales';
  timestamp?: number;
  loading?: boolean;
  failed?: boolean;
  empty?: boolean;
  retry?: () => void;
}) {
  const { lang, user, currentStore } = useIms();
  const key = `ims.readTime:${user?.id}:${currentStore?.id}:${source}`;
  const [saved, setSaved] = useState<{ key: string; value: number }>();
  useEffect(() => {
    try {
      if (timestamp) window.sessionStorage.setItem(key, String(timestamp));
      const value = Number(window.sessionStorage.getItem(key));
      if (value > 0 && Number.isFinite(value)) setSaved({ key, value });
    } catch { /* Browser storage is optional. */ }
  }, [key, timestamp]);
  const last = timestamp ?? (saved?.key === key ? saved.value : undefined);
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const time = last ? new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'sk-SK', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: 'Europe/Bratislava',
  }).format(last) : '—';
  return <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
    <span className={failed ? 'font-semibold text-rose-700' : 'font-semibold text-slate-700'}>
      {failed ? tr('读取失败', 'Načítanie zlyhalo') : loading ? tr('正在读取', 'Načítava sa') : empty
        ? tr('读取成功 · 所选范围无数据', 'Načítané · žiadne údaje vo vybranom rozsahu')
        : timestamp ? tr('读取成功', 'Údaje načítané') : tr('尚未读取数据', 'Čaká sa na prvé načítanie')}
    </span>
    <span className="text-slate-600">{tr('上次成功读取', 'Posledné úspešné načítanie')} · {time}</span>
    {failed && last && <span className="text-slate-600">{tr('当前为上次读取的数据。', 'Zobrazené údaje pochádzajú z posledného úspešného načítania.')}</span>}
    {retry && <button type="button" disabled={loading} onClick={retry} className="font-semibold text-indigo-700 disabled:opacity-50">
      {tr(failed ? '重试' : '重新读取', failed ? 'Skúsiť znova' : 'Obnoviť údaje')}
    </button>}
  </div>;
}
