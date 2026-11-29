import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyPaymentRow,
  enrichParsedRowsWithStoreMatches,
  extractPdfTokensFromBuffer,
  inferPeriodMonthFromSymbols,
  parsePaymentOrderTokens,
  parseSlovakAmount,
  parseSlovakDate,
} from '../../src/modules/finance/paymentOrderParser';
import {
  buildRecipientSuggestions,
  filterRecipientSuggestions,
  inferCategoryAndLinksFromRecipient,
  TAX_KIND_OPTIONS,
} from '../../src/modules/finance/paymentOrderSources';

const PDF1_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/StandardnyQR_20261106_110529001_8adf2dcf.pdf'
);
const PDF2_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/Pri_kaz_k_u_hrade_6.2026_2869b55e.pdf'
);

describe('paymentOrderParser unit helpers', () => {
  it('parses Slovak amounts and dates accurately', () => {
    assert.equal(parseSlovakAmount('3 049,68'), 3049.68);
    assert.equal(parseSlovakAmount('3885,55 EUR'), 3885.55);
    assert.equal(parseSlovakAmount('218,32'), 218.32);
    assert.equal(parseSlovakDate('06.11.2026'), '2026-11-06');
    assert.equal(parseSlovakDate('Splatný dňa: 06.07.2026'), '2026-07-06');
  });

  it('infers YYYY-MM period from SS and tax VS formats', () => {
    assert.equal(inferPeriodMonthFromSymbols('', '202610', '2026-11-06'), '2026-10');
    assert.equal(inferPeriodMonthFromSymbols('', '102026', '2026-11-06'), '2026-10');
    assert.equal(inferPeriodMonthFromSymbols('1100062026', '', '2026-07-06'), '2026-06');
    assert.equal(inferPeriodMonthFromSymbols('', '', '2026-07-06'), '2026-07');
  });

  it('classifies tax, insurance, salary rows cleanly', () => {
    assert.equal(
      classifyPaymentRow({ recipientName: 'DANOVY URAD', message: 'DAN - PREDDAVOK', vs: '1100102026', ks: '1144' })
        .category,
      'tax'
    );
    assert.equal(
      classifyPaymentRow({ recipientName: '', message: 'Úhrada soc. poist.', vs: '4204103883', ks: '3118' }).category,
      'insurance'
    );
    assert.equal(
      classifyPaymentRow({ recipientName: '', message: 'Mzda Bečková', vs: '', ks: '' }).category,
      'salary'
    );
  });
});

describe('real Slovak payment order PDFs', {
  skip: ![PDF1_PATH, PDF2_PATH].every(file => fs.existsSync(file)) && 'Requires local payment PDF fixtures',
}, () => {
  it('parses Template 1 (StandardnyQR multi-page PDF) with exact totals and 9 rows', async () => {
    const buf = fs.readFileSync(PDF1_PATH);
    const pages = await extractPdfTokensFromBuffer(buf);
    const parsed = parsePaymentOrderTokens(pages);

    assert.equal(parsed.template, 'standardny_qr');
    assert.equal(parsed.dueDate, '2026-11-06');
    assert.equal(parsed.currency, 'EUR');
    assert.equal(parsed.declaredTotal, 5969.94);
    assert.equal(parsed.computedTotal, 5969.94);
    assert.equal(parsed.rows.length, 9);

    const taxRows = parsed.rows.filter((r) => r.category === 'tax');
    const salaryRows = parsed.rows.filter((r) => r.category === 'salary');
    const insRows = parsed.rows.filter((r) => r.category === 'insurance');

    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].amount, 218.32);
    assert.equal(taxRows[0].month, '2026-10');

    assert.equal(salaryRows.length, 5);
    assert.equal(
      Math.round(salaryRows.reduce((s, r) => s + r.amount, 0) * 100) / 100,
      3637.42
    );

    assert.equal(insRows.length, 3);
    assert.equal(
      Math.round(insRows.reduce((s, r) => s + r.amount, 0) * 100) / 100,
      2114.20
    );
  });

  it('parses Template 2 (VUB Hromadny prikaz PDF) with exact total and 8 rows', async () => {
    const buf = fs.readFileSync(PDF2_PATH);
    const pages = await extractPdfTokensFromBuffer(buf);
    const parsed = parsePaymentOrderTokens(pages);

    assert.equal(parsed.template, 'vub_bulk_order');
    assert.equal(parsed.dueDate, '2026-07-06');
    assert.equal(parsed.payerIban, 'SK8802000000005259222254');
    assert.equal(parsed.declaredTotal, 3885.55);
    assert.equal(parsed.computedTotal, 3885.55);
    assert.equal(parsed.rows.length, 8);

    const taxRows = parsed.rows.filter((r) => r.category === 'tax');
    const salaryRows = parsed.rows.filter((r) => r.category === 'salary');
    const insRows = parsed.rows.filter((r) => r.category === 'insurance');

    assert.equal(insRows.length, 4);
    assert.equal(
      Math.round(insRows.reduce((s, r) => s + r.amount, 0) * 100) / 100,
      1356.34
    );

    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].amount, 152.62);
    assert.equal(taxRows[0].month, '2026-06');

    assert.equal(salaryRows.length, 3);
    assert.equal(
      Math.round(salaryRows.reduce((s, r) => s + r.amount, 0) * 100) / 100,
      2376.59
    );
  });

  it('matches employees and insurance companies case- and diacritic-insensitively', async () => {
    const buf = fs.readFileSync(PDF1_PATH);
    const pages = await extractPdfTokensFromBuffer(buf);
    const parsed = parsePaymentOrderTokens(pages);

    const enriched = enrichParsedRowsWithStoreMatches(
      parsed.rows,
      [
        { id: 101, name: 'Nikola Slovíková', store_id: 1, position: '店员', phone: '', start_date: '', note: '' },
        { id: 102, name: 'Luojie Zhu', store_id: 1, position: '店长', phone: '', start_date: '', note: '' },
      ],
      [
        { id: 11, name: 'Sociálna poisťovňa', note: '' },
        { id: 12, name: 'VšZP 医疗保险', note: '' },
      ]
    );

    const nikola = enriched.find((r) => r.recipient_name.includes('NIKOLA'));
    assert.equal(nikola?.employee_id, 101);
    const luojie = enriched.find((r) => r.recipient_name.includes('LUOJIE'));
    assert.equal(luojie?.employee_id, 102);

    const soc = enriched.find((r) => r.recipient_name.includes('SOCIALNA'));
    assert.equal(soc?.insurance_company_id, 11);
    const vszp = enriched.find((r) => r.recipient_name.includes('VSZP'));
    assert.equal(vszp?.insurance_company_id, 12);
  });
});

describe('paymentOrderSources auxiliary input & category inference', () => {
  const sampleEmployees = [
    { id: 1, name: '张小玲', store_id: 1, position: '店长', phone: '', start_date: '', note: '' },
    { id: 2, name: 'Marek Kováč', store_id: 1, position: '店员', phone: '', start_date: '', note: '' },
  ];
  const sampleInsurance = [
    { id: 10, name: 'Sociálna poisťovňa', note: '' },
    { id: 11, name: 'VšZP 医疗保险', note: '' },
  ];

  it('builds suggestions from employees, insurance companies, and 4 tax kinds', () => {
    const all = buildRecipientSuggestions(sampleEmployees, sampleInsurance, true);
    assert.equal(all.length, 2 + 2 + 4);
    assert.deepEqual(
      TAX_KIND_OPTIONS.map((t) => t.value),
      ['代扣预缴所得税', '增值税', '其他税务', '政府罚款']
    );
    assert.equal(filterRecipientSuggestions(all, 'kovac').length, 1);
    assert.equal(filterRecipientSuggestions(all, 'socialna').length, 1);
    assert.equal(filterRecipientSuggestions(all, '政府罚款').length, 1);
  });

  it('auto-classifies category and links based on recipient source', () => {
    const empMatch = inferCategoryAndLinksFromRecipient('marek kovac', sampleEmployees, sampleInsurance);
    assert.equal(empMatch.matched, true);
    assert.equal(empMatch.category, 'salary');
    assert.equal(empMatch.employee_id, '2');

    const insMatch = inferCategoryAndLinksFromRecipient('Socialna poistovna', sampleEmployees, sampleInsurance);
    assert.equal(insMatch.matched, true);
    assert.equal(insMatch.category, 'insurance');
    assert.equal(insMatch.insurance_company_id, '10');

    const vatMatch = inferCategoryAndLinksFromRecipient('增值税', sampleEmployees, sampleInsurance);
    assert.equal(vatMatch.matched, true);
    assert.equal(vatMatch.category, 'tax');
    assert.equal(vatMatch.tax_type, '增值税');

    const fineMatch = inferCategoryAndLinksFromRecipient('政府罚款', sampleEmployees, sampleInsurance);
    assert.equal(fineMatch.matched, true);
    assert.equal(fineMatch.category, 'tax');
    assert.equal(fineMatch.tax_type, '政府罚款');

    const unknown = inferCategoryAndLinksFromRecipient('Random Vendor s.r.o.', sampleEmployees, sampleInsurance);
    assert.equal(unknown.matched, false);
  });

  it('uses database taxTypes records when provided', () => {
    const customTaxTypes = [
      { id: 1, name: '市政垃圾税', code: 'KOMUNAL', default_rate: 0, keywords: 'KOMUNAL,ODPAD', note: '' },
    ];
    const suggestions = buildRecipientSuggestions(sampleEmployees, sampleInsurance, true, customTaxTypes);
    assert.equal(suggestions.length, 2 + 2 + 1);
    assert.equal(suggestions[4].value, '市政垃圾税');

    const match = inferCategoryAndLinksFromRecipient('POPLATOK ODPAD KOMUNAL', sampleEmployees, sampleInsurance, customTaxTypes);
    assert.equal(match.matched, true);
    assert.equal(match.category, 'tax');
    assert.equal(match.tax_type, '市政垃圾税');
  });
});
