import { useEffect, useMemo, useState } from 'react';
import { CartesianGrid, Customized, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Alert, Badge, EmptyState, Panel, PanelHeader, SkeletonRows, StatGrid, StatTile, Tabs, Toast, fieldInput } from '../components/ui';
import AddBranchModal from '../components/AddBranchModal';
import BranchStockLookup from '../components/BranchStockLookup';
import useBranchSwitch from '../hooks/useBranchSwitch';
import { fetchBranchOverview } from '../utils/api';
import { formatCompactMoney, formatMoney, formatNumber } from '../utils/format';

// Branch colours, in the fixed order of the branch list (by name). A branch
// keeps its colour whatever the period or ranking. Defined in index.css for
// light and dark.
const BRANCH_COLORS = ['var(--branch-1)', 'var(--branch-2)', 'var(--branch-3)', 'var(--branch-4)', 'var(--branch-5)'];
const MAX_CHART_LINES = BRANCH_COLORS.length;

const PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'custom', label: 'Pick dates' },
];

function ymd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Same weeks as Reports: Monday to Sunday.
function presetRange(key, now = new Date()) {
  const today = ymd(now);
  if (key === 'week') {
    const monday = new Date(now);
    const day = monday.getDay();
    monday.setDate(monday.getDate() + (day === 0 ? -6 : 1 - day));
    return { start: ymd(monday), end: today };
  }
  if (key === 'month') return { start: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), end: today };
  return { start: today, end: today };
}

function periodLabel(start, end) {
  const fmt = (value, opts) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, opts);
  if (start === end) return fmt(start, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${fmt(start, { day: 'numeric', month: 'short' })} – ${fmt(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

const dayLabel = (value) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' });

function SubscriptionBadge({ subscription }) {
  if (!subscription) return null;
  if (subscription.state === 'expired') return <Badge tone="danger" dot>Plan ended</Badge>;
  if (subscription.state === 'past_due') return <Badge tone="warning" dot>Payment due</Badge>;
  if (subscription.state === 'trial') {
    return <Badge tone="neutral">Trial{subscription.daysLeft != null ? ` · ${subscription.daysLeft} day${subscription.daysLeft === 1 ? '' : 's'} left` : ''}</Badge>;
  }
  return null;
}

function Swatch({ color }) {
  return <span className="inline-block h-0.5 w-4 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />;
}

function TrendTooltip({ active, payload, label, branches, currency }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const total = branches.reduce((sum, b) => sum + (row[`b${b.id}`] || 0), 0);
  return (
    <div className="app-modal min-w-[12rem] rounded-lg border px-3 py-2 text-xs shadow-lg">
      <p className="mb-1.5 font-medium text-[var(--text-primary)]">
        {new Date(`${label}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}
      </p>
      {branches.map((branch) => (
        <p key={branch.id} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex min-w-0 items-center gap-2 text-[var(--text-secondary)]">
            <Swatch color={branch.color} />
            <span className="truncate">{branch.name}</span>
          </span>
          <span className="num font-medium text-[var(--text-primary)]">{formatMoney(currency, row[`b${branch.id}`] || 0)}</span>
        </p>
      ))}
      <p className="mt-1 flex items-center justify-between gap-4 border-t border-[var(--border-default)] pt-1.5">
        <span className="text-[var(--text-muted)]">All branches</span>
        <span className="num font-semibold text-[var(--text-primary)]">{formatMoney(currency, total)}</span>
      </p>
    </div>
  );
}

// Branch names at the end of each line, nudged apart so they never overlap.
// Drawn only when there is room; the legend above always names every line.
function EndLabels({ xAxisMap, yAxisMap, data, series }) {
  const xAxis = xAxisMap && Object.values(xAxisMap)[0];
  const yAxis = yAxisMap && Object.values(yAxisMap)[0];
  const last = data[data.length - 1];
  if (!xAxis?.scale || !yAxis?.scale || !last) return null;
  const x = xAxis.scale(last.day) + (xAxis.scale.bandwidth ? xAxis.scale.bandwidth() / 2 : 0);
  const labels = series
    .map((s) => ({ name: s.name, y: yAxis.scale(last[`b${s.id}`] || 0) }))
    .filter((label) => Number.isFinite(label.y))
    .sort((a, b) => a.y - b.y);
  const GAP = 14;
  for (let i = 1; i < labels.length; i += 1) {
    if (labels[i].y - labels[i - 1].y < GAP) labels[i].y = labels[i - 1].y + GAP;
  }
  return (
    <g>
      {labels.map((label) => (
        <text key={label.name} x={x + 8} y={label.y} dy="0.35em" fontSize={11} fill="var(--text-secondary)">
          {label.name.length > 16 ? `${label.name.slice(0, 15)}…` : label.name}
        </text>
      ))}
    </g>
  );
}

// Room for end labels: wide screens only.
function useWideScreen(query = '(min-width: 640px)') {
  const [wide, setWide] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : true));
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(query);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [query]);
  return wide;
}

function BranchTrendChart({ branches, totals, currency }) {
  const tooMany = branches.length > MAX_CHART_LINES;
  const series = tooMany
    ? [{ id: 'all', name: 'All branches', color: BRANCH_COLORS[0], trend: totals.trend }]
    : branches;
  const data = (series[0]?.trend || []).map((point, i) => {
    const row = { day: point.day };
    for (const s of series) row[`b${s.id}`] = s.trend[i]?.sales || 0;
    return row;
  });
  const empty = data.every((row) => series.every((s) => !row[`b${s.id}`]));
  const wide = useWideScreen();
  const showEndLabels = wide && series.length <= 4;

  return (
    <Panel>
      <PanelHeader
        title="Sales by branch, last 7 days"
        description={tooMany ? 'Too many branches to draw one line each, so this shows them added together. The table below has each branch.' : 'Hover a day to compare branches.'}
      />
      <div className="px-5 pb-5">
        <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Legend">
          {series.map((s) => (
            <li key={s.id} className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <Swatch color={s.color} />
              {s.name}
            </li>
          ))}
        </ul>
        <div className="relative h-60">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: showEndLabels ? 112 : 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
              <XAxis dataKey="day" tickFormatter={dayLabel} tickLine={false} axisLine={false} stroke="var(--text-muted)" fontSize={12} />
              <YAxis width={48} tickLine={false} axisLine={false} stroke="var(--text-muted)" fontSize={11} tickFormatter={(value) => new Intl.NumberFormat(undefined, { notation: 'compact' }).format(value)} />
              <Tooltip
                cursor={{ stroke: 'var(--text-muted)', strokeWidth: 1, strokeDasharray: '4 3' }}
                content={<TrendTooltip branches={series} currency={currency} />}
              />
              {series.map((s) => (
                <Line
                  key={s.id}
                  type="linear"
                  dataKey={`b${s.id}`}
                  name={s.name}
                  stroke={s.color}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, fill: s.color, stroke: 'var(--surface-primary)', strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              ))}
              {showEndLabels ? <Customized component={(props) => <EndLabels {...props} data={data} series={series} />} /> : null}
            </LineChart>
          </ResponsiveContainer>
          {empty ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <p className="app-panel rounded-xl border px-4 py-2.5 text-sm text-[var(--text-muted)]">No sales in the last 7 days.</p>
            </div>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}

function BranchCard({ branch, currency, share, onOpen, busy }) {
  const row = (label, value, tone) => (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="text-[var(--text-muted)]">{label}</span>
      <span className={`num font-medium ${tone || 'text-[var(--text-primary)]'}`}>{value}</span>
    </div>
  );
  return (
    <div className="app-panel rounded-xl border p-4">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Swatch color={branch.color} />
          <div className="min-w-0">
            <p className="truncate font-semibold text-[var(--text-primary)]">{branch.name}</p>
            {branch.location ? <p className="truncate text-xs text-[var(--text-muted)]">{branch.location}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {branch.current ? <Badge tone="accent">You are here</Badge> : null}
          <SubscriptionBadge subscription={branch.subscription} />
        </div>
      </div>
      {row('Sales', `${formatMoney(currency, branch.sales.net)} · ${share}`)}
      {row('Gross profit', formatMoney(currency, branch.grossProfit))}
      {row('Expenses', formatMoney(currency, branch.expenses))}
      {row('Net profit', formatMoney(currency, branch.netProfit), branch.netProfit < 0 ? 'text-[var(--danger)]' : undefined)}
      {row('Stock value', formatMoney(currency, branch.stock.costValue))}
      {row('Low / out of stock', `${formatNumber(branch.stock.lowStock)} / ${formatNumber(branch.stock.outOfStock)}`)}
      {row('Customers owe', formatMoney(currency, branch.owed.amount))}
      {row('Till', branch.till.open ? `Open · ${formatMoney(currency, branch.till.expectedCash)}` : 'Closed')}
      {!branch.current ? (
        <button type="button" disabled={busy} onClick={() => onOpen(branch)} className="app-btn-secondary mt-3 w-full rounded-lg border px-3 py-2 text-sm font-medium">
          Open {branch.name}
        </button>
      ) : null}
    </div>
  );
}

export default function AllBranches() {
  const [period, setPeriod] = useState('today');
  const [custom, setCustom] = useState(() => presetRange('month'));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [reload, setReload] = useState(0);
  const range = period === 'custom' ? custom : presetRange(period);
  const { choose, busy, error: switchError, setError: setSwitchError, dialog } = useBranchSwitch();

  useEffect(() => {
    if (!range.start || !range.end) return undefined;
    let cancelled = false;
    setLoading(true);
    fetchBranchOverview(range.start, range.end)
      .then((res) => { if (!cancelled) { setData(res); setError(''); } })
      .catch((err) => { if (!cancelled) setError(err.message || 'Could not load your branches.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [range.start, range.end, reload]);

  const addModal = adding ? (
    <AddBranchModal
      organization={data?.organization || null}
      onClose={() => setAdding(false)}
      onCreated={() => setReload((n) => n + 1)}
    />
  ) : null;

  useEffect(() => {
    if (!switchError) return undefined;
    const timer = window.setTimeout(() => setSwitchError(''), 6000);
    return () => window.clearTimeout(timer);
  }, [switchError, setSwitchError]);

  const branches = useMemo(
    () => (data?.branches || []).map((b, i) => ({ ...b, color: BRANCH_COLORS[i % BRANCH_COLORS.length] })),
    [data]
  );
  const totals = data?.totals;
  const currency = data?.currency || 'UGX';
  const shareOf = (value) => {
    const total = totals?.sales?.net || 0;
    return total > 0 ? `${Math.round((value / total) * 100)}%` : '–';
  };

  if (!loading && error && !data) {
    return <Panel><EmptyState title="Could not load your branches" message={error} /></Panel>;
  }
  if (!loading && data && branches.length < 2) {
    return (
      <Panel>
        <EmptyState
          title={branches.length ? 'You have one branch' : 'You have one shop'}
          message="Open another branch and you will see them all here: sales, profit, expenses and stock side by side. Each branch keeps its own records and cashiers."
          action={data.canAddBranch ? (
            <button type="button" onClick={() => setAdding(true)} className="app-btn-primary rounded-lg px-4 py-2 text-sm">Open a new branch</button>
          ) : null}
        />
        {addModal}
      </Panel>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-[var(--text-primary)]">{data?.organization?.name || 'Your branches'}</h2>
          <p className="text-sm text-[var(--text-muted)]">
            {branches.length ? `${branches.length} branches · ` : ''}{periodLabel(range.start, range.end)}
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <div className="flex flex-wrap items-center gap-2">
            <Tabs tabs={PERIODS} value={period} onChange={setPeriod} label="Period" />
            {data?.canAddBranch ? (
              <button type="button" onClick={() => setAdding(true)} className="app-btn-secondary inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                Add branch
              </button>
            ) : null}
          </div>
          {period === 'custom' ? (
            <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
              <input type="date" aria-label="From" value={custom.start} max={custom.end} onChange={(e) => setCustom((c) => ({ ...c, start: e.target.value }))} className={`${fieldInput} mt-0 w-auto py-1.5`} />
              <span>to</span>
              <input type="date" aria-label="To" value={custom.end} min={custom.start} onChange={(e) => setCustom((c) => ({ ...c, end: e.target.value }))} className={`${fieldInput} mt-0 w-auto py-1.5`} />
            </div>
          ) : null}
        </div>
      </div>

      {error && data ? <Alert tone="danger">{error}</Alert> : null}
      {data?.mixedCurrency ? (
        <Alert tone="warning">Your branches use different currencies, so the totals add different money together. Check each branch’s own figures.</Alert>
      ) : null}

      {loading && !data ? (
        <Panel><SkeletonRows rows={6} /></Panel>
      ) : totals ? (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          <StatGrid cols={4}>
            <StatTile label="Sales" value={formatCompactMoney(currency, totals.sales.net)} title={formatMoney(currency, totals.sales.net)} hint={`${formatNumber(totals.sales.orders)} orders`} />
            <StatTile label="Gross profit" value={formatCompactMoney(currency, totals.grossProfit)} title={formatMoney(currency, totals.grossProfit)} hint="Sales minus cost of goods" />
            <StatTile label="Expenses" value={formatCompactMoney(currency, totals.expenses)} title={formatMoney(currency, totals.expenses)} hint="Recorded in this period" />
            <StatTile label="Net profit" value={formatCompactMoney(currency, totals.netProfit)} title={formatMoney(currency, totals.netProfit)} hint="Gross profit minus expenses" tone={totals.netProfit < 0 ? 'danger' : 'default'} />
          </StatGrid>
          <StatGrid cols={4}>
            <StatTile label="Stock value (cost)" value={formatCompactMoney(currency, totals.stock.costValue)} title={formatMoney(currency, totals.stock.costValue)} hint={`Sells for ${formatCompactMoney(currency, totals.stock.retailValue)}`} />
            <StatTile label="Low / out of stock" value={`${formatNumber(totals.stock.lowStock)} / ${formatNumber(totals.stock.outOfStock)}`} hint="Products, right now" tone={totals.stock.outOfStock ? 'warning' : 'default'} />
            <StatTile label="Customers owe" value={formatCompactMoney(currency, totals.owed.amount)} title={formatMoney(currency, totals.owed.amount)} hint="Unpaid credit sales, right now" />
            <StatTile label="Cash in open tills" value={formatCompactMoney(currency, totals.till.expectedCash)} title={formatMoney(currency, totals.till.expectedCash)} hint={`${totals.till.open} of ${branches.length} tills open`} />
          </StatGrid>

          <BranchTrendChart branches={branches} totals={totals} currency={currency} />

          <Panel>
            <PanelHeader title="Branches side by side" description={`Sales, profit and expenses for ${periodLabel(range.start, range.end)}. Stock, money owed and tills are as of now.`} />
            {/* Phones: one card per branch */}
            <div className="grid gap-3 px-5 pb-5 lg:hidden">
              {branches.map((branch) => (
                <BranchCard key={branch.id} branch={branch} currency={currency} share={shareOf(branch.sales.net)} onOpen={choose} busy={busy} />
              ))}
            </div>
            {/* Larger screens: a table */}
            <div className="hidden overflow-x-auto px-5 pb-5 lg:block">
              <table className="w-full min-w-[60rem] text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-default)] text-left text-xs font-medium text-[var(--text-muted)]">
                    <th className="py-2 pr-3 font-medium">Branch</th>
                    <th className="px-3 py-2 text-right font-medium">Sales</th>
                    <th className="px-3 py-2 text-right font-medium">Share</th>
                    <th className="px-3 py-2 text-right font-medium">Gross profit</th>
                    <th className="px-3 py-2 text-right font-medium">Expenses</th>
                    <th className="px-3 py-2 text-right font-medium">Net profit</th>
                    <th className="px-3 py-2 text-right font-medium">Stock value</th>
                    <th className="px-3 py-2 text-right font-medium">Low / out</th>
                    <th className="px-3 py-2 text-right font-medium">Customers owe</th>
                    <th className="px-3 py-2 text-right font-medium">Till</th>
                    <th className="py-2 pl-3"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((branch) => (
                    <tr key={branch.id} className="border-b border-[var(--border-default)] last:border-0">
                      <td className="py-3 pr-3">
                        <div className="flex items-center gap-2">
                          <Swatch color={branch.color} />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[var(--text-primary)]">{branch.name}</p>
                            <div className="mt-0.5 flex flex-wrap gap-1">
                              {branch.current ? <Badge tone="accent">You are here</Badge> : null}
                              <SubscriptionBadge subscription={branch.subscription} />
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{formatMoney(currency, branch.sales.net)}<span className="block text-xs text-[var(--text-muted)]">{formatNumber(branch.sales.orders)} orders</span></td>
                      <td className="num px-3 py-3 text-right text-[var(--text-secondary)]">{shareOf(branch.sales.net)}</td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{formatMoney(currency, branch.grossProfit)}</td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{formatMoney(currency, branch.expenses)}</td>
                      <td className={`num px-3 py-3 text-right font-medium ${branch.netProfit < 0 ? 'text-[var(--danger)]' : 'text-[var(--text-primary)]'}`}>{formatMoney(currency, branch.netProfit)}</td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{formatMoney(currency, branch.stock.costValue)}</td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{formatNumber(branch.stock.lowStock)} / {formatNumber(branch.stock.outOfStock)}</td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{formatMoney(currency, branch.owed.amount)}</td>
                      <td className="num px-3 py-3 text-right text-[var(--text-primary)]">{branch.till.open ? formatMoney(currency, branch.till.expectedCash) : <span className="text-[var(--text-muted)]">Closed</span>}</td>
                      <td className="py-3 pl-3 text-right">
                        {!branch.current ? (
                          <button type="button" disabled={busy} onClick={() => choose(branch)} className="app-btn-secondary whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium">Open</button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-[var(--border-strong)] font-semibold text-[var(--text-primary)]">
                    <td className="py-3 pr-3">All branches</td>
                    <td className="num px-3 py-3 text-right">{formatMoney(currency, totals.sales.net)}</td>
                    <td className="num px-3 py-3 text-right">{totals.sales.net > 0 ? '100%' : '–'}</td>
                    <td className="num px-3 py-3 text-right">{formatMoney(currency, totals.grossProfit)}</td>
                    <td className="num px-3 py-3 text-right">{formatMoney(currency, totals.expenses)}</td>
                    <td className={`num px-3 py-3 text-right ${totals.netProfit < 0 ? 'text-[var(--danger)]' : ''}`}>{formatMoney(currency, totals.netProfit)}</td>
                    <td className="num px-3 py-3 text-right">{formatMoney(currency, totals.stock.costValue)}</td>
                    <td className="num px-3 py-3 text-right">{formatNumber(totals.stock.lowStock)} / {formatNumber(totals.stock.outOfStock)}</td>
                    <td className="num px-3 py-3 text-right">{formatMoney(currency, totals.owed.amount)}</td>
                    <td className="num px-3 py-3 text-right">{formatMoney(currency, totals.till.expectedCash)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </Panel>

          <Panel>
            <PanelHeader title="Find a product in every branch" description="See how many each branch has before a customer leaves empty-handed, or before you send stock." />
            <div className="px-5 pb-5">
              <BranchStockLookup />
            </div>
          </Panel>
        </div>
      ) : null}
      {dialog}
      {addModal}
      <Toast text={switchError} tone="danger" />
    </div>
  );
}
