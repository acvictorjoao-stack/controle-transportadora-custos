import type {EmailOtpType} from '@supabase/supabase-js';

/**
 * Tipos de OTP por e-mail que o callback aceita trocar por sessão.
 *
 * O FleetControl não tem cadastro público, convite por e-mail, link mágico
 * nem troca de e-mail pelo usuário: o único e-mail de autenticação que o app
 * dispara é a recuperação de senha (`resetPasswordForEmail`). Qualquer outro
 * tipo (`signup`, `invite`, `magiclink`, `email`, `email_change`) é recusado
 * pelo callback, mesmo que um token válido desse tipo exista.
 */
export const ALLOWED_CALLBACK_OTP_TYPES: readonly EmailOtpType[] = ['recovery'];

export function resolveAllowedCallbackOtpType(
  type: string | null,
): EmailOtpType | null {
  if (!type) {
    return null;
  }

  return (ALLOWED_CALLBACK_OTP_TYPES as readonly string[]).includes(type)
    ? (type as EmailOtpType)
    : null;
}
