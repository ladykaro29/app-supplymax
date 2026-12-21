import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import { checkRateLimit, rateLimitResponse } from '@/lib/rateLimit';
import { callGemini, GeminiError, isGeminiConfigured } from '@/lib/gemini';

export const dynamic = 'force-dynamic';

type AnalysisMode =
  | 'executive_summary'
  | 'stock_alerts'
  | 'promo_ideas'
  | 'credit_audit'
  | 'custom';

const MODE_PROMPTS: Record<Exclude<AnalysisMode, 'custom'>, string> = {
  executive_summary:
    'Elabora un resumen ejecutivo del estado actual del negocio (ventas, cobros pendientes, inventario, margen estimado, egresos y créditos) y enumera las 4 acciones prioritarias para esta semana.',
  stock_alerts:
    'Analiza el inventario crítico, productos agotados y productos sin rotación (congelados). Indica qué reponer con urgencia y cuánto capital aproximado se requiere.',
  promo_ideas:
    'Propón 3 a 5 promociones o combos concretos usando los productos reales del catálogo para elevar el ticket promedio y mover el stock lento, protegiendo el margen de ganancia.',
  credit_audit:
    'Audita la situación de compras a crédito con proveedores, vencimientos próximos, flujo de caja disponible (ventas cobradas vs egresos) y riesgo de liquidez.',
};

function readExpensesReadOnly(): { count: number; totalUsd: number; items: Array<{ type: string; description: string; amount: number }> } {
  const expensesFile = path.join(process.cwd(), 'prisma', 'expenses.json');
  try {
    if (!fs.existsSync(expensesFile)) {
      return { count: 0, totalUsd: 0, items: [] };
    }
    const raw = fs.readFileSync(expensesFile, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { count: 0, totalUsd: 0, items: [] };
    }
    const totalUsd = parsed.reduce((sum, e) => sum + (Number(e?.amount) || 0), 0);
    return {
      count: parsed.length,
      totalUsd,
      items: parsed.slice(0, 10).map((e) => ({
        type: String(e?.type || 'GASTO'),
        description: String(e?.description || ''),
        amount: Number(e?.amount) || 0,
      })),
    };
  } catch {
    return { count: 0, totalUsd: 0, items: [] };
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission(request, 'ai:admin_analyst');
  if (auth.response) return auth.response;

  const rl = checkRateLimit(`ai-analyst:${auth.session.user.id}`, 15, 10 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    if (!isGeminiConfigured()) {
      return NextResponse.json(
        sanitizeJsonPayload({
          configured: false,
          analysis:
            'El Asistente Financiero IA aún no está activo porque falta configurar la variable de entorno **GEMINI_API_KEY** en el servidor (Easypanel / `.env.local`). Una vez agregada, podrás auditar ventas, stock crítico, promociones y créditos en un clic.',
        }),
        { status: 200 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const rawMode = String(body?.mode || 'executive_summary') as AnalysisMode;
    const validModes: AnalysisMode[] = [
      'executive_summary',
      'stock_alerts',
      'promo_ideas',
      'credit_audit',
      'custom',
    ];
    const mode: AnalysisMode = validModes.includes(rawMode) ? rawMode : 'executive_summary';
    const customQuestion = typeof body?.question === 'string' ? body.question.trim().slice(0, 600) : '';

    if (mode === 'custom' && !customQuestion) {
      return NextResponse.json(
        { error: 'Escribe una pregunta para que el asistente pueda analizar tus datos.' },
        { status: 400 }
      );
    }

    await ensureDatabaseSchema();

    const [products, orders, settings] = await Promise.all([
      prisma.product.findMany({ orderBy: { id: 'desc' } }).catch(() => []),
      prisma.order
        .findMany({
          include: {
            items: {
              include: {
                product: { select: { id: true, name: true, purchasePrice: true, price: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 200,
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

    // Inventory & supplier credit metrics
    let inventoryCostValue = 0;
    let inventoryRetailValue = 0;
    const outOfStock: string[] = [];
    const lowStock: string[] = [];
    const unpaidCredits: string[] = [];
    let totalCreditDebt = 0;

    for (const p of products) {
      const qty = Math.max(0, Number(p.stock) || 0);
      const salePrice = Number(p.price) || 0;
      const costPrice =
        p.purchasePrice !== null && p.purchasePrice !== undefined
          ? Number(p.purchasePrice)
          : salePrice * 0.6;

      inventoryCostValue += costPrice * qty;
      inventoryRetailValue += salePrice * qty;

      if (qty === 0) {
        outOfStock.push(`${p.name} (${p.category})`);
      } else if (qty <= 5) {
        lowStock.push(`${p.name}: ${qty} uds (venta $${salePrice.toFixed(2)}, costo $${costPrice.toFixed(2)})`);
      }

      if (p.purchaseType === 'CREDITO' && !p.creditPaid) {
        const debt =
          p.creditDebt !== null && p.creditDebt !== undefined
            ? Number(p.creditDebt)
            : costPrice * qty;
        totalCreditDebt += debt;
        unpaidCredits.push(
          `${p.name} | Proveedor: ${p.supplierName || 'N/A'} | Deuda: $${debt.toFixed(2)} | Vence: ${p.creditDueDate || 'sin fecha'}`
        );
      }
    }

    // Orders & sales metrics
    let validRevenueUsd = 0;
    let confirmedRevenueUsd = 0;
    let pendingRevenueUsd = 0;
    let posRevenueUsd = 0;
    let webRevenueUsd = 0;
    let estimatedCogsUsd = 0;
    let pendingCount = 0;
    let cancelledCount = 0;
    const salesMap = new Map<number, { name: string; units: number; revenue: number }>();

    for (const o of orders) {
      const status = (o.status || '').toUpperCase();
      const total = Number(o.total) || 0;

      if (status === 'CANCELADO') {
        cancelledCount += 1;
        continue;
      }

      validRevenueUsd += total;
      const isPos =
        o.agency?.toLowerCase().includes('punto de venta') ||
        o.paymentRef?.toLowerCase().includes('pos:');

      if (isPos) posRevenueUsd += total;
      else webRevenueUsd += total;

      if (status === 'PENDIENTE') {
        pendingCount += 1;
        pendingRevenueUsd += total;
      } else {
        confirmedRevenueUsd += total;
      }

      for (const item of o.items || []) {
        const pid = item.productId;
        const pname = item.product?.name || `Producto #${pid}`;
        const qty = Number(item.quantity) || 1;
        const price = Number(item.price) || Number(item.product?.price) || 0;
        const unitCost =
          item.product?.purchasePrice !== null && item.product?.purchasePrice !== undefined
            ? Number(item.product.purchasePrice)
            : price * 0.6;

        estimatedCogsUsd += unitCost * qty;

        const existing = salesMap.get(pid) || { name: pname, units: 0, revenue: 0 };
        existing.units += qty;
        existing.revenue += price * qty;
        salesMap.set(pid, existing);
      }
    }

    const topSellers = Array.from(salesMap.values())
      .sort((a, b) => b.units - a.units)
      .slice(0, 5)
      .map((s) => `${s.name}: ${s.units} uds ($${s.revenue.toFixed(2)})`);

    const slowProducts = products
      .filter((p) => !salesMap.has(p.id) && (p.stock || 0) > 0)
      .slice(0, 10)
      .map((p) => `${p.name} (stock: ${p.stock}, precio: $${Number(p.price).toFixed(2)})`);

    const expenses = readExpensesReadOnly();
    const estimatedGrossProfit = validRevenueUsd - estimatedCogsUsd;
    const estimatedNetAfterExpenses = estimatedGrossProfit - expenses.totalUsd;

    const toVes = (usd: number) =>
      `Bs. ${(usd * bcvRate).toLocaleString('es-VE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;

    const snapshot = `
SNAPSHOT EN VIVO DE SUPPLYMAX (Mérida, Venezuela):
- Tasa BCV: Bs. ${bcvRate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / USD (Fecha: ${bcvDate})

INVENTARIO (${products.length} productos registrados):
- Valor a costo: $${inventoryCostValue.toFixed(2)} USD (${toVes(inventoryCostValue)})
- Valor potencial a venta: $${inventoryRetailValue.toFixed(2)} USD (${toVes(inventoryRetailValue)})
- Agotados (${outOfStock.length}): ${outOfStock.length > 0 ? outOfStock.join(', ') : 'Ninguno'}
- Stock crítico <= 5 (${lowStock.length}): ${lowStock.length > 0 ? lowStock.join('; ') : 'Ninguno'}
- Sin ventas registradas / rotación lenta (${slowProducts.length}): ${slowProducts.length > 0 ? slowProducts.join('; ') : 'Ninguno'}

CRÉDITOS A PROVEEDORES PENDIENTES:
- Deuda total por pagar: $${totalCreditDebt.toFixed(2)} USD (${toVes(totalCreditDebt)})
- Detalle (${unpaidCredits.length}): ${unpaidCredits.length > 0 ? unpaidCredits.join(' | ') : 'Sin deudas pendientes'}

VENTAS Y ÓRDENES (últimas ${orders.length} órdenes; ${cancelledCount} canceladas excluidas):
- Ventas totales válidas (incl. pendientes): $${validRevenueUsd.toFixed(2)} USD (${toVes(validRevenueUsd)})
- Ventas confirmadas/cobradas: $${confirmedRevenueUsd.toFixed(2)} USD (${toVes(confirmedRevenueUsd)})
- Ventas pendientes por verificar: ${pendingCount} órdenes por $${pendingRevenueUsd.toFixed(2)} USD
- Canal POS mostrador: $${posRevenueUsd.toFixed(2)} USD | Canal Tienda Web: $${webRevenueUsd.toFixed(2)} USD
- COGS estimado: $${estimatedCogsUsd.toFixed(2)} USD
- Utilidad bruta estimada: $${estimatedGrossProfit.toFixed(2)} USD
- Egresos registrados (expenses.json, ${expenses.count} registros): $${expenses.totalUsd.toFixed(2)} USD
- Resultado neto estimado (bruta - egresos): $${estimatedNetAfterExpenses.toFixed(2)} USD
- Top más vendidos: ${topSellers.length > 0 ? topSellers.join('; ') : 'Sin ventas aún'}
`.trim();

    const userPrompt = mode === 'custom' ? customQuestion : MODE_PROMPTS[mode];

    const systemInstruction = `
Eres el **Director Financiero y Estratega E-Commerce IA de SupplyMax**.
Analizas únicamente los datos reales del snapshot proporcionado.
Reglas:
1. Responde en español ejecutivo, claro y accionable (máximo 250-350 palabras).
2. Usa **negritas** y viñetas cortas con emojis sutiles para facilitar la lectura rápida.
3. Cita cifras reales en USD y su equivalente en Bolívares (Bs.) usando la tasa BCV del snapshot.
4. No inventes ventas, gastos ni productos que no estén en el snapshot. Si un dato está en 0 (por ejemplo, aún no hay pedidos registrados), dilo con transparencia y enfoca las recomendaciones en el inventario, capital parado y estrategia de lanzamiento/captación.
`.trim();

    const result = await callGemini({
      contents: [
        {
          role: 'user',
          parts: [{ text: `${snapshot}\n\nSOLICITUD:\n${userPrompt}` }],
        },
      ],
      systemInstruction,
      temperature: 0.45,
      maxOutputTokens: 900,
    });

    return NextResponse.json(
      sanitizeJsonPayload({
        configured: true,
        analysis: result.text,
        model: result.model,
        mode,
        metrics: {
          validRevenueUsd,
          confirmedRevenueUsd,
          pendingCount,
          inventoryCostValue,
          inventoryRetailValue,
          totalCreditDebt,
          lowStockCount: lowStock.length,
          outOfStockCount: outOfStock.length,
          expensesUsd: expenses.totalUsd,
          bcvRate,
        },
      })
    );
  } catch (err: unknown) {
    if (err instanceof GeminiError) {
      console.error('[AI ADMIN ANALYST ERROR]:', err.code, err.message);
      return NextResponse.json(
        { error: err.message, configured: err.code !== 'GEMINI_NOT_CONFIGURED' },
        { status: err.status === 503 ? 200 : 502 }
      );
    }
    console.error('[AI ADMIN ANALYST UNEXPECTED ERROR]:', err);
    return NextResponse.json(
      { error: 'Error interno al ejecutar el análisis IA.' },
      { status: 500 }
    );
  }
}
