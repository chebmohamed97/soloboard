import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useLocal } from '../store';
import { deviceSettings, updateDevice, useDevice } from '../store/device';
import { exportBackup } from './files';
import { backupReminder, isNewReminder, reminderText, type Reminder } from './reminder';

type Props = { syncBusy: boolean; onSync: () => void; onToast: (label: string) => void };

function Bar({ reminder, isSynced, syncBusy, onSync, onToast }: Props & { reminder: Reminder; isSynced: boolean }) {
  // It slides in the first time only, not each time the page is loaded.
  const [isNew] = useState(() => isNewReminder(deviceSettings()));
  useEffect(() => { if (isNew) updateDevice({ reminderShownAt: new Date().toISOString() }); }, [isNew]);
  return <div className={`notice-bar notice-warn ${isNew ? 'is-new' : ''}`} role="status">
    <span>{reminderText(reminder, isSynced)}</span>
    <button onClick={() => onToast(`Exported ${exportBackup()}`)}>Export backup</button>
    {!isSynced && <button disabled={syncBusy} onClick={onSync}>Turn on sync</button>}
    <button aria-label="Dismiss reminder" title="Dismiss for 30 days" onClick={() => updateDevice({ reminderDismissedAt: new Date().toISOString() })}><X size={15}/></button>
  </div>;
}

// On every page, until it is dismissed or a backup is exported.
export default function BackupReminder(props: Props) {
  const { data, mode } = useLocal(), device = useDevice();
  const reminder = mode === 'stored' ? backupReminder(data, device) : null;
  return reminder && <Bar reminder={reminder} isSynced={!!data.sync} {...props}/>;
}
