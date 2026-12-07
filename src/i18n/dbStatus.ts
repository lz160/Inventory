import { localizeImsMessage } from './imsMessages';
import { TRANSLATIONS, type ImsLang } from './translations';

const errorKeys = {
  UNCONFIGURED: 'dbStatusUnconfigured',
  INVALID_HOST: 'dbStatusInvalidHost',
  UNREACHABLE: 'dbStatusUnreachable',
} as const;

export function getDbStatusMessage(
  lang: ImsLang,
  status: { errorCode?: keyof typeof errorKeys; reason?: string },
  fallback: 'dbTestFailed' | 'dbStatusNotReady' | 'dbStatusUnreachable'
) {
  if (lang === 'zh' && status.reason) return localizeImsMessage(status.reason);
  const key = (status.errorCode && errorKeys[status.errorCode]) || fallback;
  return TRANSLATIONS[lang][key];
}
