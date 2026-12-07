import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ImsLang } from '../../../i18n/translations';
import { paymentOrderTemplateLabel, paymentOrderWarning } from './paymentOrderCopy';
import { createPortal } from 'react-dom';
import {
  Upload,
  Plus,
  Trash2,
  CheckCircle2,
  FileSpreadsheet,
  AlertTriangle,
  Loader2,
  ClipboardPaste,
  Eraser,
  ArrowRight,
  ChevronDown,
} from 'lucide-react';
import { formatDisplayDate } from '../formatDisplay';
import { useIms } from '../../../context/ImsContext';
import { formatEur } from '../../../utils/imsApi';
import { roundCurrency } from '../../../modules/finance/calculations';
import {
  buildRecipientSuggestions,
  filterRecipientSuggestions,
  inferCategoryAndLinksFromRecipient,
  type PaymentOrderCategory,
  type RecipientSuggestionOption,
} from '../../../modules/finance/paymentOrderSources';
import type { EmployeeRecord, InsuranceCompanyRecord, TaxTypeRecord } from '../../../modules/finance/types';

export type PaymentRowCategory = PaymentOrderCategory;

export interface PaymentOrderRowDraft {
  tempId: string;
  selected: boolean;
  category: PaymentRowCategory;
  recipient_name: string;
  amount: string;
  iban: string;
  bic: string;
  vs: string;
  ks: string;
  ss: string;
  message: string;
  payment_date: string;
  month: string;
  pay_status: 'paid' | 'unpaid';
  employee_id: string;
  insurance_company_id: string;
  insurance_type: string;
  tax_type: string;
  note: string;
}

interface ParsedFileSummary {
  fileName: string;
  template: string;
  templateLabel: string;
  payerName: string;
  payerIban: string;
  dueDate: string;
  issueDate: string;
  currency: string;
  declaredTotal: number | null;
  computedTotal: number;
  rowCount: number;
  warning?: string;
}

interface ParseApiResponse {
  results: ParsedFileSummary[];
  rows: Array<{
    tempId: string;
    selected: boolean;
    category: PaymentRowCategory;
    recipient_name: string;
    amount: number;
    iban: string;
    bic: string;
    vs: string;
    ks: string;
    ss: string;
    message: string;
    payment_date: string;
    month: string;
    pay_status: 'paid' | 'unpaid';
    employee_id: number | null;
    insurance_company_id: number | null;
    insurance_type: string;
    tax_type: string;
    note: string;
  }>;
  totalComputed: number;
  declaredTotal: number | null;
  fileCount: number;
}

interface CommitApiResponse {
  committedCount: number;
  totalAmount: number;
  payrollCount: number;
  insuranceCount: number;
  taxCount: number;
  otherCount: number;
  expenseIds: number[];
}

interface PaymentOrderImportPanelProps {
  employees: EmployeeRecord[];
  insuranceCompanies: InsuranceCompanyRecord[];
  taxTypes?: TaxTypeRecord[];
  onCommitted: () => Promise<void> | void;
  onGoToLedger: () => void;
}

function getTodayIso(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

let draftSeq = 1;
function nextTempId(): string {
  return `excel-row-${Date.now()}-${draftSeq++}`;
}

function createEmptyRow(defaultDate: string): PaymentOrderRowDraft {
  return {
    tempId: nextTempId(),
    selected: true,
    category: 'salary',
    recipient_name: '',
    amount: '',
    iban: '',
    bic: '',
    vs: '',
    ks: '',
    ss: '',
    message: '',
    payment_date: defaultDate,
    month: defaultDate.slice(0, 7),
    pay_status: 'paid',
    employee_id: '',
    insurance_company_id: '',
    insurance_type: '',
    tax_type: '',
    note: '',
  };
}

function fileToBase64(file: File, lang: ImsLang): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error(lang === 'zh' ? `读取文件失败: ${file.name}` : `Súbor ${file.name} sa nepodarilo prečítať.`));
    reader.readAsDataURL(file);
  });
}

function parseCategoryInput(raw: string): PaymentRowCategory {
  const v = raw.trim().toLowerCase();
  if (v.includes('工资') || v.includes('salary') || v.includes('mzda')) return 'salary';
  if (v.includes('保险') || v.includes('ins') || v.includes('poist')) return 'insurance';
  if (v.includes('税') || v.includes('罚款') || v.includes('tax') || v.includes('dan')) return 'tax';
  return 'other';
}

function parseAmountText(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[\s\u00a0]/g, '')
    .replace(/EUR|€/gi, '')
    .replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? String(roundCurrency(num)) : '';
}

export const PaymentOrderImportPanel: React.FC<PaymentOrderImportPanelProps> = ({
  employees,
  insuranceCompanies,
  taxTypes,
  onCommitted,
  onGoToLedger,
}) => {
  const { lang, apiCall, showToast } = useIms();
  const zh = lang === 'zh';
  const todayIso = getTodayIso();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);

  const [rows, setRows] = useState<PaymentOrderRowDraft[]>(() => [createEmptyRow(todayIso)]);
  const [fileSummaries, setFileSummaries] = useState<ParsedFileSummary[]>([]);
  const [declaredTotal, setDeclaredTotal] = useState<number | null>(null);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [commitResult, setCommitResult] = useState<CommitApiResponse | null>(null);

  // Auxiliary recipient input dropdown state
  const [activeSuggestRowId, setActiveSuggestRowId] = useState<string | null>(null);
  const [suggestRect, setSuggestRect] = useState<{ top: number; left: number; width: number } | null>(null);
  const [highlightedSuggestIdx, setHighlightedSuggestIdx] = useState<number>(-1);

  // Bulk apply controls
  const [bulkDate, setBulkDate] = useState(todayIso);
  const [bulkMonth, setBulkMonth] = useState(todayIso.slice(0, 7));
  const [bulkStatus, setBulkStatus] = useState<'paid' | 'unpaid'>('paid');

  const allSuggestions = useMemo(
    () => buildRecipientSuggestions(employees, insuranceCompanies, zh, taxTypes),
    [employees, insuranceCompanies, zh, taxTypes]
  );

  const activeRow = useMemo(
    () => (activeSuggestRowId ? rows.find((r) => r.tempId === activeSuggestRowId) ?? null : null),
    [activeSuggestRowId, rows]
  );

  const filteredSuggestions = useMemo(() => {
    if (!activeRow) return [];
    return filterRecipientSuggestions(allSuggestions, activeRow.recipient_name);
  }, [activeRow, allSuggestions]);

  useEffect(() => {
    if (!activeSuggestRowId) return;
    const closeOnScrollOrResize = () => {
      setActiveSuggestRowId(null);
      setSuggestRect(null);
    };
    const scroller = tableContainerRef.current;
    scroller?.addEventListener('scroll', closeOnScrollOrResize);
    window.addEventListener('resize', closeOnScrollOrResize);
    return () => {
      scroller?.removeEventListener('scroll', closeOnScrollOrResize);
      window.removeEventListener('resize', closeOnScrollOrResize);
    };
  }, [activeSuggestRowId]);

  const stats = useMemo(() => {
    let selectedCount = 0;
    let selectedTotal = 0;
    let allTotal = 0;
    for (const r of rows) {
      const amt = Number(String(r.amount).replace(',', '.')) || 0;
      allTotal += amt;
      if (r.selected) {
        selectedCount += 1;
        selectedTotal += amt;
      }
    }
    return {
      selectedCount,
      selectedTotal: roundCurrency(selectedTotal),
      allTotal: roundCurrency(allTotal),
    };
  }, [rows]);

  const allSelected = rows.length > 0 && rows.every((r) => r.selected);

  const updateRow = useCallback((tempId: string, patch: Partial<PaymentOrderRowDraft>) => {
    setRows((prev) => prev.map((r) => (r.tempId === tempId ? { ...r, ...patch } : r)));
  }, []);

  const openSuggestionsForInput = useCallback((tempId: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setActiveSuggestRowId(tempId);
    setSuggestRect({
      top: rect.bottom + 2,
      left: rect.left,
      width: Math.max(rect.width, 270),
    });
    setHighlightedSuggestIdx(-1);
  }, []);

  const applySuggestionOption = useCallback(
    (tempId: string, opt: RecipientSuggestionOption) => {
      updateRow(tempId, {
        recipient_name: opt.value,
        category: opt.category,
        employee_id: opt.employee_id ?? '',
        insurance_company_id: opt.insurance_company_id ?? '',
        insurance_type: opt.insurance_type ?? '',
        tax_type: opt.tax_type ?? '',
      });
      setActiveSuggestRowId(null);
      setSuggestRect(null);
      setHighlightedSuggestIdx(-1);
    },
    [updateRow]
  );

  const handleRecipientTextChange = useCallback(
    (tempId: string, val: string) => {
      const inferred = inferCategoryAndLinksFromRecipient(val, employees, insuranceCompanies, taxTypes);
      if (inferred.matched && inferred.category) {
        updateRow(tempId, {
          recipient_name: val,
          category: inferred.category,
          employee_id: inferred.employee_id ?? '',
          insurance_company_id: inferred.insurance_company_id ?? '',
          insurance_type: inferred.insurance_type ?? '',
          tax_type: inferred.tax_type ?? '',
        });
      } else {
        updateRow(tempId, {
          recipient_name: val,
          employee_id: '',
          insurance_company_id: '',
        });
      }
      setHighlightedSuggestIdx(-1);
    },
    [employees, insuranceCompanies, taxTypes, updateRow]
  );

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) return;
      setParsing(true);
      setCommitResult(null);
      try {
        const payloadFiles = await Promise.all(
          files.map(async (f) => ({
            fileName: f.name,
            mimeType: f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/jpeg'),
            dataBase64: await fileToBase64(f, lang),
          }))
        );

        const res = await apiCall<ParseApiResponse>('/api/finance/payment-order/parse', {
          method: 'POST',
          body: JSON.stringify({ files: payloadFiles, defaultPayStatus: 'paid' }),
        });

        const mapped: PaymentOrderRowDraft[] = res.rows.map((r) => ({
          tempId: nextTempId(),
          selected: true,
          category: r.category,
          recipient_name: r.recipient_name,
          amount: r.amount.toFixed(2),
          iban: r.iban,
          bic: r.bic,
          vs: r.vs,
          ks: r.ks,
          ss: r.ss,
          message: r.message,
          payment_date: r.payment_date || todayIso,
          month: r.month || todayIso.slice(0, 7),
          pay_status: r.pay_status || 'paid',
          employee_id: r.employee_id ? String(r.employee_id) : '',
          insurance_company_id: r.insurance_company_id ? String(r.insurance_company_id) : '',
          insurance_type: r.insurance_type || '',
          tax_type: r.tax_type || '',
          note: r.note || '',
        }));

        setFileSummaries(res.results);
        setDeclaredTotal(res.declaredTotal);

        if (mapped.length > 0) {
          setRows((prev) => {
            const hasUserEntries = prev.some(
              (r) =>
                r.recipient_name.trim() !== '' ||
                r.amount.trim() !== '' ||
                r.note.trim() !== ''
            );
            return hasUserEntries ? [...prev, ...mapped] : mapped;
          });
          if (res.results[0]?.dueDate) {
            setBulkDate(res.results[0].dueDate);
            setBulkMonth(res.results[0].dueDate.slice(0, 7));
          }
          showToast(
            zh
              ? `已识别 ${res.results.length} 个文件，共 ${mapped.length} 条付款明细`
              : `Rozpoznaných ${mapped.length} položiek`,
            'success'
          );
        } else {
          const warn = res.results.flatMap((r) => r.warning ? [paymentOrderWarning(r.warning, lang)] : []).join(zh ? '；' : ' ');
          showToast(warn || (zh ? '未识别出明细，请手动填写下方表格' : 'Žiadne položky'), 'error');
        }
      } catch (err: any) {
        showToast(err?.message || (zh ? '识别文件失败' : 'Chyba rozpoznávania'), 'error');
      } finally {
        setParsing(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [apiCall, lang, showToast, todayIso, zh]
  );

  const importTsvLines = useCallback(
    (rawText: string) => {
      const lines = rawText
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0);
      if (lines.length === 0) return 0;

      const parsedRows: PaymentOrderRowDraft[] = [];
      for (const line of lines) {
        const cols = line.split('\t').map((c) => c.trim());
        if (
          parsedRows.length === 0 &&
          /^(类别|分类|category|收款|recipient|金额|amount)/i.test(cols[0] || '')
        ) {
          continue;
        }
        let category: PaymentRowCategory = 'salary';
        let hasExplicitCategory = false;
        let recipient = '';
        let amount = '';
        let paymentDate = bulkDate;
        let month = bulkMonth;
        let vs = '';
        let note = '';

        if (cols.length <= 2) {
          recipient = cols[0] || '';
          amount = parseAmountText(cols[1] || '');
        } else if (cols.length === 3) {
          category = parseCategoryInput(cols[0] || '');
          hasExplicitCategory = true;
          recipient = cols[1] || '';
          amount = parseAmountText(cols[2] || '');
        } else {
          category = parseCategoryInput(cols[0] || '');
          hasExplicitCategory = true;
          recipient = cols[1] || '';
          amount = parseAmountText(cols[2] || '');
          if (cols[3] && /^\d{4}-\d{2}-\d{2}$/.test(cols[3])) paymentDate = cols[3];
          if (cols[4] && /^\d{4}-\d{2}$/.test(cols[4])) month = cols[4];
          const extraCols = cols.slice(5);
          if (extraCols[0] && /^SK\d{2}/i.test(extraCols[0].replace(/\s+/g, ''))) {
            vs = extraCols[1] || '';
            note = extraCols.slice(2).join(' ');
          } else {
            vs = extraCols[0] || '';
            note = extraCols.slice(1).join(' ');
          }
        }

        if (!recipient && !amount) continue;
        const inferred = inferCategoryAndLinksFromRecipient(
          recipient,
          employees,
          insuranceCompanies,
          taxTypes
        );
        const resolvedCat = inferred.matched && inferred.category
          ? inferred.category
          : hasExplicitCategory
          ? category
          : 'other';

        parsedRows.push({
          tempId: nextTempId(),
          selected: true,
          category: resolvedCat,
          recipient_name: recipient,
          amount,
          iban: '',
          bic: '',
          vs,
          ks: '',
          ss: '',
          message: '',
          payment_date: paymentDate,
          month,
          pay_status: bulkStatus,
          employee_id: inferred.employee_id ?? '',
          insurance_company_id: inferred.insurance_company_id ?? '',
          insurance_type:
            inferred.insurance_type || (resolvedCat === 'insurance' ? '社会/医疗保险' : ''),
          tax_type:
            inferred.tax_type || (resolvedCat === 'tax' ? '代扣预缴所得税' : ''),
          note,
        });
      }

      if (parsedRows.length > 0) {
        setRows((prev) => {
          const hasUserEntries = prev.some(
            (r) =>
              r.recipient_name.trim() !== '' ||
              r.amount.trim() !== '' ||
              r.note.trim() !== ''
          );
          return hasUserEntries ? [...prev, ...parsedRows] : parsedRows;
        });
      }
      return parsedRows.length;
    },
    [bulkDate, bulkMonth, bulkStatus, employees, insuranceCompanies, taxTypes]
  );

  const handleGridPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!text.includes('\t') || !text.includes('\n')) {
      return;
    }
    const count = importTsvLines(text);
    if (count > 0) {
      e.preventDefault();
      showToast(zh ? `已从剪贴板导入 ${count} 行` : `Importovaných ${count} riadkov`, 'success');
    }
  };

  const handleGridKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>,
    rowIdx: number,
    colIdx: number
  ) => {
    if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (e.currentTarget.tagName === 'SELECT' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      return;
    }

    const targetRow = e.key === 'ArrowUp' ? rowIdx - 1 : rowIdx + 1;
    if (e.key === 'Enter' && targetRow >= rows.length) {
      e.preventDefault();
      setRows((prev) => [...prev, createEmptyRow(bulkDate)]);
      requestAnimationFrame(() => {
        const nextEl = tableContainerRef.current?.querySelector<HTMLElement>(
          `[data-grid-row="${rowIdx + 1}"][data-grid-col="${colIdx}"]`
        );
        nextEl?.focus();
      });
      return;
    }

    if (targetRow >= 0 && targetRow < rows.length) {
      e.preventDefault();
      const el = tableContainerRef.current?.querySelector<HTMLElement>(
        `[data-grid-row="${targetRow}"][data-grid-col="${colIdx}"]`
      );
      el?.focus();
    }
  };

  const handleRecipientKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: PaymentOrderRowDraft,
    rowIdx: number
  ) => {
    const isPopupOpen = activeSuggestRowId === row.tempId && filteredSuggestions.length > 0;
    if (isPopupOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setActiveSuggestRowId(null);
        setSuggestRect(null);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedSuggestIdx((prev) =>
          prev + 1 < filteredSuggestions.length ? prev + 1 : 0
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedSuggestIdx((prev) =>
          prev > 0 ? prev - 1 : filteredSuggestions.length - 1
        );
        return;
      }
      if (e.key === 'Enter' && highlightedSuggestIdx >= 0 && filteredSuggestions[highlightedSuggestIdx]) {
        e.preventDefault();
        applySuggestionOption(row.tempId, filteredSuggestions[highlightedSuggestIdx]);
        return;
      }
    }
    handleGridKeyDown(e, rowIdx, 1);
  };

  const handleCommitBatch = async () => {
    const selectedRows = rows.filter((r) => r.selected);
    if (selectedRows.length === 0) {
      showToast(zh ? '请先勾选至少一条要录入的明细' : 'Vyberte aspoň jeden riadok', 'error');
      return;
    }

    const payloadRows = [];
    for (let i = 0; i < selectedRows.length; i++) {
      const r = selectedRows[i];
      const numAmt = Number(String(r.amount).replace(',', '.'));
      if (!Number.isFinite(numAmt) || numAmt <= 0) {
        showToast(
          zh
            ? `勾选的第 ${i + 1} 条「${r.recipient_name || '未命名'}」金额必须大于 0`
            : `Suma v riadku ${i + 1} musí byť > 0`,
          'error'
        );
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.payment_date)) {
        showToast(zh ? `请填写有效的付款日期 (YYYY-MM-DD)` : 'Neplatný dátum platby', 'error');
        return;
      }

      // Run final source inference if user didn't click suggestion item directly
      const inferred = inferCategoryAndLinksFromRecipient(
        r.recipient_name,
        employees,
        insuranceCompanies
      );

      payloadRows.push({
        category: r.category,
        recipient_name: r.recipient_name.trim(),
        amount: roundCurrency(numAmt),
        iban: r.iban.trim(),
        bic: r.bic.trim(),
        vs: r.vs.trim(),
        ks: r.ks.trim(),
        ss: r.ss.trim(),
        message: r.message.trim(),
        payment_date: r.payment_date,
        month: r.month || r.payment_date.slice(0, 7),
        pay_status: r.pay_status,
        employee_id: r.employee_id
          ? Number(r.employee_id)
          : inferred.employee_id
          ? Number(inferred.employee_id)
          : null,
        insurance_company_id: r.insurance_company_id
          ? Number(r.insurance_company_id)
          : inferred.insurance_company_id
          ? Number(inferred.insurance_company_id)
          : null,
        insurance_type: r.insurance_type.trim() || inferred.insurance_type || '',
        tax_type: r.tax_type.trim() || inferred.tax_type || '',
        note: r.note.trim(),
      });
    }

    setCommitting(true);
    try {
      const res = await apiCall<CommitApiResponse>('/api/finance/payment-order/commit', {
        method: 'POST',
        body: JSON.stringify({ rows: payloadRows }),
      });
      setCommitResult(res);
      showToast(
        zh
          ? `一键录入成功：共 ${res.committedCount} 笔，合计 ${formatEur(res.totalAmount)}`
          : `Úspešne zaevidovaných ${res.committedCount} platieb`,
        'success'
      );
      setRows((prev) => {
        const remaining = prev.filter((r) => !r.selected);
        return remaining.length > 0 ? remaining : [createEmptyRow(todayIso)];
      });
      setFileSummaries([]);
      setDeclaredTotal(null);
      await onCommitted();
    } catch (err: any) {
      showToast(err?.message || (zh ? '批量录入失败' : 'Chyba uloženia'), 'error');
    } finally {
      setCommitting(false);
    }
  };

  const applyBulkToSelected = (field: 'payment_date' | 'month' | 'pay_status') => {
    setRows((prev) =>
      prev.map((r) => {
        if (!r.selected) return r;
        if (field === 'payment_date') return { ...r, payment_date: bulkDate };
        if (field === 'month') return { ...r, month: bulkMonth };
        return { ...r, pay_status: bulkStatus };
      })
    );
  };

  return (
    <div data-testid="payment-order-import-panel" className="space-y-4">
      {/* Top Upload & Instructions Strip */}
      <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
              <span>
                {zh
                  ? '工资单 / 银行批量付款单智能识别与 Excel 核对录入'
                  : 'Rozpoznávanie hromadných príkazov (Mzdy / Odvody / Dane)'}
              </span>
            </h3>
            <p className="text-xs text-slate-500">
              {zh
                ? '支持解析银行批量付款单 PDF；点击或输入「收款人 / 机构」即可从员工档案、保险公司及税务种类自动辅助输入并识别分类。'
                : 'Automatické čítanie PDF príkazov alebo manuálne vyplnenie s našepkávačom zamestnancov, poisťovní a daní.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              data-testid="payment-order-file-input"
              type="file"
              accept=".pdf,image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleFilesSelected(e.target.files);
              }}
            />
            <button
              type="button"
              data-testid="payment-order-upload-btn"
              disabled={parsing}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 whitespace-nowrap"
            >
              {parsing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{parsing ? (zh ? '正在识别...' : 'Spracovávam...') : zh ? '上传付款单 PDF / 图片' : 'Nahrať PDF / obrázok'}</span>
            </button>
            <button
              type="button"
              data-testid="payment-order-add-row-btn"
              onClick={() => setRows((prev) => [...prev, createEmptyRow(bulkDate)])}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{zh ? '添加空白行' : 'Pridať riadok'}</span>
            </button>
            <button
              type="button"
              data-testid="payment-order-paste-toggle-btn"
              onClick={() => setPasteOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>{zh ? '从 Excel 粘贴' : 'Vložiť z Excelu'}</span>
            </button>
          </div>
        </div>

        {/* Drag & drop zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer?.files?.length) {
              void handleFilesSelected(e.dataTransfer.files);
            }
          }}
          className={`rounded-lg border border-dashed px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 transition-colors ${
            isDragging
              ? 'border-indigo-500 bg-indigo-50/70 text-indigo-800'
              : 'border-slate-300 bg-slate-50/70 text-slate-600'
          }`}
        >
          <span>
            {zh
              ? '可将多个银行付款单 PDF 直接拖拽到此处（自动区分工资、保险与税务并匹配员工档案）。'
              : 'Pretiahnite sem PDF súbory hromadných príkazov na automatické rozpoznanie.'}
          </span>
          <span className="font-mono-numbers text-sm text-slate-500">
            {zh ? '支持格式：PDF (QR príkaz / VUB) · JPG / PNG' : 'PDF · JPG · PNG'}
          </span>
        </div>

        {/* Optional paste textarea */}
        {pasteOpen && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-700">
              <span className="font-semibold">
                {zh
                  ? '从 Excel 或 WPS 复制表格，再粘贴到这里。可以只填收款人和金额，也可填写分类、日期、月份、付款编号（VS）和备注。'
                  : 'Vložte riadky z Excelu (oddelené tabulátorom)'}
              </span>
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="text-slate-500 hover:text-slate-800"
              >
                {zh ? '收起' : 'Zavrieť'}
              </button>
            </div>
            <textarea
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={(zh
                    ? '工资\t张小玲\t1350.00\t2026-11-06\t2026-10\t\n保险\tSociálna poisťovňa\t1445.22\t2026-11-06\t2026-10'
                    : 'Mzda\tJana Nováková\t1350.00\t2026-11-06\t2026-10\t\nPoistenie\tSociálna poisťovňa\t1445.22\t2026-11-06\t2026-10')}
              className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs font-mono-numbers focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const cnt = importTsvLines(pasteText);
                  if (cnt > 0) {
                    setPasteText('');
                    setPasteOpen(false);
                    showToast(zh ? `已导入 ${cnt} 行` : `Vložených ${cnt} riadkov`, 'success');
                  } else {
                    showToast(zh ? '未检测到有效行，请检查粘贴内容' : 'Žiadne platné riadky', 'error');
                  }
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
              >
                {zh ? '导入到表格' : 'Importovať do tabuľky'}
              </button>
            </div>
          </div>
        )}

        {/* Parsed file summaries */}
        {fileSummaries.length > 0 && (
          <div data-testid="payment-order-parse-summary" className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/50">
            {fileSummaries.map((f, idx) => {
              const matchedSum =
                f.declaredTotal !== null && Math.abs(f.declaredTotal - f.computedTotal) < 0.02;
              return (
                <div key={`${f.fileName}-${idx}`} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold text-slate-900">{f.fileName}</span>
                    <span className="text-slate-500">{paymentOrderTemplateLabel(f.template, f.templateLabel, lang)}</span>
                    {f.dueDate && (
                      <span className="font-mono-numbers text-slate-700">
                        {zh ? '到期/付款日:' : 'Splatnosť:'} {formatDisplayDate(f.dueDate, lang)}
                      </span>
                    )}
                    {f.payerIban && (
                      <span className="font-mono-numbers text-slate-500">{f.payerIban}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono-numbers">
                    <span className="text-slate-700">
                      {f.rowCount} {zh ? '笔' : 'pol.'} · {formatEur(f.computedTotal)}
                    </span>
                    {f.declaredTotal !== null && (
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          matchedSum ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {matchedSum ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        )}
                        {matchedSum
                          ? zh
                            ? `总额核对一致 (${formatEur(f.declaredTotal)})`
                            : `Súčet sedí (${formatEur(f.declaredTotal)})`
                          : zh
                          ? `原单合计 ${formatEur(f.declaredTotal)}`
                          : `Na doklade ${formatEur(f.declaredTotal)}`}
                      </span>
                    )}
                    {f.warning && <span className="text-amber-700 font-sans">{paymentOrderWarning(f.warning, lang)}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Commit success feedback */}
        {commitResult && (
          <div
            data-testid="payment-order-commit-banner"
            className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-900"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>
                {zh
                  ? `已一键录入 ${commitResult.committedCount} 笔付款（工资 ${commitResult.payrollCount} · 保险 ${commitResult.insuranceCount} · 税款 ${commitResult.taxCount} · 其他 ${commitResult.otherCount}），总金额 ${formatEur(commitResult.totalAmount)}，已同步计入支出台账与对应明细。`
                  : `Zaevidovaných ${commitResult.committedCount} položiek (${formatEur(commitResult.totalAmount)}).`}
              </span>
            </div>
            <button
              type="button"
              onClick={onGoToLedger}
              className="inline-flex items-center gap-1 font-semibold text-emerald-800 hover:text-emerald-950 underline underline-offset-2"
            >
              <span>{zh ? '查看支出记录' : 'Prejsť do knihy výdavkov'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Excel-Style Grid Workspace */}
      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {/* Bulk Edit & Submit Toolbar */}
        <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded-md px-2 py-1">
              <span className="text-slate-500 whitespace-nowrap">{zh ? '付款日' : 'Dátum'}</span>
              <input
                type="date"
                aria-label={zh ? '批量付款日期' : 'Hromadný dátum platby'}
                value={bulkDate}
                onChange={(e) => setBulkDate(e.target.value)}
                className="font-mono-numbers text-xs text-slate-800 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => applyBulkToSelected('payment_date')}
                className="text-indigo-700 font-semibold hover:underline pl-1 border-l border-slate-200"
              >
                {zh ? '应用' : 'Použiť'}
              </button>
            </div>

            <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded-md px-2 py-1">
              <span className="text-slate-500 whitespace-nowrap">{zh ? '所属月份' : 'Obdobie'}</span>
              <input
                type="month"
                aria-label={zh ? '批量所属月份' : 'Hromadné obdobie'}
                value={bulkMonth}
                onChange={(e) => setBulkMonth(e.target.value)}
                className="font-mono-numbers text-xs text-slate-800 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => applyBulkToSelected('month')}
                className="text-indigo-700 font-semibold hover:underline pl-1 border-l border-slate-200"
              >
                {zh ? '应用' : 'Použiť'}
              </button>
            </div>

            <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded-md px-2 py-1">
              <select
                aria-label={zh ? '批量状态' : 'Hromadný stav'}
                value={bulkStatus}
                onChange={(e) => setBulkStatus(e.target.value === 'unpaid' ? 'unpaid' : 'paid')}
                className="text-xs text-slate-800 bg-transparent focus:outline-none"
              >
                <option value="paid">{zh ? '已付款' : 'Uhradené'}</option>
                <option value="unpaid">{zh ? '待付款' : 'Neuhradené'}</option>
              </select>
              <button
                type="button"
                onClick={() => applyBulkToSelected('pay_status')}
                className="text-indigo-700 font-semibold hover:underline pl-1 border-l border-slate-200"
              >
                {zh ? '应用' : 'Použiť'}
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setRows([createEmptyRow(todayIso)]);
                setFileSummaries([]);
                setDeclaredTotal(null);
                setCommitResult(null);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-slate-600 hover:text-rose-700 hover:border-rose-300"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>{zh ? '清空表格' : 'Vyčistiť'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="text-xs text-slate-700 font-mono-numbers">
              <span>
                {zh ? `已选 ${stats.selectedCount} / ${rows.length} 笔` : `Vybrané ${stats.selectedCount}/${rows.length}`}
              </span>
              <span className="mx-2 text-slate-300">|</span>
              <span data-testid="payment-order-selected-total" className="font-bold text-slate-900">
                {formatEur(stats.selectedTotal)}
              </span>
              {declaredTotal !== null && (
                <span className="ml-2 text-slate-500">
                  ({zh ? '单据合计' : 'Doklad'}: {formatEur(declaredTotal)})
                </span>
              )}
            </div>

            <button
              type="button"
              data-testid="payment-order-commit-btn"
              disabled={committing || stats.selectedCount === 0}
              onClick={handleCommitBatch}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
            >
              {committing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              <span>
                {committing
                  ? zh
                    ? '正在录入...'
                    : 'Ukladám...'
                  : zh
                  ? '核对无误，一键录入'
                  : 'Potvrdiť a hromadne zaevidovať'}
              </span>
            </button>
          </div>
        </div>

        {/* Excel-style Grid Table (13 columns) */}
        <div
          ref={tableContainerRef}
          onPaste={handleGridPaste}
          className="overflow-x-auto max-h-[58vh]"
        >
          <table
            data-testid="payment-order-excel-table"
            className="w-full border-collapse text-xs text-left"
          >
            <thead className="sticky top-0 z-10 bg-slate-100 text-slate-700 font-semibold">
              <tr>
                <th className="border-b border-r border-slate-300 px-2 py-2 w-8 text-center">
                  <input
                    type="checkbox"
                    aria-label={zh ? '全选' : 'Vybrať všetko'}
                    checked={allSelected}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setRows((prev) => prev.map((r) => ({ ...r, selected: checked })));
                    }}
                    className="w-3.5 h-3.5 rounded border-slate-400 text-indigo-600"
                  />
                </th>
                <th className="border-b border-r border-slate-300 px-2 py-2 w-9 text-center font-mono-numbers">#</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[100px]">{zh ? '分类' : 'Kategória'}</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[230px]">{zh ? '收款人 / 机构' : 'Príjemca'}</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[115px] text-right">{zh ? '金额 (EUR)' : 'Suma (EUR)'}</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[130px]">{zh ? '付款日期' : 'Dátum platby'}</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[135px]">{zh ? '所属月份' : 'Obdobie'}</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[92px]">{zh ? '状态' : 'Stav'}</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[120px]">VS</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[72px]">KS</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[92px]">SS</th>
                <th className="border-b border-r border-slate-300 px-2.5 py-2 min-w-[210px]">{zh ? '附言 / 备注' : 'Správa / Poznámka'}</th>
                <th className="border-b border-slate-300 px-2 py-2 w-9 text-center">{zh ? '删' : ''}</th>
              </tr>
            </thead>
            <tbody className="bg-white">
              {rows.map((row, rowIdx) => (
                <tr
                  key={row.tempId}
                  data-testid={`excel-row-${rowIdx}`}
                  className={row.selected ? 'hover:bg-indigo-50/20' : 'bg-slate-50/70 opacity-60'}
                >
                  <td className="border-b border-r border-slate-200 px-2 py-1 text-center">
                    <input
                      type="checkbox"
                      aria-label={zh ? `选择第 ${rowIdx + 1} 行` : `Vybrať riadok ${rowIdx + 1}`}
                      checked={row.selected}
                      onChange={(e) => updateRow(row.tempId, { selected: e.target.checked })}
                      className="w-3.5 h-3.5 rounded border-slate-400 text-indigo-600"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 px-2 py-1 text-center font-mono-numbers text-slate-500 bg-slate-50">
                    {rowIdx + 1}
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <select
                      data-grid-row={rowIdx}
                      data-grid-col={0}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 0)}
                      value={row.category}
                      onChange={(e) => {
                        const nextCat = e.target.value as PaymentRowCategory;
                        updateRow(row.tempId, {
                          category: nextCat,
                          insurance_type:
                            nextCat === 'insurance' && !row.insurance_type ? '社会/医疗保险' : row.insurance_type,
                          tax_type:
                            nextCat === 'tax' && !row.tax_type ? '代扣预缴所得税' : row.tax_type,
                        });
                      }}
                      className="w-full h-8 px-2 bg-transparent text-xs font-semibold text-slate-800 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    >
                      <option value="salary">{zh ? '工资发放' : 'Mzda'}</option>
                      <option value="insurance">{zh ? '保险缴费' : 'Poistenie'}</option>
                      <option value="tax">{zh ? '税款缴纳' : 'Daň'}</option>
                      <option value="other">{zh ? '其他支出' : 'Ostatné'}</option>
                    </select>
                  </td>
                  <td className="border-b border-r border-slate-200 p-0 relative">
                    <div className="flex items-center">
                      <input
                        type="text"
                        autoComplete="off"
                        data-grid-row={rowIdx}
                        data-grid-col={1}
                        onFocus={(e) => openSuggestionsForInput(row.tempId, e.currentTarget)}
                        onBlur={() => {
                          setActiveSuggestRowId((cur) => (cur === row.tempId ? null : cur));
                        }}
                        onKeyDown={(e) => handleRecipientKeyDown(e, row, rowIdx)}
                        value={row.recipient_name}
                        onChange={(e) => {
                          openSuggestionsForInput(row.tempId, e.currentTarget);
                          handleRecipientTextChange(row.tempId, e.target.value);
                        }}
                        placeholder={zh ? '输入或选择员工 / 保险 / 税种' : 'Meno / Poisťovňa / Daň'}
                        className="w-full h-8 pl-2.5 pr-6 bg-transparent text-xs text-slate-900 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                      />
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={zh ? '展开辅助输入选项' : 'Otvoriť zoznam'}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const inputEl = e.currentTarget.previousElementSibling as HTMLInputElement | null;
                          if (activeSuggestRowId === row.tempId) {
                            setActiveSuggestRowId(null);
                            setSuggestRect(null);
                          } else if (inputEl) {
                            inputEl.focus();
                            openSuggestionsForInput(row.tempId, inputEl);
                          }
                        }}
                        className="absolute right-1 p-1 text-slate-400 hover:text-indigo-600"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      data-grid-row={rowIdx}
                      data-grid-col={2}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 2)}
                      value={row.amount}
                      onChange={(e) => updateRow(row.tempId, { amount: e.target.value })}
                      placeholder="0.00"
                      className="w-full h-8 px-2.5 bg-transparent text-xs text-right font-mono-numbers font-bold text-slate-900 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="date"
                      data-grid-row={rowIdx}
                      data-grid-col={3}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 3)}
                      value={row.payment_date}
                      onChange={(e) => updateRow(row.tempId, { payment_date: e.target.value })}
                      className="w-full h-8 px-2 bg-transparent text-xs font-mono-numbers text-slate-800 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="month"
                      data-grid-row={rowIdx}
                      data-grid-col={4}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 4)}
                      value={row.month}
                      onChange={(e) => updateRow(row.tempId, { month: e.target.value })}
                      className="w-full h-8 px-2 bg-transparent text-xs font-mono-numbers text-slate-800 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <select
                      data-grid-row={rowIdx}
                      data-grid-col={5}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 5)}
                      value={row.pay_status}
                      onChange={(e) =>
                        updateRow(row.tempId, {
                          pay_status: e.target.value === 'unpaid' ? 'unpaid' : 'paid',
                        })
                      }
                      className="w-full h-8 px-2 bg-transparent text-xs text-slate-800 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    >
                      <option value="paid">{zh ? '已付款' : 'Uhradené'}</option>
                      <option value="unpaid">{zh ? '待付款' : 'Neuhradené'}</option>
                    </select>
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="text"
                      data-grid-row={rowIdx}
                      data-grid-col={6}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 6)}
                      value={row.vs}
                      onChange={(e) => updateRow(row.tempId, { vs: e.target.value })}
                      className="w-full h-8 px-2 bg-transparent text-xs font-mono-numbers text-slate-700 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="text"
                      data-grid-row={rowIdx}
                      data-grid-col={7}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 7)}
                      value={row.ks}
                      onChange={(e) => updateRow(row.tempId, { ks: e.target.value })}
                      className="w-full h-8 px-2 bg-transparent text-xs font-mono-numbers text-slate-700 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="text"
                      data-grid-row={rowIdx}
                      data-grid-col={8}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 8)}
                      value={row.ss}
                      onChange={(e) => updateRow(row.tempId, { ss: e.target.value })}
                      className="w-full h-8 px-2 bg-transparent text-xs font-mono-numbers text-slate-700 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-r border-slate-200 p-0">
                    <input
                      type="text"
                      data-grid-row={rowIdx}
                      data-grid-col={9}
                      onKeyDown={(e) => handleGridKeyDown(e, rowIdx, 9)}
                      value={row.note}
                      onChange={(e) => updateRow(row.tempId, { note: e.target.value })}
                      placeholder={zh ? '附言或补充说明' : 'Poznámka'}
                      className="w-full h-8 px-2.5 bg-transparent text-xs text-slate-700 focus:bg-indigo-50/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                    />
                  </td>
                  <td className="border-b border-slate-200 px-1.5 py-1 text-center">
                    <button
                      type="button"
                      onClick={() =>
                        setRows((prev) => {
                          const next = prev.filter((r) => r.tempId !== row.tempId);
                          return next.length > 0 ? next : [createEmptyRow(todayIso)];
                        })
                      }
                      aria-label={zh ? `删除第 ${rowIdx + 1} 行` : `Vymazať riadok ${rowIdx + 1}`}
                      className="p-1 text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 bg-slate-100 border-t border-slate-300 font-semibold text-xs text-slate-800">
              <tr>
                <td colSpan={4} className="border-r border-slate-300 px-3 py-2">
                  {zh
                    ? `合计（已勾选 ${stats.selectedCount} 笔 / 共 ${rows.length} 行 · 按 Enter 自动下移或新增行）`
                    : `Spolu (vybraných ${stats.selectedCount} / ${rows.length})`}
                </td>
                <td className="border-r border-slate-300 px-2.5 py-2 text-right font-mono-numbers font-bold text-indigo-800">
                  {formatEur(stats.selectedTotal)}
                </td>
                <td colSpan={8} className="px-3 py-2 text-slate-500 font-normal">
                  {zh
                    ? '输入员工、保险公司或税种后，系统会自动填写分类。检查每笔付款后，点击「核对无误，一键录入」保存。'
                    : 'Pri zadaní mena zamestnanca, poisťovne alebo dane sa kategória rozpozná automaticky'}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Portal-mounted Auxiliary Input Dropdown */}
      {activeSuggestRowId &&
        suggestRect &&
        filteredSuggestions.length > 0 &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-testid="recipient-autocomplete-menu"
            style={{
              position: 'fixed',
              top: `${Math.min(suggestRect.top, window.innerHeight - 240)}px`,
              left: `${suggestRect.left}px`,
              width: `${suggestRect.width}px`,
              zIndex: 60,
            }}
            className="max-h-56 overflow-y-auto rounded-lg border border-slate-300 bg-white shadow-lg divide-y divide-slate-100 text-xs"
          >
            {filteredSuggestions.map((opt, idx) => {
              const isHighlighted = idx === highlightedSuggestIdx;
              const srcColor =
                opt.category === 'salary'
                  ? 'text-indigo-700'
                  : opt.category === 'insurance'
                  ? 'text-emerald-700'
                  : 'text-amber-700';
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`recipient-option-${opt.id}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySuggestionOption(activeSuggestRowId, opt);
                  }}
                  className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition-colors ${
                    isHighlighted ? 'bg-indigo-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className="font-medium text-slate-900 truncate">{opt.value}</span>
                  <span className={`text-sm font-semibold shrink-0 ${srcColor}`}>
                    {opt.sourceLabel}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
};
