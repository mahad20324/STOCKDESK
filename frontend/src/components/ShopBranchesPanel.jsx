import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ConfirmDialog from './ConfirmDialog';
import { Alert, Badge, Field, Modal, Panel, PanelHeader, fieldInput } from './ui';
import { fetchPlatformShops, linkBranch, renameOrganization, unlinkBranch } from '../utils/api';

// Owner console: group shops as branches of one business, so their owner can
// switch between them with one password. Each shop keeps its own sales,
// stock, expenses, till, staff and subscription.
export default function ShopBranchesPanel({ shop, onChange }) {
  const group = shop.branchGroup;
  const [linking, setLinking] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const handleUnlink = async () => {
    setConfirmUnlink(false);
    setError('');
    try {
      const res = await unlinkBranch(shop.id);
      setNotice(res.message);
      onChange(null);
    } catch (err) {
      setError(err.message || 'Could not remove this branch.');
    }
  };

  return (
    <Panel>
      <PanelHeader
        title="Branches"
        description={group ? `${shop.name} is a branch of ${group.name}` : 'Link shops owned by the same person so they can switch between them.'}
        actions={(
          <div className="flex gap-2">
            {group ? (
              <button type="button" onClick={() => setRenaming(true)} className="app-btn-secondary rounded-lg border px-3 py-1.5 text-sm font-medium">Rename</button>
            ) : null}
            <button type="button" onClick={() => setLinking(true)} className="app-btn-secondary rounded-lg border px-3 py-1.5 text-sm font-medium">
              {group ? 'Add a branch' : 'Link with another shop'}
            </button>
          </div>
        )}
      />
      <div className="space-y-3 px-5 pb-5">
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {group ? (
          <>
            <ul className="divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)]">
              {group.branches.map((branch) => (
                <li key={branch.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                  <span className="min-w-0">
                    {branch.id === shop.id ? (
                      <span className="font-medium text-[var(--text-primary)]">{branch.name}</span>
                    ) : (
                      <Link to={`/app/shops/${branch.id}`} className="font-medium text-[var(--text-primary)] hover:underline">{branch.name}</Link>
                    )}
                    <span className="ml-2 font-mono text-xs text-[var(--text-muted)]">
                      {branch.owner ? `@${branch.owner.username}` : 'no owner login linked'}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    {branch.id === shop.id ? <Badge tone="info">This shop</Badge> : null}
                    {!branch.isActive ? <Badge tone="neutral">Disabled</Badge> : null}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <button type="button" onClick={() => setConfirmUnlink(true)} className="text-sm font-medium text-[var(--danger)] hover:underline">
                Remove {shop.name} from {group.name}
              </button>
            </div>
          </>
        ) : null}
      </div>

      {linking ? (
        <LinkBranchModal
          shop={shop}
          onClose={() => setLinking(false)}
          onLinked={(res) => { setLinking(false); setError(''); setNotice(res.message); onChange(res.branchGroup); }}
        />
      ) : null}
      {renaming ? (
        <RenameModal
          group={group}
          onClose={() => setRenaming(false)}
          onSaved={(next) => { setRenaming(false); onChange(next); }}
        />
      ) : null}
      {confirmUnlink ? (
        <ConfirmDialog
          title={`Remove ${shop.name} from ${group.name}?`}
          message="Nothing in the shop changes. Its owner just can no longer switch to it from the other branches, and keeps signing in to it with the current password."
          confirmLabel="Remove branch"
          onConfirm={handleUnlink}
          onCancel={() => setConfirmUnlink(false)}
        />
      ) : null}
    </Panel>
  );
}

function LinkBranchModal({ shop, onClose, onLinked }) {
  const group = shop.branchGroup;
  const [shops, setShops] = useState(null);
  const [otherId, setOtherId] = useState('');
  const [name, setName] = useState(shop.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchPlatformShops()
      .then((res) => setShops(res.shops || []))
      .catch((err) => setError(err.message || 'Could not load shops.'));
  }, []);

  // Shops that can join: not this one, and not already in another business.
  const choices = useMemo(() => (shops || [])
    .filter((s) => s.id !== shop.id && s.organizationId !== (group?.id ?? -1))
    .filter((s) => !(group && s.organizationId))
    .sort((a, b) => a.name.localeCompare(b.name)), [shops, shop.id, group]);

  const other = choices.find((s) => String(s.id) === otherId) || null;
  // Whichever shop is already in a business leads; otherwise this one does.
  // The lead's owner password becomes the password for every branch.
  const lead = !group && other?.organizationId ? other : shop;
  const joining = lead === shop ? other : shop;
  const leadOwner = lead === shop ? shop.owner : other?.owner;

  const submit = async (event) => {
    event.preventDefault();
    if (!other) return;
    setSaving(true);
    setError('');
    try {
      onLinked(await linkBranch(shop.id, { otherShopId: other.id, name }));
    } catch (err) {
      setError(err.message || 'Could not link the shops.');
      setSaving(false);
    }
  };

  return (
    <Modal
      title={group ? `Add a branch to ${group.name}` : `Link ${shop.name} with another shop`}
      subtitle="Only link shops you know belong to the same owner."
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} className="app-btn-secondary flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium">Cancel</button>
          <button type="submit" form="link-branch-form" disabled={!other || saving} className="app-btn-primary flex-1 rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-40">
            {saving ? 'Linking…' : 'Link branches'}
          </button>
        </>
      )}
    >
      <form id="link-branch-form" onSubmit={submit} className="space-y-4">
        <Field label="Shop">
          <select value={otherId} onChange={(e) => setOtherId(e.target.value)} className={fieldInput} disabled={!shops}>
            <option value="">{shops ? 'Choose a shop' : 'Loading shops…'}</option>
            {choices.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.name}{s.owner?.username ? ` (@${s.owner.username})` : ''}{s.organizationId ? ' · already has branches' : ''}
              </option>
            ))}
          </select>
        </Field>
        {!group && !other?.organizationId ? (
          <Field label="Business name" hint="Shown to the owner above the list of branches.">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={fieldInput} />
          </Field>
        ) : null}
        {other && joining ? (
          <Alert tone="warning">
            From now on the owner signs in to <strong>{joining.name}</strong> with the password of{' '}
            <strong>{lead.name}</strong>{leadOwner?.username ? <> (@{leadOwner.username})</> : null}. Anyone signed in as the owner of {joining.name} is signed out. Staff accounts are not affected.
          </Alert>
        ) : null}
        {error ? <Alert tone="danger">{error}</Alert> : null}
      </form>
    </Modal>
  );
}

function RenameModal({ group, onClose, onSaved }) {
  const [name, setName] = useState(group.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const res = await renameOrganization(group.id, name);
      onSaved(res.branchGroup);
    } catch (err) {
      setError(err.message || 'Could not rename the business.');
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Rename business"
      size="sm"
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} className="app-btn-secondary flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium">Cancel</button>
          <button type="submit" form="rename-org-form" disabled={!name.trim() || saving} className="app-btn-primary flex-1 rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-40">Save</button>
        </>
      )}
    >
      <form id="rename-org-form" onSubmit={submit} className="space-y-3">
        <Field label="Business name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus className={fieldInput} />
        </Field>
        {error ? <Alert tone="danger">{error}</Alert> : null}
      </form>
    </Modal>
  );
}
