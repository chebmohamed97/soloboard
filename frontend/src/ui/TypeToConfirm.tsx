const word = 'delete';
export const isConfirmed = (typed: string) => typed.trim().toLowerCase() === word;

// For what cannot be undone and affects more than this browser.
export default function TypeToConfirm({ value, onChange, disabled, autoFocus }: { value: string; onChange: (value: string) => void; disabled?: boolean; autoFocus?: boolean }) {
  return <label className="modal-copy type-to-confirm">Type “{word}” to continue<input className="text-input" data-autofocus={autoFocus || undefined} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={disabled} value={value} onChange={e => onChange(e.target.value)}/></label>;
}
