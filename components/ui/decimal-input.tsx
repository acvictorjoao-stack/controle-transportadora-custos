'use client';

import * as React from 'react';

import {
  formatDecimalForInput,
  parseDecimalInput,
  sanitizeDecimalInput,
} from '@/lib/formatting/decimal-input';

import {Input, type InputProps} from './input';

export interface DecimalInputProps
  extends Omit<InputProps, 'ref' | 'type' | 'value' | 'defaultValue' | 'onChange'> {
  value: number | null;
  onValueChange: (value: number | null) => void;
  maxDecimals: number;
}

/**
 * Campo numérico que aceita vírgula e ponto decimal.
 * O `type="number"` em pt-BR descarta a parte inteira quando se digita ponto.
 */
function DecimalInput({value, onValueChange, maxDecimals, onBlur, ...props}: DecimalInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [draft, setDraft] = React.useState<string | null>(null);

  // O texto digitado vale enquanto corresponder ao valor; se o valor mudar por fora, mostra o novo.
  const draftMatches =
    draft !== null && (parseDecimalInput(draft, maxDecimals) ?? 0) === (value ?? 0);
  const text = draftMatches ? draft : formatDecimalForInput(value, maxDecimals);
  const invalid = text !== '' && parseDecimalInput(text, maxDecimals) === null;

  React.useEffect(() => {
    inputRef.current?.setCustomValidity(
      invalid ? `Número inválido. Use até ${maxDecimals} casas decimais. Exemplo: 1250,50` : '',
    );
  }, [invalid, maxDecimals]);

  return (
    <Input
      {...props}
      ref={inputRef}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={text}
      onChange={(event) => {
        const next = sanitizeDecimalInput(event.target.value);
        setDraft(next);
        onValueChange(parseDecimalInput(next, maxDecimals));
      }}
      onBlur={(event) => {
        if (text !== '' && !invalid) setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}

export {DecimalInput};
