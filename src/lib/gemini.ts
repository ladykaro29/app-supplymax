import { readFile, stat } from 'fs/promises';
import path from 'path';

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface CallGeminiOptions {
  contents: GeminiContent[];
  systemInstruction?: string;
  jsonMode?: boolean;
  temperature?: number;
  maxOutputTokens?: number;
  model?: string;
}

export interface CallGeminiResult {
  text: string;
  model: string;
}

export class GeminiError extends Error {
  code: string;
  status: number;

  constructor(message: string, code = 'GEMINI_ERROR', status = 500) {
    super(message);
    this.name = 'GeminiError';
    this.code = code;
    this.status = status;
  }
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB

const IMAGE_MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function getEndpointForKey(apiKey: string, model: string): string {
  // Vertex AI Express Mode keys start with "AQ."
  if (apiKey.startsWith('AQ.')) {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
  }
  // Standard Google AI Studio keys ("AIza...")
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

export async function callGemini(options: CallGeminiOptions): Promise<CallGeminiResult> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new GeminiError(
      'GEMINI_API_KEY no está configurada en el entorno del servidor.',
      'GEMINI_NOT_CONFIGURED',
      503
    );
  }

  const candidateModels = Array.from(
    new Set([
      (options.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
      'gemini-2.0-flash',
      'gemini-1.5-flash',
    ].filter(Boolean))
  );

  const generationConfig: Record<string, unknown> = {
    temperature: options.temperature ?? 0.6,
    maxOutputTokens: options.maxOutputTokens ?? 1024,
  };

  if (options.jsonMode) {
    generationConfig.responseMimeType = 'application/json';
  }

  const payload: Record<string, unknown> = {
    contents: options.contents,
    generationConfig,
  };

  if (options.systemInstruction && options.systemInstruction.trim()) {
    payload.systemInstruction = {
      parts: [{ text: options.systemInstruction.trim() }],
    };
  }

  let lastError: GeminiError | null = null;

  for (const model of candidateModels) {
    const endpoint = getEndpointForKey(apiKey, model);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        cache: 'no-store',
      });

      const rawText = await response.text();
      let parsed: any = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }

      if (!response.ok) {
        const googleMsg =
          parsed?.error?.message ||
          parsed?.message ||
          `Error HTTP ${response.status} al consultar Gemini (${model}).`;

        const err = new GeminiError(googleMsg, `GEMINI_HTTP_${response.status}`, response.status);
        lastError = err;

        // If model is not found on this endpoint, try the next fallback model
        if (response.status === 404) {
          continue;
        }
        throw err;
      }

      const parts = parsed?.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts)
        ? parts
            .map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : ''))
            .join('')
            .trim()
        : '';

      if (!text) {
        const finishReason = parsed?.candidates?.[0]?.finishReason;
        const blockReason = parsed?.promptFeedback?.blockReason;
        throw new GeminiError(
          blockReason
            ? `La respuesta fue bloqueada por políticas de seguridad (${blockReason}).`
            : `Gemini no devolvió texto (motivo: ${finishReason || 'sin contenido'}).`,
          'GEMINI_EMPTY_RESPONSE',
          502
        );
      }

      return { text, model };
    } catch (err: unknown) {
      if (err instanceof GeminiError) {
        lastError = err;
        if (err.status === 404) {
          continue;
        }
        throw err;
      }

      const msg = err instanceof Error ? err.message : 'Error de red al conectar con Gemini.';
      lastError = new GeminiError(msg, 'GEMINI_NETWORK_ERROR', 502);
      throw lastError;
    }
  }

  throw (
    lastError ||
    new GeminiError('Ningún modelo de Gemini estuvo disponible para responder.', 'GEMINI_NO_MODEL', 502)
  );
}

export async function loadPublicImageAsBase64(
  imageUrl: string
): Promise<{ mimeType: string; data: string } | null> {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;

  // Inline Data URL
  if (trimmed.startsWith('data:image/')) {
    const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) return null;
    const mimeType = match[1].toLowerCase();
    const data = match[2];
    const approxBytes = Math.floor((data.length * 3) / 4);
    if (approxBytes > MAX_IMAGE_BYTES) return null;
    if (!Object.values(IMAGE_MIME_MAP).includes(mimeType)) return null;
    return { mimeType, data };
  }

  // Only allow local paths inside public/
  if (!trimmed.startsWith('/')) return null;

  const publicRoot = path.resolve(process.cwd(), 'public');
  let targetPath: string;

  if (trimmed.startsWith('/api/uploads/')) {
    const rawFile = trimmed.slice('/api/uploads/'.length).split('?')[0];
    const safeFile = path.basename(decodeURIComponent(rawFile));
    targetPath = path.resolve(publicRoot, 'uploads', safeFile);
  } else {
    const cleanRel = decodeURIComponent(trimmed.split('?')[0]).replace(/^\/+/, '');
    targetPath = path.resolve(publicRoot, cleanRel);
  }

  // Prevent directory traversal outside public/
  if (!targetPath.startsWith(publicRoot + path.sep)) {
    return null;
  }

  const ext = path.extname(targetPath).toLowerCase();
  const mimeType = IMAGE_MIME_MAP[ext];
  if (!mimeType) return null;

  try {
    const fileStat = await stat(targetPath);
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > MAX_IMAGE_BYTES) {
      return null;
    }
    const buffer = await readFile(targetPath);
    return { mimeType, data: buffer.toString('base64') };
  } catch {
    return null;
  }
}
