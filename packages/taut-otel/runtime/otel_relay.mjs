// taut-otel/relay — hardened server-only browser OTLP relay (disabled by default)
// Pass explicit `o.key(req)` or `o.trustProxy: true` behind a trusted proxy; otherwise
// ignores `x-forwarded-for` and buckets on `o.peerIp` / `req.socket?.remoteAddress`. Without any of these, all
// requests share one bucket.
export const createOtlpRelay = (o = {}) => {
  let S = (v) => (v === "" + v ? v.slice(0, 1024) : ""),
    H = (s, n) => { if ((s = S(s)).length == n && !/[^0-9a-f]|^0+$/.test(s)) return s; },
    D = (s) => (/^\d+$/.test(S(s)) ? s : "0"),
    N = (n, m) => ((n > 0 && n <= m && n) | 0),
    j = (status, b = {}) => Response.json(b, { status, headers: { "cache-control": "no-store" } }),
    up = S(o.upstream), bk = new Map(), h = { "content-type": "application/json" },
    day, used, exp, acc, inf,
    send = (p, ms, body) => (o.fetch || fetch)(up + p, {
      method: body ? "POST" : "HEAD", headers: h, body, redirect: "error", signal: AbortSignal.timeout(ms),
    }).catch(() => 0);
  if (o.auth) h.authorization = o.auth._secret ?? o.auth.value ?? o.auth;
  return {
    async handle(req) {
      let p = req.url.replace(/^https?:\/\/[^/]+/, ""), isS = p == "/api/otlp/status", isT = p == "/v1/traces", t = (o.now || Date.now)();
      if (!o.enabled || !/^https?:\/\//.test(up) || !(isS || isT || p == "/v1/logs")) return j(404);
      if (req.method != (isS ? "GET" : "POST")) return j(405);
      if (isS) {
        return j(200, {
          accepting: t < exp ? acc : await (inf ||= send("/v1/traces", o.probe ?? 2e3)
            .then((r) => (inf = 0, exp = t + (o.ttl ?? 3e4), acc = r.status < 500))),
        });
      }
      if (!o.origins?.includes(req.headers.get("origin"))) return j(403);
      if (req.headers.get("content-encoding") || !/^application\/json/i.test(req.headers.get("content-type"))) return j(415);
      let ck = o.key?.(req) ?? (o.trustProxy === true && req.headers.get("x-forwarded-for") || o.peerIp || req.socket?.remoteAddress), burst = o.burst ?? 30, b = bk.get(ck);
      if (!b) bk.size > 4095 && bk.delete(bk.keys().next().value), bk.set(ck, b = { n: burst, t });
      if (t > b.t && (b.n += (t - b.t) / 1e3 * (o.rps ?? 5)) > burst) b.n = burst;
      if (b.t = t, b.n < 1) return j(429);
      b.n--;
      let ps = [], u, n = 0, R = isT ? "Spans" : "Logs", K = isT ? "spans" : "logRecords", out = [];
      for await (let c of req.body || []) {
        if ((n += c.length) > 65536) return j(413);
        ps.push(c);
      }
      try {
        for (let r of (await new Response(new Blob(ps)).json())["resource" + R]) {
          for (let sc of r["scope" + R] || []) {
            for (let x of sc[K] || []) {
              let traceId = H(x.traceId, 32), spanId = H(x.spanId, 16);
              if (out.length < 64 && (!isT || traceId && spanId)) {
                let attributes = [];
                for (let { key, value: v } of x.attributes || []) {
                  if (attributes.length < 64 && (key = S(key)) && v && !/^taut\.|op_key|install_id/.test(key) && (
                    u = (u = v.stringValue) === "" + u ? { stringValue: S(u) }
                      : (u = v.boolValue) === !!u ? { boolValue: u }
                      : /^-?\d+$/.test(S(u = v.intValue)) ? { intValue: u }
                      : (u = v.doubleValue) - u === 0 && { doubleValue: u }
                  )) attributes.push({ key, value: u });
                }
                out.push({
                  attributes, traceId, spanId,
                  ...(isT
                    ? { name: S(x.name), kind: N(x.kind, 5), startTimeUnixNano: D(x.startTimeUnixNano), endTimeUnixNano: D(x.endTimeUnixNano), status: { code: N(x.status?.code, 2) }, parentSpanId: H(x.parentSpanId, 16) }
                    : { timeUnixNano: D(x.timeUnixNano), severityNumber: N(x.severityNumber, 24), body: { stringValue: S(x.body?.stringValue) } }),
                });
              }
            }
          }
        }
      } catch {
        return j(400);
      }
      if (day != (day = t / 864e5 | 0)) used = 0;
      if (used + n > (o.daily ?? 5e7)) return j(429);
      return used += n, j((await send(p, 5e3, JSON.stringify({
        ["resource" + R]: [{
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: (o.app || "app") + "-browser" } },
              { key: "taut.telemetry.source", value: { stringValue: "browser_untrusted" } },
            ],
          },
          ["scope" + R]: [{ [K]: out }],
        }],
      }))).ok ? 202 : 502);
    },
  };
};
