# REM-02 — Autorización y Matriz de Roles (RBAC)

## 1. Roles Existentes Validados y Mapeo Canónico (`src/lib/rbac.ts`)

Antes de introducir roles nuevos, se auditaron todas las referencias a `role_id` en `src/` y se mapearon los roles existentes y solicitados a 7 roles canónicos:

| Rol Canónico | Valores `role_id` aceptados | Tipo |
| :--- | :--- | :--- |
| `ADMIN` | `Admin`, `Administrador`, `Subgerente` | Interno (Directiva) |
| `SELLER` | `Vendedor`, `Empleado` | Interno (Mostrador/Ventas) |
| `INVENTORY` | `Administrador de inventarios`, `Inventario` | Interno (Almacén) |
| `DELIVERY` | `Repartidor`, `Delivery` | Interno (Logística existente en el repo) |
| `CUSTOMER` | `User`, `Cliente` | Externo |
| `COACH` | `Coach` | Externo / Aliado |
| `AFFILIATE` | `Influencer`, `Afiliado` | Externo / Embajador |

---

## 2. Matriz de Permisos (Principio de Mínimo Privilegio)

| Permiso | ADMIN | SELLER | INVENTORY | DELIVERY | CUSTOMER | COACH | AFFILIATE |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `admin:access` | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `products:read` | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `products:write` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `products:delete` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `orders:read_all` | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `orders:read_delivery` | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ |
| `orders:update` | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `orders:update_delivery` | ✅ | ❌ | ❌ | ✅* | ❌ | ❌ | ❌ |
| `pos:sell` | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `finance:read` / `finance:write` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `staff:read` / `staff:write` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `team:read` / `team:write` / `team:delete` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `applications:read` / `applications:update` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `settings:write` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `files:upload_public` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `files:read_private_all` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `files:read_private_receipts` | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `files:upload_receipt` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `ai:product_helper` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `ai:admin_analyst` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `profile:self` / `orders:self` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `coach:discount` | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ |
| `affiliate:dashboard` | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |

*\* `DELIVERY` únicamente puede leer órdenes en estado `VERIFICADO`/`ENVIADO`/`ENTREGADO` y transicionar a `ENVIADO` o `ENTREGADO`.*

---

## 3. Controles Anti-Escalada y Anti-IDOR

1. **Auto-registro público (`POST /api/auth/register`):** Ignora por completo `role_id` y `status` enviados desde el cliente; siempre asigna `role_id: 'User'` y `status: 'Active'`.
2. **Creación/Edición de equipo (`POST/PATCH /api/admin/team` y `PATCH /api/admin/staff`):** Valida el rol contra `ASSIGNABLE_ROLES` (`isAssignableRole`), revoca sesiones activas del usuario modificado cuando cambia su rol o estado e impide auto-eliminación o eliminación del administrador principal.
3. **Perfiles y pedidos (`/api/auth/profile` y `/api/orders`):** Operan por defecto sobre `session.user.id`. `PUT /api/auth/profile` y `POST /api/orders` siempre vinculan la operación al usuario autenticado de la sesión, ignorando cualquier `userId` enviado en el body.
4. **Rutas administrativas de UI (incluyendo legadas):**
   * `src/components/AdminLayoutWrapper/AdminLayoutWrapper.tsx` verifica `canAccessAdminPath(user.role_id, pathname)` antes de renderizar cualquier módulo.
   * `src/app/admin/team/page.tsx` corrigió el fallo `!user || ...` exigiendo usuario autenticado con rol autorizado.
   * `src/app/dashboard/admin/page.tsx` (consola legada) restringe el acceso a roles `ADMIN` (`Admin`, `Administrador`, `Subgerente`).
   * `AdminSidebar.tsx` y `SideMenu.tsx` filtran enlaces según permisos de `rbac.ts`.
