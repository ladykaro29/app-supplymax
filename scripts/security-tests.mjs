import { spawn, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const ROOT = process.cwd();
const TEST_DB_FILE = path.join(ROOT, 'prisma', 'test-security.db');
const TEST_DB_URL = 'file:./test-security.db';
const TEST_DB_URL_RUNTIME = `file:${TEST_DB_FILE.replace(/\\/g, '/')}`;
const PORT = 3099;
const BASE = `http://127.0.0.1:${PORT}`;
const TEST_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

// Valid minimal 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

const SVG_XSS = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
const FAKE_PNG = Buffer.from('not a real png file at all', 'utf8');

function hashScrypt(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, Buffer.from(salt, 'hex'), 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$16384$8$1$${salt}$${derived.toString('hex')}`;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

function extractCookie(setCookieHeader, name) {
  if (!setCookieHeader) return null;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    if (raw.startsWith(`${name}=`)) {
      return raw.split(';')[0];
    }
  }
  return null;
}

const results = [];
function record(name, status, detail = '') {
  results.push({ name, status, detail });
  const badge = status === 'PASS' ? '✅ PASS' : status === 'FAIL' ? '❌ FAIL' : `⚠️ ${status}`;
  console.log(`${badge} | ${name}${detail ? ` — ${detail}` : ''}`);
}

function assert(cond, name, detail = '') {
  record(name, cond ? 'PASS' : 'FAIL', detail);
}

async function waitForServer(timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/settings`);
      if (res.status < 500) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function httpLogin(email, password, forwardedIp) {
  const headers = { 'Content-Type': 'application/json' };
  if (forwardedIp) headers['x-forwarded-for'] = forwardedIp;
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, password }),
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie');
  const cookie = extractCookie(setCookie, 'supplymax_session');
  const rawSetCookie = Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie || '');
  const body = await res.json().catch(() => null);
  return { res, cookie, rawSetCookie, body };
}

async function run() {
  let serverProc = null;
  const createdFiles = [];
  let prisma = null;

  try {
    // 1. Clean any prior isolated test DB
    for (const ext of ['', '-journal', '-wal', '-shm']) {
      const f = `${TEST_DB_FILE}${ext}`;
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }

    // 2. Push schema cleanly to isolated test DB (NO --accept-data-loss)
    execSync('npx prisma db push', {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: TEST_DB_URL },
      stdio: 'pipe',
    });
    record('Setup: Isolated DB created with prisma db push (no --accept-data-loss)', 'PASS');

    // 3. Seed isolated test users + product + settings
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL_RUNTIME } } });

    const testPwd = 'TestPass2026!';
    const adminUser = await prisma.user.create({
      data: { name: 'Admin Test', email: 'admin.test@local.test', password: hashScrypt(testPwd), role_id: 'Admin', status: 'Active' },
    });
    const sellerUser = await prisma.user.create({
      data: { name: 'Seller Test', email: 'seller.test@local.test', password: hashScrypt(testPwd), role_id: 'Vendedor', status: 'Active' },
    });
    const invUser = await prisma.user.create({
      data: { name: 'Inventory Test', email: 'inv.test@local.test', password: hashScrypt(testPwd), role_id: 'Administrador de inventarios', status: 'Active' },
    });
    const customerA = await prisma.user.create({
      data: { name: 'Customer A', email: 'custa.test@local.test', password: hashScrypt(testPwd), role_id: 'User', status: 'Active' },
    });
    const customerB = await prisma.user.create({
      data: { name: 'Customer B', email: 'custb.test@local.test', password: hashScrypt(testPwd), role_id: 'User', status: 'Active' },
    });
    const coachUser = await prisma.user.create({
      data: { name: 'Coach Test', email: 'coach.test@local.test', password: hashScrypt(testPwd), role_id: 'Coach', status: 'Active' },
    });
    const affiliateUser = await prisma.user.create({
      data: { name: 'Affiliate Test', email: 'aff.test@local.test', password: hashScrypt(testPwd), role_id: 'Influencer', status: 'Active', affiliate_code: 'TESTAFF5' },
    });
    const legacyUser = await prisma.user.create({
      data: { name: 'Legacy Plaintext', email: 'legacy.test@local.test', password: 'LegacyPlainPassword1', role_id: 'User', status: 'Active' },
    });

    const prod = await prisma.product.create({
      data: { name: 'Test Whey', category: 'Proteínas', price: 50, purchasePrice: 30, image: '/protein.png', description: 'Producto de prueba', stock: 10 },
    });

    await prisma.setting.create({ data: { key: 'exchange_rate', value: '65.00' } });

    const orderB = await prisma.order.create({
      data: {
        userId: customerB.id,
        total: 50,
        status: 'PENDIENTE',
        customerName: 'Customer B',
        items: { create: [{ productId: prod.id, quantity: 1, price: 50 }] },
      },
    });

    // 4. Start isolated Next.js production server on port 3099
    const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
    serverProc = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DATABASE_URL: TEST_DB_URL_RUNTIME,
        SESSION_SECRET: TEST_SESSION_SECRET,
        COOKIE_SECURE: 'false',
      },
      stdio: 'pipe',
    });

    const ready = await waitForServer(25000);
    if (!ready) {
      throw new Error('Test server failed to start on port ' + PORT);
    }
    record('Setup: Isolated Next.js production server started', 'PASS', BASE);

    // 5. Public catalog & security headers
    const homeRes = await fetch(`${BASE}/`);
    assert(homeRes.status === 200, 'Public catalog home (/) returns 200', `status=${homeRes.status}`);
    assert(homeRes.headers.get('x-content-type-options') === 'nosniff', 'Security header X-Content-Type-Options: nosniff');
    assert(homeRes.headers.get('x-frame-options') === 'SAMEORIGIN', 'Security header X-Frame-Options: SAMEORIGIN');
    assert(Boolean(homeRes.headers.get('content-security-policy')), 'Security header Content-Security-Policy present');
    assert(!homeRes.headers.get('x-powered-by'), 'X-Powered-By header disabled');

    for (const pubPath of ['/catalog', '/suplementos', '/ropa']) {
      const r = await fetch(`${BASE}${pubPath}`);
      assert(r.status === 200, `Public route ${pubPath} returns 200`, `status=${r.status}`);
    }

    // 6. Proxy redirect without cookie
    const proxyRes = await fetch(`${BASE}/admin`, { redirect: 'manual' });
    assert([302, 303, 307, 308].includes(proxyRes.status), 'Proxy redirects unauthenticated /admin to /login', `status=${proxyRes.status}`);

    // 7. Unauthenticated 401 checks on ALL protected API routes
    const privateEndpoints = [
      ['GET', '/api/auth/me'],
      ['GET', '/api/auth/profile'],
      ['PUT', '/api/auth/profile'],
      ['GET', '/api/orders'],
      ['POST', '/api/orders'],
      ['POST', '/api/orders/receipt'],
      ['GET', '/api/admin/products'],
      ['POST', '/api/admin/products'],
      ['GET', '/api/admin/orders'],
      ['PATCH', '/api/admin/orders'],
      ['PATCH', `/api/admin/orders/${orderB.id}`],
      ['POST', '/api/admin/pos'],
      ['GET', '/api/admin/expenses'],
      ['GET', '/api/admin/stats'],
      ['GET', '/api/admin/reminders'],
      ['GET', '/api/admin/staff'],
      ['GET', '/api/admin/team'],
      ['POST', '/api/admin/upload'],
      ['GET', '/api/applications'],
      ['PATCH', '/api/applications/update'],
      ['POST', '/api/settings'],
      ['POST', '/api/ai/product-helper'],
      ['POST', '/api/ai/admin-analyst'],
      ['GET', '/api/private-files/receipts/dummy.png'],
    ];

    let all401 = true;
    const failed401 = [];
    for (const [method, ep] of privateEndpoints) {
      const r = await fetch(`${BASE}${ep}`, { method });
      if (r.status !== 401) {
        all401 = false;
        failed401.push(`${method} ${ep}=${r.status}`);
      }
    }
    assert(all401, 'All 24 private API endpoints return 401 without session', failed401.length ? failed401.join(', ') : '24/24 returned 401');

    // 8. Registration: weak password blocked & role escalation ignored + scrypt stored
    const weakReg = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Weak', email: 'weak@local.test', password: '123' }),
    });
    assert(weakReg.status === 400, 'Registration rejects weak password', `status=${weakReg.status}`);

    const escReg = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Escalate Attempt',
        email: 'esc@local.test',
        password: 'StrongPassword9',
        role_id: 'Admin',
        status: 'Suspended',
      }),
    });
    const escBody = await escReg.json();
    const escDb = await prisma.user.findUnique({ where: { email: 'esc@local.test' } });
    assert(
      escReg.status === 201 && escBody.role_id === 'User' && escDb?.role_id === 'User' && escDb?.password?.startsWith('scrypt$'),
      'Public register blocks role escalation to Admin & stores scrypt hash',
      `status=${escReg.status}, role=${escDb?.role_id}, hashed=${escDb?.password?.startsWith('scrypt$')}`
    );

    // 9. Login, HttpOnly cookie attributes, legacy transparent migration
    const adminLogin = await httpLogin('admin.test@local.test', testPwd);
    assert(adminLogin.res.status === 200 && Boolean(adminLogin.cookie), 'Admin login succeeds and sets session cookie');
    assert(/httponly/i.test(adminLogin.rawSetCookie) && /samesite=lax/i.test(adminLogin.rawSetCookie), 'Session cookie includes HttpOnly and SameSite=Lax');

    const badLogin = await httpLogin('admin.test@local.test', 'WrongPass123');
    assert(badLogin.res.status === 401, 'Invalid password returns 401');

    const hardcodedAttempt = await httpLogin('admin@supplymax.app', '123Suppli');
    assert(hardcodedAttempt.res.status === 401, 'Removed hardcoded admin fallback rejects login');

    const legacyLogin = await httpLogin('legacy.test@local.test', 'LegacyPlainPassword1');
    const legacyAfter = await prisma.user.findUnique({ where: { id: legacyUser.id } });
    assert(
      legacyLogin.res.status === 200 && legacyAfter?.password?.startsWith('scrypt$'),
      'Legacy plaintext password migrates transparently to scrypt on login'
    );

    const sellerLogin = await httpLogin('seller.test@local.test', testPwd);
    const invLogin = await httpLogin('inv.test@local.test', testPwd);
    const custALogin = await httpLogin('custa.test@local.test', testPwd);
    const custBLogin = await httpLogin('custb.test@local.test', testPwd);
    const coachLogin = await httpLogin('coach.test@local.test', testPwd);
    const affLogin = await httpLogin('aff.test@local.test', testPwd);

    assert(
      sellerLogin.cookie && invLogin.cookie && custALogin.cookie && custBLogin.cookie && coachLogin.cookie && affLogin.cookie,
      'All 6 role test accounts authenticate with server sessions'
    );

    // 10. RBAC Matrix checks
    const adminStats = await fetch(`${BASE}/api/admin/stats`, { headers: { Cookie: adminLogin.cookie } });
    assert(adminStats.status === 200, 'ADMIN can access /api/admin/stats (200)');

    const adminProducts = await fetch(`${BASE}/api/admin/products`, { headers: { Cookie: adminLogin.cookie } });
    assert(adminProducts.status === 200, 'ADMIN can access /api/admin/products (200)');

    const sellerPosOrders = await fetch(`${BASE}/api/admin/orders`, { headers: { Cookie: sellerLogin.cookie } });
    assert(sellerPosOrders.status === 200, 'SELLER can read orders (200)');

    const sellerTeam = await fetch(`${BASE}/api/admin/team`, { headers: { Cookie: sellerLogin.cookie } });
    assert(sellerTeam.status === 403, 'SELLER blocked from /api/admin/team (403)');

    const sellerFinance = await fetch(`${BASE}/api/admin/expenses`, { headers: { Cookie: sellerLogin.cookie } });
    assert(sellerFinance.status === 403, 'SELLER blocked from /api/admin/expenses (403)');

    const sellerSettings = await fetch(`${BASE}/api/settings`, {
      method: 'POST',
      headers: { Cookie: sellerLogin.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'exchange_rate', value: '99' }),
    });
    assert(sellerSettings.status === 403, 'SELLER blocked from modifying settings (403)');

    const invProducts = await fetch(`${BASE}/api/admin/products`, { headers: { Cookie: invLogin.cookie } });
    assert(invProducts.status === 200, 'INVENTORY can access /api/admin/products (200)');

    const invOrders = await fetch(`${BASE}/api/admin/orders`, { headers: { Cookie: invLogin.cookie } });
    assert(invOrders.status === 403, 'INVENTORY blocked from /api/admin/orders (403)');

    const invPos = await fetch(`${BASE}/api/admin/pos`, {
      method: 'POST',
      headers: { Cookie: invLogin.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert(invPos.status === 403, 'INVENTORY blocked from /api/admin/pos (403)');

    const custAdmin = await fetch(`${BASE}/api/admin/stats`, { headers: { Cookie: custALogin.cookie } });
    assert(custAdmin.status === 403, 'CUSTOMER blocked from /api/admin/stats (403)');

    const coachAdmin = await fetch(`${BASE}/api/admin/products`, { headers: { Cookie: coachLogin.cookie } });
    assert(coachAdmin.status === 403, 'COACH blocked from /api/admin/products (403)');

    const affTeam = await fetch(`${BASE}/api/admin/team`, { headers: { Cookie: affLogin.cookie } });
    assert(affTeam.status === 403, 'AFFILIATE blocked from /api/admin/team (403)');

    // 11. Anti-IDOR checks
    const idorProfile = await fetch(`${BASE}/api/auth/profile?userId=${customerB.id}`, {
      headers: { Cookie: custALogin.cookie },
    });
    assert(idorProfile.status === 403, 'IDOR: Customer A cannot read Customer B profile (403)');

    const idorOrders = await fetch(`${BASE}/api/orders?userId=${customerB.id}`, {
      headers: { Cookie: custALogin.cookie },
    });
    assert(idorOrders.status === 403, 'IDOR: Customer A cannot read Customer B orders (403)');

    const selfProfile = await fetch(`${BASE}/api/auth/profile`, { headers: { Cookie: custALogin.cookie } });
    const selfProfileJson = await selfProfile.json();
    assert(selfProfile.status === 200 && selfProfileJson.id === customerA.id && !selfProfileJson.password, 'Customer A can read own profile without password field');

    // 12. File security: block SVG, block spoofed PNG, allow valid PNG, protect private receipts
    const svgForm = new FormData();
    svgForm.append('file', new Blob([SVG_XSS], { type: 'image/svg+xml' }), 'evil.svg');
    const svgUpload = await fetch(`${BASE}/api/admin/upload`, {
      method: 'POST',
      headers: { Cookie: adminLogin.cookie },
      body: svgForm,
    });
    assert(svgUpload.status === 400, 'Public upload blocks SVG XSS file (400)');

    const spoofForm = new FormData();
    spoofForm.append('file', new Blob([FAKE_PNG], { type: 'image/png' }), 'spoof.png');
    const spoofUpload = await fetch(`${BASE}/api/admin/upload`, {
      method: 'POST',
      headers: { Cookie: adminLogin.cookie },
      body: spoofForm,
    });
    assert(spoofUpload.status === 400, 'Public upload blocks spoofed PNG by magic bytes (400)');

    const validPubForm = new FormData();
    validPubForm.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'ok.png');
    const validPubUpload = await fetch(`${BASE}/api/admin/upload`, {
      method: 'POST',
      headers: { Cookie: invLogin.cookie },
      body: validPubForm,
    });
    const validPubJson = await validPubUpload.json();
    if (validPubJson?.url) {
      createdFiles.push(path.join(ROOT, 'public', 'uploads', path.basename(validPubJson.url)));
    }
    assert(validPubUpload.status === 200 && validPubJson?.url?.startsWith('/api/uploads/product_'), 'INVENTORY can upload valid PNG with safe UUID name (200)');

    const custPubUpload = await fetch(`${BASE}/api/admin/upload`, {
      method: 'POST',
      headers: { Cookie: custALogin.cookie },
      body: validPubForm,
    });
    assert(custPubUpload.status === 403, 'CUSTOMER blocked from public product upload (403)');

    // Private receipt upload & authorization matrix
    const receiptForm = new FormData();
    receiptForm.append('receipt', new Blob([TINY_PNG], { type: 'image/png' }), 'comprobante.png');
    const receiptUpload = await fetch(`${BASE}/api/orders/receipt`, {
      method: 'POST',
      headers: { Cookie: custALogin.cookie },
      body: receiptForm,
    });
    const receiptJson = await receiptUpload.json();
    const receiptUrl = receiptJson?.url;
    if (receiptUrl) {
      createdFiles.push(path.join(ROOT, 'storage', 'private', 'receipts', path.basename(receiptUrl)));
    }
    assert(
      receiptUpload.status === 200 &&
        receiptUrl?.startsWith('/api/private-files/receipts/') &&
        Boolean(receiptJson?.verification?.status),
      'Customer A uploads valid private receipt & receives AI verification object (200)',
      `aiStatus=${receiptJson?.verification?.status}`
    );

    // Order creation with private paymentProofUrl (Telegram/Gemini unconfigured degrades gracefully)
    const createOrderRes = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: { Cookie: custALogin.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: prod.id, name: prod.name, price: prod.price, quantity: 1 }],
        total: 50,
        totalVes: 3250,
        bcvRate: 65,
        paymentRef: 'TEST-998877',
        paymentProofUrl: receiptUrl,
        aiVerification: receiptJson?.verification,
      }),
    });
    const createdOrderJson = await createOrderRes.json().catch(() => null);
    assert(
      createOrderRes.status === 200 && createdOrderJson?.paymentProofUrl === receiptUrl,
      'Order creation accepts owned private receipt & handles unconfigured Telegram gracefully (200)'
    );

    const receiptOwnerRead = await fetch(`${BASE}${receiptUrl}`, { headers: { Cookie: custALogin.cookie } });
    assert(receiptOwnerRead.status === 200 && receiptOwnerRead.headers.get('cache-control')?.includes('private'), 'Owner Customer A can read own private receipt (200, Cache-Control: private)');

    const receiptOtherRead = await fetch(`${BASE}${receiptUrl}`, { headers: { Cookie: custBLogin.cookie } });
    assert(receiptOtherRead.status === 403, 'IDOR: Customer B blocked from Customer A receipt (403)');

    const receiptAdminRead = await fetch(`${BASE}${receiptUrl}`, { headers: { Cookie: adminLogin.cookie } });
    assert(receiptAdminRead.status === 200, 'ADMIN can read private receipt for verification (200)');

    const receiptAnonRead = await fetch(`${BASE}${receiptUrl}`);
    assert(receiptAnonRead.status === 401, 'Anonymous user blocked from private receipt (401)');

    // SVG read blocked on /api/uploads/
    const svgReadRes = await fetch(`${BASE}/api/uploads/evil.svg`);
    assert(svgReadRes.status === 403, 'GET /api/uploads/*.svg explicitly blocked (403)');

    // 13. Logout & session revocation
    const logoutRes = await fetch(`${BASE}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: coachLogin.cookie },
    });
    const afterLogoutMe = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: coachLogin.cookie } });
    assert(logoutRes.status === 200 && afterLogoutMe.status === 401, 'Logout revokes session immediately (subsequent /me -> 401)');

    // 14. Session expiration test
    await prisma.session.updateMany({
      where: { userId: affiliateUser.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredMe = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: affLogin.cookie } });
    assert(expiredMe.status === 401, 'Expired session is rejected by server (/me -> 401)');

    // 15. Password reset flow invalidates prior sessions
    const resetRaw = crypto.randomBytes(32).toString('base64url');
    await prisma.verificationToken.create({
      data: {
        email: customerB.email,
        token: sha256(resetRaw),
        expires: new Date(Date.now() + 30 * 60_000),
      },
    });
    const confirmReset = await fetch(`${BASE}/api/auth/password-reset/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetRaw, newPassword: 'NewStrongPassword8' }),
    });
    const custBOldSessionMe = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: custBLogin.cookie } });
    const custBNewLogin = await httpLogin('custb.test@local.test', 'NewStrongPassword8', '10.0.0.2');
    assert(
      confirmReset.status === 200 && custBOldSessionMe.status === 401 && custBNewLogin.res.status === 200,
      'Password reset updates password with scrypt, revokes old sessions & allows login with new password',
      `confirm=${confirmReset.status}, oldMe=${custBOldSessionMe.status}, newLogin=${custBNewLogin.res.status}`
    );

    // Rate-limit verification: 11th login on default IP returns 429
    const rlAttempt = await httpLogin('admin.test@local.test', 'WrongPass123');
    assert(rlAttempt.res.status === 429, 'Rate limiter blocks excessive login attempts (429)', `status=${rlAttempt.res.status}`);

    // 16. Audit logs created
    const auditCount = await prisma.auditLog.count();
    assert(auditCount > 0, 'AuditLog records sensitive operations', `count=${auditCount}`);

    // 17. Check clean summary
    const passed = results.filter((r) => r.status === 'PASS').length;
    const failed = results.filter((r) => r.status === 'FAIL').length;
    console.log(`\n=== SUMMARY: ${passed} PASS, ${failed} FAIL, ${results.length} TOTAL ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (serverProc) {
      serverProc.kill('SIGTERM');
    }
    if (prisma) {
      await prisma.$disconnect().catch(() => {});
    }
    // Remove created test upload files
    for (const f of createdFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
    // Give Windows a brief moment to release SQLite file locks before deleting isolated DB
    await new Promise((r) => setTimeout(r, 800));
    for (const ext of ['', '-journal', '-wal', '-shm']) {
      const f = `${TEST_DB_FILE}${ext}`;
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
  }
}

run().catch((err) => {
  console.error('SECURITY TEST RUNNER ERROR:', err);
  process.exit(1);
});
