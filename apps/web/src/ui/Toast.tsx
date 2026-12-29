import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Icon } from './icons';

interface ToastApi {
  showToast: (message: string, icon?: string) => void;
}

const ToastContext = createContext<ToastApi>({ showToast: () => undefined });

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }): ReactElement {
  const [message, setMessage] = useState('');
  const [iconName, setIconName] = useState('check');
  const [visible, setVisible] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const showToast = useCallback((next: string, icon = 'check'): void => {
    setMessage(next);
    setIconName(icon);
    setVisible(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setVisible(false), 2800);
  }, []);

  const value = useMemo<ToastApi>(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className={`toast${visible ? ' show' : ''}`} role="status" aria-live="polite">
        <span className="toast-icon"><Icon name={iconName} /></span>
        <span>{message}</span>
      </div>
    </ToastContext.Provider>
  );
}
