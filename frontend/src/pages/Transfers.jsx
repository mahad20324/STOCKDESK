import { useEffect, useMemo, useState } from 'react';
import ConfirmDialog from '../components/ConfirmDialog';
import { Alert, Badge, EmptyState, Field, Modal, Panel, PanelHeader, SearchInput, SkeletonRows, Tabs, Toast, fieldInput } from '../components/ui';
import {
  cancelTransfer, createTransfer, fetchDestinationProducts, fetchProducts, fetchSettings, fetchTransferDestinations, fetchTransfers, receiveTransfer,
} from '../utils/api';
import { getUser } from '../utils/auth';
import { formatMoney, formatNumber } from '../utils/format';

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const norm = (v) => String(v || '').trim().toLowerCase();

// Same matching the server uses: SKU first, then name.
function matchIn(products, { sku, name }) {
  const s = norm(sku);
  if (s) {
    const bySku = products.find((p) => norm(p.sku) === s);
    if (bySku) return bySku;
  }
  return products.find((p) => norm(p.name) === norm(name)) || null;
}

function StatusBadge({ transfer }) {
  if (transfer.status === 'sent') return <Badge tone="warning" dot>On its way</Badge>;
  if (transfer.status === 'cancelled') return <Badge tone="neutral">Cancelled</Badge>;
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone="success" dot>Received</Badge>
      {transfer.shortage ? <Badge tone="danger">{transfer.shortage} short</Badge> : null}
    </span>
  );
}

function Route({ transfer }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="truncate">{transfer.from.name}</span>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-label="to"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      <span className="truncate">{transfer.to.name}</span>
    </span>
  );
}

function DetailsModal({ transfer, currency, onClose }) {
  return (
    <Modal title={`${transfer.number} · ${transfer.from.name} to ${transfer.to.name}`} subtitle={`Sent ${fmtDate(transfer.createdAt)}${transfer.sentBy ? ` by ${transfer.sentBy}` : ''}`} onClose={onClose} size="lg">
      <div className="space-y-4">
        <StatusBadge transfer={transfer} />
        {transfer.note ? <p className="text-sm text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">Note: </span>{transfer.note}</p> : null}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border-default)] text-left text-xs text-[var(--text-muted)]">
                <th className="py-2 pr-3 font-medium">Product</th>
                <th className="px-3 py-2 text-right font-medium">Sent</th>
                <th className="px-3 py-2 text-right font-medium">Received</th>
                <th className="py-2 pl-3 text-right font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {transfer.items.map((i) => (
                <tr key={i.id} className="border-b border-[var(--border-default)] last:border-0">
                  <td className="py-2 pr-3 text-[var(--text-primary)]">{i.name}{i.sku ? <span className="ml-1.5 font-mono text-xs text-[var(--text-muted)]">{i.sku}</span> : null}</td>
                  <td className="num px-3 py-2 text-right">{formatNumber(i.quantity)}</td>
                  <td className={`num px-3 py-2 text-right ${i.shortage ? 'text-[var(--danger)]' : ''}`}>{i.receivedQuantity == null ? '–' : formatNumber(i.receivedQuantity)}</td>
                  <td className="num py-2 pl-3 text-right text-[var(--text-secondary)]">{formatMoney(currency, i.unitCost * i.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {transfer.status === 'received' ? (
          <p className="text-sm text-[var(--text-muted)]">
            Received {fmtDate(transfer.receivedAt)}{transfer.receivedBy ? ` by ${transfer.receivedBy}` : ''}.
            {transfer.receiveNote ? ` “${transfer.receiveNote}”` : ''}
          </p>
        ) : null}
        {transfer.status === 'cancelled' ? <p className="text-sm text-[var(--text-muted)]">Cancelled {fmtDate(transfer.cancelledAt)}. The stock went back to {transfer.from.name}.</p> : null}
      </div>
    </Modal>
  );
}

function ReceiveModal({ transfer, onClose, onDone }) {
  const [counts, setCounts] = useState(() => Object.fromEntries(transfer.items.map((i) => [i.id, String(i.quantity)])));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const short = transfer.items.reduce((sum, i) => sum + Math.max(0, i.quantity - (Number(counts[i.id]) || 0)), 0);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await receiveTransfer(transfer.id, {
        items: transfer.items.map((i) => ({ id: i.id, receivedQuantity: Number(counts[i.id]) || 0 })),
        note,
      });
      onDone(res);
    } catch (err) {
      setError(err.message || 'Could not receive the transfer.');
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Receive ${transfer.number} from ${transfer.from.name}`}
      subtitle="Count what arrived. It is added to your stock straight away."
      onClose={onClose}
      size="lg"
      footer={(
        <>
          <button type="button" onClick={onClose} className="app-btn-secondary flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium">Not yet</button>
          <button type="button" onClick={submit} disabled={saving} className="app-btn-primary flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
            {saving ? 'Receiving…' : 'Add to stock'}
          </button>
        </>
      )}
    >
      <div className="space-y-4">
        <ul className="divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)]">
          {transfer.items.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium text-[var(--text-primary)]">{i.name}</span>
                <span className="block text-xs text-[var(--text-muted)]">{formatNumber(i.quantity)} sent{i.toProductId ? '' : ' · new in this branch, will be added to Products'}</span>
              </span>
              <label className="flex shrink-0 items-center gap-2 text-xs text-[var(--text-muted)]">
                Arrived
                <input
                  type="number"
                  min="0"
                  max={i.quantity}
                  step="1"
                  inputMode="numeric"
                  aria-label={`Arrived: ${i.name}`}
                  value={counts[i.id]}
                  onChange={(e) => setCounts((c) => ({ ...c, [i.id]: e.target.value }))}
                  className={`${fieldInput} num mt-0 w-20 py-1.5 text-right`}
                />
              </label>
            </li>
          ))}
        </ul>
        {short > 0 ? <Alert tone="warning">{short} item{short === 1 ? '' : 's'} short. They will be recorded as missing; {transfer.from.name} does not get them back.</Alert> : null}
        <Field label="Note (optional)">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className={fieldInput} placeholder="e.g. 2 cartons arrived damaged" />
        </Field>
        {error ? <Alert tone="danger">{error}</Alert> : null}
      </div>
    </Modal>
  );
}

function NewTransferModal({ currency, onClose, onSent }) {
  const here = getUser()?.shop?.name || 'this branch';
  const [branches, setBranches] = useState(null);
  const [toShopId, setToShopId] = useState('');
  const [theirs, setTheirs] = useState([]);
  const [ours, setOurs] = useState(null);
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState([]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchTransferDestinations()
      .then((res) => {
        const list = (res.branches || []).filter((b) => b.isActive);
        setBranches(list);
        if (list.length === 1) setToShopId(String(list[0].id));
      })
      .catch((err) => setError(err.message || 'Could not load your branches.'));
    fetchProducts('?type=goods')
      .then((rows) => setOurs((Array.isArray(rows) ? rows : []).filter((p) => p.type !== 'service')))
      .catch((err) => setError(err.message || 'Could not load products.'));
  }, []);

  useEffect(() => {
    if (!toShopId) { setTheirs([]); return undefined; }
    let cancelled = false;
    fetchDestinationProducts(toShopId)
      .then((res) => { if (!cancelled) setTheirs(res.products || []); })
      .catch(() => { if (!cancelled) setTheirs([]); });
    return () => { cancelled = true; };
  }, [toShopId]);

  const destination = branches?.find((b) => String(b.id) === toShopId);
  const picked = new Set(lines.map((l) => l.product.id));
  const results = useMemo(() => {
    if (!ours) return [];
    const q = norm(search);
    return ours
      .filter((p) => !picked.has(p.id) && Number(p.quantity) > 0)
      .filter((p) => !q || norm(p.name).includes(q) || norm(p.sku).includes(q))
      .slice(0, 8);
  }, [ours, search, lines]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (product) => {
    setLines((l) => [...l, { product, quantity: '1' }]);
    setSearch('');
  };
  const units = lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const value = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.product.buyPrice) || 0), 0);
  const invalid = lines.some((l) => !Number.isInteger(Number(l.quantity)) || Number(l.quantity) <= 0 || Number(l.quantity) > Number(l.product.quantity));

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await createTransfer({
        toShopId: Number(toShopId),
        note,
        items: lines.map((l) => ({ productId: l.product.id, quantity: Number(l.quantity) })),
      });
      onSent(res.transfer);
    } catch (err) {
      setError(err.message || 'Could not send the transfer.');
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Send stock to another branch"
      subtitle={`From ${here}. The stock leaves ${here} now and is added to the other branch when they receive it.`}
      onClose={onClose}
      size="lg"
      footer={(
        <>
          <button type="button" onClick={onClose} className="app-btn-secondary flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium">Cancel</button>
          <button type="button" onClick={submit} disabled={saving || !toShopId || !lines.length || invalid} className="app-btn-primary flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold disabled:opacity-40">
            {saving ? 'Sending…' : lines.length ? `Send ${formatNumber(units)} item${units === 1 ? '' : 's'}` : 'Send'}
          </button>
        </>
      )}
    >
      <div className="space-y-4">
        <Field label="Send to">
          <select value={toShopId} onChange={(e) => setToShopId(e.target.value)} className={fieldInput} disabled={!branches}>
            <option value="">{branches ? 'Choose a branch' : 'Loading…'}</option>
            {(branches || []).map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
          </select>
        </Field>

        <div>
          <p className="mb-1.5 text-sm font-medium text-[var(--text-secondary)]">Products</p>
          <SearchInput value={search} onChange={setSearch} placeholder={ours ? 'Search products in stock here' : 'Loading products…'} />
          {search && results.length ? (
            <ul className="mt-1.5 divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)]">
              {results.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => add(p)} className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-sm hover:bg-[var(--surface-secondary)]">
                    <span className="min-w-0 truncate text-[var(--text-primary)]">{p.name}</span>
                    <span className="num shrink-0 text-xs text-[var(--text-muted)]">{formatNumber(p.quantity)} here · Add</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : search && ours ? <p className="mt-1.5 text-sm text-[var(--text-muted)]">No products in stock match “{search}”.</p> : null}
        </div>

        {lines.length ? (
          <ul className="divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)]">
            {lines.map((l, idx) => {
              const there = toShopId ? matchIn(theirs, l.product) : null;
              const over = Number(l.quantity) > Number(l.product.quantity);
              return (
                <li key={l.product.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-[var(--text-primary)]">{l.product.name}</span>
                    <span className="block text-xs text-[var(--text-muted)]">
                      {formatNumber(l.product.quantity)} here
                      {destination ? (there ? ` · ${formatNumber(there.quantity)} at ${destination.name}` : ` · new at ${destination.name}, it will be added there`) : ''}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <input
                      type="number"
                      min="1"
                      max={l.product.quantity}
                      step="1"
                      inputMode="numeric"
                      aria-label={`Quantity to send: ${l.product.name}`}
                      value={l.quantity}
                      onChange={(e) => setLines((all) => all.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))}
                      className={`${fieldInput} num mt-0 w-20 py-1.5 text-right ${over ? 'border-[var(--danger)]' : ''}`}
                    />
                    <button type="button" onClick={() => setLines((all) => all.filter((_, i) => i !== idx))} className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-secondary)] hover:text-[var(--danger)]" aria-label={`Remove ${l.product.name}`}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4"><path d="M6 6l12 12M18 6 6 18" /></svg>
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-[var(--border-default)] px-3.5 py-4 text-center text-sm text-[var(--text-muted)]">Search above and add the products to send.</p>
        )}
        {lines.length ? (
          <p className="num text-right text-sm text-[var(--text-secondary)]">{formatNumber(units)} items · {formatMoney(currency, value)} at cost</p>
        ) : null}
        {invalid ? <Alert tone="warning">Each quantity must be a whole number, at least 1 and no more than what is in stock here.</Alert> : null}

        <Field label="Note (optional)">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className={fieldInput} placeholder="e.g. Sent with the boda this afternoon" />
        </Field>
        {error ? <Alert tone="danger">{error}</Alert> : null}
      </div>
    </Modal>
  );
}

export default function Transfers() {
  const [tab, setTab] = useState('in');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [currency, setCurrency] = useState('UGX');

  const load = () => fetchTransfers()
    .then((res) => { setData(res); setError(''); })
    .catch((err) => setError(err.message || 'Could not load transfers.'))
    .finally(() => setLoading(false));

  useEffect(() => {
    load();
    fetchSettings().then((st) => { if (st?.currency) setCurrency(st.currency); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(''), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const all = data?.transfers || [];
  const incoming = all.filter((t) => t.direction === 'in');
  const outgoing = all.filter((t) => t.direction === 'out');
  const shown = tab === 'in' ? incoming : outgoing;

  const doCancel = async () => {
    const t = cancelling;
    setCancelling(null);
    try {
      await cancelTransfer(t.id);
      setToast(`${t.number} cancelled. The stock is back in ${t.from.name}.`);
      load();
    } catch (err) {
      setError(err.message || 'Could not cancel the transfer.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          tabs={[
            { key: 'in', label: 'Coming in', count: data?.waiting || undefined },
            { key: 'out', label: 'Sent out' },
          ]}
          value={tab}
          onChange={setTab}
          label="Transfers"
        />
        {data?.canSend ? (
          <button type="button" onClick={() => setSending(true)} className="app-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" aria-hidden="true"><path d="M4 12h14M13 6l6 6-6 6" /></svg>
            Send stock
          </button>
        ) : null}
      </div>

      {error ? <Alert tone="danger">{error}</Alert> : null}

      <Panel>
        <PanelHeader
          title={tab === 'in' ? 'Coming in to this branch' : 'Sent from this branch'}
          description={tab === 'in'
            ? 'Receive a transfer when the goods arrive. Its stock is added here then.'
            : 'Stock left this branch when it was sent. Cancel before it is received to put it back.'}
        />
        {loading ? (
          <SkeletonRows rows={4} />
        ) : !shown.length ? (
          <EmptyState
            title={tab === 'in' ? 'Nothing coming in' : 'Nothing sent yet'}
            message={tab === 'in' ? 'Stock other branches send here will appear here.' : data?.canSend ? 'Use Send stock to move goods to another branch.' : 'The business owner sends stock between branches.'}
          />
        ) : (
          <ul className="divide-y divide-[var(--border-default)]">
            {shown.map((t) => (
              <li key={t.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <button type="button" onClick={() => setViewing(t)} className="min-w-0 flex-1 text-left">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                    <span className="font-mono text-xs text-[var(--text-muted)]">{t.number}</span>
                    <Route transfer={t} />
                    <StatusBadge transfer={t} />
                  </span>
                  <span className="num mt-0.5 block text-xs text-[var(--text-muted)]">
                    {formatNumber(t.units)} items in {t.lines} product{t.lines === 1 ? '' : 's'} · {formatMoney(currency, t.value)} at cost · {fmtDate(t.createdAt)}
                  </span>
                </button>
                <span className="flex shrink-0 gap-2">
                  {t.status === 'sent' && t.direction === 'in' ? (
                    <button type="button" onClick={() => setReceiving(t)} className="app-btn-primary rounded-lg px-3.5 py-1.5 text-sm font-semibold">Receive</button>
                  ) : null}
                  {t.status === 'sent' && t.direction === 'out' ? (
                    <button type="button" onClick={() => setCancelling(t)} className="app-btn-secondary rounded-lg border px-3.5 py-1.5 text-sm font-medium">Cancel</button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {sending ? (
        <NewTransferModal
          currency={currency}
          onClose={() => setSending(false)}
          onSent={(t) => { setSending(false); setTab('out'); setToast(`${t.number} sent to ${t.to.name}.`); load(); }}
        />
      ) : null}
      {receiving ? (
        <ReceiveModal
          transfer={receiving}
          onClose={() => setReceiving(null)}
          onDone={(res) => {
            setReceiving(null);
            setToast(`${res.transfer.number} received.${res.newProducts ? ` ${res.newProducts} new product${res.newProducts === 1 ? ' was' : 's were'} added to Products.` : ''}`);
            load();
          }}
        />
      ) : null}
      {cancelling ? (
        <ConfirmDialog
          title={`Cancel ${cancelling.number}?`}
          message={`The ${formatNumber(cancelling.units)} items go back into ${cancelling.from.name}'s stock, and ${cancelling.to.name} can no longer receive them.`}
          confirmLabel="Cancel transfer"
          cancelLabel="Keep it"
          onConfirm={doCancel}
          onCancel={() => setCancelling(null)}
        />
      ) : null}
      {viewing ? <DetailsModal transfer={viewing} currency={currency} onClose={() => setViewing(null)} /> : null}
      <Toast text={toast} />
    </div>
  );
}
