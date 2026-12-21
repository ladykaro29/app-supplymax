import prisma from '@/lib/prisma';
import { ensureDatabaseSchema } from '@/lib/dbInit';
import { callGemini, GeminiError, isGeminiConfigured } from '@/lib/gemini';
import { PAGO_MOVIL_CONFIG } from '@/lib/pagoMovilConfig';

export type ReceiptVerificationStatus = 'VERIFIED' | 'SUSPICIOUS' | 'REJECTED' | 'UNAVAILABLE';

export interface ReceiptVerificationResult {
  status: ReceiptVerificationStatus;
  isPaymentReceipt: boolean;
  looksAuthentic: boolean;
  operationSuccess: boolean;
  confidence: number;
  bankOrigin: string | null;
  reference: string | null;
  amountVes: number | null;
  dateTime: string | null;
  recipientPhone: string | null;
  recipientRif: string | null;
  recipientBank: string | null;
  recipientMatches: boolean | null;
  amountMatches: boolean | null;
  duplicateRefDetected: boolean;
  tamperingSigns: string[];
  warnings: string[];
  summary: string;
  model?: string;
}

export interface ScanReceiptInput {
  buffer: Buffer;
  mimeType: string;
  expectedAmountVes?: number | null;
  expectedAmountUsd?: number | null;
}

const SUPPORTED_SCAN_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'application/pdf',
]);

function parseJsonSafe(rawText: string): Record<string, any> | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseNumericAmount(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val !== 'string') return null;

  const trimmed = val.replace(/[^0-9.,]/g, '').trim();
  if (!trimmed) return null;

  // Handle Venezuelan format (1.234,56) vs US format (1,234.56)
  let normalized = trimmed;
  if (trimmed.includes(',') && trimmed.includes('.')) {
    if (trimmed.lastIndexOf(',') > trimmed.lastIndexOf('.')) {
      normalized = trimmed.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = trimmed.replace(/,/g, '');
    }
  } else if (trimmed.includes(',')) {
    const parts = trimmed.split(',');
    if (parts[parts.length - 1].length === 2) {
      normalized = trimmed.replace(',', '.');
    } else {
      normalized = trimmed.replace(/,/g, '');
    }
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function digitsOnly(val: string | null | undefined): string {
  return String(val || '').replace(/\D/g, '');
}

export async function scanPaymentReceiptWithGemini(
  input: ScanReceiptInput
): Promise<ReceiptVerificationResult> {
  if (!isGeminiConfigured()) {
    return {
      status: 'UNAVAILABLE',
      isPaymentReceipt: false,
      looksAuthentic: false,
      operationSuccess: false,
      confidence: 0,
      bankOrigin: null,
      reference: null,
      amountVes: null,
      dateTime: null,
      recipientPhone: null,
      recipientRif: null,
      recipientBank: null,
      recipientMatches: null,
      amountMatches: null,
      duplicateRefDetected: false,
      tamperingSigns: [],
      warnings: ['Verificación automática con IA no configurada (falta GEMINI_API_KEY).'],
      summary:
        'Comprobante cargado. La verificación automática con IA no está activa en el servidor; quedará sujeto a validación manual por administración.',
    };
  }

  const mime = (input.mimeType || 'image/jpeg').toLowerCase();
  if (!SUPPORTED_SCAN_MIMES.has(mime)) {
    return {
      status: 'SUSPICIOUS',
      isPaymentReceipt: false,
      looksAuthentic: false,
      operationSuccess: false,
      confidence: 0,
      bankOrigin: null,
      reference: null,
      amountVes: null,
      dateTime: null,
      recipientPhone: null,
      recipientRif: null,
      recipientBank: null,
      recipientMatches: null,
      amountMatches: null,
      duplicateRefDetected: false,
      tamperingSigns: [],
      warnings: [`Formato (${mime}) no soportado para escaneo automático.`],
      summary: 'Comprobante cargado; requiere revisión manual por formato.',
    };
  }

  const expectedVes =
    typeof input.expectedAmountVes === 'number' &&
    Number.isFinite(input.expectedAmountVes) &&
    input.expectedAmountVes > 0
      ? input.expectedAmountVes
      : null;

  const expectedUsd =
    typeof input.expectedAmountUsd === 'number' &&
    Number.isFinite(input.expectedAmountUsd) &&
    input.expectedAmountUsd > 0
      ? input.expectedAmountUsd
      : null;

  const systemInstruction = `
Eres un analista forense de pagos bancarios venezolanos (Pago Móvil y transferencias) para SupplyMax.
Tu trabajo es analizar el comprobante/capture adjunto y devolver EXCLUSIVAMENTE un objeto JSON válido con esta estructura:
{
  "isPaymentReceipt": true/false (true solo si es un capture/recibo bancario real de Pago Móvil o transferencia),
  "looksAuthentic": true/false (false si detectas señales claras de edición/Photoshop: fuentes distintas, números desalineados, parches de color sólido detrás de montos o referencias, recortes sospechosos, artefactos de sobre-escritura),
  "operationSuccess": true/false (false si dice Rechazado, Fallido, Anulado, Cancelado, Saldo Insuficiente o Error),
  "bankOrigin": "Banco emisor o null (ej: Banesco, Banco de Venezuela, Mercantil, Provincial, BNC, Bancamiga)",
  "reference": "Número de referencia exacto (solo dígitos/alfanumérico) o null",
  "amountVes": 1234.56 (número en bolívares, o null si no es legible),
  "dateTime": "Fecha y hora visible o null",
  "recipientPhone": "Teléfono receptor visible o null",
  "recipientRif": "Cédula/RIF receptor visible o null",
  "recipientBank": "Banco receptor visible o null",
  "confidence": 0 a 100 (entero),
  "tamperingSigns": ["Lista breve de señales de edición o anomalías encontradas; vacío si se ve genuino"],
  "summary": "Resumen claro y conciso en español (1-2 oraciones)"
}
Sé riguroso pero justo: no acuses falsamente capturas borrosas legítimas; en ese caso baja la confianza y explica la duda.
`.trim();

  const expectedContext = [
    `Datos oficiales esperados del destinatario SupplyMax:`,
    `- Banco: ${PAGO_MOVIL_CONFIG.bankName} (${PAGO_MOVIL_CONFIG.bankCode})`,
    `- Teléfono: ${PAGO_MOVIL_CONFIG.phoneDisplay}`,
    `- RIF: ${PAGO_MOVIL_CONFIG.rifDisplay}`,
    `- Beneficiario: ${PAGO_MOVIL_CONFIG.beneficiary}`,
    expectedVes ? `- Monto esperado en Bolívares: Bs. ${expectedVes.toFixed(2)}` : '',
    expectedUsd ? `- Equivalente USD: $${expectedUsd.toFixed(2)}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const result = await callGemini({
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: mime,
                data: input.buffer.toString('base64'),
              },
            },
            {
              text: `${expectedContext}\n\nAnaliza este comprobante y responde únicamente con el JSON solicitado.`,
            },
          ],
        },
      ],
      systemInstruction,
      jsonMode: true,
      temperature: 0.1,
      maxOutputTokens: 700,
    });

    const parsed = parseJsonSafe(result.text);
    if (!parsed) {
      return {
        status: 'SUSPICIOUS',
        isPaymentReceipt: false,
        looksAuthentic: false,
        operationSuccess: false,
        confidence: 0,
        bankOrigin: null,
        reference: null,
        amountVes: null,
        dateTime: null,
        recipientPhone: null,
        recipientRif: null,
        recipientBank: null,
        recipientMatches: null,
        amountMatches: null,
        duplicateRefDetected: false,
        tamperingSigns: [],
        warnings: ['No se pudo interpretar automáticamente el análisis del comprobante.'],
        summary: 'Comprobante cargado; quedará sujeto a verificación manual.',
        model: result.model,
      };
    }

    const isPaymentReceipt = Boolean(parsed.isPaymentReceipt);
    const looksAuthentic = Boolean(parsed.looksAuthentic);
    const operationSuccess = parsed.operationSuccess !== false;
    const confidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0)));
    const bankOrigin = typeof parsed.bankOrigin === 'string' && parsed.bankOrigin.trim() ? parsed.bankOrigin.trim() : null;
    const reference = typeof parsed.reference === 'string' && parsed.reference.trim() ? parsed.reference.trim() : null;
    const amountVes = parseNumericAmount(parsed.amountVes);
    const dateTime = typeof parsed.dateTime === 'string' && parsed.dateTime.trim() ? parsed.dateTime.trim() : null;
    const recipientPhone = typeof parsed.recipientPhone === 'string' && parsed.recipientPhone.trim() ? parsed.recipientPhone.trim() : null;
    const recipientRif = typeof parsed.recipientRif === 'string' && parsed.recipientRif.trim() ? parsed.recipientRif.trim() : null;
    const recipientBank = typeof parsed.recipientBank === 'string' && parsed.recipientBank.trim() ? parsed.recipientBank.trim() : null;
    const tamperingSigns = Array.isArray(parsed.tamperingSigns)
      ? parsed.tamperingSigns.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 6)
      : [];

    const warnings: string[] = [];

    // 1. Recipient deterministic check
    const expectedPhoneLast7 = PAGO_MOVIL_CONFIG.phoneCopy.slice(-7);
    const expectedRifDigits = digitsOnly(PAGO_MOVIL_CONFIG.rifCopy);
    const foundPhoneDigits = digitsOnly(recipientPhone);
    const foundRifDigits = digitsOnly(recipientRif);
    const foundBankLower = (recipientBank || '').toLowerCase();

    const phoneOk = foundPhoneDigits.length >= 7 ? foundPhoneDigits.endsWith(expectedPhoneLast7) : null;
    const rifOk = foundRifDigits.length >= 6 ? foundRifDigits.includes(expectedRifDigits) || expectedRifDigits.includes(foundRifDigits) : null;
    const bankOk = foundBankLower
      ? foundBankLower.includes(PAGO_MOVIL_CONFIG.bankCode) ||
        foundBankLower.includes(PAGO_MOVIL_CONFIG.bankName.toLowerCase())
      : null;

    let recipientMatches: boolean | null = null;
    if (phoneOk === false || rifOk === false || bankOk === false) {
      recipientMatches = false;
      warnings.push('Los datos del destinatario visibles no coinciden con la cuenta oficial de SupplyMax.');
    } else if (phoneOk === true || rifOk === true || bankOk === true) {
      recipientMatches = true;
    } else if (isPaymentReceipt) {
      warnings.push('No se pudo leer completamente el teléfono/RIF del destinatario en la captura.');
    }

    // 2. Amount deterministic check (tolerance: max(2 Bs, 2%))
    let amountMatches: boolean | null = null;
    if (expectedVes !== null && amountVes !== null) {
      const tolerance = Math.max(2, expectedVes * 0.02);
      if (Math.abs(amountVes - expectedVes) <= tolerance) {
        amountMatches = true;
      } else {
        amountMatches = false;
        warnings.push(
          `El monto detectado (Bs. ${amountVes.toFixed(2)}) difiere del total esperado (Bs. ${expectedVes.toFixed(2)}).`
        );
      }
    } else if (expectedVes !== null && amountVes === null && isPaymentReceipt) {
      warnings.push('No se pudo leer claramente el monto en Bolívares en la captura.');
    }

    // 3. Duplicate reference check against non-cancelled orders in SQLite
    let duplicateRefDetected = false;
    const refDigits = digitsOnly(reference);
    if (refDigits.length >= 4) {
      try {
        await ensureDatabaseSchema();
        const existingOrder = await prisma.order.findFirst({
          where: {
            status: { not: 'CANCELADO' },
            OR: [
              { paymentRef: reference },
              { paymentRef: refDigits },
              ...(refDigits.length >= 6 ? [{ paymentRef: { endsWith: refDigits.slice(-6) } }] : []),
            ],
          },
          select: { id: true },
        });
        if (existingOrder) {
          duplicateRefDetected = true;
          warnings.push(`La referencia #${reference} ya fue registrada previamente en otro pedido.`);
        }
      } catch (dbErr) {
        console.warn('[RECEIPT SCANNER] Duplicate check warning:', dbErr instanceof Error ? dbErr.message : dbErr);
      }
    }

    // 4. Final verdict calculation
    let status: ReceiptVerificationStatus = 'SUSPICIOUS';
    if (
      !isPaymentReceipt ||
      !operationSuccess ||
      duplicateRefDetected ||
      (!looksAuthentic && (tamperingSigns.length > 0 || confidence >= 60)) ||
      (tamperingSigns.length >= 2 && confidence < 75)
    ) {
      status = 'REJECTED';
    } else if (
      looksAuthentic &&
      operationSuccess &&
      recipientMatches !== false &&
      amountMatches !== false &&
      confidence >= 70 &&
      tamperingSigns.length === 0
    ) {
      status = 'VERIFIED';
    } else {
      status = 'SUSPICIOUS';
    }

    if (!isPaymentReceipt && !warnings.length) {
      warnings.push('La imagen no parece ser un comprobante bancario de Pago Móvil o transferencia.');
    }
    if (!operationSuccess) {
      warnings.push('El comprobante indica una operación fallida, rechazada o anulada.');
    }
    if (tamperingSigns.length > 0) {
      warnings.push(`Posibles señales de edición: ${tamperingSigns.join('; ')}`);
    }

    const aiSummary =
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : status === 'VERIFIED'
        ? 'Comprobante bancario legítimo detectado. Sujeto a conciliación bancaria final.'
        : status === 'REJECTED'
        ? 'El comprobante no pasó la verificación automática de seguridad.'
        : 'Comprobante recibido con observaciones; será revisado manualmente por administración.';

    return {
      status,
      isPaymentReceipt,
      looksAuthentic,
      operationSuccess,
      confidence,
      bankOrigin,
      reference,
      amountVes,
      dateTime,
      recipientPhone,
      recipientRif,
      recipientBank,
      recipientMatches,
      amountMatches,
      duplicateRefDetected,
      tamperingSigns,
      warnings,
      summary: aiSummary,
      model: result.model,
    };
  } catch (err) {
    if (err instanceof GeminiError) {
      console.warn('[RECEIPT SCANNER] Gemini warning:', err.code, err.message);
    } else {
      console.warn('[RECEIPT SCANNER] Unexpected warning:', err instanceof Error ? err.message : err);
    }
    return {
      status: 'UNAVAILABLE',
      isPaymentReceipt: false,
      looksAuthentic: false,
      operationSuccess: false,
      confidence: 0,
      bankOrigin: null,
      reference: null,
      amountVes: null,
      dateTime: null,
      recipientPhone: null,
      recipientRif: null,
      recipientBank: null,
      recipientMatches: null,
      amountMatches: null,
      duplicateRefDetected: false,
      tamperingSigns: [],
      warnings: ['No se pudo completar el escaneo automático con IA en este momento.'],
      summary: 'Comprobante cargado correctamente; será verificado manualmente por nuestro equipo.',
    };
  }
}
