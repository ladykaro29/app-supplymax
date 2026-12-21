const email = process.env.TEST_EMAIL;
const password = process.env.TEST_PASSWORD;
const baseUrl = process.env.TEST_BASE_URL || "http://localhost:3000";

if (!email || !password) {
  console.error("Set TEST_EMAIL and TEST_PASSWORD env vars before running this script.");
  process.exit(1);
}

fetch(`${baseUrl}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password }),
})
  .then((res) => res.json().then((data) => ({ status: res.status, hasCookie: Boolean(res.headers.get("set-cookie")), data })))
  .then(console.log)
  .catch(console.error);
