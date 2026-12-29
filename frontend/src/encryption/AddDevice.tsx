import { useEffect, useState } from 'react';
import { QrCode, X } from 'lucide-react';
import { encode } from 'uqr';
import Modal from '../ui/Modal';
import { keyLink } from './keyLink';
import { useKeyReplaced, useOwnKey } from './keyStore';

const visibleFor = 2 * 60 * 1000;

// Always dark on light, because many cameras do not read the opposite.
function Code({ text }: { text: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 4 });
  const path = data.map((row, y) => row.map((dark, x) => dark ? `M${x} ${y}h1v1h-1z` : '').join('')).join('');
  return <svg className="qr-code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code with your encryption key. If you cannot scan it, enter the encryption key on the other device instead." shapeRendering="crispEdges"><rect width={size} height={size} fill="#fff"/><path d={path} fill="#000"/></svg>;
}

function AddDeviceDialog({ value, onClose }: { value: string; onClose: () => void }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const hide = () => setVisible(false), onVisibility = () => { if (document.hidden) hide(); };
    const timer = setTimeout(hide, visibleFor);
    document.addEventListener('visibilitychange', onVisibility);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [visible]);
  return <Modal label="Add a device" onClose={onClose}>
    <div className="modal-top"><h2>Add a device</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
    <p className="modal-copy"><b>A phone or tablet:</b> scan a code with its camera, open the link, and sign in with this account.</p>
    {visible ? <><Code text={keyLink(value)}/><p className="modal-copy">The code is hidden again after two minutes.</p></>
      : <div className="modal-notice" role="note">The code contains your encryption key. Only show it when nobody else can see or photograph your screen.<div className="modal-notice-actions"><button data-autofocus onClick={() => setVisible(true)}>Show code</button></div></div>}
    <p className="modal-copy"><b>A computer:</b> open SoloBoard there, turn on sync, and enter your encryption key. It is on this page, under Encryption key.</p>
    <div className="modal-footer"><button className="outline-btn" onClick={onClose}>Close</button></div>
  </Modal>;
}

export default function AddDevice() {
  const own = useOwnKey(), isReplaced = useKeyReplaced();
  const [open, setOpen] = useState(false);
  if (!own || isReplaced) return null;
  return <>
    <button className="outline-btn" onClick={() => setOpen(true)}><QrCode size={15}/>Add a device</button>
    {open && <AddDeviceDialog value={own.key} onClose={() => setOpen(false)}/>}
  </>;
}
