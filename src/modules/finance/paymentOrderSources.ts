import type { EmployeeRecord, InsuranceCompanyRecord, TaxTypeRecord } from './types';

export type PaymentOrderCategory = 'salary' | 'insurance' | 'tax' | 'other';

export interface TaxKindOption {
  value: string;
  zhLabel: string;
  skLabel: string;
  keywords: string[];
}

export const TAX_KIND_OPTIONS: TaxKindOption[] = [
  {
    value: '代扣预缴所得税',
    zhLabel: '代扣预缴所得税',
    skLabel: 'Preddavok na daň',
    keywords: ['PREDDAVOK', 'PREDDAVKOV', 'DAN - PREDDAVOK', '代扣预缴所得税', '所得税'],
  },
  {
    value: '增值税',
    zhLabel: '增值税',
    skLabel: 'DPH / VAT',
    keywords: ['DPH', 'VAT', '增值税'],
  },
  {
    value: '其他税务',
    zhLabel: '其他税务',
    skLabel: 'Iná daň',
    keywords: ['其他税务', 'DANOVY URAD', 'URAD', 'TAX'],
  },
  {
    value: '政府罚款',
    zhLabel: '政府罚款',
    skLabel: 'Štátna pokuta',
    keywords: ['POKUTA', 'PENALE', '政府罚款', '罚款'],
  },
];

export interface RecipientSuggestionOption {
  id: string;
  category: 'salary' | 'insurance' | 'tax';
  value: string;
  sourceLabel: string;
  employee_id?: string;
  insurance_company_id?: string;
  insurance_type?: string;
  tax_type?: string;
}

export interface InferredRecipientMatch {
  matched: boolean;
  category?: PaymentOrderCategory;
  employee_id?: string;
  insurance_company_id?: string;
  insurance_type?: string;
  tax_type?: string;
}

export function foldAsciiUpper(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildRecipientSuggestions(
  employees: EmployeeRecord[],
  insuranceCompanies: InsuranceCompanyRecord[],
  zh: boolean,
  taxTypes?: TaxTypeRecord[]
): RecipientSuggestionOption[] {
  const list: RecipientSuggestionOption[] = [];

  for (const emp of employees) {
    list.push({
      id: `emp-${emp.id}`,
      category: 'salary',
      value: emp.name,
      sourceLabel: zh ? '员工档案' : 'Zamestnanec',
      employee_id: String(emp.id),
    });
  }

  for (const ic of insuranceCompanies) {
    const fold = foldAsciiUpper(ic.name);
    const insType = fold.includes('SOCIALNA') ? '社会保险' : '医疗/商业保险';
    list.push({
      id: `ins-${ic.id}`,
      category: 'insurance',
      value: ic.name,
      sourceLabel: zh ? '保险公司' : 'Poisťovňa',
      insurance_company_id: String(ic.id),
      insurance_type: insType,
    });
  }

  if (taxTypes && taxTypes.length > 0) {
    for (const tt of taxTypes) {
      list.push({
        id: `tax-${tt.id}`,
        category: 'tax',
        value: tt.name,
        sourceLabel: zh ? '税务种类' : 'Daň / Pokuta',
        tax_type: tt.name,
      });
    }
  } else {
    for (const tax of TAX_KIND_OPTIONS) {
      list.push({
        id: `tax-${tax.value}`,
        category: 'tax',
        value: tax.value,
        sourceLabel: zh ? '税务种类' : 'Daň / Pokuta',
        tax_type: tax.value,
      });
    }
  }

  return list;
}

export function filterRecipientSuggestions(
  options: RecipientSuggestionOption[],
  query: string
): RecipientSuggestionOption[] {
  const qFold = foldAsciiUpper(query);
  if (!qFold) return options;
  return options.filter(
    (opt) =>
      foldAsciiUpper(opt.value).includes(qFold) ||
      foldAsciiUpper(opt.sourceLabel).includes(qFold)
  );
}

export function inferCategoryAndLinksFromRecipient(
  rawRecipient: string,
  employees: EmployeeRecord[],
  insuranceCompanies: InsuranceCompanyRecord[],
  taxTypes?: TaxTypeRecord[]
): InferredRecipientMatch {
  const val = String(rawRecipient || '').trim();
  if (!val) return { matched: false };

  const valFold = foldAsciiUpper(val);
  const valTokens = valFold.split(' ').filter((t) => t.length >= 2);

  // 1. Check exact or token-matched Employee from account database
  const matchedEmp = employees.find((emp) => {
    const empFold = foldAsciiUpper(emp.name);
    if (!empFold) return false;
    if (empFold === valFold) return true;
    const empTokens = empFold.split(' ').filter((t) => t.length >= 2);
    return (
      valTokens.length >= 2 &&
      valTokens.every((tk) => empTokens.includes(tk))
    );
  });
  if (matchedEmp) {
    return {
      matched: true,
      category: 'salary',
      employee_id: String(matchedEmp.id),
      insurance_company_id: '',
      insurance_type: '',
      tax_type: '',
    };
  }

  // 2. Check Insurance Company match (exact or known Slovak insurer keywords)
  const matchedIns = insuranceCompanies.find((ic) => {
    const icFold = foldAsciiUpper(ic.name);
    if (!icFold) return false;
    if (icFold === valFold) return true;
    if (valFold.length >= 4 && icFold.includes(valFold)) return true;
    return false;
  });
  if (
    matchedIns ||
    /SOCIALNA|SOC\.?\s*POIST|VSZP|DOVERA|UNION|POISTOVNA|ALLIANZ|保险/.test(valFold)
  ) {
    const insType =
      /SOCIALNA|SOC\.?\s*POIST|社会保险/.test(valFold) ? '社会保险' : '医疗/商业保险';
    return {
      matched: true,
      category: 'insurance',
      employee_id: '',
      insurance_company_id: matchedIns ? String(matchedIns.id) : '',
      insurance_type: insType,
      tax_type: '',
    };
  }

  // 3. Check Tax Kind match (live tax_types DB first, fallback to default TAX_KIND_OPTIONS)
  const taxCandidates =
    taxTypes && taxTypes.length > 0
      ? taxTypes.map((tt) => ({
          value: tt.name,
          keywords: [
            tt.code,
            ...tt.keywords
              .split(/[,，;；\s]+/)
              .map((k) => k.trim())
              .filter(Boolean),
          ].filter(Boolean),
        }))
      : TAX_KIND_OPTIONS;

  const matchedTax = taxCandidates.find(
    (opt) =>
      foldAsciiUpper(opt.value) === valFold ||
      opt.keywords.some((kw) => valFold.includes(foldAsciiUpper(kw)))
  );
  if (matchedTax || /税|罚款|DANOVY|PREDDAV|POKUTA|DPH|VAT/.test(valFold)) {
    return {
      matched: true,
      category: 'tax',
      employee_id: '',
      insurance_company_id: '',
      insurance_type: '',
      tax_type: matchedTax ? matchedTax.value : '其他税务',
    };
  }

  return { matched: false };
}
