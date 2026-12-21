# REM-06 — Registro Completo de Cambios Realizados

**Rama:** `fix/security-hardening` (creada desde `main` en `266a9ce`)  
*Nota: Ningún cambio ha sido desplegado ni empujado a `origin`.*

| Archivo | Problema Original | Solución Implementada | Verificación |
| :--- | :--- | :--- | :--- |
| `prisma/schema.prisma` | Sin tablas `Session`/`AuditLog` ni campo `Order.paymentProofUrl` | Cambios 100% aditivos: modelos `Session` y `AuditLog`, relación `User.sessions`, campo `Order.paymentProofUrl` | `prisma generate` + `prisma db push` aislado PASS |
| `src/lib/dbInit.ts` | No garantizaba tablas de seguridad ni `paymentProofUrl` | Creación idempotente `CREATE TABLE IF NOT EXISTS` de `Session`, `AuditLog`, `VerificationToken` + columna `Order.paymentProofUrl` + `resetSchemaCheckCache()` | Suite 50/50 PASS |
| `src/lib/password.ts` *(nuevo)* | Contraseñas en texto plano sin política | `scrypt` (`N=16384,r=8,p=1`), salt aleatorio 16B, `timingSafeEqual`, migración transparente, política mín. 8 chars letra+número | Suite PASS |
| `src/lib/rbac.ts` *(nuevo)* | Roles inconsistentes y sin matriz central | 7 roles canónicos, matriz de permisos de mínimo privilegio, `canAccessAdminPath`, `isAssignableRole`, `getDefaultRedirectForRole` | Suite 12/12 RBAC PASS |
| `src/lib/auth.ts` *(nuevo)* | Sin sesiones en servidor ni cookies HttpOnly | Sesiones opacas en BD (token SHA-256) + cookie `HttpOnly; SameSite=Lax; Secure` firmada HMAC-SHA256 + `requireAuth` / `requirePermission` | Suite PASS |
| `src/lib/rateLimit.ts` *(nuevo)* | Sin límite de solicitudes en auth/uploads/IA | Limitador por ventana deslizante en memoria + `Retry-After` (`429`) | Suite `429` PASS |
| `src/lib/audit.ts` *(nuevo)* | Sin trazabilidad de acciones sensibles | Bitácora `AuditLog` con sanitización de secretos | Suite `count=19` PASS |
| `src/lib/fileSecurity.ts` *(nuevo)* | Validación solo por extensión/MIME declarado, permitía `.svg` | Magic bytes (JPEG/PNG/WebP/GIF/HEIC/AVIF/PDF), bloqueo SVG/scripts, UUID, separación `public/uploads` vs `storage/private` | Suite 10/10 PASS |
| `src/proxy.ts` *(nuevo)* | Sin protección de borde Next.js 16 | Proxy matcher para `/admin/*`, `/dashboard/*`, `/profile/*` redirigiendo sin cookie a `/login` | Build `ƒ Proxy` + Suite `307` PASS |
| `src/app/api/auth/me/route.ts` *(nuevo)* | Sin endpoint de sesión actual | Devuelve usuario autenticado desde servidor (`401` si inválido) | Suite PASS |
| `src/app/api/auth/logout/route.ts` *(nuevo)* | Logout solo borraba `localStorage` | Revoca sesión en BD (o todas) y limpia cookie HttpOnly | Suite PASS |
| `src/app/api/auth/password-reset/request/route.ts` *(nuevo)* | Sin restablecimiento de contraseña | Rate-limited, token SHA-256 en `VerificationToken`, correo Resend escapado, respuesta anti-enumeración | Build PASS |
| `src/app/api/auth/password-reset/confirm/route.ts` *(nuevo)* | Sin confirmación de reset | Verifica hash/expiración, guarda `scrypt`, revoca todas las sesiones | Suite PASS |
| `src/app/api/auth/change-password/route.ts` *(nuevo)* | Sin cambio autenticado de clave | Exige sesión + contraseña actual, actualiza con `scrypt`, revoca demás sesiones | Build PASS |
| `src/app/api/auth/login/route.ts` | Texto plano + `ADMIN_FALLBACK` hardcodeado | Rate limit, `scrypt` + rehash legado, cookie HttpOnly, sin backdoor, `AuditLog` | Suite PASS |
| `src/app/api/auth/register/route.ts` | Escalada vía `role_id` + texto plano | Rate limit, fuerza `role_id='User'` / `status='Active'`, fortaleza clave, `scrypt`, cookie HttpOnly | Suite PASS |
| `src/app/api/auth/profile/route.ts` | Sin auth + IDOR en GET/PUT | `requireAuth`, anti-IDOR estricto (`team:read` para terceros en GET; PUT solo propio) | Suite PASS |
| `src/app/api/admin/products/route.ts` | CRUD público sin auth | `requirePermission` (`products:read`/`write`/`delete`) + `AuditLog` | Suite PASS |
| `src/app/api/admin/orders/route.ts` y `[id]/route.ts` | Sin auth ni control de repartidor | `requirePermission` + restricción de transiciones para `DELIVERY` + `AuditLog` | Suite PASS |
| `src/app/api/admin/pos/route.ts` | Sin auth + usuario falso POS | `requirePermission('pos:sell')` + vincula al operador autenticado + `AuditLog` | Suite PASS |
| `src/app/api/admin/expenses/route.ts` | Sin auth + datos mock automáticos | `requirePermission` (`finance:read`/`write`), sin crear mocks `exp-1`/`exp-2`, + `AuditLog` | Suite PASS |
| `src/app/api/admin/stats/route.ts` | Sin auth | `requirePermission('finance:read')` | Suite PASS |
| `src/app/api/admin/reminders/route.ts` | Sin auth | `requirePermission('orders:read_all')` | Suite PASS |
| `src/app/api/admin/staff/route.ts` | Sin auth ni revocación | `requirePermission` (`staff:read`/`write`), valida rol, revoca sesiones al cambiar rol/estado, `AuditLog` | Suite PASS |
| `src/app/api/admin/team/route.ts` | Sin auth + texto plano | `requirePermission` (`team:read`/`write`/`delete`), `scrypt`, fortaleza, revoca sesiones, anti-auto-eliminación, `AuditLog` | Suite PASS |
| `src/app/api/admin/upload/route.ts` | Sin auth, permitía SVG y 25MB | `requirePermission('files:upload_public')`, rate limit, magic bytes, sin SVG, UUID, máx. 10MB, `AuditLog` | Suite PASS |
| `src/app/api/uploads/[filename]/route.ts` | Servía `.svg` XSS sin `nosniff` | Bloquea `.svg`/no-raster (`403`), `nosniff`, CSP sandbox | Suite PASS |
| `src/app/api/orders/receipt/route.ts` *(nuevo)* | Comprobante simulado sin backend | Subida autenticada en `storage/private/receipts/` con magic bytes y prefijo de dueño | Suite PASS |
| `src/app/api/private-files/[category]/[filename]/route.ts` *(nuevo)* | Sin descarga privada autorizada | Sirve `receipts`/`applications` con auth, ownership/RBAC, `Cache-Control: private, no-store`, `AuditLog` | Suite PASS |
| `src/app/api/orders/route.ts` | Sin auth + IDOR en `userId` | `requireAuth`, anti-IDOR, valida `paymentProofUrl` privado, `AuditLog` | Suite PASS |
| `src/app/api/applications/route.ts` y `update/route.ts` | `GET`/`PATCH` sin auth, upload irrestricto, HTML injection | `GET`/`PATCH` protegidos, `POST` rate limit + magic bytes + storage privado + escape HTML | Build PASS |
| `src/app/api/settings/route.ts` | `POST` sin auth, `GET` sin filtro | `GET` whitelist pública, `POST` `settings:write` + whitelist + `AuditLog` | Suite PASS |
| `src/app/api/coupons/validate/route.ts` | Sin rate limit | Rate limit `20 / 5min` | Build PASS |
| `src/app/api/bcv/route.ts` | `rejectUnauthorized: false` (MITM) | Validación TLS estándar (`rejectUnauthorized: true`) con fallback seguro a BD | Build PASS |
| `src/app/api/ai/product-helper/route.ts` | Sin auth | `requirePermission('ai:product_helper')` + rate limit | Suite PASS |
| `src/app/api/ai/admin-analyst/route.ts` | Sin auth | `requirePermission('ai:admin_analyst')` + rate limit | Suite PASS |
| `src/app/api/ai/chat/route.ts` | Sin rate limit | Rate limit `25 / 10min` | Build PASS |
| `src/context/AppContext.tsx` | Sesión basada en `localStorage` | Hidrata desde `GET /api/auth/me`, logout revoca vía `POST /api/auth/logout`, limpia `supplymax_user` | Build PASS |
| `src/components/AdminLayoutWrapper/AdminLayoutWrapper.tsx` | No validaba rol | Verifica `admin:access` y `canAccessAdminPath(role, pathname)` | Build PASS |
| `src/components/AdminSidebar/AdminSidebar.tsx` y `SideMenu.tsx` | Menús sin filtro por permiso | Filtrados según permisos RBAC | Build PASS |
| `src/components/AdminHeader/AdminHeader.tsx` | `logout()` sin `await` | `await logout()` antes de redirigir a `/login` | Build PASS |
| `src/app/admin/team/page.tsx` | `!user \|\| ...` autorizaba sin sesión | Exige `Boolean(user)` con rol autorizado + `minLength={8}` + opción `Vendedor` | Build PASS |
| `src/app/admin/edit-products/page.tsx` | Faltaba alias `inventario` | Incluye `inventario` en lista permitida | Build PASS |
| `src/app/admin/orders/page.tsx` | No mostraba comprobante privado | Enlace autenticado `Ver Comprobante Adjunto` cuando existe `paymentProofUrl` | Build PASS |
| `src/app/dashboard/admin/page.tsx` | Solo comparaba `'Admin'` exacto | Acepta roles canónicos `ADMIN` (`admin`, `administrador`, `subgerente`) | Build PASS |
| `src/app/checkout/page.tsx` | Botón de comprobante simulado | `<input type="file">` real conectado a `POST /api/orders/receipt` | Build PASS |
| `src/app/login/page.tsx` | Enlaces inertes y sin reset | Link real a `/register`, flujo reset request/confirm, redirección por rol y soporte `?next=` | Build PASS |
| `src/app/profile/page.tsx` | Usaba `order.date` (`Invalid Date`) | Usa `order.createdAt \|\| order.date \|\| Date.now()` | `tsc` + Build PASS |
| `next.config.ts` | Sin cabeceras HTTP ni `poweredByHeader: false` | Cabeceras de seguridad (`nosniff`, `SAMEORIGIN`, `HSTS`, `CSP`, `Permissions-Policy`, `Referrer-Policy`) | Suite 4/4 headers PASS |
| `.dockerignore` y `.gitignore` | Excepciones `!.env.*`, `dev.db` rastreada | Excluye `.env*`, `*.db*`, `storage/private/`, `scratch/`, `documentacion/` | `git status` PASS |
| `Dockerfile` y `scripts/start.sh` | `--accept-data-loss`, admin hardcodeado | Sin `--accept-data-loss`, sin contraseñas hardcodeadas, dirs privados `nextjs:nodejs` | Inspección PASS |
| `prisma/seed.ts` | Contraseñas en texto plano | Lee contraseñas desde env vars y hashea con `scrypt`; no sobrescribe cuentas existentes | Inspección PASS |
| `scripts/migrate_passwords.ts` *(nuevo)* | Sin script de migración batch | Migra texto plano → `scrypt$` sin imprimir contraseñas | Inspección PASS |
| `scripts/test_login.js` | Credenciales hardcodeadas | Lee `TEST_EMAIL` / `TEST_PASSWORD` desde env vars | Inspección PASS |
| `scripts/security-tests.mjs` *(nuevo)* | Sin pruebas automatizadas | Suite de 50 aserciones de seguridad y regresión en BD aislada | **50/50 PASS** |
| `src/lib/dbInit.ts` *(compatibilidad legado)* | En volúmenes persistentes con esquema antiguo (`User.role` / `User.influencerCode` / `Product.stock NULL`) se podían perder roles o mostrar `undefined` | Copia automática `User.role -> role_id`, `User.influencerCode -> affiliate_code` y normalización `Product.stock = 10` cuando es `NULL` | Build + Suite PASS |
| `src/app/admin/pos/page.tsx` | Sin `credentials: 'same-origin'` y mostraba `undefined disp.` si `stock` llegaba nulo | Envía `credentials: 'same-origin'` y normaliza `stock` numérico al cargar productos | Build PASS |
| `Dockerfile` *(respaldo esquema)* | Volumen montado en `/app/prisma` podía ocultar el `schema.prisma` actualizado de la imagen | Copia de respaldo del esquema actualizado en `/app/prisma-schema/schema.prisma` | Inspección PASS |
| `src/lib/pagoMovilConfig.ts` *(nuevo)* | Datos de Pago Móvil hardcodeados en JSX | Configuración centralizada configurable vía `NEXT_PUBLIC_PAGO_MOVIL_*` | Build PASS |
| `src/lib/receiptScanner.ts` *(nuevo)* | Sin verificación automática de autenticidad de comprobantes | Escaneo forense con Gemini Vision (autenticidad, banco, monto Bs., destinatario, señales de edición y referencias duplicadas en BD) | Build + Suite PASS |
| `src/lib/telegram.ts` *(nuevo)* | Sin notificación automática de pagos al admin | Envía foto/PDF del comprobante + resumen completo del pedido y veredicto IA a Telegram (HTML escapado, sin dependencias nuevas) | Build + Suite PASS |
| `src/app/api/orders/receipt/route.ts` | Solo almacenaba el archivo sin analizarlo | Integra `scanPaymentReceiptWithGemini`, borra y rechaza (`422`) capturas inválidas/manipuladas/duplicadas y registra en `AuditLog` | Suite PASS |
| `src/app/api/orders/route.ts` | No notificaba pagos por Telegram | Envía notificación Telegram no bloqueante tras crear orden adjuntando comprobante privado y veredicto IA | Suite PASS |
| `src/app/checkout/page.tsx` y `Checkout.module.css` | Datos Pago Móvil sin botón copiar ni estado de verificación IA | Filas con botón `Copiar` al lado + `Copiar todo`, autocompletado de referencia y tarjeta de veredicto Gemini IA | Build PASS |
