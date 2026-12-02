/**
 * Caminho do comprovante no bucket privado financial-files.
 * As policies de storage (migration 065) exigem {company_id}/{uuid}/arquivo;
 * o segundo segmento é a parcela paga.
 */

import {RECEIPT_FILE_PREFIX} from '../constants';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTENSION = /^[a-z0-9]{1,8}$/;

export function receiptExtension(fileName: string): string {
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  return EXTENSION.test(ext) ? ext : 'bin';
}

export function buildReceiptPath(companyId: string, installmentId: string, fileName: string, now = Date.now()): string {
  return `${companyId}/${installmentId}/${RECEIPT_FILE_PREFIX}-${now}.${receiptExtension(fileName)}`;
}

/** O servidor só aceita comprovante da própria empresa e da parcela paga. */
export function isReceiptPathFor(path: string, companyId: string, installmentId: string): boolean {
  const segments = path.split('/');
  if (segments.length !== 3) return false;
  const [company, installment, file] = segments;
  return (
    UUID.test(company!) &&
    company === companyId &&
    installment === installmentId &&
    new RegExp(`^${RECEIPT_FILE_PREFIX}-\\d+\\.[a-z0-9]{1,8}$`).test(file!)
  );
}
