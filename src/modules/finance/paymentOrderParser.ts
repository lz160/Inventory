import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { EmployeeRecord, InsuranceCompanyRecord } from './types';

export type PaymentOrderTemplateType = 'standardny_qr' | 'vub_bulk_order' | 'gemini_ai' | 'unknown';
export type PaymentRowCategory = 'salary' | 'insurance' | 'tax' | 'other';

export interface PdfTextToken {
  page: number;
  x: number;
  y: number;
  str: string;
}

export interface ParsedPaymentOrderRow {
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
}

export interface ParsedPaymentOrderResult {
  template: PaymentOrderTemplateType;
  templateLabel: string;
  payerName: string;
  payerIban: string;
  dueDate: string;
  issueDate: string;
  currency: string;
  declaredTotal: number | null;
  computedTotal: number;
  rows: ParsedPaymentOrderRow[];
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function normalizeAsciiFold(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSlovakAmount(raw: string): number {
  const cleaned = String(raw || '')
    .replace(/[\s\u00a0]/g, '')
    .replace(/EUR/gi, '')
    .replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? round2(num) : 0;
}

export function parseSlovakDate(raw: string): string {
  const s = String(raw || '').trim();
  const m = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (m) {
    const day = m[1].padStart(2, '0');
    const month = m[2].padStart(2, '0');
    const year = m[3];
    return `${year}-${month}-${day}`;
  }
  const iso = s.match(/\d{4}-\d{2}-\d{2}/);
  return iso ? iso[0] : '';
}

export function inferPeriodMonthFromSymbols(vs: string, ss: string, fallbackDate: string): string {
  const ssClean = String(ss || '').replace(/\D/g, '');
  if (/^\d{6}$/.test(ssClean)) {
    const first2 = Number(ssClean.slice(0, 2));
    const first4 = Number(ssClean.slice(0, 4));
    if (first4 >= 2000 && first4 <= 2099) {
      const mm = Number(ssClean.slice(4, 6));
      if (mm >= 1 && mm <= 12) return `${first4}-${String(mm).padStart(2, '0')}`;
    }
    if (first2 >= 1 && first2 <= 12) {
      const yyyy = Number(ssClean.slice(2, 6));
      if (yyyy >= 2000 && yyyy <= 2099) return `${yyyy}-${String(first2).padStart(2, '0')}`;
    }
  }

  const vsClean = String(vs || '').replace(/\D/g, '');
  // Tax prepayment VS format e.g. 1100102026 or 1100062026 -> 1100 + MM + YYYY
  const vsTaxMatch = vsClean.match(/^1100(0[1-9]|1[0-2])(20\d{2})$/);
  if (vsTaxMatch) {
    return `${vsTaxMatch[2]}-${vsTaxMatch[1]}`;
  }

  if (/^\d{4}-\d{2}/.test(fallbackDate)) {
    return fallbackDate.slice(0, 7);
  }
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Bratislava',
    year: 'numeric',
    month: '2-digit',
  }).format(new Date());
}

export function classifyPaymentRow(input: {
  recipientName: string;
  message: string;
  vs: string;
  ks: string;
}): {
  category: PaymentRowCategory;
  cleanRecipient: string;
  insuranceType: string;
  taxType: string;
} {
  const rawRecipient = String(input.recipientName || '').trim();
  const rawMessage = String(input.message || '').trim();
  const ksClean = String(input.ks || '').replace(/\D/g, '');
  const vsClean = String(input.vs || '').replace(/\D/g, '');

  const combined = normalizeAsciiFold(`${rawRecipient} ${rawMessage}`);

  // 1. Tax detection
  if (
    ksClean === '1144' ||
    vsClean.startsWith('1100') ||
    /DANOVY|DAN\s*-?\s*PREDDAV|PREDDAVKOV|URAD|DAŇ/i.test(combined)
  ) {
    const cleanRecipient = rawRecipient || 'Daňový úrad';
    const taxType = /DPH|VAT/i.test(combined)
      ? '增值税'
      : /POKUTA|PENALE/i.test(combined)
      ? '政府罚款'
      : /PREDDAV/i.test(combined)
      ? '代扣预缴所得税'
      : '其他税务';
    return {
      category: 'tax',
      cleanRecipient,
      insuranceType: '',
      taxType,
    };
  }

  // 2. Insurance detection
  if (
    ksClean === '3118' ||
    ksClean === '3558' ||
    /POIST|SOC\.?\s*POIST|SOCIALNA|VSZP|DOVERA|UNION/i.test(combined)
  ) {
    let cleanRecipient = rawRecipient;
    let insuranceType = '医疗保险';
    if (/SOCIALNA|SOC\.?\s*POIST/.test(combined) || ksClean === '3118') {
      insuranceType = '社会保险';
      if (!cleanRecipient) cleanRecipient = 'Sociálna poisťovňa';
    } else if (/VSZP/.test(combined)) {
      if (!cleanRecipient) cleanRecipient = 'VŠZP';
    } else if (/DOVERA/.test(combined)) {
      if (!cleanRecipient) cleanRecipient = 'Dôvera ZP';
    } else if (/UNION/.test(combined)) {
      if (!cleanRecipient) cleanRecipient = 'Union ZP';
    } else if (!cleanRecipient) {
      cleanRecipient = rawMessage || 'Poisťovňa';
    }
    return {
      category: 'insurance',
      cleanRecipient,
      insuranceType,
      taxType: '',
    };
  }

  // 3. Salary detection
  if (
    /OSOBNY UCET|MZDA|VYPLATA|PLAT/.test(combined) ||
    (rawRecipient.length > 0 && !/S\.R\.O\.|A\.S\.|FACTURA|FAKTURA/i.test(combined))
  ) {
    let cleanRecipient = rawRecipient;
    if (!cleanRecipient && rawMessage) {
      const mzdaStrip = rawMessage.replace(/^mzda\s*/i, '').trim();
      cleanRecipient = mzdaStrip || '员工工资 (Mzda)';
    }
    return {
      category: 'salary',
      cleanRecipient: cleanRecipient || '员工工资',
      insuranceType: '',
      taxType: '',
    };
  }

  return {
    category: 'other',
    cleanRecipient: rawRecipient || rawMessage || '其他付款',
    insuranceType: '',
    taxType: '',
  };
}

function buildDefaultNote(input: {
  message: string;
  iban: string;
  vs: string;
  ks: string;
  ss: string;
}): string {
  const parts: string[] = [];
  if (input.message) parts.push(input.message);
  if (input.iban) parts.push(`IBAN ${input.iban.replace(/\s+/g, '')}`);
  const syms: string[] = [];
  if (input.vs) syms.push(`VS:${input.vs}`);
  if (input.ks) syms.push(`KS:${input.ks}`);
  if (input.ss) syms.push(`SS:${input.ss}`);
  if (syms.length > 0) parts.push(syms.join(' '));
  return parts.join(' · ');
}

function parseStandardnyQrPages(
  pages: PdfTextToken[][],
  defaultPayStatus: 'paid' | 'unpaid'
): ParsedPaymentOrderResult {
  let payerName = '';
  let payerIban = '';
  let dueDate = '';
  let issueDate = '';
  let currency = 'EUR';
  let declaredTotalSum = 0;
  let hasDeclaredTotal = false;

  const rows: ParsedPaymentOrderRow[] = [];
  let rowSeq = 1;

  for (const rawPage of pages) {
    const items = [...rawPage].sort((a, b) => b.y - a.y || a.x - b.x);

    // Header items (top region y >= 700)
    if (!payerName) {
      const payerCand = items.find(
        (it) =>
          it.y >= 748 &&
          it.y <= 785 &&
          !/Hromadný príkaz/i.test(it.str) &&
          it.str.trim().length > 3
      );
      if (payerCand) payerName = payerCand.str.trim();
    }

    const pageHeaderVals = items.filter((it) => it.y >= 700 && it.y <= 728);
    for (const it of pageHeaderVals) {
      const s = it.str.trim();
      if (!payerIban && /^SK\d{2}[\s\d]{10,}$/i.test(s)) {
        payerIban = s.replace(/\s+/g, ' ').trim();
      } else if (!dueDate && /\d{2}\.\d{2}\.\d{4}/.test(s)) {
        dueDate = parseSlovakDate(s);
      } else if (/^[A-Z]{3}$/.test(s)) {
        currency = s;
      } else if (/^\d[\d\s\u00a0]*,\d{2}$/.test(s) && it.x >= 240 && it.x <= 360) {
        declaredTotalSum = round2(declaredTotalSum + parseSlovakAmount(s));
        hasDeclaredTotal = true;
      }
    }

    if (!issueDate) {
      const footerDate = items.find((it) => it.y <= 35 && /\d{2}\.\d{2}\.\d{4}/.test(it.str));
      if (footerDate) issueDate = parseSlovakDate(footerDate.str);
    }

    // Find block anchors: label "Názov príjemcu"
    const blockAnchors = items
      .filter((it) => /Názov príjemcu/i.test(it.str))
      .sort((a, b) => b.y - a.y);

    for (let i = 0; i < blockAnchors.length; i++) {
      const anchor = blockAnchors[i];
      const topBound = anchor.y + 8;
      const bottomBound =
        i + 1 < blockAnchors.length ? blockAnchors[i + 1].y + 8 : 35;

      // Filter tokens belonging to this vertical block
      const block = items.filter((it) => it.y < topBound && it.y > bottomBound);

      // Find header labels inside this block
      const sumaLabel = block.find(
        (it) => /^Suma$/i.test(it.str.trim()) && Math.abs(it.y - anchor.y) <= 5
      );
      const ibanLabel = block.find((it) => /IBAN\s*[–-]/i.test(it.str));
      const bicLabel = block.find((it) => /^BIC$/i.test(it.str.trim()));
      const vsLabel = block.find((it) => /Variabilný/i.test(it.str));
      const ksLabel = block.find((it) => /Konštantný/i.test(it.str));
      const ssLabel = block.find((it) => /Špecifický/i.test(it.str));
      const msgLabel = block.find((it) => /Správa pre príjemcu/i.test(it.str));

      const sumaX = sumaLabel ? sumaLabel.x : anchor.x + 310;

      // Recipient name: directly below "Názov príjemcu", left of Suma column
      const recipientTokens = block.filter(
        (it) =>
          it.y < anchor.y - 4 &&
          it.y >= anchor.y - 28 &&
          it.x >= anchor.x - 10 &&
          it.x < sumaX - 25 &&
          !/IBAN|BIC|Suma/i.test(it.str)
      );
      const recipientName = recipientTokens.map((t) => t.str.trim()).join(' ').trim();

      // Amount: directly below Suma label
      const amountToken = block.find(
        (it) =>
          it.y < anchor.y - 4 &&
          it.y >= anchor.y - 28 &&
          it.x >= sumaX - 25 &&
          /\d/.test(it.str)
      );
      const amount = amountToken ? parseSlovakAmount(amountToken.str) : 0;

      // IBAN
      const ibanToken = ibanLabel
        ? block.find(
            (it) =>
              it.y < ibanLabel.y - 3 &&
              it.y >= ibanLabel.y - 26 &&
              it.x < sumaX - 20 &&
              /^SK\d{2}/i.test(it.str.trim())
          )
        : undefined;
      const iban = ibanToken ? ibanToken.str.trim() : '';

      // BIC
      const bicToken = bicLabel
        ? block.find(
            (it) =>
              it.y < bicLabel.y - 3 &&
              it.y >= bicLabel.y - 26 &&
              it.x >= bicLabel.x - 20 &&
              /^[A-Z0-9]{8,11}$/i.test(it.str.trim())
          )
        : undefined;
      const bic = bicToken ? bicToken.str.trim() : '';

      // Symbols (VS, KS, SS)
      const symLabelY = vsLabel?.y ?? ksLabel?.y ?? ssLabel?.y ?? 0;
      const symTokens = symLabelY
        ? block.filter(
            (it) =>
              it.y < symLabelY - 3 &&
              it.y >= symLabelY - 26 &&
              !/Správa|Variabilný|Konštantný|Špecifický/i.test(it.str)
          )
        : [];
      let vs = '';
      let ks = '';
      let ss = '';
      for (const st of symTokens) {
        const val = st.str.trim();
        if (!val) continue;
        const dVs = vsLabel ? Math.abs(st.x - vsLabel.x) : 9999;
        const dKs = ksLabel ? Math.abs(st.x - ksLabel.x) : 9999;
        const dSs = ssLabel ? Math.abs(st.x - ssLabel.x) : 9999;
        const minD = Math.min(dVs, dKs, dSs);
        if (minD === dVs && dVs < 80) vs = val;
        else if (minD === dKs && dKs < 80) ks = val;
        else if (minD === dSs && dSs < 80) ss = val;
      }

      // Message
      const msgTokens = msgLabel
        ? block.filter(
            (it) =>
              it.y < msgLabel.y - 3 &&
              it.y >= msgLabel.y - 24 &&
              it.x >= msgLabel.x - 10
          )
        : [];
      const message = msgTokens.map((t) => t.str.trim()).join(' ').trim();

      // Skip blank placeholder slot at the end of a page
      if (!recipientName && amount === 0 && !iban) {
        continue;
      }

      const effectiveDate = dueDate || issueDate || new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Bratislava',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      const classified = classifyPaymentRow({
        recipientName,
        message,
        vs,
        ks,
      });
      const month = inferPeriodMonthFromSymbols(vs, ss, effectiveDate);

      rows.push({
        tempId: `po-row-${rowSeq++}`,
        selected: true,
        category: classified.category,
        recipient_name: classified.cleanRecipient,
        amount,
        iban,
        bic,
        vs,
        ks,
        ss,
        message,
        payment_date: effectiveDate,
        month,
        pay_status: defaultPayStatus,
        employee_id: null,
        insurance_company_id: null,
        insurance_type: classified.insuranceType,
        tax_type: classified.taxType,
        note: buildDefaultNote({ message, iban, vs, ks, ss }),
      });
    }
  }

  const computedTotal = round2(rows.reduce((sum, r) => sum + r.amount, 0));

  return {
    template: 'standardny_qr',
    templateLabel: '标准二维码批量付款单 (QR príkaz)',
    payerName,
    payerIban,
    dueDate: dueDate || issueDate,
    issueDate: issueDate || dueDate,
    currency,
    declaredTotal: hasDeclaredTotal ? declaredTotalSum : null,
    computedTotal,
    rows,
  };
}

function parseVubBulkOrderPages(
  pages: PdfTextToken[][],
  defaultPayStatus: 'paid' | 'unpaid'
): ParsedPaymentOrderResult {
  let payerName = '';
  let payerIban = '';
  let dueDate = '';
  let issueDate = '';
  const currency = 'EUR';
  let declaredTotalSum = 0;
  let hasDeclaredTotal = false;

  const rows: ParsedPaymentOrderRow[] = [];
  let rowSeq = 1;

  for (const rawPage of pages) {
    const items = [...rawPage].sort((a, b) => b.y - a.y || a.x - b.x);

    if (!dueDate) {
      const splatny = items.find((it) => /Splatný dňa/i.test(it.str));
      if (splatny) dueDate = parseSlovakDate(splatny.str);
    }
    if (!payerName) {
      const bankItem = items.find((it) => /banka|Všeobecná úverová/i.test(it.str));
      if (bankItem) payerName = bankItem.str.trim();
    }
    if (!payerIban) {
      const payerLabel = items.find((it) => /IBAN platiteľa/i.test(it.str));
      if (payerLabel) {
        const val = items.find(
          (it) => it.y < payerLabel.y - 5 && it.y >= payerLabel.y - 30 && /^SK\d{2}/i.test(it.str.trim())
        );
        if (val) payerIban = val.str.trim();
      }
    }
    if (!issueDate) {
      const vystLabel = items.find((it) => /Miesto a dátum vystavenia/i.test(it.str));
      if (vystLabel) {
        const val = items.find(
          (it) =>
            it.y > vystLabel.y + 4 &&
            it.y <= vystLabel.y + 40 &&
            /\d{2}\.\d{2}\.\d{4}/.test(it.str)
        );
        if (val) issueDate = parseSlovakDate(val.str);
      }
    }

    const totalLabel = items.find((it) => /Suma celkom/i.test(it.str));
    if (totalLabel) {
      const totalVal = items.find(
        (it) =>
          Math.abs(it.y - totalLabel.y) <= 4 &&
          it.x > totalLabel.x + 20 &&
          /\d/.test(it.str)
      );
      if (totalVal) {
        declaredTotalSum = round2(declaredTotalSum + parseSlovakAmount(totalVal.str));
        hasDeclaredTotal = true;
      }
    }

    // Locate table header coordinates dynamically
    const ibanHdr = items.find((it) => /^IBAN$/i.test(it.str.trim()));
    const bicHdr = items.find((it) => /^BIC$/i.test(it.str.trim()));
    const sumaHdr = items.find((it) => /^Suma|^EUR$/i.test(it.str.trim()) && it.y < 450 && it.y > 380);
    const vsHdr = items.find((it) => /^Variabilný/i.test(it.str.trim()));
    const ksHdr = items.find((it) => /^Konšt/i.test(it.str.trim()));
    const ssHdr = items.find((it) => /^Špecifický/i.test(it.str.trim()));
    const textHdr = items.find((it) => /^Text$/i.test(it.str.trim()));
    const recHdr = items.find((it) => /^Názov príjemcu$/i.test(it.str.trim()));

    const tableTopY = (vsHdr?.y ?? ibanHdr?.y ?? 413) - 4;
    const tableBottomY = (totalLabel?.y ?? 250) + 4;

    const bicStart = bicHdr ? bicHdr.x - 25 : 170;
    const sumaStart = sumaHdr ? sumaHdr.x - 20 : 240;
    const vsStart = vsHdr ? vsHdr.x - 10 : 294;
    const ksStart = ksHdr ? ksHdr.x - 6 : 350;
    const ssStart = ssHdr ? ssHdr.x - 6 : 386;
    const textStart = textHdr ? textHdr.x - 52 : 440;
    const recStart = recHdr ? recHdr.x - 30 : 625;

    const tableItems = items.filter((it) => it.y < tableTopY && it.y > tableBottomY);

    // Group table items by horizontal row (tolerance +-3.5pt)
    const rowBuckets: PdfTextToken[][] = [];
    for (const it of tableItems) {
      const bucket = rowBuckets.find((b) => Math.abs(b[0].y - it.y) <= 3.5);
      if (bucket) bucket.push(it);
      else rowBuckets.push([it]);
    }
    rowBuckets.sort((a, b) => b[0].y - a[0].y);

    for (const bucket of rowBuckets) {
      bucket.sort((a, b) => a.x - b.x);
      let iban = '';
      let bic = '';
      let amountStr = '';
      let vs = '';
      let ks = '';
      let ss = '';
      const textParts: string[] = [];
      const recParts: string[] = [];

      for (const cell of bucket) {
        const s = cell.str.trim();
        if (!s) continue;
        if (cell.x < bicStart) iban = s;
        else if (cell.x < sumaStart) bic = s;
        else if (cell.x < vsStart) amountStr = s;
        else if (cell.x < ksStart) vs = s;
        else if (cell.x < ssStart) ks = s;
        else if (cell.x < textStart) ss = s;
        else if (cell.x < recStart) textParts.push(s);
        else recParts.push(s);
      }

      const amount = parseSlovakAmount(amountStr);
      const message = textParts.join(' ').trim();
      const recipientRaw = recParts.join(' ').trim();

      if (!iban && amount === 0 && !message && !recipientRaw) continue;

      const effectiveDate = dueDate || issueDate || new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Bratislava',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      const classified = classifyPaymentRow({
        recipientName: recipientRaw,
        message,
        vs,
        ks,
      });
      const month = inferPeriodMonthFromSymbols(vs, ss, effectiveDate);

      rows.push({
        tempId: `po-row-${rowSeq++}`,
        selected: true,
        category: classified.category,
        recipient_name: classified.cleanRecipient,
        amount,
        iban,
        bic,
        vs,
        ks,
        ss,
        message,
        payment_date: effectiveDate,
        month,
        pay_status: defaultPayStatus,
        employee_id: null,
        insurance_company_id: null,
        insurance_type: classified.insuranceType,
        tax_type: classified.taxType,
        note: buildDefaultNote({ message, iban, vs, ks, ss }),
      });
    }
  }

  const computedTotal = round2(rows.reduce((sum, r) => sum + r.amount, 0));

  return {
    template: 'vub_bulk_order',
    templateLabel: 'VUB 银行批量付款单 (Hromadný príkaz)',
    payerName,
    payerIban,
    dueDate: dueDate || issueDate,
    issueDate: issueDate || dueDate,
    currency,
    declaredTotal: hasDeclaredTotal ? declaredTotalSum : null,
    computedTotal,
    rows,
  };
}

export function parsePaymentOrderTokens(
  pages: PdfTextToken[][],
  defaultPayStatus: 'paid' | 'unpaid' = 'paid'
): ParsedPaymentOrderResult {
  const allText = pages.flat().map((t) => t.str).join(' ');
  const normalized = normalizeAsciiFold(allText);

  if (
    normalized.includes('HROMADNY PRIKAZ NA UHRADU S QR KODOM') ||
    normalized.includes('IBAN – CISLO UCTU PRIJEMCU') ||
    normalized.includes('IBAN - CISLO UCTU PRIJEMCU') ||
    normalized.includes('SPRAVA PRE PRIJEMCU')
  ) {
    return parseStandardnyQrPages(pages, defaultPayStatus);
  }

  if (
    normalized.includes('HROMADNY PRIKAZ K UHRADE') ||
    (normalized.includes('VARIABILNY') && normalized.includes('SUMA CELKOM'))
  ) {
    return parseVubBulkOrderPages(pages, defaultPayStatus);
  }

  return {
    template: 'unknown',
    templateLabel: '未识别模板',
    payerName: '',
    payerIban: '',
    dueDate: '',
    issueDate: '',
    currency: 'EUR',
    declaredTotal: null,
    computedTotal: 0,
    rows: [],
  };
}

export function enrichParsedRowsWithStoreMatches(
  rows: ParsedPaymentOrderRow[],
  employees: EmployeeRecord[],
  insuranceCompanies: InsuranceCompanyRecord[]
): ParsedPaymentOrderRow[] {
  const normalizedEmployees = employees.map((emp) => {
    const fold = normalizeAsciiFold(emp.name);
    return {
      emp,
      fold,
      tokens: fold.split(' ').filter((t) => t.length >= 2),
    };
  });

  const normalizedIns = insuranceCompanies.map((ic) => ({
    ic,
    fold: normalizeAsciiFold(ic.name),
  }));

  return rows.map((row) => {
    let employeeId = row.employee_id;
    let insuranceCompanyId = row.insurance_company_id;
    const recFold = normalizeAsciiFold(`${row.recipient_name} ${row.message}`);
    const recTokens = normalizeAsciiFold(row.recipient_name)
      .split(' ')
      .filter((t) => t.length >= 2);

    if (row.category === 'salary' && !employeeId && recTokens.length > 0) {
      // Exact or token-set match
      const exact = normalizedEmployees.find(
        (e) =>
          e.fold === normalizeAsciiFold(row.recipient_name) ||
          (recTokens.length >= 2 && recTokens.every((tk) => e.tokens.includes(tk))) ||
          (recTokens.length === 1 && e.tokens.includes(recTokens[0]))
      );
      if (exact) {
        employeeId = exact.emp.id;
      }
    }

    if (row.category === 'insurance' && !insuranceCompanyId) {
      const matchedIns = normalizedIns.find((item) => {
        if (recFold.includes('SOCIALNA') || recFold.includes('SOC. POIST') || row.ks === '3118') {
          return item.fold.includes('SOCIALNA');
        }
        if (recFold.includes('VSZP')) {
          return item.fold.includes('VSZP');
        }
        if (recFold.includes('ALLIANZ')) {
          return item.fold.includes('ALLIANZ');
        }
        if (recFold.includes('UNION')) {
          return item.fold.includes('UNION');
        }
        if (recFold.includes('DOVERA')) {
          return item.fold.includes('DOVERA');
        }
        return false;
      });
      if (matchedIns) {
        insuranceCompanyId = matchedIns.ic.id;
      }
    }

    return {
      ...row,
      employee_id: employeeId,
      insurance_company_id: insuranceCompanyId,
    };
  });
}

export const paymentOrderFileMaxBytes = 6 * 1024 * 1024;
const pdfDeadlineMs = 8_000;
const pdfMaxOutputBytes = 3 * 1024 * 1024;

const pdfErrorMessages: Record<string, string> = {
  pages: '单个付款 PDF 最多 24 页，请拆分文件后重试。',
  text: '付款 PDF 的文字内容过多，请拆分文件后重试。',
  invalid: '无法读取付款 PDF，请使用银行导出的原版文件或手动填写。',
};

export async function extractPdfTokensFromBuffer(buffer: Buffer, signal?: AbortSignal): Promise<PdfTextToken[][]> {
  if (buffer.length > paymentOrderFileMaxBytes) throw new Error('单个付款文件不能超过 6 MiB。');
  if (signal?.aborted) throw new Error('付款文件解析已取消或超时。');

  const source = new URL('./paymentOrderPdf.mjs', import.meta.url);
  const entry = fileURLToPath(existsSync(source) ? source : new URL('../src/modules/finance/paymentOrderPdf.mjs', import.meta.url));
  const nodeArgs = ['--max-old-space-size=128', '--max-semi-space-size=8', entry];
  const prlimit = '/usr/bin/prlimit';
  const limited = process.platform === 'linux' && existsSync(prlimit);
  return new Promise((resolve, reject) => {
    const child = spawn(limited ? prlimit : process.execPath,
      limited ? ['--data=402653184', '--core=0', '--', process.execPath, ...nodeArgs] : nodeArgs,
      { stdio: ['pipe', 'pipe', 'ignore'], env: { LANG: 'C.UTF-8' } }
    );
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;
    const stop = (message: string) => {
      if (failure) return;
      failure = new Error(message);
      child.kill('SIGKILL');
    };
    const cancel = () => stop('付款文件解析已取消或超时。');
    const deadline = setTimeout(() => stop('付款 PDF 解析超时，请拆分文件或手动填写。'), pdfDeadlineMs);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();

    child.once('error', () => { failure ??= new Error(pdfErrorMessages.invalid); });
    child.stdin.on('error', () => { /* The close handler reports child failure. */ });
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return;
      size += chunk.length;
      if (size > pdfMaxOutputBytes) stop(pdfErrorMessages.text);
      else chunks.push(chunk);
    });
    child.once('close', (code) => {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', cancel);
      if (failure || code !== 0) return reject(failure ?? new Error(pdfErrorMessages.invalid));
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString());
        if (Array.isArray(result?.pages)) return resolve(result.pages);
        const reason = Object.hasOwn(pdfErrorMessages, result?.error) ? result.error : 'invalid';
        return reject(new Error(pdfErrorMessages[reason]));
      } catch {
        return reject(new Error(pdfErrorMessages.invalid));
      }
    });
    child.stdin.end(buffer);
  });
}
