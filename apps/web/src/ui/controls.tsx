import type { ReactElement, ReactNode } from 'react';
import { Icon } from './icons';
import { Overlay } from './Overlay';

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}): ReactElement {
  return (
    <button
      className="switch"
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
  ariaLabel: string;
}): ReactElement {
  return (
    <div className="segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          className={`seg-btn${value === option.value ? ' active' : ''}`}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function PageLoading({ label = '正在加载…' }: { label?: string }): ReactElement {
  return (
    <div className="loading-state" role="status">
      <span className="loading-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function InlineError({ message, children }: { message?: string; children?: ReactNode }): ReactElement | null {
  if (message === undefined && children === undefined) return null;
  return (
    <div className="inline-error" role="alert">
      <Icon name="info" />
      <div>{children ?? message}</div>
    </div>
  );
}

export function EmptyHint({ icon = 'layers', title, children }: { icon?: string; title: string; children?: ReactNode }): ReactElement {
  return (
    <div className="empty-hint">
      <span className="empty-hint-icon"><Icon name={icon} /></span>
      <strong>{title}</strong>
      {children !== undefined && <span>{children}</span>}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}): ReactElement {
  return (
    <Overlay
      open={open}
      onClose={onClose}
      variant="center"
      panelClass="modal-panel confirm-panel"
      labelledBy="confirm-dialog-title"
    >
      <div className={`modal-icon${danger ? ' danger' : ''}`}><Icon name={danger ? 'trash' : 'shield'} /></div>
      <div className="modal-title" id="confirm-dialog-title">{title}</div>
      <div className="modal-sub">{description}</div>
      <div className="modal-actions">
        <button className="btn btn-ghost" type="button" onClick={onClose} disabled={loading} data-autofocus>{cancelLabel}</button>
        <button
          className={`btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`}
          type="button"
          onClick={onConfirm}
          disabled={loading}
        >
          {loading ? '处理中…' : confirmLabel}
        </button>
      </div>
    </Overlay>
  );
}
