import React, { createContext, useContext, useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ImsLang, TRANSLATIONS, TranslationKey } from '../i18n/translations';
import {
  ImsApiError,
  invalidateImsAuthResponses,
  imsFetch,
  localizeImsMessage,
  setImsRequestStoreId,
  setReauthRequiredHandler,
  setUnauthorizedHandler,
} from '../utils/imsApi';

import {
  PermissionKey,
  UserRole,
  hasAnyPermission,
  hasPermission,
} from '../core/auth/permissions';

export interface ToastItem {
  id: number;
  type: 'success' | 'error' | 'info';
  message: string;
}

export interface DbTargetStatus {
  ok: boolean;
  errorCode?: 'UNCONFIGURED' | 'INVALID_HOST' | 'UNREACHABLE';
  reason?: string;
  targetInfo?: {
    server: string;
    port: number;
    database: string;
  };
}

export interface StoreSummary {
  id: number;
  storeCode: string;
  storeName: string;
}

export interface UserSummary {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  permissions: PermissionKey[];
  allStores: boolean;
  assignedStoreIds: number[];
  isActive: boolean;
}

interface ReauthState {
  reauthRequired: boolean;
  reauthAt: string | null;
}

interface AuthStatus extends ReauthState {
  initialized: boolean;
  hasStores: boolean;
  authenticated: boolean;
  user: UserSummary | null;
  currentStore: StoreSummary | null;
  availableStores: StoreSummary[];
}

const noReauth: ReauthState = { reauthRequired: false, reauthAt: null };

interface ImsContextValue {
  lang: ImsLang;
  setLang: (lang: ImsLang) => void;
  toggleLang: () => void;
  t: (key: TranslationKey) => string;
  // User Account, RBAC Permissions & Post-Login Store Selection
  authReady: boolean;
  initialized: boolean;
  hasStores: boolean;
  user: UserSummary | null;
  availableStores: StoreSummary[];
  currentStore: StoreSummary | null;
  hasPerm: (perm: PermissionKey) => boolean;
  hasAnyPerm: (perms: readonly PermissionKey[]) => boolean;
  refreshAuthStatus: () => Promise<void>;
  bootstrapAccount: (input: {
    username: string;
    displayName: string;
    password: string;
    storeCode?: string;
    storeName?: string;
  }) => Promise<void>;
  loginAccount: (input: { username: string; password: string }) => Promise<void>;
  selectStore: (storeId: number | null) => Promise<void>;
  logout: () => Promise<boolean>;
  reauthRequired: boolean;
  unlockSession: (password: string) => Promise<void>;
  // Database runtime context
  dbMode: 'mssql' | 'sqlite-seed';
  dbContextReady: boolean;
  checkingDb: boolean;
  mssqlConfigured: { sklad: boolean; saledata: boolean };
  dbStatus: { sklad: DbTargetStatus; saledata: DbTargetStatus };
  refreshContext: (recheck?: boolean, storeId?: number | null) => Promise<void>;
  updateDbStatus: (
    nextStatus: { sklad: DbTargetStatus; saledata: DbTargetStatus },
    configured?: { sklad: boolean; saledata: boolean }
  ) => void;
  openSettings: () => void;
  registerSettingsNavigator: (fn: () => void) => void;
  apiCall: <T>(url: string, options?: RequestInit) => Promise<T>;
  toasts: ToastItem[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  dismissToast: (id: number) => void;
}

const ImsContext = createContext<ImsContextValue | null>(null);

export const ImsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<ImsLang>(() => {
    try {
      const saved = localStorage.getItem('ims_lang');
      return saved === 'sk' ? 'sk' : 'zh';
    } catch {
      return 'zh';
    }
  });

  const [authReady, setAuthReady] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [hasStores, setHasStores] = useState(false);
  const [user, setUserState] = useState<UserSummary | null>(null);
  const activeUserId = useRef<number | null>(null);
  const setUser = useCallback((next: UserSummary | null) => {
    activeUserId.current = next?.id ?? null;
    setUserState(next);
  }, []);
  const [availableStores, setAvailableStores] = useState<StoreSummary[]>([]);
  const [currentStore, setCurrentStoreState] = useState<StoreSummary | null>(null);
  const activeStoreId = useRef<number | null>(null);
  const setCurrentStore = useCallback((store: StoreSummary | null) => {
    activeStoreId.current = store?.id ?? null;
    setImsRequestStoreId(activeStoreId.current);
    setCurrentStoreState(store);
  }, []);
  const authStatusRequest = useRef(0);
  const dbContextRequest = useRef(0);
  const sessionInvalidated = useRef(false);
  const [reauth, setReauth] = useState<ReauthState>(noReauth);
  const reauthRequired = Boolean(user && reauth.reauthRequired);

  const lockSession = useCallback((expectedDeadline?: string) => {
    if (sessionInvalidated.current) return;
    setReauth((state) => {
      if (state.reauthRequired || (expectedDeadline && state.reauthAt !== expectedDeadline)) return state;
      return { ...state, reauthRequired: true };
    });
  }, []);

  useEffect(() => {
    const deadline = reauth.reauthAt;
    if (!user || reauthRequired || !deadline) return;
    const deadlineMs = Date.parse(deadline);
    if (!Number.isFinite(deadlineMs)) return;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        lockSession(deadline);
      } else {
        timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
      }
    };
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [lockSession, reauth.reauthAt, reauthRequired, user?.id]);

  const [dbMode, setDbMode] = useState<'mssql' | 'sqlite-seed'>('mssql');
  const [dbContextReady, setDbContextReady] = useState(false);
  const [checkingDb, setCheckingDb] = useState(false);
  const [mssqlConfigured, setMssqlConfigured] = useState<{ sklad: boolean; saledata: boolean }>({
    sklad: false,
    saledata: false,
  });
  const [dbStatus, setDbStatus] = useState<{ sklad: DbTargetStatus; saledata: DbTargetStatus }>({
    sklad: { ok: false },
    saledata: { ok: false },
  });

  const settingsNavigatorRef = useRef<(() => void) | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const setLang = useCallback((next: ImsLang) => {
    document.documentElement.lang = next === 'sk' ? 'sk' : 'zh-CN';
    setLangState(next);
    try {
      localStorage.setItem('ims_lang', next);
    } catch {}
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = lang === 'sk' ? 'sk' : 'zh-CN';
    document.title = TRANSLATIONS[lang].appTitle;
  }, [lang]);

  const toggleLang = useCallback(() => {
    setLang(lang === 'zh' ? 'sk' : 'zh');
  }, [lang, setLang]);

  const t = useCallback(
    (key: TranslationKey) => {
      return TRANSLATIONS[lang][key] || TRANSLATIONS.zh[key];
    },
    [lang]
  );

  const hasPerm = useCallback(
    (perm: PermissionKey) => hasPermission(user, perm),
    [user]
  );

  const hasAnyPerm = useCallback(
    (perms: readonly PermissionKey[]) => hasAnyPermission(user, perms),
    [user]
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-1), { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3000);
  }, []);

  const currentStoreId = currentStore?.id;
  const apiCall = useCallback(async <T,>(url: string, options: RequestInit = {}): Promise<T> => {
    const headers = new Headers(options.headers);
    if (currentStoreId !== undefined && !headers.has('X-Store-Id')) {
      headers.set('X-Store-Id', String(currentStoreId));
    }
    return imsFetch<T>(url, { ...options, headers });
  }, [currentStoreId]);

  const updateDbStatus = useCallback(
    (
      nextStatus: { sklad: DbTargetStatus; saledata: DbTargetStatus },
      configured?: { sklad: boolean; saledata: boolean }
    ) => {
      setDbStatus(nextStatus);
      if (configured) {
        setMssqlConfigured(configured);
      }
      setDbContextReady(true);
    },
    []
  );

  const registerSettingsNavigator = useCallback((fn: () => void) => {
    settingsNavigatorRef.current = fn;
  }, []);

  const openSettings = useCallback(() => {
    settingsNavigatorRef.current?.();
  }, []);

  const resetDbContext = useCallback(() => {
    dbContextRequest.current++;
    setDbContextReady(false);
    setCheckingDb(false);
    setMssqlConfigured({ sklad: false, saledata: false });
    setDbStatus({ sklad: { ok: false }, saledata: { ok: false } });
  }, []);

  const refreshContext = useCallback(async (recheck = false, storeId?: number | null) => {
    const request = ++dbContextRequest.current;
    setCheckingDb(true);
    let locked = false;
    try {
      const params = new URLSearchParams();
      if (recheck) params.set('recheck', '1');
      if (storeId && Number.isInteger(storeId) && storeId > 0) {
        params.set('storeId', String(storeId));
      }
      const qs = params.toString();
      const url = qs ? `/api/ims/context?${qs}` : '/api/ims/context';
      const ctx = await imsFetch<{
        dbMode: 'mssql' | 'sqlite-seed';
        mssqlConfigured: { sklad: boolean; saledata: boolean };
        dbStatus?: { sklad: DbTargetStatus; saledata: DbTargetStatus };
      }>(url);
      if (request !== dbContextRequest.current) return;
      setDbMode(ctx.dbMode);
      setMssqlConfigured(ctx.mssqlConfigured);
      if (ctx.dbStatus) {
        setDbStatus(ctx.dbStatus);
      } else {
        setDbStatus({
          sklad: { ok: ctx.dbMode === 'sqlite-seed' || ctx.mssqlConfigured.sklad },
          saledata: { ok: ctx.dbMode === 'sqlite-seed' || ctx.mssqlConfigured.saledata },
        });
      }
    } catch (error) {
      locked = error instanceof ImsApiError && error.httpStatus === 423;
    } finally {
      if (request === dbContextRequest.current) {
        if (!locked) setDbContextReady(true);
        setCheckingDb(false);
      }
    }
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    const request = ++authStatusRequest.current;
    try {
      const status = await imsFetch<AuthStatus>('/api/auth/status');
      if (request !== authStatusRequest.current) return;
      sessionInvalidated.current = !status.authenticated;
      const nextUser = status.authenticated ? status.user : null;
      const nextStore = status.authenticated ? status.currentStore : null;
      if (activeUserId.current !== (nextUser?.id ?? null) || activeStoreId.current !== (nextStore?.id ?? null)) {
        resetDbContext();
      }
      setReauth(status.authenticated
        ? { reauthRequired: Boolean(status.reauthRequired), reauthAt: status.reauthAt ?? null }
        : noReauth);
      setInitialized(status.initialized);
      setHasStores(status.hasStores);
      setUser(nextUser);
      setAvailableStores(status.authenticated ? status.availableStores : []);
      setCurrentStore(nextStore);
      if (status.authenticated && !status.reauthRequired && (nextStore || nextUser?.role === 'admin')) {
        void refreshContext();
      }
    } catch {
      // A network outage does not revoke an existing session.
    } finally {
      if (request === authStatusRequest.current) setAuthReady(true);
    }
  }, [refreshContext, resetDbContext, setCurrentStore, setUser]);

  const bootstrapAccount = useCallback(
    async (input: {
      username: string;
      displayName: string;
      password: string;
      storeCode?: string;
      storeName?: string;
    }) => {
      const res = await imsFetch<ReauthState & {
        user: UserSummary;
        currentStore: StoreSummary | null;
        availableStores: StoreSummary[];
      }>('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      authStatusRequest.current++;
      invalidateImsAuthResponses();
      sessionInvalidated.current = false;
      setReauth({ reauthRequired: Boolean(res.reauthRequired), reauthAt: res.reauthAt ?? null });
      setUser(res.user);
      setAvailableStores(res.availableStores);
      setCurrentStore(res.currentStore);
      setInitialized(true);
      setHasStores(true);
      resetDbContext();
      if (!res.reauthRequired && (res.currentStore || res.user.role === 'admin')) {
        await refreshContext(true);
      }
    },
    [refreshContext, resetDbContext, setCurrentStore, setUser]
  );

  const loginAccount = useCallback(
    async (input: { username: string; password: string }) => {
      const res = await imsFetch<ReauthState & {
        user: UserSummary;
        currentStore: StoreSummary | null;
        availableStores: StoreSummary[];
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      authStatusRequest.current++;
      invalidateImsAuthResponses();
      sessionInvalidated.current = false;
      setReauth({ reauthRequired: Boolean(res.reauthRequired), reauthAt: res.reauthAt ?? null });
      setUser(res.user);
      setAvailableStores(res.availableStores);
      setCurrentStore(res.currentStore);
      setInitialized(true);
      resetDbContext();
      if (!res.reauthRequired && res.user.role === 'admin') {
        await refreshContext(true);
      }
    },
    [refreshContext, resetDbContext, setCurrentStore, setUser]
  );

  const selectStore = useCallback(
    async (storeId: number | null) => {
      const request = ++authStatusRequest.current;
      const res = await imsFetch<{
        user: UserSummary;
        currentStore: StoreSummary | null;
        availableStores: StoreSummary[];
      }>('/api/auth/select-store', {
        method: 'POST',
        body: JSON.stringify({ storeId }),
      });
      if (request !== authStatusRequest.current) return;
      if (res.user.role === 'staff') setReauth(noReauth);
      setUser(res.user);
      setAvailableStores(res.availableStores);
      setCurrentStore(res.currentStore);
      resetDbContext();
      if (res.currentStore) {
        await refreshContext(true);
      }
    },
    [refreshContext, resetDbContext, setCurrentStore, setUser]
  );

  const logout = useCallback(async () => {
    const request = ++authStatusRequest.current;
    invalidateImsAuthResponses();
    try {
      await imsFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      showToast(
        lang === 'zh' ? '退出失败，请重试' : 'Odhlásenie zlyhalo, skúste to znova',
        'error'
      );
      return false;
    }

    if (request !== authStatusRequest.current) return false;
    sessionInvalidated.current = true;
    setReauth(noReauth);
    setUser(null);
    setAvailableStores([]);
    setCurrentStore(null);
    resetDbContext();
    return true;
  }, [lang, resetDbContext, setCurrentStore, setUser, showToast]);

  const unlockSession = useCallback(async (password: string) => {
    const request = authStatusRequest.current;
    try {
      await imsFetch<{ reauthAt: string }>('/api/auth/unlock', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
    } catch (error) {
      if (request !== authStatusRequest.current) return;
      // The account could have become a staff account during the lock.
      if (!(error instanceof ImsApiError && error.httpStatus === 403)) throw error;
    }
    if (request !== authStatusRequest.current) return;

    // Reconcile store selection in case it changed in another tab or just before the lock.
    const status = await imsFetch<AuthStatus>('/api/auth/status');
    if (request !== authStatusRequest.current) return;
    authStatusRequest.current++;
    invalidateImsAuthResponses();
    sessionInvalidated.current = !status.authenticated;
    const nextUser = status.authenticated ? status.user : null;
    const nextStore = status.authenticated ? status.currentStore : null;
    const scopeChanged = activeUserId.current !== (nextUser?.id ?? null) || activeStoreId.current !== (nextStore?.id ?? null);
    setUser(nextUser);
    setAvailableStores(status.authenticated ? status.availableStores : []);
    if (scopeChanged) {
      setCurrentStore(nextStore);
      resetDbContext();
    }
    setReauth(status.authenticated
      ? { reauthRequired: Boolean(status.reauthRequired), reauthAt: status.reauthAt ?? null }
      : noReauth);
    if (status.authenticated && !status.reauthRequired && (scopeChanged || !dbContextReady)
      && (nextStore || nextUser?.role === 'admin')) {
      void refreshContext();
    }
    if (status.authenticated && status.reauthRequired) throw new ImsApiError(423, 42300, '');
  }, [dbContextReady, refreshContext, resetDbContext, setCurrentStore, setUser]);

  useEffect(() => {
    setReauthRequiredHandler(lockSession);
    setUnauthorizedHandler(() => {
      if (sessionInvalidated.current) return;
      sessionInvalidated.current = true;
      invalidateImsAuthResponses();
      setReauth(noReauth);
      setUser(null);
      setAvailableStores([]);
      setCurrentStore(null);
      resetDbContext();
      showToast(
        lang === 'zh' ? '登录会话已失效，请重新登录账户' : 'Relácia vypršala, prihláste sa znova',
        'error'
      );
      void refreshAuthStatus();
    });
    return () => {
      setUnauthorizedHandler(null);
      setReauthRequiredHandler(null);
    };
  }, [lang, lockSession, refreshAuthStatus, resetDbContext, setCurrentStore, setUser, showToast]);

  useEffect(() => {
    refreshAuthStatus();
  }, [refreshAuthStatus]);

  return (
    <ImsContext.Provider
      value={{
        lang,
        setLang,
        toggleLang,
        t,
        authReady,
        initialized,
        hasStores,
        user,
        availableStores,
        currentStore,
        hasPerm,
        hasAnyPerm,
        refreshAuthStatus,
        bootstrapAccount,
        loginAccount,
        selectStore,
        logout,
        reauthRequired,
        unlockSession,
        dbMode,
        dbContextReady,
        checkingDb,
        mssqlConfigured,
        dbStatus,
        refreshContext,
        updateDbStatus,
        openSettings,
        registerSettingsNavigator,
        apiCall,
        toasts,
        showToast,
        dismissToast,
      }}
    >
      {children}
      {/* Floating Toast Container */}
      {!reauthRequired && toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-20 right-3 sm:right-4 z-[90] flex flex-col items-end gap-1.5 w-auto max-w-[calc(100vw-1.5rem)] sm:max-w-xs pointer-events-none"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              onClick={() => dismissToast(toast.id)}
              className={`pointer-events-auto cursor-pointer rounded-lg border px-3 py-2 text-xs font-medium shadow-md transition-all ${
                toast.type === 'error'
                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                  : toast.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-white text-slate-800 border-slate-200'
              }`}
            >
              {toast.type === 'error' ? localizeImsMessage(toast.message) : toast.message}
            </div>
          ))}
        </div>
      )}
    </ImsContext.Provider>
  );
};

export function useIms() {
  const ctx = useContext(ImsContext);
  if (!ctx) {
    throw new Error('useIms must be used inside ImsProvider');
  }
  return ctx;
}

export function isConflict40901(err: unknown): boolean {
  return err instanceof ImsApiError && err.code === 40901;
}
