import type { Request, Response } from 'express';
import { forbiddenError } from '../http/envelope';

export const IMS_BROWSER_HEADER = 'X-IMS-Browser';

export interface BrowserSessionOptions {
  secure: boolean;
  origin?: string;
}

function cookieName(options: BrowserSessionOptions): string {
  return options.secure ? '__Host-ims_session' : 'ims_session';
}

function cookieOptions(options: BrowserSessionOptions) {
  return { httpOnly: true, sameSite: 'strict' as const, secure: options.secure, path: '/' };
}

export function isBrowserRequest(req: Request): boolean {
  return req.get(IMS_BROWSER_HEADER) === '1';
}

export function readBrowserSession(req: Request, options: BrowserSessionOptions): string {
  const name = cookieName(options);
  const values = (req.get('Cookie') || '').split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(`${name}=`));
  if (values.length !== 1) return '';
  const token = values[0].slice(name.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : '';
}

export function requireBrowserMutation(req: Request, options: BrowserSessionOptions): void {
  // A cross-origin HTML form cannot provide this header, and the API does not grant CORS access.
  const fetchSite = req.get('Sec-Fetch-Site');
  const origin = req.get('Origin');
  const expectedOrigin = options.origin || `${options.secure ? 'https' : req.protocol}://${req.get('Host')}`;
  if (!isBrowserRequest(req) || (fetchSite && fetchSite !== 'same-origin') || (origin && origin !== expectedOrigin)) {
    throw forbiddenError('请从当前工作台页面执行此操作');
  }
}

export function writeBrowserSession(
  res: Response, session: { token: string; expiresAt: string }, options: BrowserSessionOptions
): void {
  res.cookie(cookieName(options), session.token, {
    ...cookieOptions(options),
    expires: new Date(session.expiresAt),
  });
}

export function clearBrowserSession(res: Response, options: BrowserSessionOptions): void {
  res.clearCookie(cookieName(options), cookieOptions(options));
}
