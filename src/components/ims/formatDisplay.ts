import type { ImsLang } from '../../i18n/translations';

const slovakDate = new Intl.DateTimeFormat('sk-SK', {
  timeZone: 'Europe/Bratislava',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

const slovakMonth = new Intl.DateTimeFormat('sk-SK', {
  timeZone: 'Europe/Bratislava',
  year: 'numeric',
  month: 'numeric',
});

const slovakDateTime = new Intl.DateTimeFormat('sk-SK', {
  timeZone: 'Europe/Bratislava',
  dateStyle: 'short',
  timeStyle: 'medium',
});

export function formatDisplayDate(value: string, lang: ImsLang): string {
  if (lang !== 'sk') return value;
  const isMonth = /^\d{4}-\d{2}$/.test(value);
  if (!isMonth && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;

  const date = new Date(isMonth ? `${value}-01` : value);
  if (Number.isNaN(date.getTime())) return value;
  return (isMonth ? slovakMonth : slovakDate).format(date);
}

export function formatDisplayDateTime(value: string, lang: ImsLang): string {
  const plain = value.slice(0, 19).replace('T', ' ');
  if (lang !== 'sk') return plain;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? plain : slovakDateTime.format(date);
}

export function formatDisplayDecimal(value: number, precision: number, lang: ImsLang): string {
  if (lang !== 'sk') return value.toFixed(precision);
  return value.toLocaleString('sk-SK', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

export function formatDisplayPercent(rate: number, precision: number, lang: ImsLang): string {
  if (lang !== 'sk') return `${(rate * 100).toFixed(precision)}%`;
  return rate.toLocaleString('sk-SK', {
    style: 'percent',
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}
