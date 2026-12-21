const rawPhone = process.env.NEXT_PUBLIC_PAGO_MOVIL_PHONE || '0424-5328336';
const rawRif = process.env.NEXT_PUBLIC_PAGO_MOVIL_RIF || 'V-28549107';

export const PAGO_MOVIL_CONFIG = {
  bankName: process.env.NEXT_PUBLIC_PAGO_MOVIL_BANK || 'Banco Exterior',
  bankCode: process.env.NEXT_PUBLIC_PAGO_MOVIL_BANK_CODE || '0115',
  phoneDisplay: rawPhone,
  phoneCopy: rawPhone.replace(/\D/g, ''),
  rifDisplay: rawRif,
  rifCopy: rawRif.replace(/\D/g, ''),
  beneficiary: process.env.NEXT_PUBLIC_PAGO_MOVIL_BENEFICIARY || 'SupplyMax',
};
