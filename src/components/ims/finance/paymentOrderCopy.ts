import type { ImsLang } from '../../../i18n/translations';

const templateLabels: Record<string, string> = {
  standardny_qr: 'Hromadný príkaz na úhradu s QR kódom',
  vub_bulk_order: 'Hromadný príkaz na úhradu VÚB',
  gemini_ai: 'Platobný príkaz rozpoznaný pomocou umelej inteligencie',
  unknown: 'Nerozpoznaný formát',
};

const warnings: Record<string, string> = {
  '付款文件解析已取消或达到批次时限，请分批上传。':
    'Spracovanie sa zrušilo alebo vypršal časový limit. Nahrajte súbory v menších dávkach.',
  '单个付款 PDF 最多 24 页，请拆分文件后重试。':
    'Jeden súbor PDF môže obsahovať najviac 24 strán. Rozdeľte súbor a skúste to znova.',
  '付款 PDF 的文字内容过多，请拆分文件后重试。':
    'Súbor PDF obsahuje priveľa textu. Rozdeľte súbor a skúste to znova.',
  '无法读取付款 PDF，请使用银行导出的原版文件或手动填写。':
    'Súbor PDF sa nepodarilo prečítať. Použite súbor exportovaný z banky alebo zadajte údaje ručne.',
  '无法读取付款 PDF，请手动填写。':
    'Súbor PDF sa nepodarilo prečítať. Zadajte údaje ručne.',
  '单个付款文件不能超过 6 MiB。':
    'Jeden platobný súbor môže mať najviac 6 MiB.',
  '付款文件解析已取消或超时。':
    'Spracovanie platobného súboru sa zrušilo alebo vypršal časový limit.',
  'AI 识别失败或超时，请检查文件清晰度或手动填写表格':
    'Automatické rozpoznávanie zlyhalo alebo vypršal časový limit. Skontrolujte čitateľnosť súboru alebo zadajte údaje ručne.',
  '未能匹配已知 PDF 模板（可能是扫描版 PDF），请直接在下方 Excel 表格中手动填写或粘贴录入':
    'Formát PDF sa nerozpoznal. Zadajte alebo prilepte údaje do tabuľky nižšie.',
  '图片格式需配合 GEMINI_API_KEY 进行识别，请改传原版银行 PDF 或直接在表格中填写':
    'Rozpoznávanie obrázkov nie je dostupné. Nahrajte pôvodný súbor PDF z banky alebo zadajte údaje ručne.',
};

export function paymentOrderTemplateLabel(template: string, label: string, lang: ImsLang): string {
  return lang === 'sk' ? templateLabels[template] ?? templateLabels.unknown : label;
}

export function paymentOrderWarning(warning: string, lang: ImsLang): string {
  return lang === 'sk'
    ? warnings[warning] ?? 'Platobný súbor sa nepodarilo spracovať. Skontrolujte súbor alebo zadajte údaje ručne.'
    : warning;
}
