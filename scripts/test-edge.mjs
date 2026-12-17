import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { once } from "node:events";

const target = { host: "127.0.0.1", servername: "localhost", ca: process.env.EDGE_CA };
const upstream = http.createServer((req, res) => {
  res.setHeader("Cache-Control", "public, max-age=900");
  res.end(JSON.stringify([req.url, req.headers["x-brenvio-client"], req.headers["x-forwarded-for"]]));
});
upstream.listen(8000, "127.0.0.1");
await once(upstream, "listening");

async function get(path, method = "GET", headers = {}, transport = https) {
  const request = transport.request({ ...target, path, method, headers: { Host: "localhost", ...headers } });
  request.setTimeout(8000, () => request.destroy(new Error("edge timeout")));
  request.end();
  const [res] = await once(request, "response");
  let body = "";
  for await (const chunk of res) body += chunk;
  if (path.startsWith("/api/v2/")) assert.equal(res.headers["cache-control"], "private, no-store");
  return { status: res.statusCode, headers: res.headers, body };
}

try {
  assert.equal((await get("/login", "GET", {}, http)).headers.location, "https://localhost/login");
  for (const version of ["TLSv1.2", "TLSv1.3"]) {
    const socket = tls.connect({ ...target, port: 443, ALPNProtocols: ["h2"], minVersion: version, maxVersion: version });
    await once(socket, "secureConnect");
    assert.equal(socket.alpnProtocol, "h2");
    socket.end();
  }
  const policies = new Set();
  for (let i = 0; i < 2; i++) {
    const { status, headers, body } = await get("/login");
    assert.equal(status, 200);
    assert.equal(headers["strict-transport-security"], "max-age=31536000");
    assert.match(headers["cache-control"], /no-store/);
    const script = headers["content-security-policy"].split(";").find(rule => rule.trim().startsWith("script-src "));
    assert.doesNotMatch(script, /unsafe-(inline|eval)/);
    const nonce = script.match(/'nonce-([^']+)'/)[1];
    assert.ok(body.includes('nonce="' + nonce + '"'));
    policies.add(nonce);
  }
  assert.equal(policies.size, 2);
  const id = "550e8400-e29b-41d4-a716-446655440000";
  for (const path of ["/me", "/me/telegram-history", "/orgs/" + id + "/usage", "/projects/" + id + "/threads",
    "/documents/" + id, "/messages/" + id + "/mentor/questions/w-550e8400-e29b-71d4-a716-446655440000"]) {
    const response = await get("/api/v2" + path);
    assert.equal(response.status, 200, path);
    assert.equal(JSON.parse(response.body)[0], "/v2" + path);
  }
  for (const path of ["/api/v2/internal", "/api/v2/auth/email/login", "/internal", "/v2/me"]) {
    assert.equal((await get(path)).status, 404, path);
  }
  let accepted = 0;
  for (let i = 0; i < 12; i++) {
    const res = await get("/api/v2/auth/email/login", "POST", { "X-Brenvio-Client": "client-" + i });
    if (res.status === 200) {
      assert.deepEqual(JSON.parse(res.body), ["/v2/auth/email/login", null, "127.0.0.1"]);
      accepted++;
    } else {
      assert.equal(res.status, 429);
      assert.equal(res.headers["retry-after"], "5");
      assert.equal(JSON.parse(res.body).code, "rate_limited");
    }
  }
  assert.equal(accepted, 9);
  console.log("Verified redirect, TLS 1.2/1.3, h2, CSP, private responses, API routing and login throttle");
} finally {
  upstream.close();
}
