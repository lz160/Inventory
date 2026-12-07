import { useCallback, useEffect, useRef, useState } from 'react';
import { ImsApiError, imsFetch } from '../../utils/imsApi';
import { normalizeReceivingLineResult, normalizeReceivingOrder, normalizeReceivingOrders } from './normalize';
import type { ChangeReceivingLine, ConfirmPendingReceivingOrder, PendingImportLine, PendingReceivingOrder, ReceivingArrivalInput, ReceivingChanges, ReceivingLineResult, ReceivingMode, ReceivingOrder } from './types';

function request<T>(storeId: number, path: string, options: RequestInit = {}): Promise<T> {
  return imsFetch<T>(`/api/receiving${path}`, {
    ...options,
    headers: { 'X-Store-Id': String(storeId) },
  });
}

async function write<T>(storeId: number, path: string, method: string, body: unknown): Promise<T> {
  const options = { method, body: JSON.stringify(body) };
  try {
    return await request(storeId, path, options);
  } catch (err) {
    // Reuse the same operation ID when the first response may have been lost after commit.
    const retryable = err instanceof TypeError || (err instanceof ImsApiError && err.httpStatus >= 500);
    if (!retryable) throw err;
    return request(storeId, path, options);
  }
}

export function useReceivingOrders(storeId: number, visible: boolean) {
  const [orders, setOrders] = useState<ReceivingOrder[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [pendingOrders, setPendingOrders] = useState<PendingReceivingOrder[]>([]);
  const [pendingLoadState, setPendingLoadState] = useState<'loading' | 'error' | 'ready'>('loading');
  const pendingLoaded = useRef(false);
  const active = useRef(false);
  const loaded = useRef(false);
  const read = useRef<AbortController | null>(null);
  const queued = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());

  const refresh = useCallback(async () => {
    if (!active.current || queued.current) return;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    if (!loaded.current) setLoadState('loading');
    if (!pendingLoaded.current) setPendingLoadState('loading');
    // Retry list reads against the server even when the browser cached an outage response.
    const readOptions: RequestInit = { cache: 'no-store', signal: controller.signal };
    const pending = request<PendingReceivingOrder[]>(storeId, '/pending', readOptions)
      .then((latest) => {
        if (!Array.isArray(latest)) throw new Error('待比价列表格式无效');
        if (!controller.signal.aborted) {
          setPendingOrders(latest);
          setPendingLoadState('ready');
          pendingLoaded.current = true;
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && !pendingLoaded.current) setPendingLoadState('error');
      });
    try {
      const raw = await request<unknown>(storeId, '/orders', readOptions);
      const latest = normalizeReceivingOrders(raw);
      if (!controller.signal.aborted) {
        setOrders(latest);
        loaded.current = true;
        setLoadState('ready');
      }
    } catch {
      if (!controller.signal.aborted && !loaded.current) setLoadState('error');
    }
    await pending;
  }, [storeId]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      read.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 15000);
    const onFocus = () => { void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => {
      read.current?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, visible]);

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    read.current?.abort();
    queued.current++;
    const result = writes.current.then(() => {
      if (!active.current) throw new Error('门店已切换');
      return operation();
    });
    writes.current = result.then(
      () => { queued.current--; },
      (err) => {
        queued.current--;
        if (err instanceof ImsApiError && ([404, 409].includes(err.httpStatus) || err.httpStatus >= 500)) void refresh();
      }
    );
    return result;
  }

  function savePendingImport(items: PendingImportLine[], title: string, mode: ReceivingMode, order?: ReceivingOrder) {
    return enqueue(async () => {
      const saved = await write<PendingReceivingOrder>(storeId, '/pending', 'POST', {
        operationId: crypto.randomUUID(), items, title, mode, orderId: order?.id, version: order?.version,
      });
      setPendingOrders((previous) => [saved, ...previous.filter((item) => item.id !== saved.id)]);
      pendingLoaded.current = true;
      setPendingLoadState('ready');
      return saved;
    });
  }

  function confirmPendingOrder(orderId: string, prices: Omit<ConfirmPendingReceivingOrder, 'operationId'>) {
    return enqueue(async () => {
      const saved = normalizeReceivingOrder(
        await write<unknown>(storeId, `/pending/${orderId}/confirm`, 'POST', {
          operationId: crypto.randomUUID(), ...prices,
        })
      );
      setPendingOrders((previous) => previous.filter((item) => item.id !== orderId));
      setOrders((previous) => previous.some((item) => item.id === saved.id)
        ? previous.map((item) => item.id === saved.id ? saved : item)
        : [...previous, saved]);
      return saved;
    });
  }

  function removePendingOrder(orderId: string) {
    return enqueue(async () => {
      await write(storeId, `/pending/${orderId}`, 'DELETE', undefined);
      setPendingOrders((previous) => previous.filter((item) => item.id !== orderId));
    });
  }

  function setOrderDirectImport(order: ReceivingOrder, enabled: boolean) {
    return enqueue(async () => {
      const updated = normalizeReceivingOrder(await write<unknown>(
        storeId, `/orders/${order.id}/direct-import`, 'PATCH', { version: order.version, enabled }
      ));
      setOrders(previous => previous.map(item => item.id === updated.id ? updated : item));
    });
  }

  function removeOrder(order: ReceivingOrder) {
    return enqueue(async () => {
      await write(storeId, `/orders/${order.id}`, 'DELETE', { version: order.version });
      setOrders((previous) => (Array.isArray(previous) ? previous : []).filter((item) => item.id !== order.id));
    });
  }

  function saveLineResult(path: string, method: 'PATCH' | 'POST', input: unknown) {
    return enqueue(async () => {
      const result: ReceivingLineResult = normalizeReceivingLineResult(
        await write<unknown>(storeId, path, method, input)
      );
      setOrders((previous) => (Array.isArray(previous) ? previous : []).map((order) => {
        if (order.id !== result.orderId) return order;
        const safeItems = Array.isArray(order.items) ? order.items : [];
        return {
          ...order,
          // Keep destructive changes guarded when another device changed other lines.
          version: result.version === order.version + 1 ? result.version : order.version,
          completedAt: result.completedAt,
          items: safeItems.map((item) => item.id === result.item.id ? result.item : item),
        };
      }));
      return result.item;
    });
  }

  function saveLine(itemId: string, input: ChangeReceivingLine) {
    return saveLineResult(`/lines/${itemId}`, 'PATCH', input);
  }

  return {
    orders, loadState, pendingOrders, pendingLoadState, refresh, savePendingImport, confirmPendingOrder, removePendingOrder, removeOrder, setOrderDirectImport,
    editLine: (itemId: string, changes: ReceivingChanges, version: number) =>
      saveLine(itemId, { changes, version, operationId: crypto.randomUUID() }),
    adjustLine: (itemId: string, delta: number, scan: boolean) =>
      saveLine(itemId, { delta, scan, operationId: crypto.randomUUID() }),
    saveArrival: (itemId: string, input: ReceivingArrivalInput) =>
      saveLineResult(`/lines/${itemId}/arrival`, 'POST', input),
    importLineToStore: (itemId: string, version: number, newPrice: number | null) =>
      saveLineResult(`/lines/${itemId}/store-import`, 'POST', { version, newPrice }),
    saveShortage: (itemId: string, missingQty: number, version: number) =>
      saveLine(itemId, { missingQty, version, operationId: crypto.randomUUID() }),
  };
}
