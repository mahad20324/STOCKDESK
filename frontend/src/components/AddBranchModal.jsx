import { useState } from 'react';
import { Alert, Field, Modal, fieldInput } from './ui';
import useBranchSwitch from '../hooks/useBranchSwitch';
import { createBranch } from '../utils/api';
import { getToken, getUser, updateToken } from '../utils/auth';

// Tells the header switcher and other screens that the list of branches
// changed, so they load it again.
export const BRANCHES_CHANGED = 'sd:branches-changed';

function Check({ checked, onChange, title, hint }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[var(--border-default)] px-3.5 py-3 hover:bg-[var(--surface-secondary)]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]" />
      <span>
        <span className="block text-sm font-medium text-[var(--text-primary)]">{title}</span>
        <span className="block text-xs text-[var(--text-muted)]">{hint}</span>
      </span>
    </label>
  );
}

// The owner opens a new branch from the shop they are in. `organization` is
// the business it joins, or null when this is the owner's first branch.
export default function AddBranchModal({ organization, defaultPhone = '', onClose, onCreated }) {
  const user = getUser();
  const currentName = user?.shop?.name || 'this shop';
  const [form, setForm] = useState({
    name: '',
    location: '',
    phone: defaultPhone || '',
    businessName: currentName === 'this shop' ? '' : currentName,
    copyProducts: true,
    copySettings: true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const { choose, busy, error: switchError, dialog } = useBranchSwitch({ currentName });
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await createBranch({ ...form, businessName: organization ? undefined : form.businessName });
      setCreated(res);
      const saved = getUser();
      const token = getToken();
      if (saved && token && !saved.isBusinessOwner) updateToken(token, { ...saved, isBusinessOwner: true });
      window.dispatchEvent(new Event(BRANCHES_CHANGED));
      onCreated?.(res);
    } catch (err) {
      setError(err.message || 'Could not open the branch. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (created) {
    const trialEnd = created.branch.trialEndsAt
      ? new Date(created.branch.trialEndsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
      : null;
    return (
      <Modal
        title={`${created.branch.name} is open`}
        subtitle={created.organization?.name ? `A branch of ${created.organization.name}` : undefined}
        onClose={onClose}
        footer={(
          <>
            <button type="button" onClick={onClose} className="app-btn-secondary flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium">Stay in {currentName}</button>
            <button type="button" disabled={busy} onClick={() => choose({ id: created.branch.id, name: created.branch.name })} className="app-btn-primary flex-1 rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-50">
              {busy ? 'Opening…' : `Go to ${created.branch.name}`}
            </button>
          </>
        )}
      >
        <div className="space-y-3 text-sm text-[var(--text-secondary)]">
          <p>
            {created.productsCopied
              ? `${created.productsCopied.toLocaleString()} products were copied with their prices. Their stock starts at 0, so add what this branch has with Restock on the Products page (or Restock a category).`
              : 'It starts with no products. Add them on the Products page, or import them from Excel.'}
          </p>
          <p>Sign in to it with the shop name <strong className="text-[var(--text-primary)]">{created.branch.name}</strong>, your username and your usual password, or switch to it from the branch menu at the top.</p>
          <p>Next: add this branch’s cashiers on its Team page. Staff only ever see their own branch.</p>
          {trialEnd ? <p>The branch is free until {trialEnd}. After that it needs its own plan; while another branch is paid up it gets the extra-branch discount. You can pay for all your branches in one go on the Billing page.</p> : null}
          {switchError ? <Alert tone="danger">{switchError}</Alert> : null}
        </div>
        {dialog}
      </Modal>
    );
  }

  return (
    <Modal
      title="Open a new branch"
      subtitle={organization ? `Adds a branch to ${organization.name}.` : 'Your shop and the new branch become one business you can switch between.'}
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} className="app-btn-secondary flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium">Cancel</button>
          <button type="submit" form="add-branch-form" disabled={!form.name.trim() || saving} className="app-btn-primary flex-1 rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-40">
            {saving ? 'Opening branch…' : 'Open branch'}
          </button>
        </>
      )}
    >
      <form id="add-branch-form" onSubmit={submit} className="space-y-4">
        <Field label="Branch name" hint="Used to sign in to this branch and printed on its receipts. Adding the area helps, for example “Kato Stores – Wandegeya”.">
          <input value={form.name} onChange={(e) => set('name')(e.target.value)} maxLength={120} autoFocus required className={fieldInput} placeholder={`${currentName} – Area`} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Location">
            <input value={form.location} onChange={(e) => set('location')(e.target.value)} maxLength={120} className={fieldInput} placeholder="Town or street" />
          </Field>
          <Field label="Phone">
            <input value={form.phone} onChange={(e) => set('phone')(e.target.value)} maxLength={32} className={fieldInput} placeholder="07XX XXX XXX" inputMode="tel" />
          </Field>
        </div>
        {!organization ? (
          <Field label="Business name" hint="Shown above your list of branches.">
            <input value={form.businessName} onChange={(e) => set('businessName')(e.target.value)} maxLength={120} className={fieldInput} />
          </Field>
        ) : null}
        <div className="space-y-2">
          <Check
            checked={form.copyProducts}
            onChange={set('copyProducts')}
            title={`Copy products from ${currentName}`}
            hint="Names, prices, categories and SKUs. Stock starts at 0 in the new branch."
          />
          <Check
            checked={form.copySettings}
            onChange={set('copySettings')}
            title="Copy shop settings"
            hint="Currency, VAT, logo, receipt messages, discount limit and automatic emails."
          />
        </div>
        <Alert>The new branch keeps its own sales, stock, expenses, till and cashiers. It starts on a free trial, then needs its own plan. Extra branches get a discount on the Billing page.</Alert>
        {error ? <Alert tone="danger">{error}</Alert> : null}
      </form>
    </Modal>
  );
}
