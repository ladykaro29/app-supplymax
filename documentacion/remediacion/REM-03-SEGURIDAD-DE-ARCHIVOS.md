# REM-03 — Seguridad de Archivos y Almacenamiento Privado

## 1. Separación de Almacenamiento Público vs. Privado

| Tipo de Archivo | Ruta en Disco | Ruta HTTP | Acceso |
| :--- | :--- | :--- | :--- |
| Imágenes de catálogo de productos | `public/uploads/` | `/api/uploads/[filename]` | Lectura pública (solo raster); subida solo `files:upload_public` (`ADMIN`, `INVENTORY`) |
| Comprobantes de pago de clientes | `storage/private/receipts/` *(fuera de `public/`)* | `/api/private-files/receipts/[filename]` | Dueño de la orden/archivo, `SELLER` o `ADMIN` |
| Documentos/títulos de postulaciones | `storage/private/applications/` *(fuera de `public/`)* | `/api/private-files/applications/[filename]` | Solo `ADMIN` (`applications:read`) |

---

## 2. Validación por Contenido Real (Magic Bytes) — `src/lib/fileSecurity.ts`

* **Firmas binarias verificadas:**
  * JPEG: `FF D8 FF`
  * PNG: `89 50 4E 47 0D 0A 1A 0A`
  * WebP: `RIFF....WEBP`
  * GIF: `GIF87a` / `GIF89a`
  * HEIC / HEIF / AVIF: caja ISO BMFF `ftyp` con marca válida (`heic`, `heix`, `hevc`, `heif`, `mif1`, `msf1`, `avif`, `avis`)
  * PDF (solo en privados): `%PDF-`
* **Bloqueo explícito anti-XSS:** Se rechazan archivos con extensión `.svg`/`.svgz`, MIME `svg` o contenido inicial con `<svg`, `<script`, `<html`, `<?xml` o `javascript:`.
* **Nombres seguros:** Generación basada exclusivamente en `crypto.randomUUID()` (`generateSafeFilename`) y validación de `path.basename` + verificación de prefijo de directorio absoluto para impedir *directory traversal*.
* **Límites de tamaño y solicitudes:**
  * `/api/admin/upload`: máx. 10 imágenes × 10 MB, rate limit `20 / 15min` por usuario.
  * `/api/orders/receipt`: máx. 8 MB (imagen o PDF), rate limit `10 / 15min` por usuario.
  * `/api/applications`: máx. 8 MB (imagen o PDF), rate limit `5 / 15min` por IP.

---

## 3. Cabeceras de Seguridad en Entrega de Archivos

* **`/api/uploads/[filename]`:** Bloquea explícitamente `.svg` y extensiones fuera de `ALLOWED_PUBLIC_IMAGE_MIMES` (`403`); incluye `X-Content-Type-Options: nosniff` y `Content-Security-Policy: default-src 'none'; sandbox`.
* **`/api/private-files/[category]/[filename]`:** Exige sesión válida (`401`), verifica pertenencia/permiso (`403`), registra accesos y denegaciones en `AuditLog`, e incluye `Cache-Control: private, no-store, max-age=0`, `X-Content-Type-Options: nosniff` y `Content-Security-Policy: default-src 'none'; sandbox`.

---

## 4. Integración en Checkout y Panel de Pedidos

* En `src/app/checkout/page.tsx`, el botón de comprobante ahora utiliza un `<input type="file">` real conectado a `POST /api/orders/receipt` y envía `paymentProofUrl` validado a `POST /api/orders` (manteniendo la misma identidad visual).
* En `src/app/admin/orders/page.tsx`, el modal de detalle muestra el enlace `📄 Ver Comprobante Adjunto` apuntando a la ruta privada autenticada cuando la orden tiene `paymentProofUrl`.
