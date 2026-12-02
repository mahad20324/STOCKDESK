import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AddBranchModal, { BRANCHES_CHANGED } from './AddBranchModal';
import { Alert, Badge, Panel, PanelHeader, SkeletonRows } from './ui';
import { fetchBranches } from '../utils/api';

// Settings → Branches: the owner's branches and the way to open a new one.
export default function BranchesSettingsPanel({ defaultPhone }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);

  const load = () => fetchBranches()
    .then((res) => { setData(res); setError(''); })
    .catch((err) => setError(err.message || 'Could not load your branches.'));

  useEffect(() => {
    load();
    window.addEventListener(BRANCHES_CHANGED, load);
    return () => window.removeEventListener(BRANCHES_CHANGED, load);
  }, []);

  const branches = data?.branches || [];
  const canAdd = Boolean(data?.canAddBranch);

  return (
    <Panel>
      <PanelHeader
        title="Branches"
        description={branches.length > 1
          ? `${data.organization?.name || 'Your business'} has ${branches.length} branches. Each keeps its own sales, stock, expenses, till and cashiers.`
          : 'Run another shop under the same account. Each branch keeps its own sales, stock, expenses, till and cashiers, and you can switch between them.'}
        actions={canAdd ? (
          <button type="button" onClick={() => setAdding(true)} className="app-btn-primary rounded-lg px-4 py-2 text-sm">Open a new branch</button>
        ) : null}
      />
      {error || !data || !canAdd || branches.length > 1 ? (
        <div className="space-y-3 px-5 py-5">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {!data && !error ? <SkeletonRows rows={2} /> : null}
          {data && !canAdd ? (
            <Alert>Only the business owner can open branches. Ask them if this business needs another one.</Alert>
          ) : null}
          {branches.length > 1 ? (
            <>
              <ul className="divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)]">
                {branches.map((branch) => (
                  <li key={branch.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-[var(--text-primary)]">{branch.name}</span>
                      {branch.location ? <span className="block truncate text-xs text-[var(--text-muted)]">{branch.location}</span> : null}
                    </span>
                    <span className="flex shrink-0 gap-1.5">
                      {branch.current ? <Badge tone="accent">You are here</Badge> : null}
                      {!branch.isActive ? <Badge>Disabled</Badge> : null}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-[var(--text-muted)]">
              Compare them on <Link to="/app/branches" className="font-medium text-[var(--accent)] hover:underline">All branches</Link>. To move between branches, use the branch menu at the top of the screen.
              </p>
            </>
          ) : null}
        </div>
      ) : null}
      {adding ? (
        <AddBranchModal
          organization={data?.organization || null}
          defaultPhone={defaultPhone}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </Panel>
  );
}
