'use client';

import {Input} from '@/components/ui/input';

import {maskBrlInput} from '../model/format';

export interface MoneyInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  'aria-invalid'?: boolean;
}

/** Valor em reais com máscara pt-BR (sempre 2 casas). */
export function MoneyInput({id, value, onChange, required, disabled, placeholder = '0,00', ...rest}: MoneyInputProps) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">R$</span>
      <Input
        id={id}
        inputMode="numeric"
        className="pl-9 text-right tabular-nums"
        value={value}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        aria-invalid={rest['aria-invalid']}
        onChange={(event) => onChange(maskBrlInput(event.target.value))}
      />
    </div>
  );
}
