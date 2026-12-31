'use client';

import {ArrowLeftRight, LogOut, Shield} from 'lucide-react';
import {useTransition} from 'react';

import {MenuButton, MenuButtonItem} from '@/components/common/menu-button';
import {
  goToMasterCompanySwitcherAction,
  returnToMasterPortalAction,
} from '@/features/master/company-access';

/**
 * Aviso permanente de que o Master está atuando em uma empresa, com as duas
 * saídas. O nome completo aparece sempre no menu; no botão, quando há espaço.
 */
export function MasterCompanyButton({companyName}: {companyName: string}) {
  const [pending, startTransition] = useTransition();

  return (
    <MenuButton
      ariaLabel={`Master atuando na empresa ${companyName}`}
      disabled={pending}
      className="mr-1 inline-flex h-8 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-3 text-xs text-warning outline-none transition-colors hover:bg-warning/20 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
      label={
        <>
          <Shield className="size-3.5 shrink-0" aria-hidden />
          <span className="font-medium">Master</span>
          <span className="hidden max-w-44 truncate font-semibold sm:inline lg:max-xl:hidden">
            · {companyName}
          </span>
        </>
      }
      header={
        <>
          <p className="text-xs text-muted-foreground">Você está na empresa</p>
          <p className="max-w-64 text-sm font-semibold break-words">{companyName}</p>
        </>
      }
    >
      <MenuButtonItem onClick={() => startTransition(() => goToMasterCompanySwitcherAction())}>
        <ArrowLeftRight aria-hidden />
        Trocar empresa
      </MenuButtonItem>
      <MenuButtonItem onClick={() => startTransition(() => returnToMasterPortalAction())}>
        <LogOut aria-hidden />
        Voltar ao Portal Master
      </MenuButtonItem>
    </MenuButton>
  );
}
