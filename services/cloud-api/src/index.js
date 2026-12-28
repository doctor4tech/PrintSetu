import http from "node:http";
import { verifyWebhookSignature } from "@printsetu/authentication";

/**
 * Optional PrintSetu Cloud Relay API scaffold.
 * Completely independent standalone cloud relay service.
 * Local shop operations do NOT require this service.
 */
export function createCloudRelayServer({
  deviceTokenValidator = async () => false,
  webhookSecret = process.env.PRINTSETU_PAYMENT_WEBHOOK_SECRET || "",
  onSyncEvent = async () => ({ accepted: true }),
} = {}) {
  const seenKeys = new Set();

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && url.pathname === "/api/health") {
      return send(200, { ok: true, service: "printsetu-cloud-api", version: "0.1.0" });
    }

    if (req.method === "POST" && url.pathname === "/api/sync") {
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token || !(await deviceTokenValidator(token))) {
        return send(401, { error: "Invalid device token." });
      }
      const idempKey = String(req.headers["x-idempotency-key"] || "").trim();
      if (!idempKey) return send(400, { error: "x-idempotency-key header required." });
      if (seenKeys.has(idempKey)) return send(200, { duplicate: true, accepted: true });

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      seenKeys.add(idempKey);
      const result = await onSyncEvent({ ...body, idempotency_key: idempKey });
      return send(200, { duplicate: false, ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/webhooks/payment") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!webhookSecret) return send(503, { error: "Webhook secret not configured." });
      if (!verifyWebhookSignature(raw, req.headers["x-printsetu-signature"], webhookSecret)) {
        return send(401, { error: "Invalid webhook signature." });
      }
      return send(200, { verified: true });
    }

    send(404, { error: "Not found." });
  });
}
