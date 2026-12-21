import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { requirePermission } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const DATA_FILE = path.join(process.cwd(), 'prisma', 'expenses.json');

export interface ExpenseRecord {
  id: string;
  type: 'GASTO' | 'RECOMPRA' | 'PDV_VENTA' | 'VENTA_WEB' | 'RETIRO';
  description: string;
  amount: number; // In USD
  amountVes?: number;
  category?: string;
  supplier?: string;
  paymentMethod?: string;
  createdAt: string;
}

function getStoredExpenses(): ExpenseRecord[] {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      return [];
    }
    const data = fs.readFileSync(DATA_FILE, 'utf-8');
    const parsed = JSON.parse(data);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error reading expenses.json:', err instanceof Error ? err.message : err);
    return [];
  }
}

function saveStoredExpenses(expenses: ExpenseRecord[]) {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(expenses, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error writing expenses.json:', err instanceof Error ? err.message : err);
  }
}

// GET: Return all expenses
export async function GET(request: Request) {
  const auth = await requirePermission(request, 'finance:read');
  if (auth.response) return auth.response;

  try {
    const expenses = getStoredExpenses();
    return NextResponse.json({ expenses });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error al leer gastos' },
      { status: 500 }
    );
  }
}

// POST: Add a new expense or operational cost
export async function POST(request: Request) {
  const auth = await requirePermission(request, 'finance:write');
  if (auth.response) return auth.response;

  try {
    const body = await request.json();
    const { description, amount, type, category, supplier, paymentMethod, amountVes } = body;

    if (!description || amount === undefined || isNaN(Number(amount))) {
      return NextResponse.json(
        { error: 'Descripción y monto válido son requeridos.' },
        { status: 400 }
      );
    }

    const expenses = getStoredExpenses();
    const newExpense: ExpenseRecord = {
      id: 'exp-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      type: type || 'GASTO',
      description: String(description).trim(),
      amount: Math.abs(Number(amount)),
      amountVes: amountVes ? Number(amountVes) : undefined,
      category: category?.trim() || 'General',
      supplier: supplier?.trim() || undefined,
      paymentMethod: paymentMethod?.trim() || 'Efectivo/Transferencia',
      createdAt: new Date().toISOString(),
    };

    expenses.unshift(newExpense);
    saveStoredExpenses(expenses);

    await recordAuditLog({
      actor: auth.session.user,
      action: 'EXPENSE_CREATED',
      resource: 'Expense',
      resourceId: newExpense.id,
      details: { type: newExpense.type, amount: newExpense.amount, category: newExpense.category },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(newExpense, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error al registrar gasto' },
      { status: 500 }
    );
  }
}

// DELETE: Remove an expense record
export async function DELETE(request: Request) {
  const auth = await requirePermission(request, 'finance:write');
  if (auth.response) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'ID requerido' }, { status: 400 });
    }

    const expenses = getStoredExpenses();
    const filtered = expenses.filter((e) => e.id !== id);
    saveStoredExpenses(filtered);

    await recordAuditLog({
      actor: auth.session.user,
      action: 'EXPENSE_DELETED',
      resource: 'Expense',
      resourceId: id,
      ipAddress: getClientIp(request),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error al eliminar gasto' },
      { status: 500 }
    );
  }
}
