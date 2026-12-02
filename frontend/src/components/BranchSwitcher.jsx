import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Toast } from './ui';
import { BRANCHES_CHANGED } from './AddBranchModal';
import useBranchSwitch from '../hooks/useBranchSwitch';
import { fetchBranches } from '../utils/api';
import { getToken, getUser, updateToken } from '../utils/auth';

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
  const ref = useRef(null);
  const canHaveBranches = user?.role === 'Admin';
  const branches = data?.branches || [];
  const current = branches.find((b) => b.current) || { name: user?.shop?.name || 'This branch' };
  const { choose, busy, error, setError, dialog } = useBranchSwitch({ currentName: current.name });

  const [reload, setReload] = useState(0);
  useEffect(() => {
    const onChange = () => setReload((n) => n + 1);
    window.addEventListener(BRANCHES_CHANGED, onChange);
    return () => window.removeEventListener(BRANCHES_CHANGED, onChange);
  }, []);

  useEffect(() => {
    if (!canHaveBranches) return undefined;
    let cancelled = false;
    fetchBranches()
      .then((res) => {
        if (cancelled) return;
        setData(res);
        // Keep the saved sign-in in step when the owner console links or
        // unlinks this shop while the owner is signed in, so the menu shows
        // or hides "All branches" without signing in again.
        const isOwner = (res.branches || []).length > 1;
        const saved = getUser();
        const token = getToken();
        if (saved && token && Boolean(saved.isBusinessOwner) !== isOwner) {
          updateToken(token, { ...saved, isBusinessOwner: isOwner });
        }
      })
      .catch(() => { /* no switcher when offline or on error */ });
    return () => { cancelled = true; };
  }, [canHaveBranches, user?.shopId, reload]);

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
  }, [error, setError]);

  if (branches.length < 2) return null;

  return (
    <div className="relative min-w-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        title={data?.organization?.name ? `${data.organization.name}: switch branch` : 'Switch branch'}
        className="app-btn-secondary inline-flex max-w-[10rem] items-center gap-1.5 rounded-lg border px-2.5 py-2 text-sm font-medium sm:max-w-[16rem]"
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
              onClick={() => { setOpen(false); choose(branch); }}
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
          <div className="mt-1 border-t border-[var(--border-default)] pt-1">
            <Link
              to="/app/branches"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-secondary)]"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
              All branches overview
            </Link>
          </div>
        </div>
      ) : null}
      {dialog}
      <Toast text={error} tone="danger" />
    </div>
  );
}
