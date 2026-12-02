import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, SearchInput, SkeletonRows } from './ui';
import { fetchBranchStock } from '../utils/api';
import { formatNumber } from '../utils/format';

const LEVEL_CLASS = {
  ok: 'text-[var(--text-primary)]',
  low: 'text-amber-700 dark:text-amber-300',
  out: 'text-[var(--danger)]',
};

function Quantity({ cell }) {
  if (!cell) return <span className="text-xs text-[var(--text-muted)]">Not stocked</span>;
  return (
    <span className={`num font-medium ${LEVEL_CLASS[cell.level]}`}>
      {formatNumber(cell.quantity)}
      {cell.level === 'out' ? <span className="ml-1 text-xs font-normal">out</span> : cell.level === 'low' ? <span className="ml-1 text-xs font-normal">low</span> : null}
    </span>
  );
}

// Where a product is in stock across the owner's branches. The same product
// in two branches is matched by SKU, else by name (as stock transfers do).
export default function BranchStockLookup({ initialQuery = '', autoFocus = false }) {
  const [query, setQuery] = useState(initialQuery);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const term = query.trim();

  useEffect(() => {
    if (term.length < 2) { setData(null); setError(''); return undefined; }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      fetchBranchStock(term)
        .then((res) => { if (!cancelled) { setData(res); setError(''); } })
        .catch((err) => { if (!cancelled) setError(err.message || 'Could not search your branches.'); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [term]);

  const branches = data?.branches || [];
  const rows = data?.products || [];

  return (
    <div className="space-y-3">
      <SearchInput value={query} onChange={setQuery} placeholder="Search a product in all branches" autoFocus={autoFocus} />
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {term.length < 2 ? (
        <p className="text-sm text-[var(--text-muted)]">Type a product name or SKU to see how many each branch has.</p>
      ) : loading && !data ? (
        <SkeletonRows rows={3} />
      ) : !rows.length ? (
        <p className="text-sm text-[var(--text-muted)]">No product matching “{term}” in any branch.</p>
      ) : (
        <>
          {/* Larger screens: one column per branch */}
          <div className={`hidden overflow-x-auto sm:block ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[32rem] text-sm">
              <thead>
                <tr className="border-b border-[var(--border-default)] text-left text-xs text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-medium">Product</th>
                  {branches.map((b) => (
                    <th key={b.id} className="px-3 py-2 text-right font-medium">{b.name}{b.current ? <span className="block font-normal">(here)</span> : null}</th>
                  ))}
                  <th className="py-2 pl-3 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.sku || ''}|${row.name}`} className="border-b border-[var(--border-default)] last:border-0">
                    <td className="py-2.5 pr-3">
                      <span className="block font-medium text-[var(--text-primary)]">{row.name}</span>
                      {row.sku || row.category ? <span className="block text-xs text-[var(--text-muted)]">{[row.sku, row.category].filter(Boolean).join(' · ')}</span> : null}
                    </td>
                    {row.branches.map((cell, i) => (
                      <td key={branches[i].id} className="px-3 py-2.5 text-right"><Quantity cell={cell} /></td>
                    ))}
                    <td className="num py-2.5 pl-3 text-right font-semibold text-[var(--text-primary)]">{formatNumber(row.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Phones: one card per product */}
          <ul className={`space-y-2 sm:hidden ${loading ? 'opacity-60' : ''}`}>
            {rows.map((row) => (
              <li key={`${row.sku || ''}|${row.name}`} className="rounded-lg border border-[var(--border-default)] px-3.5 py-2.5">
                <p className="font-medium text-[var(--text-primary)]">{row.name}</p>
                <dl className="mt-1.5 space-y-1 text-sm">
                  {row.branches.map((cell, i) => (
                    <div key={branches[i].id} className="flex justify-between gap-3">
                      <dt className="truncate text-[var(--text-muted)]">{branches[i].name}{branches[i].current ? ' (here)' : ''}</dt>
                      <dd><Quantity cell={cell} /></dd>
                    </div>
                  ))}
                  <div className="flex justify-between gap-3 border-t border-[var(--border-default)] pt-1">
                    <dt className="text-[var(--text-muted)]">Total</dt>
                    <dd className="num font-semibold text-[var(--text-primary)]">{formatNumber(row.total)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          {data.more ? <p className="text-xs text-[var(--text-muted)]">Showing the first 100 products. Type more of the name to narrow it down.</p> : null}
          <p className="text-xs text-[var(--text-muted)]">
            To move stock, switch to the branch that has it and use <Link to="/app/transfers" className="font-medium text-[var(--accent)] hover:underline">Transfers</Link>.
          </p>
        </>
      )}
    </div>
  );
}
