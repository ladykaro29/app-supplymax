# REM-00 — Preparación, Inventario y Procedimiento de Respaldos

**Proyecto:** SupplyMax (`https://www.supplymax.app`)  
**Rama de trabajo:** `fix/security-hardening`  
**Commit base auditado en `main`:** `266a9ce`  
**Alcance:** Fase 0 y Fase 1 (Seguridad: Autenticación, Autorización, Contraseñas, Archivos, Configuración y Pruebas)  
**Estado de despliegue:** NO desplegado en producción (cambios locales en rama aislada)

---

## 1. Estado del Repositorio al Iniciar

* **Rama base:** `main` en commit `266a9ce` (*fix(build): remove unbundled bcryptjs import to fix Turbopack Docker build*).
* **Rama creada:** `fix/security-hardening` (creada con `git checkout -b fix/security-hardening`).
* **Cambios previos en el árbol de trabajo al ramificar:** Integración de API Gemini IA (`src/lib/gemini.ts`, `src/app/api/ai/*`, `src/components/AdminAiAssistant/*`, ajustes en `ChatWidget`, `admin/page.tsx`, `admin/performance/page.tsx`, `admin/edit-products/page.tsx`). Estos cambios se preservaron y las rutas administrativas de IA fueron aseguradas con RBAC y rate limiting.
* **Archivo sensible retirado del rastreo Git:** `prisma/dev.db` fue destrackeado con `git rm --cached prisma/dev.db` (el archivo local en disco se conservó intacto sin modificar sus registros).

---

## 2. Inventario de Endpoints (Públicos vs. Privados)

### Endpoints Públicos (controlados con rate limiting y/o filtrado)
| Método | Ruta | Propósito | Controles aplicados |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Inicio de sesión | Rate limit (`10/15min`), `scrypt`, AuditLog |
| `POST` | `/api/auth/register` | Registro de clientes | Rate limit (`5/15min`), fuerza `role_id='User'`, `scrypt` |
| `POST` | `/api/auth/logout` | Cierre/revocación de sesión | Revoca sesión en BD y limpia cookie |
| `POST` | `/api/auth/password-reset/request` | Solicitud de restablecimiento | Rate limit (`5/15min`), respuesta genérica anti-enumeración |
| `POST` | `/api/auth/password-reset/confirm` | Confirmación de restablecimiento | Rate limit (`10/15min`), token SHA-256, revoca sesiones |
| `GET` | `/api/settings` | Tasa y descuentos públicos | Whitelist de claves públicas únicamente |
| `GET` | `/api/bcv` | Tasa oficial BCV | TLS estándar (`rejectUnauthorized: true`) |
| `POST` | `/api/coupons/validate` | Validar cupón / código afiliado | Rate limit (`20/5min`) |
| `POST` | `/api/applications` | Envío de postulaciones Coach/Afiliado | Rate limit (`5/15min`), validación magic bytes, storage privado, escape HTML |
| `POST` | `/api/ai/chat` | Chat Asesor IA del catálogo | Rate limit (`25/10min`), solo datos públicos |
| `GET` | `/api/uploads/[filename]` | Imágenes públicas de catálogo | Bloqueo SVG/no-raster (`403`), `nosniff`, CSP sandbox |

### Endpoints Privados (protegidos con sesión HttpOnly y RBAC)
| Método | Ruta | Permiso / Regla |
| :--- | :--- | :--- |
| `GET` | `/api/auth/me` | Autenticado (`requireAuth`) |
| `POST` | `/api/auth/change-password` | Autenticado (`requireAuth`) + contraseña actual |
| `GET` / `PUT` | `/api/auth/profile` | Propio usuario; leer otro `userId` requiere `team:read` |
| `GET` / `POST` | `/api/orders` | Propio usuario (anti-IDOR); leer otro `userId` requiere `orders:read_all` |
| `POST` | `/api/orders/receipt` | Autenticado (`requireAuth`) + magic bytes + rate limit |
| `GET` | `/api/private-files/[category]/[filename]` | `applications`: `applications:read`; `receipts`: dueño o `files:read_private_*` |
| `GET` / `POST` / `PUT` / `DELETE` | `/api/admin/products` | `products:read` / `products:write` / `products:delete` |
| `GET` / `PATCH` | `/api/admin/orders` | `orders:read_all` \| `orders:read_delivery` / `orders:update` \| `orders:update_delivery` |
| `PATCH` | `/api/admin/orders/[id]` | `orders:update` \| `orders:update_delivery` |
| `POST` | `/api/admin/pos` | `pos:sell` |
| `GET` / `POST` / `DELETE` | `/api/admin/expenses` | `finance:read` / `finance:write` |
| `GET` | `/api/admin/stats` | `finance:read` |
| `GET` | `/api/admin/reminders` | `orders:read_all` |
| `GET` / `PATCH` | `/api/admin/staff` | `staff:read` / `staff:write` |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/team` | `team:read` / `team:write` / `team:delete` |
| `POST` | `/api/admin/upload` | `files:upload_public` + magic bytes + sin SVG |
| `GET` | `/api/applications` | `applications:read` |
| `PATCH` | `/api/applications/update` | `applications:update` |
| `POST` | `/api/settings` | `settings:write` + whitelist de claves |
| `POST` | `/api/ai/product-helper` | `ai:product_helper` |
| `POST` | `/api/ai/admin-analyst` | `ai:admin_analyst` |

---

## 3. Modelos y Relaciones Afectados (Cambios 100% Aditivos)

* **`User`** — Se añade relación `sessions Session[]`.
* **`Order`** — Se añade columna opcional `paymentProofUrl String?`.
* **`Session` (nuevo)** — Almacena `tokenHash` (SHA-256), `userId`, `expiresAt`, `revokedAt`, `ipAddress`, `userAgent` con índices en `userId` y `expiresAt` (`onDelete: Cascade`).
* **`AuditLog` (nuevo)** — Bitácora inmutable de operaciones sensibles (`actorId`, `actorEmail`, `actorRole`, `action`, `resource`, `resourceId`, `details` sanitizado, `ipAddress`, `createdAt`).
* **`VerificationToken` (existente)** — Ahora utilizado para restablecimiento de contraseñas almacenando únicamente el hash SHA-256 del token.

---

## 4. Variables de Entorno Requeridas (solo nombres, sin valores)

| Variable | Obligatoria | Propósito |
| :--- | :---: | :--- |
| `DATABASE_URL` | Sí | Ruta a la base de datos SQLite |
| `SESSION_SECRET` | Sí (Prod) | Clave secreta HMAC-SHA256 (>= 32 caracteres) para firmar cookies de sesión |
| `COOKIE_SECURE` | Opcional | Forzar `true`/`false` en cookie `Secure` (por defecto automático según HTTPS) |
| `RESEND_API_KEY` | Opcional | Envío de correos de postulaciones y restablecimiento de contraseñas |
| `APPLICATIONS_NOTIFY_EMAIL` | Opcional | Destinatario de alertas de postulaciones |
| `NEXT_PUBLIC_SITE_URL` | Opcional | URL base para enlaces de correo (`https://www.supplymax.app`) |
| `GEMINI_API_KEY` | Opcional | Integración con API Gemini (Vertex AI Express `AQ.*` o AI Studio `AIza*`) y escaneo forense de comprobantes |
| `GEMINI_MODEL` | Opcional | Modelo preferido de Gemini (default `gemini-2.5-flash`) |
| `TELEGRAM_BOT_TOKEN` | Opcional | Token del Bot de Telegram para notificaciones de Pago Móvil |
| `TELEGRAM_CHAT_ID` | Opcional | Chat ID (o lista separada por comas) destino de alertas de pago en Telegram |
| `NEXT_PUBLIC_PAGO_MOVIL_BANK` / `_BANK_CODE` / `_PHONE` / `_RIF` / `_BENEFICIARY` | Opcional | Datos oficiales de Pago Móvil mostrados y verificados en Checkout |
| `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | Opcional | Solo primer arranque si no existe ningún usuario `Admin` en la BD |
| `RUN_SEED_ON_BOOT` | Opcional | `true` únicamente en arranque inicial de BD vacía |

---

## 5. Aislamiento del Entorno de Pruebas

* Ninguna prueba automatizada ni migración modificó `prisma/dev.db`.
* La suite `scripts/security-tests.mjs` crea y destruye exclusivamente la BD temporal `prisma/test-security.db` y limpia sus archivos temporales (`public/uploads/` y `storage/private/receipts/`) en el bloque `finally`.

---

## 6. Procedimiento de Respaldo y Restauración

### Respaldo en producción (Easypanel / Linux)
```sh
BACKUP_DIR="/backups/supplymax_$(date +%Y%m%d_%H%M%S)"
mkdir -p "$BACKUP_DIR"

# 1. Respaldo consistente de SQLite (si sqlite3 está disponible usar .backup; si no, copiar con app detenida)
cp /app/prisma/dev.db "$BACKUP_DIR/dev.db"
[ -f /app/prisma/expenses.json ] && cp /app/prisma/expenses.json "$BACKUP_DIR/expenses.json"

# 2. Respaldo de archivos públicos y privados
tar -czf "$BACKUP_DIR/public_uploads.tar.gz" -C /app/public uploads
[ -d /app/storage/private ] && tar -czf "$BACKUP_DIR/private_storage.tar.gz" -C /app/storage private
```

### Restauración
```sh
# 1. Detener el servicio en Easypanel
# 2. Restaurar BD y archivos
cp "$BACKUP_DIR/dev.db" /app/prisma/dev.db
[ -f "$BACKUP_DIR/expenses.json" ] && cp "$BACKUP_DIR/expenses.json" /app/prisma/expenses.json
tar -xzf "$BACKUP_DIR/public_uploads.tar.gz" -C /app/public
[ -f "$BACKUP_DIR/private_storage.tar.gz" ] && tar -xzf "$BACKUP_DIR/private_storage.tar.gz" -C /app/storage
chown -R nextjs:nodejs /app/prisma /app/public/uploads /app/storage
# 3. Reiniciar servicio
```

---

## 7. Revalidación de Hallazgos de Seguridad de la Auditoría

| Hallazgo Original | Revalidado | Estado en `fix/security-hardening` |
| :--- | :---: | :--- |
| `SEC-01` APIs `/api/admin/*`, `settings`, `applications`, `profile` sin auth | Confirmado | **Remediado** |
| `SEC-02` Contraseñas en texto plano + `ADMIN_FALLBACK` hardcodeado | Confirmado | **Remediado** |
| `SEC-03` `prisma/dev.db` rastreada en Git + `.dockerignore` permisivo | Confirmado | **Remediado** (en esta rama; ver nota sobre historial y rotación en `REM-01`/`REM-04`) |
| `SEC-04` Sesión en `localStorage` + fallo RBAC en `AdminLayoutWrapper` y `admin/team` | Confirmado | **Remediado** |
| `SEC-05` Stored XSS vía `.svg` en `/api/admin/upload` y `/api/uploads/` | Confirmado | **Remediado** |
| `SEC-06` Subida irrestricta de archivos en `/api/applications` y `/api/admin/upload` | Confirmado | **Remediado** |
| `SEC-07` Escalada de privilegios vía `role_id` en `/api/auth/register` | Confirmado | **Remediado** |
| `SEC-08` `rejectUnauthorized: false` en `/api/bcv` | Confirmado | **Remediado** |
| `SEC-09` IDOR en `/api/auth/profile` y `/api/orders` | Confirmado | **Remediado** |
| `SEC-10` HTML injection en Resend + ausencia de cabeceras HTTP de seguridad | Confirmado | **Remediado** |
