import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface TelegramVerificationSummary {
  status?: string;
  confidence?: number;
  bankOrigin?: string | null;
  reference?: string | null;
  amountVes?: number | null;
  recipientMatches?: boolean | null;
  amountMatches?: boolean | null;
  duplicateRefDetected?: boolean;
  warnings?: string[];
  summary?: string;
}

export interface TelegramPaymentNotificationInput {
  orderId: string;
  customerName: string;
  customerIdNumber?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  totalUsd: number;
  totalVes?: number | null;
  bcvRate?: number | null;
  paymentRef?: string | null;
  agency?: string | null;
  items: Array<{ name: string; quantity: number; price: number }>;
  receiptFilePath?: string | null;
  verification?: TelegramVerificationSummary | null;
}

export function isTelegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim());
}

function escapeTelegramHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getStatusBadge(status?: string): string {
  switch ((status || '').toUpperCase()) {
    case 'VERIFIED':
      return '✅ VÁLIDO (IA)';
    case 'SUSPICIOUS':
      return '⚠️ REVISAR MANUALMENTE';
    case 'REJECTED':
      return '🚨 RECHAZADO POR IA';
    case 'UNAVAILABLE':
      return '🕒 IA NO DISPONIBLE (MANUAL)';
    default:
      return '🕒 PENDIENTE DE REVISIÓN';
  }
}

function buildMessageHtml(input: TelegramPaymentNotificationInput): string {
  const shortId = input.orderId.slice(-6).toUpperCase();
  const siteBase = (process.env.NEXT_PUBLIC_SITE_URL || 'https://www.supplymax.app').replace(/\/+$/, '');
  const vesText =
    typeof input.totalVes === 'number' && Number.isFinite(input.totalVes)
      ? `Bs. ${input.totalVes.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : 'N/D';
  const rateText =
    typeof input.bcvRate === 'number' && Number.isFinite(input.bcvRate)
      ? `Bs. ${input.bcvRate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : 'N/D';

  const itemsText = input.items
    .slice(0, 12)
    .map((it) => `• ${escapeTelegramHtml(it.quantity)}x ${escapeTelegramHtml(it.name)} ($${(Number(it.price) * Number(it.quantity)).toFixed(2)})`)
    .join('\n');

  const lines: string[] = [
    `<b>🧾 NUEVO PAGO MÓVIL — SUPPLYMAX</b>`,
    `<b>Orden:</b> <code>#${escapeTelegramHtml(shortId)}</code>`,
    `<b>Estado orden:</b> PENDIENTE (por conciliar)`,
    ``,
    `<b>👤 Cliente:</b> ${escapeTelegramHtml(input.customerName)}`,
    input.customerIdNumber ? `<b>Cédula/RIF:</b> ${escapeTelegramHtml(input.customerIdNumber)}` : '',
    input.customerPhone ? `<b>Teléfono:</b> ${escapeTelegramHtml(input.customerPhone)}` : '',
    input.customerEmail ? `<b>Email:</b> ${escapeTelegramHtml(input.customerEmail)}` : '',
    ``,
    `<b>💰 Total USD:</b> $${input.totalUsd.toFixed(2)}`,
    `<b>Bs. (BCV ${escapeTelegramHtml(rateText)}):</b> ${escapeTelegramHtml(vesText)}`,
    `<b>Referencia reportada:</b> <code>${escapeTelegramHtml(input.paymentRef || 'Sin referencia')}</code>`,
    input.agency ? `<b>Entrega:</b> ${escapeTelegramHtml(input.agency)}` : '',
  ].filter((l) => l !== '');

  if (input.verification) {
    const v = input.verification;
    lines.push(``);
    lines.push(`<b>🤖 Escaneo Gemini IA:</b> ${getStatusBadge(v.status)}${typeof v.confidence === 'number' && v.confidence > 0 ? ` (${v.confidence}%)` : ''}`);
    if (v.bankOrigin) lines.push(`<b>Banco emisor:</b> ${escapeTelegramHtml(v.bankOrigin)}`);
    if (v.reference) lines.push(`<b>Ref. detectada:</b> <code>${escapeTelegramHtml(v.reference)}</code>`);
    if (typeof v.amountVes === 'number') {
      lines.push(`<b>Monto detectado:</b> Bs. ${v.amountVes.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    }
    if (v.duplicateRefDetected) lines.push(`<b>🚨 ALERTA:</b> Referencia duplicada en otro pedido`);
    if (Array.isArray(v.warnings) && v.warnings.length > 0) {
      lines.push(`<b>Observaciones:</b> ${escapeTelegramHtml(v.warnings.slice(0, 3).join(' | '))}`);
    }
    if (v.summary) {
      lines.push(`<i>${escapeTelegramHtml(v.summary)}</i>`);
    }
  }

  lines.push(``);
  lines.push(`<b>📦 Productos:</b>\n${itemsText || 'Sin detalle'}`);
  lines.push(``);
  lines.push(`🔗 <a href="${escapeTelegramHtml(siteBase + '/admin/orders')}">Abrir Panel de Pedidos</a>`);

  return lines.join('\n');
}

function getMimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.pdf':
      return 'application/pdf';
    default:
      return 'image/jpeg';
  }
}

async function sendTextMessage(token: string, chatId: string, htmlText: string): Promise<boolean> {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: htmlText.slice(0, 4096),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  return res.ok;
}

async function sendAttachmentWithCaption(
  token: string,
  chatId: string,
  fileBuffer: Buffer,
  fileName: string,
  htmlMessage: string
): Promise<boolean> {
  const ext = path.extname(fileName).toLowerCase();
  const isPdf = ext === '.pdf';
  const isPhoto = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext);
  const method = isPhoto ? 'sendPhoto' : 'sendDocument';
  const fieldName = isPhoto ? 'photo' : 'document';

  const fitsCaption = htmlMessage.length <= 1000;
  const shortCaption = fitsCaption
    ? htmlMessage
    : htmlMessage.split('\n').slice(0, 6).join('\n');

  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('parse_mode', 'HTML');
  form.append('caption', shortCaption);
  const blob = new Blob([new Uint8Array(fileBuffer)], { type: getMimeForExt(ext) });
  form.append(fieldName, blob, fileName);

  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    return false;
  }

  // If message exceeded Telegram's 1024-char caption limit, send the full summary right after
  if (!fitsCaption || isPdf) {
    if (!fitsCaption) {
      await sendTextMessage(token, chatId, htmlMessage);
    }
  }
  return true;
}

export async function sendTelegramPaymentNotification(
  input: TelegramPaymentNotificationInput
): Promise<{ sent: boolean; reason?: string; sentCount?: number }> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const rawChatIds = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!token || !rawChatIds) {
    return { sent: false, reason: 'NOT_CONFIGURED' };
  }

  const chatIds = rawChatIds
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  if (chatIds.length === 0) {
    return { sent: false, reason: 'NO_CHAT_ID' };
  }

  const htmlMessage = buildMessageHtml(input);
  let fileBuffer: Buffer | null = null;
  let fileName = '';

  if (input.receiptFilePath) {
    try {
      fileBuffer = await readFile(input.receiptFilePath);
      fileName = path.basename(input.receiptFilePath);
    } catch {
      fileBuffer = null;
    }
  }

  let sentCount = 0;

  for (const chatId of chatIds) {
    try {
      let ok = false;
      if (fileBuffer && fileName) {
        ok = await sendAttachmentWithCaption(token, chatId, fileBuffer, fileName, htmlMessage);
      }
      if (!ok) {
        ok = await sendTextMessage(token, chatId, htmlMessage);
      }
      if (ok) sentCount += 1;
    } catch (err) {
      // Never log the bot token
      console.warn(
        '[TELEGRAM] Notification failed for a chat recipient:',
        err instanceof Error ? err.message : 'network error'
      );
    }
  }

  return { sent: sentCount > 0, sentCount };
}
