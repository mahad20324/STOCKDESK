import { useEffect, useRef, useState } from 'react';
import ConfirmDialog from './ConfirmDialog';
import { Toast } from './ui';
import { fetchBranches, switchBranch } from '../utils/api';
import { getUser, saveSession } from '../utils/auth';
import { isOffline } from '../utils/connectivity';
import { pendingSales, syncPendingSales } from '../utils/offlineSales';

const ShopIcon = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={className} aria-hidden="true">
    <path d="M3 21h18" /><path d="M5 21V8l7-4 7 4v13" /><path d="M10 21v-4h4v4" />
  </svg>
);

// The branch a business owner is working in, and a menu to move to another
// branch. Shows nothing for anyone with a single shop, so the header looks
// exactly as before for them.
export default function BranchSwitcher() {
  const user = getUser();
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null);
  const ref = useRef(null);
  const canHaveBranches = user?.role === 'Admin';

  useEffect(() => {
    if (!canHaveBranches) return undefined;
    let cancelled = false;
    fetchBranches()
      .then((res) => { if (!cancelled) setData(res); })
      .catch(() => { /* no switcher when offline or on error */ });
    return () => { cancelled = true; };
  }, [canHaveBranches, user?.shopId]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!error) return undefined;
    const timer = window.setTimeout(() => setError(''), 6000);
    return () => window.clearTimeout(timer);
  }, [error]);

  const branches = data?.branches || [];
  if (branches.length < 2) return null;
  const current = branches.find((b) => b.current) || { name: user?.shop?.name || 'This branch' };

  const doSwitch = async (branch) => {
    setConfirm(null);
    setBusy(true);
    try {
      const session = await switchBranch(branch.id);
      saveSession(session.token, session.user);
      // A full reload so no screen keeps showing the previous branch's data.
      window.location.assign('/app');
    } catch (err) {
      setError(err.message || 'Could not switch branch. Try again.');
      setBusy(false);
    }
  };

  const choose = async (branch) => {
    setOpen(false);
    if (branch.current || busy) return;
    if (!branch.isActive) {
      setError(`${branch.name} has been disabled. Please contact StockDesk support.`);
      return;
    }
    if (isOffline()) {
      setError('You are offline. Connect to the internet to switch branch.');
      return;
    }
    // Sales made offline here upload first. Any that cannot are safe on this
    // device (they are kept per branch) and upload when the owner comes back.
    setBusy(true);
    let waiting = 0;
    try {
      await syncPendingSales(user.shopId);
      waiting = (await pendingSales(user.shopId)).length;
    } catch {
      waiting = 0;
    }
    setBusy(false);
    if (waiting) {
      setConfirm({ branch, waiting });
      return;
    }
    doSwitch(branch);
  };

  return (
    <div className="relative min-w-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        title={data?.organization?.name ? `${data.organization.name}: switch branch` : 'Switch branch'}
        className="app-btn-secondary inline-flex max-w-[11rem] items-center gap-1.5 rounded-lg border px-2.5 py-2 text-sm font-medium sm:max-w-[16rem]"
      >
        <ShopIcon className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
        <span className="truncate">{busy ? 'Switching…' : current.name}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open ? (
        <div role="menu" className="app-modal absolute right-0 z-30 mt-1.5 w-72 rounded-xl border p-1 shadow-xl">
          <p className="px-3 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            {data?.organization?.name || 'Your branches'}
          </p>
          {branches.map((branch) => (
            <button
              key={branch.id}
              type="button"
              role="menuitemradio"
              aria-checked={branch.current}
              onClick={() => choose(branch)}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left hover:bg-[var(--surface-secondary)]"
            >
              <ShopIcon className={`h-4 w-4 shrink-0 ${branch.current ? 'text-[var(--accent-strong)]' : 'text-[var(--text-muted)]'}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-[var(--text-primary)]">{branch.name}</span>
                {branch.location || !branch.isActive ? (
                  <span className="block truncate text-xs text-[var(--text-muted)]">
                    {!branch.isActive ? 'Disabled' : branch.location}
                  </span>
                ) : null}
              </span>
              {branch.current ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" aria-label="Current branch"><path d="m5 12 5 5 9-10" /></svg>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title={`Switch to ${confirm.branch.name}?`}
          message={`${confirm.waiting} sale${confirm.waiting === 1 ? '' : 's'} from ${current.name} ${confirm.waiting === 1 ? 'has' : 'have'} not uploaded yet. ${confirm.waiting === 1 ? 'It is' : 'They are'} safe on this device and will upload when you switch back to ${current.name}.`}
          confirmLabel="Switch anyway"
          danger={false}
          onConfirm={() => doSwitch(confirm.branch)}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
      <Toast text={error} tone="danger" />
    </div>
  );
}
