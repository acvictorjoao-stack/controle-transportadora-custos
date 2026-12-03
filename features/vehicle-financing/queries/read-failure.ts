/**
 * Falha de leitura do módulo de financiamentos (etapa 8, achado E4-B2).
 *
 * O texto do PostgREST/PostgreSQL (tabela, coluna, constraint, política) fica
 * só no log do servidor; a tela recebe apenas o contexto em português.
 */
export function failFinancingRead(
  context: string,
  error: {message?: string | null; code?: string | null} | null,
): never {
  console.error('[vehicle-financing] leitura falhou', {
    context,
    code: error?.code ?? null,
    message: error?.message ?? null,
  });
  throw new Error(`${context}. Tente de novo em instantes.`);
}
