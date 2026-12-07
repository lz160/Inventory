import { mountReceivingPrices } from './modules/receiving/prices';
import express, { Express, Request } from 'express';
import { createCredentialGuard } from './core/auth/credentialGuard';
import {
  type BrowserSessionOptions,
  clearBrowserSession,
  isBrowserRequest,
  readBrowserSession,
  requireBrowserMutation,
  writeBrowserSession,
} from './core/auth/browserSession';
import {
  MetaStore,
  type InventoryTable,
  StoreSessionInfo,
  UserSessionInfo,
  getMetaStore,
} from './core/db/metaStore';
import type { IdentityStore } from './core/db/identityStore';
import { isHostedSqlEnabled } from './core/db/hostedSql';
import { HostedProductMetadataStore } from './core/db/productMetadataStore';
import { SqlIdentityStore } from './core/db/sqlIdentityStore';
import { SqliteSandbox, getSqliteSandbox } from './core/db/sqliteSandbox';
import {
  DbTarget,
  closeAllMssqlPools,
  getEffectiveMssqlConfig,
  getSanitizedDbConfig,
  isMssqlConfigured,
  probeMssqlTarget,
  resolveMssqlConfigDraft,
  runWithStoreContext,
  setMssqlOverrideStore,
  testMssqlConnection,
  validateCustomMssqlConfig,
} from './core/db/pool';
import {
  AppError,
  apiErrorMiddleware,
  asyncHandler,
  conflictError,
  forbiddenError,
  notFoundError,
  sendSuccess,
  unauthorizedError,
  validationError,
} from './core/http/envelope';
import {
  PermissionKey,
  ROLE_DEFAULT_PERMISSIONS,
  UserRole,
  canAccessStore,
  filterAccessibleStores,
  hasAnyPermission,
  hasPermission,
  isValidUserRole,
  normalizePermissions,
} from './core/auth/permissions';
import {
  MssqlInventoryRepository,
  SqliteInventoryRepository,
} from './modules/inventory/repository';
import { InventoryService } from './modules/inventory/service';
import { createReceivingRouter } from './modules/receiving/routes';
import { createInventoryRouter } from './modules/inventory/routes';
import {
  MssqlStocktakeRepository,
  SqliteStocktakeRepository,
} from './modules/stocktake/repository';
import { StocktakeService } from './modules/stocktake/service';
import { createStocktakeRouter } from './modules/stocktake/routes';
import {
  MssqlSalesRepository,
  SqliteSalesRepository,
} from './modules/sales/repository';
import { SalesService } from './modules/sales/service';
import { createSalesRouter } from './modules/sales/routes';
import { FinanceStore, getFinanceStore } from './modules/finance/store';
import { initAttendance, listAssignedEmployees, replaceAssignedEmployees } from './modules/finance/attendance';
import { createLeaveRegisterRouter } from './modules/finance/leaveRoutes';
import { createFinanceRouter } from './modules/finance/routes';

export interface MountImsOptions {
  dbMode?: 'mssql' | 'sqlite-seed';
  sandbox?: SqliteSandbox;
  metaStore?: MetaStore;
  identityStore?: IdentityStore;
  financeStore?: FinanceStore;
  secureSessionCookie?: boolean;
}

export function extractBearerToken(req: Request): string {
  const raw = req.headers.authorization;
  if (!raw || typeof raw !== 'string') return '';
  const match = raw.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function browserSessionOptions(secure: boolean): BrowserSessionOptions {
  let origin: string | undefined;
  try {
    const configured = new URL(process.env.APP_URL || '');
    if (configured.protocol === 'http:' || configured.protocol === 'https:') origin = configured.origin;
  } catch {
    // Local deployments can use the incoming request's host and protocol.
  }
  return { secure, origin };
}

function readRequestSession(req: Request, options: BrowserSessionOptions) {
  const authorization = req.get('Authorization');
  return authorization !== undefined
    ? { token: extractBearerToken(req), source: 'bearer' as const }
    : { token: readBrowserSession(req, options), source: 'cookie' as const };
}

const PASSWORD_REAUTH_MS = 60 * 60 * 1000;

function requiresHourlyPassword(role: UserRole | undefined): boolean {
  return role === 'admin' || role === 'director' || role === 'manager';
}

function passwordReauthState(role?: UserRole, verifiedAt?: string | null) {
  if (!requiresHourlyPassword(role)) return { reauthRequired: false, reauthAt: null };
  const verifiedAtMs = verifiedAt ? Date.parse(verifiedAt) : NaN;
  const now = Date.now();
  if (!Number.isFinite(verifiedAtMs) || verifiedAtMs > now) {
    return { reauthRequired: true, reauthAt: null };
  }
  const deadline = verifiedAtMs + PASSWORD_REAUTH_MS;
  return { reauthRequired: now >= deadline, reauthAt: new Date(deadline).toISOString() };
}

export function createUserAuthMiddleware(
  metaStore: IdentityStore,
  browserSession = browserSessionOptions(process.env.NODE_ENV === 'production')
): express.RequestHandler {
  return asyncHandler(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { token, source } = readRequestSession(req, browserSession);
    const session = token ? await metaStore.verifyUserSessionToken(token) : null;
    if (!session) {
      return next(unauthorizedError('未登录或账户会话已过期，请先登录'));
    }
    if (source === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      requireBrowserMutation(req, browserSession);
    }
    if (passwordReauthState(session.user.role, session.passwordVerifiedAt).reauthRequired) {
      throw new AppError(423, 42300, '工作台已锁定，请输入登录密码解锁');
    }
    (req as any).userSession = session;
    (req as any)._authToken = token;
    if (session.activeStore) {
      (req as any).storeSession = {
        storeId: session.activeStore.id,
        storeCode: session.activeStore.storeCode,
        storeName: session.activeStore.storeName,
        expiresAt: session.expiresAt,
      } satisfies StoreSessionInfo;
    }
    return next();
  });
}

async function getRequestOverrides(metaStore: IdentityStore, storeId: number) {
  const [sklad, saledata] = await Promise.all([
    metaStore.getDbOverride('sklad', storeId),
    metaStore.getDbOverride('saledata', storeId),
  ]);
  const configs = { sklad, saledata };
  return {
    configs,
    getDbOverride: (target: DbTarget, id?: number | null) => id === storeId ? configs[target] : null,
  };
}

export function createStoreSelectedMiddleware(metaStore: IdentityStore): express.RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const session = (req as any).userSession as UserSessionInfo | undefined;
    if (!session) {
      return next(unauthorizedError('未登录或账户会话已过期，请先登录'));
    }
    if (!session.activeStore) {
      return next(forbiddenError('请先选择要操作的门店后再继续'));
    }
    const expectedStore = req.get('X-Store-Id');
    if (expectedStore !== undefined && expectedStore !== String(session.activeStore.id)) {
      throw conflictError('当前门店已切换，请刷新页面后重试。');
    }
    const overrides = await getRequestOverrides(metaStore, session.activeStore.id);
    return runWithStoreContext(session.activeStore.id, () => next(), overrides);
  });
}

export function createDbStoreContextMiddleware(metaStore: IdentityStore): express.RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const session = (req as any).userSession as UserSessionInfo | undefined;
    if (!session) {
      return next(unauthorizedError('未登录或账户会话已过期，请先登录'));
    }

    const rawStoreId = req.query.storeId ?? req.body?.storeId;
    let targetStore = session.activeStore;

    if (rawStoreId !== undefined && rawStoreId !== null && rawStoreId !== '') {
      const requestedId = Number(rawStoreId);
      if (!Number.isInteger(requestedId) || requestedId <= 0) {
        return next(validationError('无效的门店 ID'));
      }
      if (session.user.role !== 'admin') {
        if (!session.activeStore) {
          return next(forbiddenError('请先选择要操作的门店后再继续'));
        }
        if (session.activeStore.id !== requestedId) {
          return next(forbiddenError('当前账户无权直接切换配置其他门店'));
        }
      }
      const found = await metaStore.getStoreById(requestedId);
      if (!found) {
        return next(notFoundError('门店不存在'));
      }
      if (!canAccessStore(session.user, found.id)) {
        return next(forbiddenError('当前账户未被分配访问该门店的权限'));
      }
      targetStore = found;
    } else if (!targetStore && session.user.role === 'admin') {
      targetStore = session.availableStores[0] || (await metaStore.listStores())[0] || null;
    }

    if (!targetStore) {
      return next(forbiddenError('请先选择要操作的门店后再继续'));
    }

    (req as any).storeSession = {
      storeId: targetStore.id,
      storeCode: targetStore.storeCode,
      storeName: targetStore.storeName,
      expiresAt: session.expiresAt,
    } satisfies StoreSessionInfo;

    const overrides = await getRequestOverrides(metaStore, targetStore.id);
    (req as any).dbOverrides = overrides.configs;
    return runWithStoreContext(targetStore.id, () => next(), overrides);
  });
}

export function createPermissionMiddleware(
  required: PermissionKey | readonly PermissionKey[]
): express.RequestHandler {
  const list = Array.isArray(required) ? required : [required];
  return (req, _res, next) => {
    const session = (req as any).userSession as UserSessionInfo | undefined;
    if (!session) {
      return next(unauthorizedError('未登录或账户会话已过期，请先登录'));
    }
    if (!hasAnyPermission(session.user, list)) {
      return next(forbiddenError('当前账户无权执行此模块操作'));
    }
    return next();
  };
}

export function createAdminOnlyMiddleware(message = '仅系统管理员有权查看或修改门店数据库连接配置'): express.RequestHandler {
  return (req, _res, next) => {
    const session = (req as any).userSession as UserSessionInfo | undefined;
    if (!session) {
      return next(unauthorizedError('未登录或账户会话已过期，请先登录'));
    }
    if (session.user.role !== 'admin') {
      return next(forbiddenError(message));
    }
    return next();
  };
}

function normalizeAndValidateStoreInput(body: any) {
  const rawCode = String(body?.storeCode ?? '').trim().toUpperCase();
  const rawName = String(body?.storeName ?? '').trim();

  if (!/^[A-Z0-9_-]{2,24}$/.test(rawCode)) {
    throw validationError('门店编号仅支持 2–24 位字母、数字、下划线或连字符（如 NAM01）');
  }
  if (!rawName || rawName.length > 60) {
    throw validationError('门店名称不能为空且不超过 60 个字符');
  }

  return { storeCode: rawCode, storeName: rawName };
}

function validateUsernameAndPassword(
  body: any,
  options: { requireUsername?: boolean; requirePassword?: boolean } = {}
) {
  const username = body?.username !== undefined ? String(body.username).trim().toLowerCase() : undefined;
  const displayName =
    body?.displayName !== undefined ? String(body.displayName).trim() : undefined;
  const password = body?.password !== undefined ? String(body.password) : undefined;

  if (options.requireUsername) {
    if (!username || !/^[a-z0-9_.-]{2,32}$/.test(username)) {
      throw validationError('登录账号仅支持 2–32 位字母、数字、点、下划线或连字符');
    }
  }
  if (displayName !== undefined && (!displayName || displayName.length > 60)) {
    throw validationError('姓名 / 昵称不能为空且不超过 60 个字符');
  }
  if (options.requirePassword && !password) {
    throw validationError('请输入登录密码');
  }

  return { username, displayName, password };
}

async function resolveValidatedStoreIds(metaStore: IdentityStore, rawStoreIds: unknown): Promise<number[]> {
  if (!Array.isArray(rawStoreIds)) return [];
  const validStoreIds = new Set((await metaStore.listStores()).map((s) => s.id));
  const result: number[] = [];
  for (const raw of rawStoreIds) {
    const id = Number(raw);
    if (Number.isInteger(id) && validStoreIds.has(id) && !result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

export function mountImsRoutes(app: Express, options: MountImsOptions = {}) {
  const mode =
    options.dbMode ||
    (process.env.IMS_DB_MODE === 'sqlite-seed' ? 'sqlite-seed' : 'mssql');

  const hostedMode = mode !== 'sqlite-seed' && isHostedSqlEnabled();
  const sqliteMetaStore = hostedMode ? null : options.metaStore || getMetaStore();
  const metaStore = options.identityStore || (hostedMode ? new SqlIdentityStore() : sqliteMetaStore!);
  setMssqlOverrideStore(sqliteMetaStore);
  const sandbox =
    mode === 'sqlite-seed' ? options.sandbox || getSqliteSandbox() : undefined;

  const inventoryRepo = sandbox
    ? new SqliteInventoryRepository(sandbox)
    : new MssqlInventoryRepository();
  const stocktakeRepo = sandbox
    ? new SqliteStocktakeRepository(sandbox)
    : new MssqlStocktakeRepository();
  const salesRepo = sandbox
    ? new SqliteSalesRepository(sandbox)
    : new MssqlSalesRepository();

  const productMetadata = hostedMode ? new HostedProductMetadataStore() : sqliteMetaStore!;
  const financeStore = options.financeStore || getFinanceStore();
  initAttendance(financeStore.db);
  const inventoryService = new InventoryService(inventoryRepo, productMetadata);
  const stocktakeService = new StocktakeService(stocktakeRepo);
  const salesService = new SalesService(salesRepo, productMetadata);

  const browserSession = browserSessionOptions(
    process.env.NODE_ENV === 'production' || options.secureSessionCookie === true
  );
  const requireAuth = createUserAuthMiddleware(metaStore, browserSession);
  const requireStoreSelected = createStoreSelectedMiddleware(metaStore);
  const requireAdminOnly = createAdminOnlyMiddleware();
  const verifyCredential = createCredentialGuard();

  const attachRequestTiming: express.RequestHandler = (req, _res, next) => {
    (req as any)._startedAt = Date.now();
    next();
  };
  app.use(
    ['/api/g1', '/api/stocktakes', '/api/sales', '/api/finance', '/api/leave-register', '/api/ims', '/api/auth', '/api/stores', '/api/users'],
    attachRequestTiming
  );

  // ===== Public Account Auth & Store Selection Routes =====

  app.use('/api/auth', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/auth/status', asyncHandler(async (req, res) => {
    const { token, source } = readRequestSession(req, browserSession);
    const session = token ? await metaStore.verifyUserSessionToken(token) : null;
    if (token && !session && source === 'cookie') clearBrowserSession(res, browserSession);
    sendSuccess(res, {
      initialized: (await metaStore.countUsers()) > 0,
      hasStores: (await metaStore.countStores()) > 0,
      authenticated: Boolean(session),
      ...passwordReauthState(session?.user.role, session?.passwordVerifiedAt),
      user: session ? session.user : null,
      currentStore: session?.activeStore
        ? {
            id: session.activeStore.id,
            storeCode: session.activeStore.storeCode,
            storeName: session.activeStore.storeName,
          }
        : null,
      availableStores: session
        ? session.availableStores.map((s) => ({
            id: s.id,
            storeCode: s.storeCode,
            storeName: s.storeName,
          }))
        : [],
    });
  }));

  app.post(
    '/api/auth/bootstrap',
    asyncHandler(async (req, res) => {
      const browser = isBrowserRequest(req);
      if (browser) requireBrowserMutation(req, browserSession);
      if (hostedMode || (await metaStore.countUsers()) > 0) {
        throw forbiddenError('系统已初始化管理员账户，请直接登录');
      }

      const { username, displayName, password } = validateUsernameAndPassword(req.body, {
        requireUsername: true,
        requirePassword: true,
      });

      const existingStores = await metaStore.listStores();
      let primaryStore = existingStores[0] || null;
      if (!primaryStore) {
        const { storeCode, storeName } = normalizeAndValidateStoreInput(req.body);
        primaryStore = await metaStore.createStore({ storeCode, storeName });
        await metaStore.migrateLegacyOverridesToStore(primaryStore.id);
      }

      const allStoreIds = (await metaStore.listStores()).map((s) => s.id);
      const adminUser = await metaStore.createUser({
        username: username!,
        displayName: displayName || username!,
        password: password!,
        role: 'admin',
        permissions: [...ROLE_DEFAULT_PERMISSIONS.admin],
        allStores: true,
        assignedStoreIds: allStoreIds,
        isActive: true,
      });

      // Admin manages accounts, permissions, and per-store SQL settings without entering a store
      const session = await metaStore.createUserSession(adminUser.id, null);
      const availableStores = filterAccessibleStores(adminUser, await metaStore.listStores());
      if (browser) writeBrowserSession(res, session, browserSession);

      sendSuccess(
        res,
        {
          ...(browser ? {} : { token: session.token }),
          expiresAt: session.expiresAt,
          ...passwordReauthState(adminUser.role, session.verifiedAt),
          user: adminUser,
          currentStore: null,
          availableStores: availableStores.map((s) => ({
            id: s.id,
            storeCode: s.storeCode,
            storeName: s.storeName,
          })),
        },
        201
      );
    })
  );

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const browser = isBrowserRequest(req);
      if (browser) requireBrowserMutation(req, browserSession);
      const username = String(req.body?.username ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      if (!/^[a-z0-9_.-]{2,32}$/.test(username) || !password) {
        throw validationError('请输入登录账号和密码');
      }
      const verified = await verifyCredential(req, res, username, () => metaStore.authenticateUser(username, password));
      if (!verified) {
        throw unauthorizedError('账号或密码错误，或账号已被停用');
      }

      // After login, activeStore starts null so the user picks a store on the Store Selection screen
      const { user, passwordHash } = verified;
      const session = await metaStore.createUserSession(user.id, null, passwordHash);
      const availableStores = filterAccessibleStores(user, await metaStore.listStores());
      if (browser) {
        const previousSession = readBrowserSession(req, browserSession);
        if (previousSession) await metaStore.revokeUserSessionToken(previousSession);
        writeBrowserSession(res, session, browserSession);
      }

      sendSuccess(res, {
        ...(browser ? {} : { token: session.token }),
        expiresAt: session.expiresAt,
        ...passwordReauthState(user.role, session.verifiedAt),
        user,
        currentStore: null,
        availableStores: availableStores.map((s) => ({
          id: s.id,
          storeCode: s.storeCode,
          storeName: s.storeName,
        })),
      });
    })
  );

  app.post('/api/auth/unlock', asyncHandler(async (req, res) => {
    const { token, source } = readRequestSession(req, browserSession);
    const session = token ? await metaStore.verifyUserSessionToken(token) : null;
    if (!session) throw unauthorizedError('未登录或账户会话已过期，请先登录');
    if (source === 'cookie') requireBrowserMutation(req, browserSession);
    if (!requiresHourlyPassword(session.user.role)) throw forbiddenError('当前账户无需解锁');

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) throw validationError('请输入当前登录密码');
    const verifiedHash = await verifyCredential(req, res, session.user.username,
      () => metaStore.verifyUserPasswordForUnlock(session.user.id, password));
    if (!verifiedHash) throw validationError('登录密码不正确');
    const updated = await metaStore.markSessionPasswordVerified(token, session.user.id, verifiedHash);
    if (!updated) throw unauthorizedError('账户会话已变更，请重新登录');
    return sendSuccess(res, { reauthAt: new Date(Date.parse(updated.verifiedAt) + PASSWORD_REAUTH_MS).toISOString() });
  }));

  app.post(
    '/api/auth/select-store',
    requireAuth,
    asyncHandler(async (req, res) => {
      const session = (req as any).userSession as UserSessionInfo;
      const token = String((req as any)._authToken || '');
      const rawStoreId = req.body?.storeId;

      if (session.user.role === 'admin' && rawStoreId !== null && !hasAnyPermission(session.user, ['leave', 'attendance'])) {
        throw forbiddenError('系统管理员无需选择进入门店，请直接在设置中管理各门店 SQL 连接与账户权限');
      }

      if (rawStoreId === null) {
        await metaStore.setSessionActiveStore(token, null);
        const refreshed = (await metaStore.verifyUserSessionToken(token))!;
        return sendSuccess(res, {
          user: refreshed.user,
          currentStore: null,
          availableStores: refreshed.availableStores.map((s) => ({
            id: s.id,
            storeCode: s.storeCode,
            storeName: s.storeName,
          })),
        });
      }

      const storeId = Number(rawStoreId);
      if (!Number.isInteger(storeId) || storeId <= 0) {
        throw validationError('无效的门店 ID');
      }
      const store = await metaStore.getStoreById(storeId);
      if (!store) {
        throw notFoundError('门店不存在');
      }
      if (!canAccessStore(session.user, storeId)) {
        throw forbiddenError('当前账户未被分配访问该门店的权限');
      }

      await metaStore.setSessionActiveStore(token, store.id);
      const refreshed = (await metaStore.verifyUserSessionToken(token))!;

      sendSuccess(res, {
        user: refreshed.user,
        currentStore: {
          id: store.id,
          storeCode: store.storeCode,
          storeName: store.storeName,
        },
        availableStores: refreshed.availableStores.map((s) => ({
          id: s.id,
          storeCode: s.storeCode,
          storeName: s.storeName,
        })),
      });
    })
  );

  app.post('/api/auth/logout', asyncHandler(async (req, res) => {
    const { token, source } = readRequestSession(req, browserSession);
    if (isBrowserRequest(req) || (source === 'cookie' && token)) {
      requireBrowserMutation(req, browserSession);
      const cookieToken = readBrowserSession(req, browserSession);
      if (cookieToken && cookieToken !== token) await metaStore.revokeUserSessionToken(cookieToken);
      if (token) await metaStore.revokeUserSessionToken(token);
      clearBrowserSession(res, browserSession);
    } else if (token) {
      await metaStore.revokeUserSessionToken(token);
    }
    sendSuccess(res, { loggedOut: true });
  }));

  app.post(
    '/api/auth/change-password',
    requireAuth,
    asyncHandler(async (req, res) => {
      const session = (req as any).userSession as UserSessionInfo;
      const currentToken = String((req as any)._authToken || '');
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword =
        typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!currentPassword) {
        throw validationError('请输入当前登录密码');
      }
      if (!newPassword) {
        throw validationError('请输入新密码');
      }
      if (!(await verifyCredential(req, res, session.user.username, () => metaStore.verifyUserPassword(session.user.id, currentPassword)))) {
        throw validationError('当前登录密码不正确');
      }

      await metaStore.updateUser(session.user.id, {
        password: newPassword,
        keepToken: currentToken,
      });

      sendSuccess(res, { changed: true });
    })
  );

  // ===== Protected User Account, Role & Store Assignment Management =====

  app.get(
    '/api/users',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (_req, res) => {
      sendSuccess(res, { rows: await metaStore.listUsers() });
    })
  );

  app.post(
    '/api/users',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const { username, displayName, password } = validateUsernameAndPassword(req.body, {
        requireUsername: true,
        requirePassword: true,
      });

      if (await metaStore.getUserByUsername(username!)) {
        throw conflictError(`账号 ${username} 已存在`);
      }

      const role: UserRole = isValidUserRole(req.body?.role) ? req.body.role : 'staff';
      const permissions = normalizePermissions(req.body?.permissions, role);
      const allStores = Boolean(req.body?.allStores);
      const assignedStoreIds = await resolveValidatedStoreIds(metaStore, req.body?.assignedStoreIds);
      const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;

      const created = await metaStore.createUser({
        username: username!,
        displayName: displayName || username!,
        password: password!,
        role,
        permissions,
        allStores,
        assignedStoreIds,
        isActive,
      });

      sendSuccess(res, created, 201);
    })
  );

  app.patch(
    '/api/users/:id',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const session = (req as any).userSession as UserSessionInfo;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('无效的账号 ID');
      }
      const existing = await metaStore.getUserById(id);
      if (!existing) {
        throw notFoundError('账户不存在');
      }

      const { displayName, password } = validateUsernameAndPassword(req.body, {
        requireUsername: false,
        requirePassword: false,
      });

      const nextRole: UserRole =
        req.body?.role !== undefined
          ? isValidUserRole(req.body.role)
            ? req.body.role
            : (() => {
                throw validationError('无效的角色类型');
              })()
          : existing.role;
      const nextPermissions = normalizePermissions(
        req.body?.permissions !== undefined ? req.body.permissions : existing.permissions,
        nextRole
      );
      const nextAllStores =
        req.body?.allStores !== undefined ? Boolean(req.body.allStores) : existing.allStores;
      const nextAssignedStoreIds =
        req.body?.assignedStoreIds !== undefined
          ? await resolveValidatedStoreIds(metaStore, req.body.assignedStoreIds)
          : existing.assignedStoreIds;
      const nextIsActive =
        req.body?.isActive !== undefined ? Boolean(req.body.isActive) : existing.isActive;

      const wasManagerAdmin =
        existing.isActive &&
        existing.role === 'admin' &&
        existing.permissions.includes('user_mgmt');
      const remainsManagerAdmin =
        nextIsActive && nextRole === 'admin' && nextPermissions.includes('user_mgmt');

      if (wasManagerAdmin && !remainsManagerAdmin) {
        if ((await metaStore.countActiveAdminsWithUserMgmt(id)) === 0) {
          throw validationError('系统至少需要保留一名启用且拥有账户管理权限的管理员');
        }
      }

      const keepToken = id === session.user.id ? String((req as any)._authToken || '') : undefined;
      const updated = await metaStore.updateUser(id, {
        displayName,
        password,
        role: nextRole,
        permissions: nextPermissions,
        allStores: nextAllStores,
        assignedStoreIds: nextAssignedStoreIds,
        isActive: nextIsActive,
        keepToken,
      });

      sendSuccess(res, updated);
    })
  );

  app.delete(
    '/api/users/:id',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const session = (req as any).userSession as UserSessionInfo;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('无效的账号 ID');
      }
      if (id === session.user.id) {
        throw validationError('不能删除当前正在登录的账户');
      }
      const existing = await metaStore.getUserById(id);
      if (!existing) {
        throw notFoundError('账户不存在');
      }
      const isManagerAdmin =
        existing.isActive &&
        existing.role === 'admin' &&
        existing.permissions.includes('user_mgmt');
      if (isManagerAdmin && (await metaStore.countActiveAdminsWithUserMgmt(id)) === 0) {
        throw validationError('不能删除系统最后一名管理员账户');
      }

      await metaStore.deleteUser(id);
      sendSuccess(res, { deleted: true });
    })
  );

  const attendanceAssignmentsPath = '/api/users/:id/attendance-employees';
  const manageAttendanceAssignments = [
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
  ];
  app.get(attendanceAssignmentsPath, ...manageAttendanceAssignments, asyncHandler(async (req, res) => {
    const account = await metaStore.getUserById(Number(req.params.id));
    if (!account) throw notFoundError('账户不存在');
    res.set('Cache-Control', 'no-store');
    sendSuccess(res, { employeeIds: listAssignedEmployees(financeStore.db, account.id) });
  }));
  app.put(attendanceAssignmentsPath, ...manageAttendanceAssignments, asyncHandler(async (req, res) => {
    const account = await metaStore.getUserById(Number(req.params.id));
    if (!account) throw notFoundError('账户不存在');
    const ids: unknown = req.body?.employeeIds;
    if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
      throw validationError('无效的员工名单');
    }
    const employees = [...new Set<number>(ids)].map(id => {
      const employee = financeStore.getEmployeeByIdAnyStore(id);
      if (!employee || !canAccessStore(account, employee.store_id)) {
        throw validationError('仅可授权该账户所辖门店的员工');
      }
      return employee;
    });
    replaceAssignedEmployees(financeStore.db, account.id, employees);
    sendSuccess(res, { employeeIds: employees.map(employee => employee.id) });
  }));

  // ===== Admin Employee Directory Routes (user_mgmt permission, store-agnostic) =====

  app.get(
    '/api/employees',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const stores = await metaStore.listStores();
      financeStore.syncStoresList(stores.map((s) => ({ id: s.id, storeName: s.storeName })));
      const storeMap = new Map(stores.map((s) => [s.id, s]));

      const rawStoreId = req.query.storeId !== undefined ? Number(req.query.storeId) : null;
      let targetStoreIds: number[];
      if (rawStoreId !== null && req.query.storeId !== '') {
        if (!Number.isInteger(rawStoreId) || rawStoreId <= 0) {
          throw validationError('无效的门店 ID');
        }
        targetStoreIds = [rawStoreId];
      } else {
        targetStoreIds = stores.map((s) => s.id);
      }

      const rows = financeStore.listEmployees(targetStoreIds).map((emp) => {
        const st = storeMap.get(emp.store_id);
        return {
          ...emp,
          storeName: st?.storeName || '',
          storeCode: st?.storeCode || '',
        };
      });
      sendSuccess(res, { rows });
    })
  );

  app.post(
    '/api/employees',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const rawStoreId = req.body?.store_id ?? req.body?.storeId;
      const storeId = Number(rawStoreId);
      if (!Number.isInteger(storeId) || storeId <= 0) {
        throw validationError('请选择员工所属门店');
      }
      const store = await metaStore.getStoreById(storeId);
      if (!store) {
        throw notFoundError('所选门店不存在');
      }
      financeStore.ensureStore(store.id, store.storeName);

      try {
        const created = financeStore.createEmployee(store.id, req.body);
        sendSuccess(
          res,
          {
            ...created,
            storeName: store.storeName,
            storeCode: store.storeCode,
          },
          201
        );
      } catch (err: any) {
        throw validationError(err?.message || '添加员工档案失败');
      }
    })
  );

  app.patch(
    '/api/employees/:id',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('无效的员工 ID');
      }
      const nextStoreRaw = req.body?.store_id ?? req.body?.storeId;
      let validatedStoreId: number | undefined;
      if (nextStoreRaw !== undefined) {
        const parsedStoreId = Number(nextStoreRaw);
        if (!Number.isInteger(parsedStoreId) || parsedStoreId <= 0) {
          throw validationError('无效的门店 ID');
        }
        const store = await metaStore.getStoreById(parsedStoreId);
        if (!store) {
          throw notFoundError('所选门店不存在');
        }
        financeStore.ensureStore(store.id, store.storeName);
        validatedStoreId = store.id;
      }

      let updated: ReturnType<typeof financeStore.updateEmployeeById> = null;
      try {
        updated = financeStore.updateEmployeeById(id, {
          ...req.body,
          ...(validatedStoreId !== undefined ? { store_id: validatedStoreId } : {}),
        }, ((req as any).userSession as UserSessionInfo).user.id);
      } catch (err: any) {
        throw validationError(err?.message || '更新员工档案失败');
      }
      if (!updated) {
        throw notFoundError('员工档案不存在');
      }
      const st = await metaStore.getStoreById(updated.store_id);
      sendSuccess(res, {
        ...updated,
        storeName: st?.storeName || '',
        storeCode: st?.storeCode || '',
      });
    })
  );

  app.patch(
    '/api/employees/:id/status',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const active: unknown = req.body?.active;
      if (!Number.isSafeInteger(id) || id <= 0 || typeof active !== 'boolean') {
        throw validationError('无效的员工 ID 或档案状态');
      }
      if (!financeStore.setEmployeeActive(id, active)) throw notFoundError('员工档案不存在');
      sendSuccess(res, { active });
    })
  );

  app.delete(
    '/api/employees/:id',
    requireAuth,
    createAdminOnlyMiddleware('仅系统管理员可永久删除员工档案'),
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('无效的员工 ID');
      }
      if (!financeStore.deleteEmployeeById(id)) {
        throw notFoundError('员工档案不存在');
      }
      sendSuccess(res, { deleted: true });
    })
  );

  app.get(
    '/api/employees/:id/transfers',
    requireAuth,
    createAdminOnlyMiddleware('仅系统管理员可查看员工调店记录'),
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) throw validationError('无效的员工 ID');
      if (!financeStore.getEmployeeByIdAnyStore(id)) throw notFoundError('员工档案不存在');
      sendSuccess(res, { rows: financeStore.listEmployeeTransfers(id) });
    })
  );

  // ===== Protected Multi-Store Management Routes =====

  app.get('/api/stores', requireAuth, asyncHandler(async (req, res) => {
    const session = (req as any).userSession as UserSessionInfo;
    const canManageAll = hasPermission(session.user, 'user_mgmt');
    const sourceStores = canManageAll ? await metaStore.listStores() : session.availableStores;

    const rows = await Promise.all(sourceStores.map(async (s) => {
      const skladCfg = await metaStore.getDbOverride('sklad', s.id);
      const saleCfg = await metaStore.getDbOverride('saledata', s.id);
      return {
        id: s.id,
        storeCode: s.storeCode,
        storeName: s.storeName,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        isCurrent: s.id === session.activeStore?.id,
        hasSkladConfig: Boolean(skladCfg?.server),
        hasSaleDataConfig: Boolean(saleCfg?.server),
      };
    }));
    sendSuccess(res, {
      currentStoreId: session.activeStore?.id ?? null,
      rows,
    });
  }));

  app.post(
    '/api/stores',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const session = (req as any).userSession as UserSessionInfo;
      const { storeCode, storeName } = normalizeAndValidateStoreInput(req.body);

      if (await metaStore.getStoreByCode(storeCode)) {
        throw conflictError(`门店编号 ${storeCode} 已存在`);
      }

      const created = await metaStore.createStore({ storeCode, storeName });
      const sourceStoreId = Number(req.body?.copyFromStoreId || session.activeStore?.id || 0);
      if (req.body?.copyDbFromCurrent && Number.isInteger(sourceStoreId) && sourceStoreId > 0) {
        await metaStore.cloneStoreDbConfigs(sourceStoreId, created.id);
      }

      sendSuccess(
        res,
        {
          id: created.id,
          storeCode: created.storeCode,
          storeName: created.storeName,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
        },
        201
      );
    })
  );

  app.patch(
    '/api/stores/:id',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('无效的门店 ID');
      }
      const existing = await metaStore.getStoreById(id);
      if (!existing) {
        throw notFoundError('门店不存在');
      }

      const storeName =
        req.body?.storeName !== undefined ? String(req.body.storeName).trim() : existing.storeName;
      if (!storeName || storeName.length > 60) {
        throw validationError('门店名称不能为空且不超过 60 个字符');
      }

      const updated = await metaStore.updateStore(id, { storeName });
      sendSuccess(res, updated);
    })
  );

  app.delete(
    '/api/stores/:id',
    requireAuth,
    createPermissionMiddleware('user_mgmt'),
    asyncHandler(async (req, res) => {
      const session = (req as any).userSession as UserSessionInfo;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw validationError('无效的门店 ID');
      }
      if (session.activeStore && id === session.activeStore.id) {
        throw validationError('不能删除当前正在操作的门店，请先切换到其他门店后再删除');
      }
      if ((await metaStore.countStores()) <= 1) {
        throw validationError('至少需要保留一家门店');
      }
      const deleted = await metaStore.deleteStore(id);
      if (!deleted) {
        throw notFoundError('门店不存在');
      }
      await closeAllMssqlPools(id);
      sendSuccess(res, { deleted: true });
    })
  );

  // ===== Protected Runtime Context & Per-Store DB Config Endpoints =====

  const resolveDbStoreContext = createDbStoreContextMiddleware(metaStore);

  app.get(
    '/api/ims/context',
    requireAuth,
    resolveDbStoreContext,
    asyncHandler(async (req, res) => {
      const userSession = (req as any).userSession as UserSessionInfo;
      const isAdmin = userSession.user.role === 'admin';
      const session = (req as any).storeSession as StoreSessionInfo;
      const bypassCooldown = req.query.recheck === '1';
      const rawDbStatus =
        mode === 'sqlite-seed'
          ? {
              sklad: { ok: true, targetInfo: { server: 'sqlite-seed', port: 0, database: 'SKLAD' } },
              saledata: { ok: true, targetInfo: { server: 'sqlite-seed', port: 0, database: 'SaleData' } },
            }
          : await Promise.all([
              probeMssqlTarget('sklad', { bypassCooldown }),
              probeMssqlTarget('saledata', { bypassCooldown }),
            ]).then(([sklad, saledata]) => ({ sklad, saledata }));

      const sanitizeTargetStatus = (st: typeof rawDbStatus.sklad) =>
        isAdmin
          ? st
          : {
              ok: st.ok,
              ...(st.errorCode ? { errorCode: st.errorCode } : {}),
              ...(!st.ok
                ? { reason: '当前门店数据库暂不可用，请联系系统管理员处理' }
                : {}),
            };

      sendSuccess(res, {
        dbMode: mode,
        store: {
          id: session.storeId,
          storeCode: session.storeCode,
          storeName: session.storeName,
        },
        mssqlConfigured: {
          sklad: isMssqlConfigured('sklad'),
          saledata: isMssqlConfigured('saledata'),
        },
        dbStatus: {
          sklad: sanitizeTargetStatus(rawDbStatus.sklad),
          saledata: sanitizeTargetStatus(rawDbStatus.saledata),
        },
        timezone: 'Europe/Bratislava',
        currency: 'EUR',
        vatRate: 0.23,
      });
    })
  );

  app.get(
    '/api/ims/db-config',
    requireAuth,
    requireAdminOnly,
    createPermissionMiddleware('db_settings'),
    resolveDbStoreContext,
    (req, res) => {
      const session = (req as any).storeSession as StoreSessionInfo;
      sendSuccess(res, {
        dbMode: mode,
        store: {
          id: session.storeId,
          storeCode: session.storeCode,
          storeName: session.storeName,
        },
        sklad: getSanitizedDbConfig('sklad'),
        saledata: getSanitizedDbConfig('saledata'),
      });
    }
  );

  app.post(
    '/api/ims/db-config/test',
    requireAuth,
    requireAdminOnly,
    createPermissionMiddleware('db_settings'),
    resolveDbStoreContext,
    asyncHandler(async (req, res) => {
      const target = req.body?.target;
      if (target !== 'sklad' && target !== 'saledata') {
        throw validationError('target 必须为 sklad 或 saledata');
      }
      const result = await testMssqlConnection(target, req.body?.config || {});
      sendSuccess(res, result);
    })
  );

  app.put(
    '/api/ims/db-config',
    requireAuth,
    requireAdminOnly,
    createPermissionMiddleware('db_settings'),
    resolveDbStoreContext,
    asyncHandler(async (req, res) => {
      const session = (req as any).storeSession as StoreSessionInfo;
      const targets: DbTarget[] = ['sklad', 'saledata'];
      const toSave: Array<{
        target: DbTarget;
        server: string;
        port: number;
        database_name: string;
        inventory_table?: InventoryTable;
        username: string;
        password: string;
        encrypt: boolean;
        trust_server_certificate: boolean;
      }> = [];

      let sklad = getEffectiveMssqlConfig('sklad').cfg;

      for (const target of targets) {
        const input = req.body?.[target];
        if (!input || typeof input !== 'object') continue;

        const candidate = resolveMssqlConfigDraft(getEffectiveMssqlConfig(target).cfg, input,
          target === 'saledata' ? sklad : undefined);
        const validation = validateCustomMssqlConfig(target, candidate);

        if (!validation.valid) {
          throw validationError(validation.reason!);
        }
        if (target === 'sklad') sklad = candidate;

        toSave.push({
          target,
          server: candidate.server,
          port: candidate.port,
          database_name: candidate.database,
          inventory_table: candidate.inventoryTable,
          username: candidate.user,
          password: candidate.password,
          encrypt: candidate.encrypt,
          trust_server_certificate: candidate.trustServerCertificate,
        });
      }

      if (toSave.length === 0) {
        throw validationError('请至少提供 SKLAD 或 SaleData 的连接配置');
      }

      for (const item of toSave) {
        (req as any).dbOverrides[item.target] = await metaStore.upsertDbOverride(
          item.target,
          {
            server: item.server,
            port: item.port,
            database_name: item.database_name,
            inventory_table: item.inventory_table,
            username: item.username,
            password: item.password,
            encrypt: item.encrypt,
            trust_server_certificate: item.trust_server_certificate,
          },
          session.storeId
        );
      }

      await closeAllMssqlPools(session.storeId);

      const dbStatus =
        mode === 'sqlite-seed'
          ? {
              sklad: { ok: true, targetInfo: { server: 'sqlite-seed', port: 0, database: 'SKLAD' } },
              saledata: { ok: true, targetInfo: { server: 'sqlite-seed', port: 0, database: 'SaleData' } },
            }
          : {
              sklad: await probeMssqlTarget('sklad', { bypassCooldown: true }),
              saledata: await probeMssqlTarget('saledata', { bypassCooldown: true }),
            };

      sendSuccess(res, {
        dbMode: mode,
        store: {
          id: session.storeId,
          storeCode: session.storeCode,
          storeName: session.storeName,
        },
        sklad: getSanitizedDbConfig('sklad'),
        saledata: getSanitizedDbConfig('saledata'),
        dbStatus,
      });
    })
  );

  app.delete(
    '/api/ims/db-config',
    requireAuth,
    requireAdminOnly,
    createPermissionMiddleware('db_settings'),
    resolveDbStoreContext,
    asyncHandler(async (req, res) => {
      const session = (req as any).storeSession as StoreSessionInfo;
      await metaStore.clearAllDbOverrides(session.storeId);
      Object.assign((req as any).dbOverrides, { sklad: null, saledata: null });
      await closeAllMssqlPools(session.storeId);

      const dbStatus =
        mode === 'sqlite-seed'
          ? {
              sklad: { ok: true, targetInfo: { server: 'sqlite-seed', port: 0, database: 'SKLAD' } },
              saledata: { ok: true, targetInfo: { server: 'sqlite-seed', port: 0, database: 'SaleData' } },
            }
          : {
              sklad: await probeMssqlTarget('sklad', { bypassCooldown: true }),
              saledata: await probeMssqlTarget('saledata', { bypassCooldown: true }),
            };

      sendSuccess(res, {
        dbMode: mode,
        store: {
          id: session.storeId,
          storeCode: session.storeCode,
          storeName: session.storeName,
        },
        sklad: getSanitizedDbConfig('sklad'),
        saledata: getSanitizedDbConfig('saledata'),
        dbStatus,
      });
    })
  );

  // Inventory routes: single-barcode lookup allowed for both inventory & stocktake; other g1 routes require inventory
  const g1PermissionGuard: express.RequestHandler = (req, res, next) => {
    if (req.method === 'GET' && /^\/products\/[^/]+$/.test(req.path)) {
      return createPermissionMiddleware(['inventory', 'stocktake'])(req, res, next);
    }
    return createPermissionMiddleware('inventory')(req, res, next);
  };

  app.use('/api/g1', requireAuth, g1PermissionGuard, requireStoreSelected, createInventoryRouter(inventoryService));
  app.use('/api/stocktakes', requireAuth, createPermissionMiddleware('stocktake'), requireStoreSelected, createStocktakeRouter(stocktakeService));
  app.use('/api/sales', requireAuth, createPermissionMiddleware('sales'), requireStoreSelected, createSalesRouter(salesService));
  app.use('/api/finance', requireAuth, createPermissionMiddleware('finance'), requireStoreSelected, createFinanceRouter(financeStore));

  app.use('/api/leave-register', requireAuth, requireStoreSelected, createLeaveRegisterRouter(financeStore, createPermissionMiddleware('leave'), createPermissionMiddleware('attendance'), createPermissionMiddleware('attendance_edit'), createPermissionMiddleware('attendance_backfill')));

  const requireReceivingAuth = [requireAuth, createPermissionMiddleware('receiving'), requireStoreSelected];
  if (hostedMode) mountReceivingPrices(app, requireReceivingAuth);
  if (hostedMode) app.use('/api/receiving', ...requireReceivingAuth, createReceivingRouter(), apiErrorMiddleware);
  else app.use('/api/receiving', (_req, res) => res.status(503).json({
    code: 50000,
    message: '进货单 SQL 数据库尚未启用',
  }));

  // Global error handler scoped to protected API paths
  app.use('/api/g1', apiErrorMiddleware);
  app.use('/api/stocktakes', apiErrorMiddleware);
  app.use('/api/sales', apiErrorMiddleware);
  app.use('/api/finance', apiErrorMiddleware);
  app.use('/api/leave-register', apiErrorMiddleware);
  app.use('/api/ims', apiErrorMiddleware);
  app.use('/api/auth', apiErrorMiddleware);
  app.use('/api/stores', apiErrorMiddleware);
  app.use('/api/users', apiErrorMiddleware);
  app.use('/api/employees', apiErrorMiddleware);

  return {
    inventoryService,
    stocktakeService,
    salesService,
    financeStore,
    metaStore,
    sandbox,
    requireAuth,
    requireStoreSelected,
    requireReceivingAuth,
  };
}

export function createTestImsApp(options: MountImsOptions = {}): Express {
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  mountImsRoutes(app, options);
  return app;
}
