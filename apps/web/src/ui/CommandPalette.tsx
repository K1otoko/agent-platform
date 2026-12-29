import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { modKey } from '../lib/format';
import { Icon } from './icons';
import { Overlay } from './Overlay';

export interface PaletteAction {
  section: string;
  icon: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: PaletteAction[];
  placeholder?: string;
  ariaLabel?: string;
}

export function CommandPalette({ open, onClose, actions, placeholder = '搜索或跳转…', ariaLabel = '搜索或跳转' }: CommandPaletteProps): ReactElement {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      window.setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === '') return actions;
    return actions.filter((item) => `${item.label} ${item.hint ?? ''} ${item.keywords ?? ''}`.toLowerCase().includes(q));
  }, [actions, query]);

  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  const execute = (item: PaletteAction | undefined): void => {
    if (item === undefined) return;
    onClose();
    item.run();
  };

  let lastSection = '';
  return (
    <Overlay open={open} onClose={onClose} variant="center" panelClass="palette-panel" ariaLabel={ariaLabel}>
      <div className="palette-search">
        <Icon name="search" />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          placeholder={placeholder}
          aria-label={placeholder}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((current) => Math.min(filtered.length - 1, current + 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((current) => Math.max(0, current - 1));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              execute(filtered[active]);
            }
          }}
        />
        <span className="kbd">ESC</span>
      </div>
      <div className="palette-body">
        {filtered.length === 0 && <div className="palette-empty">没有匹配的项目。</div>}
        {filtered.map((item, index) => {
          const section = item.section !== lastSection ? item.section : '';
          lastSection = item.section;
          return (
            <div key={`${item.section}-${item.label}-${index}`}>
              {section !== '' && <div className="palette-section">{section}</div>}
              <button
                className={`palette-item${index === active ? ' active' : ''}`}
                type="button"
                onMouseEnter={() => setActive(index)}
                onClick={() => execute(item)}
              >
                <span className="p-icon"><Icon name={item.icon} /></span>
                <span className="p-label">{item.label}</span>
                {item.hint !== undefined && item.hint !== '' && <span className="p-hint">{item.hint}</span>}
              </button>
            </div>
          );
        })}
      </div>
      <div className="palette-foot">
        <span>↑ ↓ 选择 · ↵ 打开</span>
        <span className="keys"><span className="kbd">{modKey('K')}</span> 随时呼出</span>
      </div>
    </Overlay>
  );
}
