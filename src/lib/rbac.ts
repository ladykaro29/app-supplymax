export type CanonicalRole =
  | 'ADMIN'
  | 'SELLER'
  | 'INVENTORY'
  | 'DELIVERY'
  | 'CUSTOMER'
  | 'COACH'
  | 'AFFILIATE';

export type Permission =
  | 'admin:access'
  | 'products:read'
  | 'products:write'
  | 'products:delete'
  | 'orders:read_all'
  | 'orders:read_delivery'
  | 'orders:update'
  | 'orders:update_delivery'
  | 'pos:sell'
  | 'finance:read'
  | 'finance:write'
  | 'staff:read'
  | 'staff:write'
  | 'team:read'
  | 'team:write'
  | 'team:delete'
  | 'applications:read'
  | 'applications:update'
  | 'settings:write'
  | 'files:upload_public'
  | 'files:read_private_all'
  | 'files:read_private_receipts'
  | 'files:upload_receipt'
  | 'ai:product_helper'
  | 'ai:admin_analyst'
  | 'audit:read'
  | 'profile:self'
  | 'orders:self'
  | 'coach:discount'
  | 'affiliate:dashboard';

const ADMIN_ALL_PERMISSIONS: Permission[] = [
  'admin:access',
  'products:read',
  'products:write',
  'products:delete',
  'orders:read_all',
  'orders:read_delivery',
  'orders:update',
  'orders:update_delivery',
  'pos:sell',
  'finance:read',
  'finance:write',
  'staff:read',
  'staff:write',
  'team:read',
  'team:write',
  'team:delete',
  'applications:read',
  'applications:update',
  'settings:write',
  'files:upload_public',
  'files:read_private_all',
  'files:read_private_receipts',
  'files:upload_receipt',
  'ai:product_helper',
  'ai:admin_analyst',
  'audit:read',
  'profile:self',
  'orders:self',
];

export const ROLE_PERMISSIONS: Record<CanonicalRole, ReadonlySet<Permission>> = {
  ADMIN: new Set<Permission>(ADMIN_ALL_PERMISSIONS),
  SELLER: new Set<Permission>([
    'admin:access',
    'products:read',
    'orders:read_all',
    'orders:update',
    'pos:sell',
    'files:read_private_receipts',
    'profile:self',
    'orders:self',
    'files:upload_receipt',
  ]),
  INVENTORY: new Set<Permission>([
    'admin:access',
    'products:read',
    'products:write',
    'products:delete',
    'files:upload_public',
    'ai:product_helper',
    'profile:self',
    'orders:self',
    'files:upload_receipt',
  ]),
  DELIVERY: new Set<Permission>([
    'orders:read_delivery',
    'orders:update_delivery',
    'profile:self',
    'orders:self',
    'files:upload_receipt',
  ]),
  CUSTOMER: new Set<Permission>([
    'profile:self',
    'orders:self',
    'files:upload_receipt',
  ]),
  COACH: new Set<Permission>([
    'profile:self',
    'orders:self',
    'files:upload_receipt',
    'coach:discount',
  ]),
  AFFILIATE: new Set<Permission>([
    'profile:self',
    'orders:self',
    'files:upload_receipt',
    'affiliate:dashboard',
  ]),
};

export const ASSIGNABLE_ROLES = [
  'Admin',
  'Subgerente',
  'Vendedor',
  'Empleado',
  'Administrador de inventarios',
  'Repartidor',
  'Delivery',
  'Coach',
  'Influencer',
  'User',
] as const;

export function normalizeRole(roleId: string | null | undefined): CanonicalRole {
  const raw = String(roleId || '').trim().toLowerCase();
  if (raw === 'admin' || raw === 'administrador' || raw === 'subgerente') return 'ADMIN';
  if (raw === 'vendedor' || raw === 'empleado') return 'SELLER';
  if (raw === 'administrador de inventarios' || raw === 'inventario') return 'INVENTORY';
  if (raw === 'repartidor' || raw === 'delivery') return 'DELIVERY';
  if (raw === 'coach') return 'COACH';
  if (raw === 'influencer' || raw === 'afiliado') return 'AFFILIATE';
  return 'CUSTOMER';
}

export function isAssignableRole(roleId: string | null | undefined): boolean {
  if (!roleId) return false;
  const trimmed = roleId.trim().toLowerCase();
  return ASSIGNABLE_ROLES.some((r) => r.toLowerCase() === trimmed);
}

export function hasPermission(roleId: string | null | undefined, permission: Permission): boolean {
  const role = normalizeRole(roleId);
  return ROLE_PERMISSIONS[role].has(permission);
}

export function hasAnyPermission(
  roleId: string | null | undefined,
  permissions: Permission[]
): boolean {
  const role = normalizeRole(roleId);
  const set = ROLE_PERMISSIONS[role];
  return permissions.some((p) => set.has(p));
}

export function getDefaultRedirectForRole(roleId: string | null | undefined): string {
  const role = normalizeRole(roleId);
  switch (role) {
    case 'ADMIN':
      return '/admin';
    case 'SELLER':
      return '/admin/pos';
    case 'INVENTORY':
      return '/admin/edit-products';
    case 'AFFILIATE':
      return '/dashboard/influencer';
    default:
      return '/profile';
  }
}

export function canAccessAdminPath(
  roleId: string | null | undefined,
  pathname: string
): boolean {
  if (!hasPermission(roleId, 'admin:access')) {
    return false;
  }

  const p = pathname.split('?')[0];
  if (p.startsWith('/admin/edit-products')) return hasPermission(roleId, 'products:write');
  if (p.startsWith('/admin/pos')) return hasPermission(roleId, 'pos:sell');
  if (p.startsWith('/admin/orders')) {
    return hasAnyPermission(roleId, ['orders:read_all', 'orders:read_delivery']);
  }
  if (p.startsWith('/admin/performance')) return hasPermission(roleId, 'finance:read');
  if (p.startsWith('/admin/affiliates-and-coaches')) return hasPermission(roleId, 'staff:read');
  if (p.startsWith('/admin/applications')) return hasPermission(roleId, 'applications:read');
  if (p.startsWith('/admin/team')) return hasPermission(roleId, 'team:read');
  if (p.startsWith('/dashboard/admin')) return hasPermission(roleId, 'finance:read');

  // Hub /admin accessible to staff with admin:access
  return true;
}
