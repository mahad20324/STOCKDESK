import { useState } from 'react';
import ConfirmDialog from '../components/ConfirmDialog';
import { switchBranch } from '../utils/api';
import { getUser, saveSession } from '../utils/auth';
import { isOffline } from '../utils/connectivity';
import { pendingSales, syncPendingSales } from '../utils/offlineSales';

// Moving the owner into another branch, shared by the header switcher and the
// all-branches page. Sales made offline in this branch upload first; any that
// cannot are safe on the device (kept per branch) and the owner is asked
// before leaving. Render `dialog` somewhere in the component.
export default function useBranchSwitch({ currentName } = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null);

  const go = async (branch) => {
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
    const user = getUser();
    if (!branch || branch.current || branch.id === user?.shopId || busy) return;
    setError('');
    if (branch.isActive === false) {
      setError(`${branch.name} has been disabled. Please contact StockDesk support.`);
      return;
    }
    if (isOffline()) {
      setError('You are offline. Connect to the internet to switch branch.');
      return;
    }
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
    go(branch);
  };

  const here = currentName || getUser()?.shop?.name || 'this branch';
  const dialog = confirm ? (
    <ConfirmDialog
      title={`Switch to ${confirm.branch.name}?`}
      message={`${confirm.waiting} sale${confirm.waiting === 1 ? '' : 's'} from ${here} ${confirm.waiting === 1 ? 'has' : 'have'} not uploaded yet. ${confirm.waiting === 1 ? 'It is' : 'They are'} safe on this device and will upload when you switch back to ${here}.`}
      confirmLabel="Switch anyway"
      danger={false}
      onConfirm={() => go(confirm.branch)}
      onCancel={() => setConfirm(null)}
    />
  ) : null;

  return { choose, busy, error, setError, dialog };
}
