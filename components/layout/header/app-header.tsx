'use client';

import {Menu} from 'lucide-react';
import type {ReactNode} from 'react';

import {Breadcrumb} from '@/components/layout/breadcrumb/breadcrumb';
import {HeaderLogo} from '@/components/layout/header/header-logo';
import {HeaderNotifications} from '@/components/layout/header/header-notifications';
import {HeaderSearch} from '@/components/layout/header/header-search';
import {HeaderThemeToggle} from '@/components/layout/header/header-theme-toggle';
import {HeaderUserMenu} from '@/components/layout/header/header-user-menu';
import {Button} from '@/components/ui/button';
import {useSidebar} from '@/contexts/shell/use-sidebar';
import {useIsMobile} from '@/hooks/use-mobile';
import {cn} from '@/lib/utils';

export interface AppHeaderProps {
  className?: string;
  /** Home portal: sem hamburger/breadcrumb; logo sempre visível. */
  portalMode?: boolean;
  /** Extra antes do tema e das notificações (ex.: botão Master). */
  actions?: ReactNode;
}

function AppHeader({className, portalMode = false, actions}: AppHeaderProps) {
  const {toggleMobile} = useSidebar();
  const isMobile = useIsMobile();

  return (
    <header
      data-slot="app-header"
      className={cn(
        'sticky top-0 z-[var(--z-sticky)] flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card/90 px-4 backdrop-blur-md lg:px-8',
        className,
      )}
    >
      {portalMode ? (
        <div className="flex shrink-0 items-center">
          {/* Com o botão Master, o celular só tem espaço para o símbolo. */}
          <HeaderLogo className={actions ? 'max-sm:[&>span]:hidden' : undefined} />
        </div>
      ) : (
        <div className="flex items-center gap-3 lg:hidden">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleMobile}
            aria-label="Abrir menu"
          >
            <Menu className="size-4" />
          </Button>
          <HeaderLogo collapsed />
        </div>
      )}

      {!portalMode && (
        <div className="hidden min-w-0 flex-1 items-center gap-4 lg:flex">
          {!isMobile && <Breadcrumb className="min-w-0" />}
        </div>
      )}

      <div
        className={cn(
          'hidden flex-1 justify-center lg:flex',
          portalMode && 'min-w-0',
        )}
      >
        <HeaderSearch />
      </div>

      <div className="ml-auto flex items-center gap-1">
        {actions}
        <HeaderThemeToggle />
        <HeaderNotifications />
        <HeaderUserMenu />
      </div>
    </header>
  );
}

export {AppHeader};
