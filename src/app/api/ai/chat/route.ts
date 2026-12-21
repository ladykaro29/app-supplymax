import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { callGemini, GeminiContent, GeminiError, isGeminiConfigured } from '@/lib/gemini';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { ALL_BRAND_PRODUCTS } from '@/lib/productsHelper';
import { PAGO_MOVIL_CONFIG } from '@/lib/pagoMovilConfig';
import { slugify } from '@/lib/slugify';

export const dynamic = 'force-dynamic';

interface IncomingChatMessage {
  sender?: string;
  role?: string;
  text?: string;
}

function buildGeminiContents(messages: IncomingChatMessage[]): GeminiContent[] {
  const recent = messages
    .filter((m) => typeof m?.text === 'string' && m.text.trim().length > 0)
    .slice(-12);

  const contents: GeminiContent[] = [];

  for (const msg of recent) {
    const isModel = msg.sender === 'bot' || msg.role === 'model' || msg.role === 'assistant';
    const role: 'user' | 'model' = isModel ? 'model' : 'user';
    const text = String(msg.text).trim().slice(0, 1500);

    // Gemini requires conversation to start with a user turn
    if (contents.length === 0 && role === 'model') {
      continue;
    }

    // Merge consecutive turns of the same role to preserve alternation
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push({ text });
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  return contents;
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`ai-chat:${ip}`, 25, 10 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    if (!isGeminiConfigured()) {
      return NextResponse.json(
        sanitizeJsonPayload({
          reply:
            'El Asesor IA está temporalmente desactivado porque falta configurar `GEMINI_API_KEY` en el servidor. Mientras tanto, escríbenos por WhatsApp o explora nuestro catálogo en **/suplementos** y **/ropa**.',
          configured: false,
        }),
        { status: 200 }
      );
    }

    const body = await request.json().catch(() => null);
    const rawMessages: IncomingChatMessage[] = Array.isArray(body?.messages) ? body.messages : [];
    const contents = buildGeminiContents(rawMessages);

    if (contents.length === 0) {
      return NextResponse.json(
        { error: 'Envía al menos un mensaje válido para iniciar la conversación.' },
        { status: 400 }
      );
    }

    await ensureDatabaseSchema();

    const [dbProducts, settings] = await Promise.all([
      prisma.product
        .findMany({
          orderBy: { id: 'desc' },
          take: 60,
        })
        .catch(() => []),
      prisma.setting.findMany().catch(() => []),
    ]);

    const config = settings.reduce<Record<string, string>>((acc, s) => {
      acc[s.key] = s.value;
      return acc;
    }, {});

    const bcvRateRaw = parseFloat(config.bcv_rate || config.exchange_rate || '60');
    const bcvRate = Number.isFinite(bcvRateRaw) && bcvRateRaw > 0 ? bcvRateRaw : 60;
    const bcvDate = config.bcv_date || 'vigente';

    const catalogSource = dbProducts.length > 0 ? dbProducts : ALL_BRAND_PRODUCTS;

    const catalogLines = catalogSource.slice(0, 50).map((p: any) => {
      const basePrice = Number(p.price) || 0;
      const discount = p.isOffer && p.discount ? Number(p.discount) : 0;
      const finalUsd = Math.max(0, basePrice - discount);
      const approxVes = (finalUsd * bcvRate).toLocaleString('es-VE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      const stock = typeof p.stock === 'number' ? p.stock : 10;
      const variants = [
        p.flavor ? `Sabores: ${p.flavor}` : '',
        p.weight ? `Presentación: ${p.weight}` : '',
        p.sizes ? `Tallas: ${Array.isArray(p.sizes) ? p.sizes.join(',') : p.sizes}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      const slug = p.slug || slugify(p.name) || String(p.id);
      const stockLabel = stock > 0 ? `${stock} disp.` : 'AGOTADO';
      const offerTag = discount > 0 ? ` (OFERTA -$${discount.toFixed(2)})` : '';

      return `- ${p.name} | ${p.category}${offerTag} | $${finalUsd.toFixed(2)} USD (≈ Bs. ${approxVes}) | Stock: ${stockLabel}${variants ? ` | ${variants}` : ''} | /producto/${slug}`;
    });

    const systemInstruction = `
Eres el **Asesor Fitness y Soporte Oficial de SupplyMax** (Mérida, Venezuela).
Responde siempre en español natural, amable, directo y profesional.

**Reglas obligatorias:**
1. Usa respuestas concisas (máximo 2-3 párrafos cortos o viñetas).
2. Usa **negritas** para destacar nombres de productos, precios y datos clave.
3. **Nunca** inventes productos, precios ni existencias fuera del catálogo en vivo de abajo. Si un producto está agotado o no existe, dilo claramente y sugiere una alternativa real en stock.
4. No emitas diagnósticos médicos ni prescripciones. Si preguntan por enfermedades, embarazo o medicación, recomienda consultar a un médico.
5. Cuando recomiendes un producto, incluye su precio en USD, su aproximado en Bolívares (Bs.) a tasa BCV y su enlace relativo (ej. /producto/nombre).

**Datos operativos de SupplyMax:**
- **Tasa BCV actual:** Bs. ${bcvRate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / USD (Fecha valor: ${bcvDate}).
- **Entregas en Mérida (Municipio Libertador):** Entrega personal directa.
- **Envíos Nacionales (toda Venezuela):** Cobro en destino vía **MRW, ZOOM y TEALCA** desde Mérida.
- **Métodos de pago:** Pago Móvil (${PAGO_MOVIL_CONFIG.bankName} ${PAGO_MOVIL_CONFIG.bankCode}, Tel: ${PAGO_MOVIL_CONFIG.phoneDisplay}, Cédula: ${PAGO_MOVIL_CONFIG.rifDisplay}), transferencias nacionales, divisas en efectivo (en Mérida), Binance Pay y Zelle.
- **Pautas básicas:** Creatina 3-5g diarios todos los días; proteína para cubrir requerimiento diario post-entreno; pre-entreno 20-30 min antes de entrenar.

**Catálogo en vivo (${catalogLines.length} productos):**
${catalogLines.join('\n')}
`.trim();

    const result = await callGemini({
      contents,
      systemInstruction,
      temperature: 0.6,
      maxOutputTokens: 700,
    });

    return NextResponse.json(
      sanitizeJsonPayload({
        reply: result.text,
        model: result.model,
        configured: true,
      })
    );
  } catch (err: unknown) {
    if (err instanceof GeminiError) {
      console.error('[AI CHAT ERROR]:', err.code, err.message);
      return NextResponse.json(
        {
          error: err.message,
          reply:
            'No pude responder en este momento. Intenta de nuevo en unos segundos.',
          configured: err.code !== 'GEMINI_NOT_CONFIGURED',
        },
        { status: err.status === 503 ? 200 : 502 }
      );
    }

    console.error('[AI CHAT UNEXPECTED ERROR]:', err);
    return NextResponse.json(
      { error: 'Error interno en el asistente IA.' },
      { status: 500 }
    );
  }
}
