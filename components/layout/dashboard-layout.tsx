import * as React from 'react';

import {AppShell} from '@/components/layout/app-shell';
import {MasterCompanyButton} from '@/components/layout/header/master-company-button';
import {MainContent} from '@/components/layout/main-content';
import {ScrollableArea} from '@/components/layout/scrollable-area';

export interface DashboardLayoutProps {
  children: React.ReactNode;
  masterCompanyName?: string | null;
}

function DashboardLayout({children, masterCompanyName}: DashboardLayoutProps) {
  return (
    <AppShell
      headerActions={
        masterCompanyName ? <MasterCompanyButton companyName={masterCompanyName} /> : null
      }
    >
      <MainContent>
        <ScrollableArea>{children}</ScrollableArea>
      </MainContent>
    </AppShell>
  );
}

export {DashboardLayout};
