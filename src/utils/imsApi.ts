import { getImsLocale, localizeImsMessage } from '../i18n/imsMessages';

export { getImsLocale, localizeImsMessage };

export class ImsApiError extends Error {
  public readonly httpStatus: number;
  public readonly code: number;

  constructor(httpStatus: number, code: number, message: string) {
    super(localizeImsMessage(message, httpStatus));
    this.httpStatus = httpStatus;
    this.code = code;
    this.name = 'ImsApiError';
  }
}

let requestStoreId: number | null = null;

export function setImsRequestStoreId(storeId: number | null): void {
  requestStoreId = storeId;
}

let unauthorizedHandler: (() => void) | null = null;
let reauthRequiredHandler: (() => void) | null = null;
let authResponseVersion = 0;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export function setReauthRequiredHandler(fn: (() => void) | null): void {
  reauthRequiredHandler = fn;
}

export function invalidateImsAuthResponses(): void {
  authResponseVersion++;
}

export function getAuthHeaders(extraHeaders?: HeadersInit): Headers {
  const headers = new Headers(extraHeaders);
  headers.set('X-IMS-Browser', '1');
  if (requestStoreId !== null && !headers.has('X-Store-Id')) {
    headers.set('X-Store-Id', String(requestStoreId));
  }
  return headers;
}

export function parseImsEnvelope<T>(status: number, ok: boolean, text: string): T {
  let payload: any = null;
  const trimmed = text.trim();
  if (trimmed) {
    try {
      payload = JSON.parse(trimmed);
    } catch {
      if (ok) {
        throw new ImsApiError(status, 50000, '服务器返回了无效的数据格式');
      }
      payload = null;
    }
  }

  if (!ok || (payload && typeof payload === 'object' && 'code' in payload && payload.code !== 0)) {
    const errCode = Number(payload?.code || 50000);
    const msg = payload?.message || payload?.error || `HTTP ${status} 请求失败`;
    throw new ImsApiError(status, errCode, msg);
  }

  if (status === 204) {
    return undefined as T;
  }

  if (!payload || typeof payload !== 'object' || !('code' in payload)) {
    throw new ImsApiError(status, 50000, '服务器返回了无效的响应结构');
  }

  return payload.data as T;
}

export async function imsRequest(url: string, options: RequestInit = {}): Promise<Response> {
  const version = authResponseVersion;
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers: getAuthHeaders(options.headers),
  });
  if (version === authResponseVersion && !options.signal?.aborted) {
    if (response.status === 423) {
      reauthRequiredHandler?.();
    } else if (response.status === 401 &&
      !['/api/auth/login', '/api/auth/bootstrap', '/api/auth/status'].includes(url)) {
      unauthorizedHandler?.();
    }
  }
  if (!response.ok && getImsLocale() === 'sk-SK' && response.headers.get('Content-Type')?.includes('application/json')) {
    const payload = await response.clone().json().catch(() => null);
    if (payload && typeof payload === 'object') {
      for (const key of ['message', 'error']) {
        if (typeof payload[key] === 'string') payload[key] = localizeImsMessage(payload[key], response.status);
      }
      const headers = new Headers(response.headers);
      headers.delete('Content-Length');
      return new Response(JSON.stringify(payload), { status: response.status, statusText: response.statusText, headers });
    }
  }
  return response;
}

export async function imsFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await imsRequest(url, { ...options, headers });
  return parseImsEnvelope<T>(response.status, response.ok, await response.text());
}

export async function downloadImsXlsx(url: string, fallbackFilename: string, options?: RequestInit): Promise<void> {
  const res = await imsRequest(url, options);

  if (!res.ok) {
    let msg = `导出失败 (HTTP ${res.status})`;
    try {
      const json = await res.json();
      if (json?.message) msg = json.message;
    } catch {}
    throw new ImsApiError(res.status, 50000, msg);
  }

  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = fallbackFilename;
  a.click();
  URL.revokeObjectURL(objUrl);
}

export function formatQty(val: number | null | undefined): string {
  if (val === null || val === undefined) return '0';
  const num = Number(val);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString(getImsLocale(), { maximumFractionDigits: 2 });
}

export function formatEur(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  const num = Number(val);
  if (!Number.isFinite(num)) return '—';
  return getImsLocale() === 'sk-SK'
    ? num.toLocaleString('sk-SK', { style: 'currency', currency: 'EUR' })
    : `€${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
