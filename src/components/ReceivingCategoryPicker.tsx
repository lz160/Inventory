import { Check, ChevronDown, ChevronUp, ListFilter, Search, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReceivingLocale } from '../i18n/receiving';
import type { ReceivingLine } from '../modules/receiving/types';

export type ReceivingCategory = { lineId: string; code: string; nameZh: string; nameSk: string };

export const uncategorizedReceivingCode = '';

type CategoryRow = { code: string; name: string; pendingItems: number; pendingQty: number; ready: number; missing: number };

function searchKey(value: string) {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

const focusable = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]';

export function ReceivingCategoryPicker({ items, categories, selected, onSelect, onRetry }: {
  items: ReceivingLine[];
  categories: ReadonlyMap<string, ReceivingCategory> | null | undefined;
  selected: string | null;
  onSelect: (code: string | null) => void;
  onRetry: () => void;
}) {
  const { lang, tr } = useReceivingLocale();
  const number = new Intl.NumberFormat(lang === 'sk' ? 'sk-SK' : 'zh-CN', { maximumFractionDigits: 6 });
  const unclassified = tr('未分类', 'Bez kategórie');
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [full, setFull] = useState(false);
  const [placement, setPlacement] = useState<{ right: number; width: number; maxHeight: number; top?: number; bottom?: number } | null>(null);

  const rows = useMemo(() => {
    const grouped = new Map<string, CategoryRow>();
    if (!categories) return [];
    for (const item of items) {
      const category = categories.get(item.id.toLowerCase());
      const code = category?.code ?? uncategorizedReceivingCode;
      let group = grouped.get(code);
      if (!group) {
        group = {
          code,
          name: category ? (lang === 'sk' ? category.nameSk : category.nameZh) : unclassified,
          pendingItems: 0,
          pendingQty: 0,
          ready: 0,
          missing: 0,
        };
        grouped.set(code, group);
      }
      const confirmed = item.arrivalConfirmed || item.storeImported || item.lastScannedAt || item.receivedQty >= item.expectedQty;
      if (confirmed) {
        group.ready += Math.max(0, item.receivedQty - item.damagedQty);
        group.missing += Math.max(0, item.expectedQty - item.receivedQty);
      } else {
        group.pendingItems++;
        group.pendingQty += item.expectedQty;
      }
    }
    return [...grouped.values()].sort((a, b) => b.pendingQty - a.pendingQty || b.pendingItems - a.pendingItems || a.name.localeCompare(b.name, lang));
  }, [categories, items, lang, unclassified]);

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const wide = window.matchMedia('(min-width: 640px)');
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect || !wide.matches) {
        setPlacement(null);
        return;
      }
      const above = rect.top - 20;
      const below = window.innerHeight - rect.bottom - 20;
      const openAbove = below < 350 && above > below;
      const width = Math.min(512, window.innerWidth - 24);
      setPlacement({
        right: Math.max(12, Math.min(window.innerWidth - width - 12, window.innerWidth - rect.right)),
        width,
        maxHeight: Math.max(100, Math.min(600, openAbove ? above : below)),
        ...(openAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      });
    };
    place();
    (wide.matches ? search.current ?? titleRef.current : titleRef.current)?.focus({ preventScroll: true });
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && panel.current?.contains(event.target))) place();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia('(min-width: 640px)');
    const handleOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) {
        close(!wide.matches);
      }
    };
    const handleFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) {
        if (wide.matches) close(false);
        else titleRef.current?.focus({ preventScroll: true });
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
      if (event.key !== 'Tab' || wide.matches) return;
      const controls = panel.current?.querySelectorAll<HTMLElement>(focusable);
      const first = controls?.[0];
      const last = controls?.[controls.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if ((event.shiftKey && (active === first || active === titleRef.current)) || (!event.shiftKey && active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('focusin', handleFocus);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('focusin', handleFocus);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [close, open]);

  const pick = (code: string | null) => {
    onSelect(code);
    close();
  };
  const filter = searchKey(query);
  const visibleRows = filter ? rows.filter(row => searchKey(row.name).includes(filter)) : rows;
  const title = tr('品类', 'Kategória');
  const cell = 'px-2 py-1.5 align-middle sm:px-3';
  const fullCaption = tr('品类核对进度', 'Priebeh kontroly podľa kategórií');

  return (
    <>
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (open) close();
          else {
            setQuery('');
            setFull(false);
            setOpen(true);
          }
        }}
        className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 font-semibold text-slate-900 hover:bg-slate-50 pointer-coarse:min-h-11">
        <ListFilter className="size-4 shrink-0 text-slate-600" aria-hidden="true" />
        {title}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-[70] touch-none bg-slate-950/35 sm:hidden" aria-hidden="true" />
          <div ref={panel} id={panelId} role="dialog" aria-modal={placement === null || undefined}
            aria-labelledby={`${panelId}-title`} style={placement ?? undefined}
            className="fixed inset-x-0 bottom-0 z-[80] flex max-h-[85vh] min-w-0 flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-xl sm:bottom-auto sm:left-auto sm:rounded-xl sm:pb-0">
            <div className="shrink-0 space-y-2 border-b border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 ref={titleRef} id={`${panelId}-title`} tabIndex={-1} className="rounded text-sm font-bold text-slate-900">{fullCaption}</h3>
                <button type="button" onClick={() => close()} aria-label={tr('关闭品类面板', 'Zavrieť kategórie')}
                  className="grid min-h-9 min-w-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 pointer-coarse:min-h-11 pointer-coarse:min-w-11">
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
              {categories && rows.length > 0 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
                  <input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)}
                    aria-label={tr('搜索品类', 'Hľadať kategóriu')} placeholder={tr('搜索品类', 'Hľadať kategóriu')}
                    className="min-h-9 w-full rounded-lg border border-slate-300 bg-slate-50 pe-3 ps-9 text-sm text-slate-900 placeholder:text-slate-500 pointer-coarse:min-h-11" />
                </div>
              )}
              {categories && rows.length > 0 && <div className="flex flex-wrap items-center justify-between gap-1">
                <button type="button" onClick={() => pick(null)} aria-pressed={selected === null}
                  className="min-h-9 rounded-lg px-2 font-semibold text-indigo-700 hover:bg-indigo-50 pointer-coarse:min-h-11">
                  {tr('全部品类', 'Všetky kategórie')}
                </button>
                <button type="button" onClick={() => setFull(value => !value)} aria-expanded={full} aria-controls={`${panelId}-progress`}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 font-semibold text-slate-700 hover:bg-slate-100 pointer-coarse:min-h-11">
                  {full ? tr('收起完整进度', 'Zbaliť úplný prehľad') : tr('展开完整进度', 'Rozbaliť úplný prehľad')}
                  {full ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
                </button>
              </div>}
            </div>
            <div id={`${panelId}-progress`} className="min-h-0 overflow-auto overscroll-contain">
              {categories === undefined && <p role="status" className="p-3 text-slate-600">{tr('正在读取品类进度…', 'Načítava sa priebeh podľa kategórií…')}</p>}
              {categories === null && <div className="flex flex-wrap items-center gap-2 p-3">
                <p role="status" className="text-slate-700">{tr('品类进度暂时无法读取', 'Priebeh podľa kategórií sa nepodarilo načítať')}</p>
                <button type="button" onClick={onRetry} className="min-h-9 rounded-lg px-2 font-semibold text-indigo-700 hover:bg-indigo-50 pointer-coarse:min-h-11">
                  {tr('重试', 'Skúsiť znova')}
                </button>
              </div>}
              {categories && visibleRows.length === 0 && <p role="status" className="p-3 text-slate-600">
                {rows.length ? tr('未找到匹配的品类', 'Nenašli sa zodpovedajúce kategórie') : tr('货单没有商品', 'Doklad neobsahuje tovar')}
              </p>}
              {visibleRows.length > 0 && <table className="w-full text-sm text-slate-900">
                <caption className="sr-only">{fullCaption}</caption>
                <thead className="sticky top-0 z-[1] bg-slate-50 text-slate-700">
                  <tr>
                    <th scope="col" className={cell + ' text-left'}>{title}</th>
                    <th scope="col" className={cell + ' text-right'}>{tr('待核对', 'Na kontrolu')}</th>
                    <th scope="col" className={cell + ' text-right'}>{tr('可上架', 'Na vyloženie')}</th>
                    {full && <th scope="col" className={cell + ' text-right'}>{tr('缺货待补', 'Na doplnenie')}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleRows.map(row => (
                    <tr key={row.code} className={row.code === selected ? 'relative bg-indigo-50' : 'relative hover:bg-slate-50'}>
                      <th scope="row" className="text-left">
                        <button type="button" aria-pressed={row.code === selected} onClick={() => pick(row.code)}
                          className="flex min-h-9 w-full items-center gap-1 rounded-sm px-2 py-1 text-start font-semibold text-indigo-700 after:absolute after:inset-0 after:content-[''] pointer-coarse:min-h-11 sm:px-3">
                          <span className="[overflow-wrap:anywhere]">{row.name}</span>
                          {row.code === selected && <Check className="size-4 shrink-0" aria-hidden="true" />}
                        </button>
                      </th>
                      <td className={cell + ' text-right font-mono-numbers'}>
                        <span className="whitespace-nowrap">{number.format(row.pendingQty)} {tr('件', 'ks')}</span>
                        {full && <span className="block text-slate-600">{tr(`${number.format(row.pendingItems)} 款`, `Položky: ${number.format(row.pendingItems)}`)}</span>}
                      </td>
                      <td className={cell + ' whitespace-nowrap text-right font-mono-numbers'}>{number.format(row.ready)} {tr('件', 'ks')}</td>
                      {full && <td className={cell + ' whitespace-nowrap text-right font-mono-numbers'}>{number.format(row.missing)} {tr('件', 'ks')}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>}
            </div>
          </div>
        </>
      )}
    </>
  );
}
