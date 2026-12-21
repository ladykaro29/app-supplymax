# REM-04 — Dependencias, TLS, Cabeceras HTTP y Configuración Docker/Git

## 1. Configuración de Git y Exclusión de Archivos Sensibles

* **`.gitignore`:** Se añadió exclusión para `/storage/private/`, `*.db-wal` y `*.db-shm` (junto con `*.db`, `*.db-journal` y `.env*`).
* **`prisma/dev.db`:** Retirado del índice de Git en la rama `fix/security-hardening` mediante `git rm --cached prisma/dev.db`. El archivo local en disco no fue alterado ni eliminado.
  * *Nota:* No se reescribió el historial de Git ni se ejecutó `force push`. Si se requiere purgar `dev.db` de commits antiguos, debe realizarse en una ventana coordinada por el responsable del repositorio junto con la rotación de contraseñas documentada en `REM-01`.
* **`.dockerignore`:** Se eliminaron las excepciones inseguras `!.env.production` y `!.env.local`, y se excluyeron explícitamente `.env*`, `*.db`, `*.db-journal`, `*.db-wal`, `*.db-shm`, `prisma/prisma`, `storage/private`, `scratch`, `documentacion` y `seed_error.txt`.

---

## 2. Endurecimiento de `Dockerfile` y `scripts/start.sh`

* **`Dockerfile`:**
  * Se eliminó `--accept-data-loss` de `prisma db push`.
  * Se crean explícitamente `/app/storage/private/receipts` y `/app/storage/private/applications` (fuera de `public/`) con propietario `nextjs:nodejs` (usuario no-root).
* **`scripts/start.sh`:**
  * Se eliminó `prisma db push --accept-data-loss`.
  * Se eliminó la creación de usuario `Admin` con contraseña hardcodeada.
  * El bootstrap inicial de administrador ahora solo ocurre si no existe ningún usuario `Admin` **y** se proveen explícitamente `BOOTSTRAP_ADMIN_EMAIL` y `BOOTSTRAP_ADMIN_PASSWORD` (hasheadas con `scrypt`).
  * `prisma/seed.ts` solo corre en arranque cuando `RUN_SEED_ON_BOOT=true`.

---

## 3. Validación TLS Estricta (`src/app/api/bcv/route.ts`)

* Se eliminaron `rejectUnauthorized: false` y `ciphers: 'DEFAULT@SECLEVEL=0'`.
* Ahora el agente HTTPS valida certificados TLS con la configuración estándar de Node.js (`rejectUnauthorized: true`).
* Si la cadena de certificados del BCV o la red fallan, el endpoint degrada de forma segura a la última tasa oficial almacenada en la tabla `Setting` (`bcv_rate` / `exchange_rate`) sin aceptar conexiones interceptadas (MITM).

---

## 4. Cabeceras HTTP de Seguridad (`next.config.ts`)

* `poweredByHeader: false` (oculta `X-Powered-By: Next.js`).
* Cabeceras globales aplicadas a `/(.*)`:
  * `X-Content-Type-Options: nosniff`
  * `X-Frame-Options: SAMEORIGIN`
  * `Referrer-Policy: strict-origin-when-cross-origin`
  * `Permissions-Policy: camera=(self), microphone=(), geolocation=()`
  * `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  * `Content-Security-Policy` compatible con Next.js 16, fuentes Google, imágenes `data:`/`blob:` y cámara móvil.

---

## 5. Registro de Auditoría (`src/lib/audit.ts`)

* Nuevo modelo `AuditLog` en Prisma/SQLite (creado también de forma idempotente en `src/lib/dbInit.ts`).
* Registra sin exponer secretos (sanitización automática de claves que coincidan con `/password|token|secret|authorization|cookie|api[-_]?key/i`):
  * `AUTH_LOGIN_SUCCESS`, `AUTH_LOGIN_FAIL`, `AUTH_LOGIN_BLOCKED`, `AUTH_LOGOUT`, `AUTH_LOGOUT_ALL`
  * `USER_REGISTERED`, `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET_COMPLETE`, `PASSWORD_CHANGED`
  * `TEAM_USER_CREATED`, `TEAM_USER_UPDATED`, `TEAM_USER_DELETED`, `STAFF_UPDATED`
  * `PRODUCT_CREATED`, `PRODUCT_UPDATED`, `PRODUCT_DELETED`
  * `ORDER_CREATED`, `ORDER_STATUS_UPDATED`, `POS_SALE_CREATED`
  * `EXPENSE_CREATED`, `EXPENSE_DELETED`, `SETTING_UPDATED`, `APPLICATION_STATUS_UPDATED`
  * `PUBLIC_IMAGE_UPLOADED`, `RECEIPT_UPLOADED`, `PRIVATE_FILE_ACCESSED`, `PRIVATE_FILE_ACCESS_DENIED`

---

## 6. Revisión de Dependencias Vulnerables (Sin Actualización Automática)

Por restricción obligatoria, **no se actualizó ninguna dependencia ni se agregaron paquetes nuevos** en `package.json` (toda la criptografía y validación de archivos usa módulos nativos de Node.js `node:crypto`).

### Diagnóstico de referencia (del log real de build en Easypanel sobre `package-lock.json`)
* Total reportado por `npm ci --include=dev`: **26 vulnerabilidades (`2 low, 13 moderate, 10 high, 1 critical`)**.
* *La consulta en red de `npm audit` quedó bloqueada/no ejecutada en esta fase para respetar la restricción de no alterar dependencias ni desplegar.*

### Propuesta compatible de actualización para una ventana planificada (post-Fase 1)
1. Ejecutar `npm audit` con acceso a red en una rama dedicada `chore/deps-security-updates` y revisar los advisories de severidad `critical` y `high`.
2. Priorizar parches *semver-compatible* (`next@16.1.x`, `eslint-config-next`, `prisma`/`@prisma/client` `6.x`, `resend` `6.x`) evitando saltos mayores no validados.
3. Re-ejecutar `npx tsc --noEmit`, `npm run build` y `node scripts/security-tests.mjs` antes de promover cualquier actualización.
