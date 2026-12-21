# REM-05 — Resultados de Pruebas (Entorno Aislado)

**Fecha:** 2026-12-20  
**Rama:** `fix/security-hardening`  
**Base de datos usada:** `prisma/test-security.db` (SQLite aislado, creado y eliminado automáticamente; `prisma/dev.db` intacto)  
**Servidor de prueba:** `next start -p 3099 -H 127.0.0.1` sobre el build de producción local

---

## 1. Resumen de Ejecución

| Suite / Verificación | Estado | Resultado Exacto |
| :--- | :---: | :--- |
| TypeScript (`npx tsc --noEmit`) | **PASS** | Código `0` — `0` errores |
| Build de producción (`npm run build`, Next.js 16.1.6 Turbopack) | **PASS** | Código `0` — `26/26` páginas estáticas, `ƒ Proxy (Middleware)` activo |
| Suite automatizada de seguridad (`node scripts/security-tests.mjs`) | **PASS** | **50 PASS, 0 FAIL, 50 TOTAL** (código `0`) |
| ESLint (`npm run lint`) | **FAIL** *(deuda heredada)* | `190` problemas (`140` errores, `50` warnings) — bajó desde `215` (`163` errores) en la auditoría inicial; deuda principal por `@typescript-eslint/no-explicit-any` y `scratch/` |
| Revisión en red de `npm audit` | **NOT TESTED** | No se ejecutaron actualizaciones ni auditoría destructiva; referencia base: 26 vulnerabilidades del build de producción |
| Prueba real de envío de correo Resend (password reset) | **BLOCKED** | Entorno aislado sin envío SMTP/Resend real para no contactar destinatarios reales; flujo token + BD + revocación sí probado (`PASS`) |
| Prueba TLS en vivo contra `https://www.bcv.org.ve/` | **NOT TESTED** | Validación TLS verificada en código (`rejectUnauthorized: true`); requiere prueba en contenedor Easypanel al desplegar |
| Prueba UI interactiva en navegador (E2E Playwright) | **NOT TESTED** | Pendiente para fase de QA/E2E (solo validado vía HTTP/Proxy/API) |

---

## 2. Detalle de la Suite Automatizada (`scripts/security-tests.mjs` — 50/50 PASS)

1. **Setup y Aislamiento (2/2 PASS)**
   * BD aislada creada con `prisma db push` (sin `--accept-data-loss`).
   * Servidor Next.js de producción iniciado en `127.0.0.1:3099`.
2. **Regresión de Catálogo Público y Cabeceras HTTP (8/8 PASS)**
   * `/`, `/catalog`, `/suplementos`, `/ropa` → `200`.
   * `X-Content-Type-Options: nosniff` presente.
   * `X-Frame-Options: SAMEORIGIN` presente.
   * `Content-Security-Policy` presente.
   * `X-Powered-By` deshabilitado.
3. **Proxy y Protección Sin Sesión (2/2 PASS)**
   * `src/proxy.ts` redirige `/admin` sin cookie a `/login` (`307`).
   * **24 / 24** endpoints privados devuelven `401` sin sesión (`/api/auth/me`, `/api/auth/profile` GET/PUT, `/api/orders` GET/POST, `/api/orders/receipt`, `/api/admin/*`, `/api/applications` GET, `/api/applications/update`, `/api/settings` POST, `/api/ai/product-helper`, `/api/ai/admin-analyst`, `/api/private-files/receipts/dummy.png`).
4. **Registro, Login, Contraseñas y Migración Legada (8/8 PASS)**
   * Contraseña débil rechazada (`400`).
   * Auto-registro con `role_id: "Admin"` bloqueado → creado como `User` con hash `scrypt$` (`201`).
   * Login admin emite cookie con `HttpOnly` y `SameSite=Lax`.
   * Contraseña inválida → `401`.
   * Backdoor hardcodeado anterior (`admin@supplymax.app` / credencial vieja) → `401`.
   * Contraseña legada en texto plano migra transparentemente a `scrypt$` en login (`200`).
   * Los 6 roles de prueba (`Admin`, `Vendedor`, `Administrador de inventarios`, `User`, `Coach`, `Influencer`) autentican correctamente con sesión de servidor.
5. **Matriz RBAC (12/12 PASS)**
   * `ADMIN`: `/api/admin/stats` (`200`), `/api/admin/products` (`200`).
   * `SELLER`: `/api/admin/orders` (`200`), `/api/admin/team` (`403`), `/api/admin/expenses` (`403`), `POST /api/settings` (`403`).
   * `INVENTORY`: `/api/admin/products` (`200`), `/api/admin/orders` (`403`), `POST /api/admin/pos` (`403`).
   * `CUSTOMER`: `/api/admin/stats` (`403`).
   * `COACH`: `/api/admin/products` (`403`).
   * `AFFILIATE`: `/api/admin/team` (`403`).
6. **Anti-IDOR (3/3 PASS)**
   * Cliente A → perfil de Cliente B (`403`).
   * Cliente A → pedidos de Cliente B (`403`).
   * Cliente A → perfil propio (`200`, sin campo `password`).
7. **Seguridad de Archivos Públicos y Privados (10/10 PASS)**
   * Subida pública bloquea `.svg` XSS (`400`) y PNG falsificado por magic bytes (`400`).
   * `INVENTORY` sube PNG válido y recibe nombre UUID seguro (`200`).
   * `CUSTOMER` bloqueado de subida pública (`403`).
   * Cliente A sube comprobante privado (`200`, `/api/private-files/receipts/...`).
   * Acceso al comprobante: Dueño Cliente A (`200`, `Cache-Control: private`), Cliente B (`403`), `ADMIN` (`200`), Anónimo (`401`).
   * `GET /api/uploads/evil.svg` bloqueado (`403`).
8. **Revocación, Expiración, Reset, Rate Limit y Auditoría (5/5 PASS)**
   * Logout revoca sesión inmediatamente (`/api/auth/me` → `401`).
   * Sesión expirada rechazada (`/api/auth/me` → `401`).
   * Password reset actualiza a `scrypt$`, revoca sesión anterior (`401`) y permite login con nueva contraseña (`200`).
   * Rate limiter bloquea el intento 11 de login (`429`).
   * `AuditLog` registró 19 operaciones sensibles durante la corrida.

*(Nota sobre el primer intento: en la primera corrida `48/49` pasaron y el test de login tras reset recibió `429` porque la misma IP `127.0.0.1` ya había consumido los 10 logins de prueba permitidos por ventana de 15 minutos; se ajustó el test para simular una IP distinta en ese login y se añadió una aserción explícita confirmando el `429` del rate limiter).*
