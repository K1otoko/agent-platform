import type { ReactElement } from 'react';
import sprite from '../assets/icons.svg?raw';

export function IconSprite(): ReactElement {
  // The sprite is a static, trusted local asset bundled at build time.
  return <div className="icon-sprite" aria-hidden="true" dangerouslySetInnerHTML={{ __html: sprite }} />;
}

export function Icon({ name, className = '' }: { name: string; className?: string }): ReactElement {
  return (
    <svg className={`icon ${className}`.trim()} aria-hidden="true">
      <use href={`#i-${name}`} />
    </svg>
  );
}
