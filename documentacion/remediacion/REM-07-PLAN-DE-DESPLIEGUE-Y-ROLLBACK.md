# REM-07 — Plan de Despliegue Seguro y Rollback

> **Estado actual:** Los cambios están únicamente en la rama local `fix/security-hardening`. **No se ha ejecutado despliegue ni `git push`.**

---

## 1. Prerrequisitos Obligatorios Antes de Desplegar

1. **Respaldo completo** de `prisma/dev.db`, `prisma/expenses.json` y `public/uploads/` (ver comandos en `REM-00`).
2. **Variables de entorno en Easypanel:**
   * `SESSION_SECRET`: cadena aleatoria criptográfica de **>= 32 caracteres** (ej. `openssl rand -hex 32`).
   * `GEMINI_API_KEY`: clave **rotada** (ver advertencia en `REM-01`).
   * `RESEND_API_KEY`: verificar vigencia o rotar si estuvo expuesta.
   * `NEXT_PUBLIC_SITE_URL=https://www.supplymax.app`
   * *(Opcional solo si no existe ningún Admin)* `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`.
3. **Volúmenes persistentes en Easypanel:** Confirmar que estén montados tanto `/app/prisma`, `/app/public/uploads` como **`/app/storage/private`** para no perder comprobantes ni títulos entre reinicios.
4. **Migración de contraseñas existentes:** Una vez iniciado el contenedor (con respaldo previo), ejecutar:
   ```sh
   DATABASE_URL="file:/app/prisma/dev.db" npx tsx scripts/migrate_passwords.ts
   ```
5. **Rotar contraseñas** de cuentas semilla (`admin@supplymax.app`, `coach@supplymax.com`, `influencer@supplymax.com`) desde el flujo de cambio/reset de contraseña.
6. **Validar conectividad TLS con BCV:** Confirmar en los logs tras el arranque que `/api/bcv` consulta sin error de certificado; si el certificado intermedio del BCV falla en Alpine, instalar el CA correspondiente en vez de reintroducir `rejectUnauthorized: false`.

---

## 2. Secuencia de Despliegue (Cuando Sea Autorizado)

1. Revisar y fusionar `fix/security-hardening` → `main` mediante Pull Request (sin force push).
2. Confirmar que el build Docker pasa limpio en Easypanel.
3. Verificar smoke tests post-despliegue:
   * `/`, `/catalog`, `/suplementos`, `/ropa` → `200`.
   * `/api/admin/stats` sin sesión → `401`.
   * Login admin → cookie `HttpOnly; Secure; SameSite=Lax`, acceso correcto a `/admin`, `/admin/orders`, `/admin/pos`, `/admin/edit-products`.
   * Subida y lectura de comprobante privado en checkout/admin.
   * `GET /api/uploads/test.svg` → `403`.
4. Monitorear tabla `AuditLog` y logs del contenedor durante las primeras 24 horas.

---

## 3. Plan de Rollback

Como todos los cambios en el esquema de base de datos son **100% aditivos** (`Session`, `AuditLog`, `Order.paymentProofUrl`), el rollback es rápido y no destructive:

1. **Rollback de código / contenedor (inmediato):**
   * En Easypanel, redeployar el commit previo de `main` (`266a9ce`).
   * Las tablas nuevas `Session`/`AuditLog` y la columna opcional `Order.paymentProofUrl` no interfieren con la versión anterior.
2. **Rollback de base de datos (solo si es estrictamente necesario):**
   * Si se ejecutó `scripts/migrate_passwords.ts`, las contraseñas ya estarán en `scrypt$` (incompatibles con el login antiguo en texto plano). En ese caso, restaurar `dev.db` desde el respaldo tomado en el paso 1 de prerrequisitos:
     ```sh
     cp "$BACKUP_DIR/dev.db" /app/prisma/dev.db
     chown nextjs:nodejs /app/prisma/dev.db
     ```
   * **Importante:** Restaurar `dev.db` revertiría también pedidos creados después del respaldo; evaluar siempre si es preferible corregir hacia adelante (roll-forward) antes de restaurar BD.
3. **Verificación post-rollback:** Comprobar disponibilidad de `/`, `/catalog` y acceso administrativo antes de reabrir tráfico.

---

## 4. Próxima Fase (No Iniciada — Requiere Autorización)

Una vez aprobada y desplegada esta **Fase 0 + Fase 1**, se recomienda proceder con la **Fase 2 — Integridad Financiera y E-Commerce**:
* Recálculo 100% en servidor de precios, descuentos de cupones/Coach y tasa BCV en `POST /api/orders`.
* Validación estricta de stock suficiente y devolución automática al cancelar pedidos.
* Acreditación de comisiones/tokens únicamente al verificar pago (`VERIFICADO`) y reverso al cancelar; unificar fórmula de factor `100x` y porcentajes entre módulos.
* Migrar `prisma/expenses.json` a modelo `Expense` en Prisma y corregir el cálculo de utilidades netas (deduciendo COGS real y excluyendo órdenes `PENDIENTE`).
