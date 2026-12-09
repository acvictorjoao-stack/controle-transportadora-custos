'use client';

import {usePathname} from 'next/navigation';
import * as React from 'react';

import {navigationGroups} from '@/config/navigation';
import {useSidebar} from '@/contexts/shell/use-sidebar';
import {useSidebarAccordion} from '@/hooks/use-sidebar-accordion';
import {hasPermission, useNavPermissions} from '@/hooks/use-nav-permissions';
import {filterNavByPermissions} from '@/lib/navigation/filter-nav';
import {isNavGroupActive} from '@/lib/navigation/breadcrumb';
import {cn} from '@/lib/utils';

import {SidebarGroup} from './sidebar-group';

function subscribeHash(onStoreChange: () => void) {
  window.addEventListener('hashchange', onStoreChange);
  window.addEventListener('popstate', onStoreChange);
  return () => {
    window.removeEventListener('hashchange', onStoreChange);
    window.removeEventListener('popstate', onStoreChange);
  };
}

function getHashSnapshot() {
  return window.location.hash;
}

function getHashServerSnapshot() {
  return '';
}

function useLocationHash() {
  return React.useSyncExternalStore(
    subscribeHash,
    getHashSnapshot,
    getHashServerSnapshot,
  );
}

function SidebarNav() {
  const pathname = usePathname();
  const hash = useLocationHash();
  const {collapsed} = useSidebar();
  const permissions = useNavPermissions();
  const groups = filterNavByPermissions(navigationGroups, permissions);

  const visibleGroups = groups
    .map((group) => {
      if (group.permission && !hasPermission(group.permission, permissions)) {
        return null;
      }

      const items = group.items.filter((item) =>
        hasPermission(item.permission, permissions),
      );

      if (items.length === 0) return null;
      return {...group, items};
    })
    .filter((group): group is NonNullable<typeof group> => group !== null);

  const activeGroupIds = visibleGroups
    .filter((group) => isNavGroupActive(pathname, group.items, hash))
    .map((group) => group.id);

  const {isOpen, toggle} = useSidebarAccordion(visibleGroups, activeGroupIds);

  return (
    <nav
      data-slot="sidebar-nav"
      aria-label="Navegação principal"
      className={cn(
        'relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-3 [scrollbar-color:var(--sidebar-accent-hover)_transparent] [scrollbar-width:thin]',
        collapsed ? 'space-y-1' : 'space-y-3',
      )}
    >
      {!collapsed && (
        <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-sidebar-muted">
          Navegação principal
        </p>
      )}
      {visibleGroups.map((group, index) => {
        const active = activeGroupIds.includes(group.id);
        return (
          <div
            key={group.id}
            className={cn(
              index > 0 &&
                (collapsed
                  ? 'border-t border-sidebar-border/70 pt-1'
                  : 'border-t border-sidebar-border/70 pt-3'),
            )}
          >
            <SidebarGroup
              group={group}
              items={group.items}
              open={isOpen(group.id)}
              active={active}
              onToggle={() => toggle(group.id)}
              pathname={pathname}
              hash={hash}
            />
          </div>
        );
      })}
    </nav>
  );
}

export {SidebarNav};
