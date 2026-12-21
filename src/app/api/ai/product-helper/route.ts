import { NextResponse } from 'next/server';
import { sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import {
  callGemini,
  GeminiError,
  GeminiPart,
  isGeminiConfigured,
  loadPublicImageAsBase64,
} from '@/lib/gemini';

export const dynamic = 'force-dynamic';

const ALLOWED_CATEGORIES = [
  'Proteínas',
  'Creatinas',
  'Pre-Entrenos',
  'Aminoácidos/BCAA',
  'Quemadores/Otros',
  'Ropa',
] as const;

const GENERIC_PLACEHOLDERS = new Set([
  '/protein.png',
  '/hoodie.png',
  '/creatine.png',
  '/amino.png',
  '/clothing.png',
  '/placeholder-product.png',
]);

const ALLOWED_SIZES = ['S', 'M', 'L', 'XL', 'XXL', 'Talla Única'];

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

export async function POST(request: Request) {
  const auth = await requirePermission(request, 'ai:product_helper');
  if (auth.response) return auth.response;

  const rl = checkRateLimit(`ai-product:${auth.session.user.id}`, 20, 10 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    if (!isGeminiConfigured()) {
      return NextResponse.json(
        {
          error:
            'GEMINI_API_KEY no está configurada en el servidor. Agrégala en las variables de entorno de Easypanel (o .env.local en desarrollo).',
        },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Cuerpo de solicitud inválido.' }, { status: 400 });
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
    const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const rawMimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'image/jpeg';
    const currentDescription =
      typeof body.currentDescription === 'string' ? body.currentDescription.trim() : '';
    const weight = typeof body.weight === 'string' ? body.weight.trim() : '';
    const flavor = typeof body.flavor === 'string' ? body.flavor.trim() : '';

    let imageData: { mimeType: string; data: string } | null = null;

    if (imageBase64) {
      const stripped = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
      const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
      const effectiveMime = allowedMimes.includes(rawMimeType) ? rawMimeType : 'image/jpeg';
      imageData = { mimeType: effectiveMime, data: stripped };
    } else if (imageUrl && !GENERIC_PLACEHOLDERS.has(imageUrl.split('?')[0].toLowerCase())) {
      imageData = await loadPublicImageAsBase64(imageUrl);
    }

    if (!name && !imageData) {
      return NextResponse.json(
        {
          error:
            'Escribe al menos el nombre del producto o sube una foto real para que la IA pueda analizarlo.',
        },
        { status: 400 }
      );
    }

    const parts: GeminiPart[] = [];

    if (imageData) {
      parts.push({
        inlineData: {
          mimeType: imageData.mimeType,
          data: imageData.data,
        },
      });
    }

    const contextLines = [
      name ? `Nombre/borrador actual: "${name}"` : 'Nombre: (no especificado, deduce de la foto si es posible)',
      category ? `Categoría actual: "${category}"` : '',
      weight ? `Presentación/peso actual: "${weight}"` : '',
      flavor ? `Sabor actual: "${flavor}"` : '',
      currentDescription ? `Descripción actual: "${currentDescription}"` : '',
      imageData
        ? 'Se adjunta la foto real del producto. Analiza la etiqueta, marca, tipo de producto, peso, servicios, sabor o prenda visible.'
        : 'No se adjuntó foto real; genera la ficha basándote en el texto proporcionado.',
    ]
      .filter(Boolean)
      .join('\n');

    parts.push({
      text: `${contextLines}\n\nDevuelve únicamente el objeto JSON solicitado.`,
    });

    const systemInstruction = `
Eres un redactor experto en e-commerce de suplementación deportiva e indumentaria fitness para SupplyMax (Venezuela).
Responde EXCLUSIVAMENTE con un objeto JSON válido (sin markdown ni texto extra) con esta estructura exacta:
{
  "name": "Nombre comercial limpio y atractivo (ej: Creatina Micronizada 300g)",
  "category": "Una EXACTAMENTE de: Proteínas | Creatinas | Pre-Entrenos | Aminoácidos/BCAA | Quemadores/Otros | Ropa",
  "goal": "Etiqueta corta en MAYÚSCULAS de máximo 3 palabras (ej: FUERZA MÁXIMA, MASA MUSCULAR, OVERSIZED ELITE)",
  "description": "Descripción persuasiva de 2 a 3 oraciones en español profesional enfocada en beneficios reales y modo de uso.",
  "portions": "Solo número si aplica (ej: 60), o cadena vacía '' si es Ropa o no se conoce",
  "flavor": "Sabor(es) separados por coma si aplica (ej: Vainilla, Chocolate), o '' si es Ropa o sin sabor",
  "weight": "Peso o presentación si aplica (ej: 300g, 5 lbs), o '' si es Ropa",
  "durationInDays": "Duración estimada en días como string numérico (ej: 30, 60), o '' si es Ropa",
  "sizes": ["Solo si category es Ropa, subconjunto de S, M, L, XL, XXL, Talla Única; si no es Ropa devuelve []"]
}
`.trim();

    const result = await callGemini({
      contents: [{ role: 'user', parts }],
      systemInstruction,
      jsonMode: true,
      temperature: 0.4,
      maxOutputTokens: 700,
    });

    const parsed = parseJsonSafe(result.text);
    if (!parsed) {
      return NextResponse.json(
        { error: 'La IA devolvió un formato inesperado. Intenta nuevamente.' },
        { status: 502 }
      );
    }

    const matchedCategory = ALLOWED_CATEGORIES.includes(parsed.category)
      ? parsed.category
      : ALLOWED_CATEGORIES.includes(category as any)
      ? category
      : 'Proteínas';

    const isApparel = matchedCategory === 'Ropa';
    const safeSizes =
      isApparel && Array.isArray(parsed.sizes)
        ? parsed.sizes.filter((s: unknown) => typeof s === 'string' && ALLOWED_SIZES.includes(s))
        : [];

    const suggestion = {
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : name,
      category: matchedCategory,
      goal:
        typeof parsed.goal === 'string'
          ? parsed.goal.trim().toUpperCase().slice(0, 32)
          : '',
      description:
        typeof parsed.description === 'string' ? parsed.description.trim() : currentDescription,
      portions: isApparel
        ? ''
        : typeof parsed.portions === 'string' || typeof parsed.portions === 'number'
        ? String(parsed.portions).replace(/[^0-9]/g, '')
        : '',
      flavor: isApparel ? '' : typeof parsed.flavor === 'string' ? parsed.flavor.trim() : '',
      weight: isApparel ? '' : typeof parsed.weight === 'string' ? parsed.weight.trim() : '',
      durationInDays: isApparel
        ? ''
        : typeof parsed.durationInDays === 'string' || typeof parsed.durationInDays === 'number'
        ? String(parsed.durationInDays).replace(/[^0-9]/g, '')
        : '',
      sizes: safeSizes,
      usedImage: Boolean(imageData),
    };

    return NextResponse.json(sanitizeJsonPayload({ suggestion, model: result.model }));
  } catch (err: unknown) {
    if (err instanceof GeminiError) {
      console.error('[AI PRODUCT HELPER ERROR]:', err.code, err.message);
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('[AI PRODUCT HELPER UNEXPECTED ERROR]:', err);
    return NextResponse.json(
      { error: 'Error interno al generar la ficha con IA.' },
      { status: 500 }
    );
  }
}
