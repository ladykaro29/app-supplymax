# REM-01 — Autenticación, Sesiones Seguras y Contraseñas

## 1. Arquitectura de Sesiones (`src/lib/auth.ts`)

* **Mecanismo:** Sesiones opacas almacenadas en servidor (tabla SQLite `Session`) referenciadas por una cookie firmada con HMAC-SHA256 (`supplymax_session`).
* **Formato del token:** `<sessionId>.<random32BytesBase64Url>.<hmacSha256Signature>`.
* **Almacenamiento en BD:** Nunca se guarda el token en claro; únicamente su hash SHA-256 (`Session.tokenHash`).
* **Atributos de cookie:**
  * `HttpOnly: true` (inaccesible desde JavaScript, mitiga robo por XSS).
  * `SameSite: 'lax'` (protección CSRF para mutaciones de navegador).
  * `Secure: true` en HTTPS/producción (configurable con `COOKIE_SECURE`).
  * `Path: '/'`, expiración de 7 días (`SESSION_TTL_SECONDS`).
* **Revocación y expiración:**
  * `POST /api/auth/logout` marca `revokedAt = now()` en BD y limpia la cookie (soporta `allSessions: true`).
  * `getCurrentSession()` verifica firma en tiempo constante (`timingSafeEqual`), existencia en BD, `revokedAt === null`, `expiresAt > now` y `user.status === 'Active'`.
  * Al cambiar rol o estado desde `/api/admin/team` o `/api/admin/staff`, o al restablecer/cambiar contraseña, se ejecutan `revokeAllUserSessions()`.
* **Eliminación de `localStorage` como mecanismo de seguridad:**
  * `src/context/AppContext.tsx` ya no lee ni escribe `supplymax_user`. Al cargar la aplicación, consulta `GET /api/auth/me` con `credentials: 'same-origin'` y elimina cualquier residuo legado de `localStorage.supplymax_user`.
* **Next.js 16 `src/proxy.ts`:**
  * Primera línea de defensa para `/admin/:path*`, `/dashboard/:path*`, `/profile/:path*` redirigiendo a `/login?next=<ruta>` si no existe estructura de cookie válida. La verificación criptográfica, de BD, revocación y rol ocurre siempre en servidor en cada API route y en el layout administrativo.

---

## 2. Seguridad de Contraseñas (`src/lib/password.ts`)

* **Algoritmo:** `scrypt` nativo de `node:crypto` (cero dependencias externas adicionales).
* **Parámetros:** `N = 16384`, `r = 8`, `p = 1`, `keylen = 64`, `salt = 16 bytes` aleatorios criptográficos (`crypto.randomBytes`).
* **Formato almacenado:** `scrypt$16384$8$1$<saltHex>$<derivedHex>`.
* **Comparación:** `crypto.timingSafeEqual` en tiempo constante (incluyendo comparación de contraseñas legadas durante la transición).
* **Política de fortaleza:** mínimo 8 caracteres, máximo 128, al menos una letra y un número (`validatePasswordStrength`).
* **Eliminación de credenciales maestras y backdoors:**
  * Se eliminó `ADMIN_FALLBACK` y contraseñas maestras hardcodeadas de `src/app/api/auth/login/route.ts`.
  * Se eliminó el bloque de contraseña hardcodeada en `scripts/start.sh` (reemplazado por bootstrap opcional vía `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` hasheados con `scrypt`).
  * `prisma/seed.ts` ya no contiene contraseñas ni sobrescribe contraseñas rotadas de usuarios existentes.
  * `scripts/test_login.js` ahora lee `TEST_EMAIL` y `TEST_PASSWORD` desde variables de entorno.

---

## 3. Migración Segura de Cuentas Existentes

1. **Migración transparente en login:** Si una cuenta existente aún tiene contraseña en texto plano, `verifyPassword` valida en tiempo constante y `POST /api/auth/login` la actualiza inmediatamente a hash `scrypt$` en BD.
2. **Migración batch recomendada (`scripts/migrate_passwords.ts`):**
   ```sh
   # Siempre realizar respaldo de dev.db ANTES de ejecutar
   DATABASE_URL="file:/app/prisma/dev.db" npx tsx scripts/migrate_passwords.ts
   ```
   El script nunca imprime contraseñas; únicamente reporta `total`, `migrated` y `alreadyHashed`.

---

## 4. Restablecimiento y Cambio de Contraseña

* **`POST /api/auth/password-reset/request`:** Rate limit (`5/15min`), genera token de 32 bytes, guarda solo SHA-256 en `VerificationToken` (TTL 30 min), envía correo vía Resend si `RESEND_API_KEY` existe y devuelve respuesta genérica `200` (anti-enumeración).
* **`POST /api/auth/password-reset/confirm`:** Rate limit (`10/15min`), valida hash y expiración, exige fortaleza de contraseña, actualiza con `scrypt`, borra tokens del usuario y **revoca todas las sesiones activas**.
* **`POST /api/auth/change-password`:** Requiere sesión válida, verifica contraseña actual, actualiza con `scrypt` y revoca todas las demás sesiones activas.
* **UI en `/login`:** Se activaron los flujos "¿Olvidaste tu contraseña?" y el enlace `<Link href="/register">Crear Cuenta</Link>`.

---

## 5. Credenciales que Deben Ser Rotadas por el Responsable

Por haber existido previamente en el repositorio, en `prisma/dev.db` o en capturas compartidas, el responsable del sistema debe rotar antes de desplegar:

1. **Contraseña de la cuenta `Admin`** (`admin@supplymax.app`).
2. **Contraseña de la cuenta `Coach` semilla** (`coach@supplymax.com`).
3. **Contraseña de la cuenta `Influencer` semilla** (`influencer@supplymax.com`).
4. **Clave de API de Gemini** (`GEMINI_API_KEY`, visible parcialmente en captura compartida) y generar un nuevo `SESSION_SECRET` aleatorio de mínimo 32 caracteres.
5. **Revisar y rotar `RESEND_API_KEY`** si fue expuesta fuera del entorno local seguro.
