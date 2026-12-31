'use client';

import {ChevronDown} from 'lucide-react';
import * as React from 'react';
import {createPortal} from 'react-dom';

import {zIndex} from '@/config/design-tokens/z-index';
import {cn} from '@/lib/utils';

const GAP_PX = 6;
const EDGE_PX = 8;

export interface MenuButtonProps {
  /** Conteúdo do botão; a seta é acrescentada aqui. */
  label: React.ReactNode;
  /** Nome acessível, quando o texto visível não basta. */
  ariaLabel?: string;
  /** Classes do botão (ex.: buttonVariants). */
  className?: string;
  /** Lado do botão com que o menu se alinha; nunca sai da tela. */
  align?: 'start' | 'end';
  disabled?: boolean;
  /** Texto informativo acima das opções. */
  header?: React.ReactNode;
  /** Opções: `MenuButtonItem`. Escolher uma fecha o menu. */
  children: React.ReactNode;
}

/** Botão que abre um menu de opções (mouse, toque e teclado). */
function MenuButton({
  label,
  ariaLabel,
  className,
  align = 'end',
  disabled = false,
  header,
  children,
}: MenuButtonProps) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const menuId = React.useId();

  const items = () =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [],
    );

  React.useLayoutEffect(() => {
    if (!open) return;

    const place = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const rect = trigger.getBoundingClientRect();
      const wanted = align === 'end' ? rect.right - menu.offsetWidth : rect.left;
      const max = window.innerWidth - menu.offsetWidth - EDGE_PX;
      menu.style.top = `${rect.bottom + GAP_PX}px`;
      menu.style.left = `${Math.max(EDGE_PX, Math.min(wanted, max))}px`;
    };
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    place();
    items()[0]?.focus({preventScroll: true});
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', closeOutside);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, [open, align]);

  const handleMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key === 'Tab') {
      // O foco volta ao botão, e o Tab segue a partir dele.
      triggerRef.current?.focus();
      setOpen(false);
      return;
    }
    const list = items();
    const current = list.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (current + 1) % list.length,
      ArrowUp: (current - 1 + list.length) % list.length,
      Home: 0,
      End: list.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    list[next]?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={className}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
        <ChevronDown
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={ariaLabel}
              // Acima do cabeçalho fixo, onde fica o botão Master.
              style={{zIndex: zIndex.popover}}
              className="fixed min-w-44 max-w-[calc(100vw-1rem)] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
              onKeyDown={handleMenuKeyDown}
            >
              {header ? (
                <div role="presentation" className="mb-1 border-b border-border px-2.5 py-2">
                  {header}
                </div>
              ) : null}
              <div
                role="presentation"
                onClick={(event) => {
                  if (!(event.target as HTMLElement).closest('[role^="menuitem"]')) return;
                  setOpen(false);
                  triggerRef.current?.focus({preventScroll: true});
                }}
              >
                {children}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export interface MenuButtonItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Quando informado, a opção é de escolha única (ex.: período). */
  selected?: boolean;
}

function MenuButtonItem({selected, className, children, ...props}: MenuButtonItemProps) {
  return (
    <button
      type="button"
      role={selected === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={selected}
      className={cn(
        'flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground',
        selected && 'font-semibold text-primary',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export {MenuButton, MenuButtonItem};
