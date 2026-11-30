import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { LockKeyhole } from 'lucide-react';
import { MAX_PASSWORD_LENGTH } from '../../core/auth/passwordPolicy';
import { useIms } from '../../context/ImsContext';
import { ImsApiError } from '../../utils/imsApi';

export function SessionUnlockDialog() {
  const { t, unlockSession, logout } = useIms();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string>();

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    passwordRef.current?.focus();
    return () => dialog.close();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || submitting || signingOut) return;
    setError(undefined);
    setSubmitting(true);
    setPassword('');
    try {
      await unlockSession(password);
    } catch (error) {
      if (error instanceof ImsApiError && error.httpStatus === 422) {
        setError(t('authUnlockInvalidPassword'));
      } else if (error instanceof ImsApiError && error.httpStatus === 429) {
        setError(t('authUnlockRateLimited'));
      } else {
        setError(t('authUnlockUnavailable'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  useLayoutEffect(() => {
    if (!submitting && !signingOut) passwordRef.current?.focus();
  }, [submitting, signingOut]);

  async function handleLogout() {
    if (signingOut) return;
    setError(undefined);
    setSigningOut(true);
    setPassword('');
    try {
      if (!(await logout())) setError(t('authUnlockLogoutFailed'));
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby="session-unlock-title"
      aria-describedby="session-unlock-description"
      onCancel={(event) => event.preventDefault()}
      className="fixed inset-0 m-auto w-11/12 max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-xl backdrop:bg-slate-950"
    >
      <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700">
        <LockKeyhole className="h-5 w-5" aria-hidden="true" />
      </div>
      <h2 id="session-unlock-title" className="text-lg font-bold">{t('authUnlockTitle')}</h2>
      <p id="session-unlock-description" className="mt-1 text-sm text-slate-600">{t('authUnlockDescription')}</p>
      <form className="mt-5 space-y-4" onSubmit={handleSubmit}>
        <label className="block text-xs font-semibold text-slate-700">
          {t('authPasswordLabel')}
          <input
            ref={passwordRef}
            name="unlock-password"
            type="password"
            autoComplete="current-password"
            required
            maxLength={MAX_PASSWORD_LENGTH}
            disabled={submitting || signingOut}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 disabled:bg-slate-100"
          />
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleLogout}
            disabled={signingOut}
            className="px-1 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50"
          >
            {signingOut ? t('loading') : t('authLogoutBtn')}
          </button>
          <button
            type="submit"
            disabled={!password || submitting || signingOut}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {submitting ? t('loading') : t('authUnlockAction')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
