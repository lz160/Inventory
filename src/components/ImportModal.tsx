import { useReceivingLocale } from '../i18n/receiving';
import React, { useEffect, useRef, useState } from 'react';
import { X, Upload, FileText, Sparkles, AlertCircle, Copy, Check, FileSpreadsheet } from 'lucide-react';
import { importWorkbook, MAX_WORKBOOK_BYTES } from '../modules/excel/importWorkbook';
import { assertNotPurchaseAuditReport, parseImportText, parseImportedUnitPrice, POS_IMPORT_HEADERS, getSamplePurchaseItems } from '../utils/reconciliation';
import { imsRequest, localizeImsMessage } from '../utils/imsApi';
import type { PendingImportLine } from '../modules/receiving/types';

const slovakSample = [
  '1\tSklenený pohár\t\t3.50\t\t8580000000001\t24\tSKU-001\t1.42\tDodávateľ s.r.o.',
  '2\tKeramická miska\t\t5.20\t4.80\t8580000000002\t12\tSKU-002\t2.10\tDodávateľ s.r.o.',
].join('\n');

interface ImportModalProps {
  canReplaceOrder: boolean;
  targetOrderTitle?: string;
  onClose: () => void;
  onImportItems: (
    newItems: PendingImportLine[],
    batchTitle: string,
    mode: 'new_order' | 'replace' | 'append'
  ) => Promise<boolean>;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  canReplaceOrder,
  targetOrderTitle,
  onClose,
  onImportItems,
}) => {
  const { lang, tr } = useReceivingLocale();
  const [activeTab, setActiveTab] = useState<'text' | 'ai'>('text');
  const [batchTitle, setBatchTitle] = useState('');
  const [rawText, setRawText] = useState('');
  const [selectedImportMode, setImportMode] = useState<'new_order' | 'replace' | 'append'>('new_order');
  const importMode = !targetOrderTitle || (!canReplaceOrder && selectedImportMode === 'replace') ? 'new_order' : selectedImportMode;
  const [copiedTemplate, setCopiedTemplate] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileRequest = useRef<AbortController | null>(null);
  useEffect(() => () => fileRequest.current?.abort(), []);

  const stageImport = async (items: PendingImportLine[], title: string) => {
    if (!items.length) throw new Error(tr("没有可导入的商品。请检查货单内容后重试。", "Doklad neobsahuje položky na import. Skontrolujte súbor a skúste to znova."));
    if (await onImportItems(items, title, importMode)) onClose();
  };

  const standardHeader = POS_IMPORT_HEADERS.join('\t');

  const handleCopyHeader = () => {
    navigator.clipboard.writeText(standardHeader);
    setCopiedTemplate(true);
    setTimeout(() => setCopiedTemplate(false), 2000);
  };

  const handleLoadSample = () => {
    if (lang === 'sk') {
      setRawText(slovakSample);
      setBatchTitle('Vzorová príjemka');
      return;
    }
    const sample = getSamplePurchaseItems();
    const rows = sample.map(
      (item) =>
        `${item.name}\t${item.chineseName}\t${item.unitPrice}\t${item.discountPrice}\t${item.barcode}\t${item.expectedQty}\t${item.itemNo}\t${item.unitPrice2}\t${item.supplier}`
    );
    setRawText(`${standardHeader}\n${rows.join('\n')}`);
    setBatchTitle('亚太免税美妆采购进货单');
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || isImporting) return;
    e.target.value = '';

    fileRequest.current?.abort();
    const request = new AbortController();
    fileRequest.current = request;
    setImportError(null);
    setRawText('');
    setIsImporting(true);
    try {
      if (file.size > MAX_WORKBOOK_BYTES) throw new Error(tr("单个货单文件不能超过 24 MB。", "Súbor dokladu nesmie presiahnuť 24 MB."));
      const text = /\.xlsx?$/i.test(file.name)
        ? await importWorkbook('receiving', file, { filename: file.name }, request.signal)
        : await file.text();
      if (request.signal.aborted || !text) return;
      setRawText(text);
      const title = file.name.replace(/\.[^/.]+$/, '');
      setBatchTitle(title);
      await stageImport(parseImportText(text, { allowMissingUnitPrice: true }), title);
    } catch (error) {
      if (!request.signal.aborted) setImportError(error instanceof Error ? error.message : tr("货单文件读取失败。", "Súbor dokladu sa nepodarilo načítať."));
    } finally {
      if (fileRequest.current === request) setIsImporting(false);
    }
  };

  const handleConfirmTextImport = async () => {
    setIsImporting(true);
    setImportError(null);
    try {
      const parsed = parseImportText(rawText, { allowMissingUnitPrice: true });
      if (parsed.length === 0) {
        setImportError(tr("没有可导入的商品。请填写标准 10 列模板后重试。", "Nie sú k dispozícii položky na import. Vyplňte šablónu s 10 stĺpcami."));
        return;
      }
      await stageImport(parsed, batchTitle || tr("新建进货批次", "Nový doklad o príjme"));
    } catch (err) {
      setImportError(err instanceof Error ? err.message : tr("进货单导入失败", "Doklad sa nepodarilo importovať."));
    } finally {
      setIsImporting(false);
    }
  };

  const handleAiParse = async () => {
    if (!rawText.trim()) {
      setImportError(tr("请先在下方输入或粘贴进货单文本或不规则表格", "Najprv zadajte text dokladu alebo vložte tabuľku."));
      return;
    }
    setIsImporting(true);
    setImportError(null);
    try {
      assertNotPurchaseAuditReport(rawText.trimStart().split(/\r?\n/, 1)[0]);
      const res = await imsRequest('/api/parse-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: rawText }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || tr("AI解析失败", "Spracovanie pomocou AI sa nepodarilo."));
      }
      if (Array.isArray(data.items) && data.items.length > 0) {
        const mapped: PendingImportLine[] = data.items.map((it: any, idx: number) => ({
          id: `ai-item-${Date.now()}-${idx}`,
          seq: it.seq || idx + 1,
          name: it.name || `${tr("商品", "Položka")}-${idx + 1}`,
          chineseName: it.chineseName || '',
          unitPrice: parseImportedUnitPrice(it.unitPrice),
          discountPrice: Number(it.discountPrice) || Number(it.unitPrice) || 0,
          barcode: String(it.barcode || ''),
          expectedQty: Number(it.expectedQty) || 0,
          itemNo: String(it.itemNo || ''),
          unitPrice2: Number(it.unitPrice2) || 0,
          supplier: String(it.supplier || ''),
          receivedQty: 0,
          damagedQty: 0,
          actualBilledPrice: Number(it.discountPrice) || Number(it.unitPrice) || 0,
          notes: '',
        }));
        await stageImport(mapped, batchTitle || tr("AI智能识别进货单", "Doklad rozpoznaný pomocou AI"));
      } else {
        throw new Error(tr("未识别到有效的商品条目", "Nepodarilo sa rozpoznať platné položky tovaru."));
      }
    } catch (err: any) {
      setImportError(err.message || tr("AI解析失败，建议直接使用文本格式快速粘贴导入", "Spracovanie pomocou AI zlyhalo. Skúste vložiť údaje v textovom formáte."));
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">{tr("导入进货单", "Import dokladu o príjme")}</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {tr("上传 Excel 或 CSV 后，货单会直接进入待比价列表。", "Nahratý súbor Excel alebo CSV sa pridá do zoznamu na porovnanie cien.")}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label={tr("关闭", "Zavrieť")}
            disabled={isImporting}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab & Batch title */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-100 bg-slate-50/70 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-lg">
            <button
              onClick={() => setActiveTab('text')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'text'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 inline mr-1" />
              {tr("粘贴表格或文字", "Import z tabuľky alebo textu")}
            </button>
            <button
              onClick={() => setActiveTab('ai')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'ai'
                  ? 'bg-white text-indigo-700 shadow-2xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 inline mr-1 text-indigo-600" />
              {tr("用 AI 识别货单", "Rozpoznávanie pomocou AI")}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 whitespace-nowrap">{tr("货单名称", "Názov dokladu")}</span>
            <input
              type="text"
              value={batchTitle}
              onChange={(e) => setBatchTitle(e.target.value)}
              className="text-xs bg-white border border-slate-200 px-2.5 py-1 rounded-md text-slate-800 font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500"
              placeholder={tr("输入货单名称", "Názov dokladu")}
            />
          </div>
        </div>

        {/* Content Body */}
        <div className="p-5 flex-1 overflow-y-auto space-y-4 text-xs">
          {/* Template Info Card */}
          <div className="bg-indigo-50/50 border border-indigo-100 rounded-lg p-3 text-slate-700">
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-semibold text-indigo-900 text-xs">{tr("10 列货单模板", "Šablóna s 10 stĺpcami")}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyHeader}
                  className="text-indigo-600 hover:text-indigo-800 font-medium inline-flex items-center gap-1"
                >
                  {copiedTemplate ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedTemplate ? tr("已复制表头", "Hlavička je skopírovaná") : tr("复制表头", "Skopírovať hlavičku")}</span>
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="text-indigo-600 hover:text-indigo-800 font-medium underline"
                >
                  {tr("填入示例数据", "Vložiť vzorové údaje")}
                </button>
              </div>
            </div>
            {lang === 'sk' ? (
              <p className="mb-1.5">Poradie, názov, čínsky názov, cena, akciová cena, čiarový kód, množstvo, kód tovaru, nákupná cena, dodávateľ. V súbore ponechajte pôvodnú hlavičku.</p>
            ) : (
              <div className="bg-white/80 p-2 rounded border border-indigo-100/60 font-mono text-sm text-slate-600 overflow-x-auto whitespace-nowrap">
                {POS_IMPORT_HEADERS.join(' · ')}
              </div>
            )}
          </div>

          {/* Textarea */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-slate-500">
              <label htmlFor="import-raw-text" className="font-medium text-slate-700">
                {activeTab === 'text'
                  ? tr("从 Excel 复制表格，再粘贴到这里", "Vložte údaje z dokladu. Celú tabuľku môžete skopírovať z Excelu (Ctrl+C / Ctrl+V).")
                  : tr("粘贴送货单或发票上的文字", "Vložte text dodacieho listu alebo faktúry.")}
              </label>
              <label className="cursor-pointer text-indigo-600 hover:text-indigo-800 font-medium inline-flex items-center gap-1">
                <Upload className="w-3.5 h-3.5" />
                <span>{tr("上传 Excel/CSV 文件", "Nahrať Excel alebo CSV")}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt,.tsv"
                  onChange={handleFileUpload}
                  disabled={isImporting}
                  className="hidden"
                />
              </label>
            </div>

            <textarea
              id="import-raw-text"
              rows={8}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={tr(`示例格式：\n1\tSK-II神仙水230ml\t神仙水\t1540\t1180\t4979004070008\t24\tSKI-FTE\t1150\t日韩美妆社\n2\t小棕瓶50ml\t特润修护\t890\t620\t0887167485488\t50\tEL-ANR\t610\t亚太免税仓`, `Príklad formátu:\n${slovakSample}`)}
              className="w-full p-3 font-mono text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-slate-50 focus:bg-white text-slate-800"
            />
          </div>

          {/* Import Mode Switch */}
          {targetOrderTitle && <fieldset disabled={isImporting} className="flex flex-wrap items-center gap-4 text-xs text-slate-600 pt-1">
            <span className="font-medium text-slate-700">{tr("导入模式:", "Režim importu")}</span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="importMode"
                value="new_order"
                checked={importMode === 'new_order'}
                onChange={() => setImportMode('new_order')}
                className="text-indigo-600 focus:ring-indigo-500"
              />
              <span className="font-semibold text-indigo-900">{tr("新建货单", "Vytvoriť nový doklad")}</span>
            </label>
            {canReplaceOrder && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  value="replace"
                  checked={importMode === 'replace'}
                  onChange={() => setImportMode('replace')}
                  className="text-indigo-600 focus:ring-indigo-500"
                />
                <span>{tr("比价后替换当前货单", "Po porovnaní nahradiť aktuálny doklad")}</span>
              </label>
            )}
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="importMode"
                value="append"
                checked={importMode === 'append'}
                onChange={() => setImportMode('append')}
                className="text-indigo-600 focus:ring-indigo-500"
              />
              <span>{tr("比价后追加到当前货单", "Po porovnaní doplniť položky do aktuálneho dokladu")}</span>
            </label>
            {importMode !== 'new_order' && <p className="w-full break-words">{tr("当前货单", "Aktuálny doklad")} · {targetOrderTitle}</p>}
          </fieldset>}

          {importError && (
            <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-lg flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{localizeImsMessage(importError)}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="text-sm text-slate-400">
            {tr("确认比价后，货单进入对货列表。", "Po potvrdení cien sa doklad presunie na kontrolu príjmu.")}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isImporting}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
            >
              {tr("取消", "Zrušiť")}
            </button>
            {activeTab === 'text' ? (
              <button
                type="button"
                onClick={handleConfirmTextImport}
                disabled={isImporting || !rawText.trim()}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-colors shadow-xs"
              >
                {isImporting ? tr("正在保存…", "Ukladá sa…") : tr("导入并等待比价", "Importovať na porovnanie cien")}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleAiParse}
                disabled={isImporting || !rawText.trim()}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-colors shadow-xs inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isImporting ? tr("正在识别货单…", "Rozpoznávajú sa údaje…") : tr("识别货单", "Rozpoznať údaje pomocou AI")}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
