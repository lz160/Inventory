import { useId, useLayoutEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { Trash2, X } from 'lucide-react';
import { useIms } from '../../context/ImsContext';
import { canViewCostAndMargin } from '../../core/auth/permissions';
import type { G1Product } from '../../modules/inventory/types';
import type { CategoryDef } from '../../modules/sales/category-rules';
import { calculateVatMetrics, getStockStatus } from '../../modules/inventory/validators';
import { buildEditProductPatch, createInitialEditForm, hasCostData, resolveProductDisplayLines } from '../../modules/inventory/viewHelpers';
import { formatEur, formatQty } from '../../utils/imsApi';
import { formatDisplayDate, formatDisplayPercent } from './formatDisplay';

interface InventoryDetailModalProps {
  product: G1Product;
  categories: CategoryDef[];
  suppliers: string[];
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}

type DetailTab = 'main' | 'other';
type TextField = Exclude<keyof ReturnType<typeof createInitialEditForm>, 'category' | 'Reserved' | 'VIPnoDiscount'>;

const control = 'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm pointer-coarse:min-h-11';
const secondary = 'min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 pointer-coarse:min-h-11';
const numeric = { type: 'number', step: 'any' } as const;
const whole = { type: 'number', step: 1 } as const;
const money = { ...numeric, min: 0 };
const tabs: DetailTab[] = ['main', 'other'];

function ReadOnlyFields({ fields }: { fields: [string, string | number][] }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
      {fields.map(([name, value]) => (
        <div key={name} className="min-w-0">
          <dt className="text-sm font-medium text-slate-600">{name}</dt>
          <dd className="font-mono-numbers text-sm text-slate-900 [overflow-wrap:anywhere]">{value === '' ? '—' : value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function InventoryDetailModal({ product, categories, suppliers, onClose, onSaved, onDeleted }: InventoryDetailModalProps) {
  const { lang, t, apiCall, showToast, user } = useIms();
  const canViewCost = canViewCostAndMargin(user);
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const [form, setForm] = useState(() => createInitialEditForm(product));
  const [activeTab, setActiveTab] = useState<DetailTab>('main');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const productPath = `/api/g1/products/${encodeURIComponent(product.Barcode)}`;

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    if (!modal.open) modal.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => { if (modal.open) modal.close(); };
  }, []);

  const setTab = (tab: DetailTab) => {
    if (activeTab === tab) return;
    setActiveTab(tab);
    if (body.current) body.current.scrollTop = 0;
  };
  const cancel = () => { if (!saving && !deleting) onClose(); };
  const names = resolveProductDisplayLines(product.Nazov, product.name_zh, lang);
  const category = categories.find(item => item.code === form.category);
  const categoryUnchanged = !!form.category && form.category === product.category;
  const stock = getStockStatus(Number(form.Surplus || 0), product.WarningAt);
  const stockLabel = t(stock === 'out' ? 'invStockOut' : stock === 'low' ? 'invStockLow' : 'invStockIn');
  const stockColor = stock === 'out' ? 'bg-rose-50 text-rose-800' : stock === 'low' ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800';
  const cost = Number(form.Cena2 || 0);
  const vat = calculateVatMetrics(Number(form.Cena || 0), cost);
  const hasCost = hasCostData(cost);
  const yesNo = (value: boolean | number) => value ? tr('是', 'Áno') : tr('否', 'Nie');

  function field(key: TextField, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) {
    return (
      <label className={`grid min-w-0 content-start gap-1 font-medium text-slate-700 ${key === 'Nazov' || key === 'name_zh' ? 'sm:col-span-2' : ''}`}>
        <span>{label}</span>
        <input {...props} className={control} value={form[key]}
          onChange={event => {
            const { value } = event.currentTarget;
            setForm(previous => ({ ...previous, [key]: value }));
          }} />
      </label>
    );
  }

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || deleting) return;
    setSaving(true);
    try {
      await apiCall<G1Product>(productPath, { method: 'PATCH', body: JSON.stringify(buildEditProductPatch(form, canViewCost)) });

      const nameChanged = (product.name_zh || '') !== form.name_zh.trim();
      if ((product.category || '') !== form.category || nameChanged) {
        await apiCall(`${productPath}/category`, {
          method: 'PATCH',
          body: JSON.stringify({ category: form.category || null, ...(nameChanged ? { name_zh: form.name_zh.trim() } : {}) }),
        });
      }
      showToast(tr('商品资料已保存', 'Produkt uložený'), 'success');
      onSaved();
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : tr('保存失败', 'Produkt sa nepodarilo uložiť'), 'error');
      if ((error as { httpStatus?: number } | null)?.httpStatus === 404) {
        onSaved();
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (deleting || saving) return;
    setDeleting(true);
    try {
      await apiCall(productPath, { method: 'DELETE' });
      showToast(tr(`已删除商品 ${product.Nazov}`, 'Produkt vymazaný'), 'success');
      deleteDialog.current?.close();
      onDeleted();
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : tr('删除失败', 'Produkt sa nepodarilo odstrániť'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <dialog ref={dialog} data-testid="inventory-detail-drawer" aria-label={t('invEditTitle')}
        className="m-auto max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] w-[calc(100%-1rem)] max-w-3xl overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-xl backdrop:bg-slate-900/45"
        onCancel={event => { event.preventDefault(); cancel(); }}
        onClick={event => { if (event.target === event.currentTarget) cancel(); }}>
        <form onSubmit={handleSave}
          onInvalid={event => {
            const field = event.target as HTMLInputElement;
            const tab = field.closest<HTMLElement>('[data-detail-tab]')?.dataset.detailTab as DetailTab | undefined;
            if (tab && tab !== activeTab) {
              event.preventDefault();
              setTab(tab);
              requestAnimationFrame(() => { field.focus(); field.reportValidity(); });
            }
          }}
          className="flex max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] min-w-0 flex-col">
          <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
            <div className="min-w-0">
              <h2 className="text-base font-bold [overflow-wrap:anywhere]">{names.line1 || '—'}</h2>
              {names.line2 && <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">{names.line2}</p>}
              {names.line3 && <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">{names.line3}</p>}
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono-numbers text-slate-700">{product.Barcode}</span>
                {product.Kod && <span className="max-w-full text-slate-600 [overflow-wrap:anywhere]">{product.Kod}</span>}
                <span className={`rounded-md px-2 py-0.5 font-semibold ${stockColor}`}>{stockLabel}</span>
              </p>
            </div>
            <button type="button" ref={closeButton} onClick={cancel} disabled={saving || deleting} aria-label={t('close')}
              className="grid size-10 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 pointer-coarse:size-11">
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>

          <div className="shrink-0 border-b border-slate-200 px-4 py-2 sm:px-5">
            <div role="tablist" aria-label={t('invEditTitle')} className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
              {tabs.map(tab => (
                <button key={tab} type="button" role="tab" id={`${id}-tab-${tab}`} aria-controls={`${id}-panel-${tab}`}
                  aria-selected={activeTab === tab} tabIndex={activeTab === tab ? 0 : -1}
                  onClick={() => setTab(tab)}
                  onKeyDown={event => {
                    let next: DetailTab;
                    if (event.key === 'Home') next = 'main';
                    else if (event.key === 'End') next = 'other';
                    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = tab === 'main' ? 'other' : 'main';
                    else return;
                    event.preventDefault();
                    setTab(next);
                    document.getElementById(`${id}-tab-${next}`)?.focus();
                  }}
                  className={`min-h-10 rounded-md px-2 py-1 font-semibold pointer-coarse:min-h-11 ${activeTab === tab ? 'bg-white text-indigo-800 shadow-xs' : 'text-slate-700 hover:bg-white/60'}`}>
                  {tab === 'main' ? tr('重要信息', 'Dôležité údaje') : tr('其他信息', 'Ďalšie údaje')}
                </button>
              ))}
            </div>
          </div>

          <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 text-sm sm:px-5">
            <section id={`${id}-panel-main`} role="tabpanel" aria-labelledby={`${id}-tab-main`} data-detail-tab="main" hidden={activeTab !== 'main'}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid min-w-0 gap-1 font-medium text-slate-700">
                  <span>{t('invColBarcode')}</span>
                  <input readOnly value={product.Barcode} className={`${control} bg-slate-50 font-mono-numbers`} />
                </label>
                {field('Kod', t('invColKod'))}
                {field('Nazov', t('invColName'), { required: true, maxLength: 510 })}
                {field('Supplier', t('invColSupplier'), { list: `${id}-suppliers` })}
                <datalist id={`${id}-suppliers`}>{suppliers.map(supplier => <option key={supplier} value={supplier} />)}</datalist>
                <label className="grid min-w-0 gap-1 font-medium text-slate-700">
                  <span>{t('invColCategory')}</span>
                  <select value={form.category} className={control} onChange={event => {
                    const { value } = event.currentTarget;
                    setForm(previous => ({ ...previous, category: value }));
                  }}>
                    <option value="">{tr('未分类', 'Bez kategórie')}</option>
                    {categoryUnchanged && !category && <option value={form.category}>{form.category}</option>}
                    {categories.map(entry => <option key={entry.code} value={entry.code}>{tr(entry.name_zh, entry.name_sk)}</option>)}
                  </select>
                </label>
                {field('Surplus', t('invColSurplus'), numeric)}
                {field('Cena', t('invColCena'), money)}
                {canViewCost && field('Cena2', t('invColCena2'), money)}
                {field('barcode2nd', tr('第二条码', 'Druhý čiarový kód'), { maxLength: 13 })}
                {field('conv2ndtobarcode', tr('箱规换算率', 'Prepočet balenia'), whole)}
              </div>
              <div className="mt-3">
                <ReadOnlyFields fields={[
                  [tr('品类编码', 'Kód kategórie'), form.category],
                  [tr('中文品类名', 'Čínsky názov kategórie'), category?.name_zh ?? (categoryUnchanged ? product.category_name_zh ?? '' : '')],
                  [tr('斯洛伐克语品类名', 'Slovenský názov kategórie'), category?.name_sk ?? (categoryUnchanged ? product.category_name_sk ?? '' : '')],
                  [t('invColThreshold'), formatQty(product.WarningAt)],
                  [t('invColStatus'), stockLabel],
                  ...(canViewCost ? [
                    [t('invVatNetPrice'), formatEur(vat.netPrice)],
                    [t('invVatNetMargin'), hasCost ? formatEur(vat.netMargin) : '—'],
                    [t('invVatNetRate'), hasCost && vat.netMarginRate !== null ? formatDisplayPercent(vat.netMarginRate, 1, lang) : '—'],
                  ] as [string, string][] : []),
                ]} />
              </div>
            </section>

            <section id={`${id}-panel-other`} role="tabpanel" aria-labelledby={`${id}-tab-other`} data-detail-tab="other" hidden={activeTab !== 'other'}>
              <div className="grid gap-3 sm:grid-cols-2">
                {field('name_zh', tr('中文品名', 'Čínsky názov produktu'), { maxLength: 256 })}
                {field('PurchaseCountry', tr('产地', 'Krajina pôvodu'))}
                {field('ExpiryDate', tr('到期日期', 'Dátum spotreby'), { placeholder: tr('YYYY-MM-DD', 'RRRR-MM-DD') })}
                {field('PovCena', tr('原售价', 'Pôvodná cena'), money)}
                {canViewCost && field('PurchasePrice', tr('参考进货价', 'Referenčná nákupná cena'), money)}
                {field('DPHtype', tr('增值税档位', 'Sadzba DPH'), whole)}
                {field('Mnozstvo', tr('基础规格数量', 'Základné množstvo'), numeric)}
                {field('Shelves', tr('货架数量', 'Regálová zásoba'), numeric)}
                {field('Dozen', tr('每打数量', 'Tucet'), whole)}
                {field('Box', tr('每箱数量', 'Krabica'), whole)}
                {field('menupackage', tr('菜单包装标识', 'Označenie balenia'))}
                <label className="inline-flex min-h-10 items-center gap-2 font-medium">
                  <input type="checkbox" checked={form.Reserved}
                    onChange={event => {
                      const { checked } = event.currentTarget;
                      setForm(previous => ({ ...previous, Reserved: checked }));
                    }} />
                  {tr('已预留', 'Rezervované')}
                </label>
                <label className="inline-flex min-h-10 items-center gap-2 font-medium">
                  <input type="checkbox" checked={form.VIPnoDiscount}
                    onChange={event => {
                      const { checked } = event.currentTarget;
                      setForm(previous => ({ ...previous, VIPnoDiscount: checked }));
                    }} />
                  {tr('不参加会员折扣', 'Bez VIP zľavy')}
                </label>
              </div>

              <div className="mt-3">
                <ReadOnlyFields fields={[
                  [tr('最近入库日期', 'Dátum posledného naskladnenia'), product.InstallDate ? formatDisplayDate(product.InstallDate.slice(0, 10), lang) : '—'],
                  [tr('最近入库数量', 'Posledné naskladnené množstvo'), formatQty(product.LastInstallQty)],
                  ...(canViewCost ? [[t('invVatGross'), formatEur(vat.grossMarginWithVat)]] as [string, string][] : []),
                ]} />
              </div>
              <details className="mt-3 rounded-lg border border-slate-200 p-3">
                <summary className="cursor-pointer font-semibold">{tr('系统字段', 'Systémové údaje')}</summary>
                <div className="mt-2">
                  <ReadOnlyFields fields={[
                    [tr('商品属性 (Element)', 'Vlastnosti (Element)'), product.Element ?? ''],
                    [tr('商品级别 (Class)', 'Trieda (Class)'), product.Class ?? ''],
                    [tr('条码类型', 'Typ čiarového kódu'), product.barcodeType ?? '—'],
                    [tr('商品图片', 'Obrázok produktu'), yesNo(Boolean(product.Picture))],
                    [tr('其他库存 (MoreSurplus)', 'Ďalšia zásoba (MoreSurplus)'), product.MoreSurplus ?? ''],
                    [tr('关联商品 (Companions)', 'Súvisiaci tovar (Companions)'), product.Companions ?? ''],
                    [tr('云端已有记录', 'Existujúci záznam v cloude'), yesNo(product.NotNewForCloud)],
                    [tr('待更新云端', 'Čaká na aktualizáciu cloudu'), yesNo(product.IsUpdateCloud)],
                  ]} />
                </div>
              </details>
            </section>
          </div>

          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-2.5 sm:px-5">
            <button type="button" disabled={saving || deleting} onClick={() => deleteDialog.current?.showModal()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 font-semibold text-rose-800 hover:bg-rose-100 pointer-coarse:min-h-11">
              <Trash2 className="size-4" aria-hidden="true" />{t('delete')}
            </button>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={cancel} disabled={saving || deleting} className={secondary}>{t('cancel')}</button>
              <button type="submit" disabled={saving || deleting} className="min-h-10 rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 pointer-coarse:min-h-11">
                {saving ? tr('正在保存…', 'Ukladá sa…') : t('save')}
              </button>
            </div>
          </footer>
        </form>
      </dialog>

      <dialog ref={deleteDialog} aria-labelledby={`${id}-delete`}
        className="m-auto w-[calc(100%-1rem)] max-w-md rounded-xl border border-slate-200 bg-white p-4 shadow-xl backdrop:bg-slate-900/45"
        onCancel={event => { if (deleting) event.preventDefault(); }}>
        <h3 id={`${id}-delete`} className="font-bold text-rose-800">{t('invDeleteConfirmTitle')}</h3>
        <p className="mt-1 text-slate-700">{t('invDeleteConfirmDesc')}</p>
        <p className="my-3 rounded-lg bg-slate-50 p-2 [overflow-wrap:anywhere]">{names.line1} · {product.Barcode}</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={deleting} onClick={() => deleteDialog.current?.close()} className={secondary}>{t('cancel')}</button>
          <button type="button" disabled={deleting} onClick={() => void handleDelete()}
            className="min-h-10 rounded-lg bg-rose-700 px-3 font-semibold text-white hover:bg-rose-800 disabled:opacity-50 pointer-coarse:min-h-11">{t('confirm')}</button>
        </div>
      </dialog>
    </>
  );
}
