// taut-otel/relay — hardened server-only browser OTLP relay (disabled by default)
// Pass explicit `o.key(req)` in production; when omitted, falls back to per-client
// `x-forwarded-for` or validated `origin` (never collapsing all clients to `undefined`).
export function createOtlpRelay(o = {}) {
  const S = (v) => ("" + v === v ? v.slice(0, 1024) : ""),
    H = (s, n) => ((s = S(s)).length == n && !/[^0-9a-f]|^0+$/.test(s) ? s : ""),
    D = (s) => (/^\d+$/.test(S(s)) ? s : "0"),
    N = (n, m) => (n >= 0 && n <= m ? n | 0 : 0),
    j = (status, b = {}) => Response.json(b, { status, headers: { "cache-control": "no-store" } }),
    up = S(o.upstream), bk = new Map(), h = { "content-type": "application/json" };
  if (o.auth) h.authorization = o.auth._secret ?? o.auth.value ?? o.auth;
  let day, used, exp, acc, inf;
  const send = (p, ms, body) => (o.fetch || fetch)(up + p, {
    method: body ? "POST" : "HEAD", headers: h, body, redirect: "error", signal: AbortSignal.timeout(ms),
  }).catch(() => 0);

  return {
    async handle(req) {
      const p = req.url.replace(/^https?:\/\/[^/]+/, ""), isS = p == "/api/otlp/status", isT = p == "/v1/traces", t = (o.now || Date.now)();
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
      let ck = o.key?.(req) ?? (req.headers.get("x-forwarded-for") || req.headers.get("origin")), burst = o.burst ?? 30, b = bk.get(ck);
      if (!b) bk.size > 4095 && bk.delete(bk.keys().next().value), bk.set(ck, b = { n: burst, t });
      if ((b.n += t > b.t ? (t - b.t) / 1e3 * (o.rps ?? 5) : 0) > burst) b.n = burst;
      if (b.t = t, b.n < 1) return j(429);
      b.n--;
      const ps = [];
      let u, n = 0, R = isT ? "Spans" : "Logs", K = isT ? "spans" : "logRecords", out = [];
      for await (const c of req.body || []) {
        if ((n += c.length) > 65536) return j(413);
        ps.push(c);
      }
      if (day != (day = t / 864e5 | 0)) used = 0;
      if ((used += n) > (o.daily ?? 5e7)) return used -= n, j(429);
      try {
        for (const r of (await new Response(new Blob(ps)).json())["resource" + R]) {
          for (const sc of r["scope" + R] || []) {
            for (const x of sc[K] || []) {
              const tid = H(x.traceId, 32), sid = H(x.spanId, 16), pid = isT && H(x.parentSpanId, 16);
              if (out.length > 63 || isT && (!tid || !sid)) continue;
              const at = [];
              for (const { key, value: v } of (x.attributes || []).slice(0, 64)) {
                const k = S(key), w = k && v && !/^taut\.|op_key|install_id/.test(k) && (
                  (u = v.stringValue) === "" + u ? { stringValue: S(u) }
                  : (u = v.boolValue) === !!u ? { boolValue: u }
                  : /^-?\d+$/.test(S(u = v.intValue)) ? { intValue: u }
                  : (u = v.doubleValue) - u === 0 && { doubleValue: u }
                );
                if (w) at.push({ key: k, value: w });
              }
              const it = isT
                ? { name: S(x.name), kind: N(x.kind, 5), startTimeUnixNano: D(x.startTimeUnixNano), endTimeUnixNano: D(x.endTimeUnixNano), status: { code: N(x.status?.code, 2) } }
                : { timeUnixNano: D(x.timeUnixNano), severityNumber: N(x.severityNumber, 24), body: { stringValue: S(x.body?.stringValue) } };
              it.attributes = at;
              if (tid) it.traceId = tid;
              if (sid) it.spanId = sid;
              if (pid) it.parentSpanId = pid;
              out.push(it);
            }
          }
        }
      } catch {
        return used -= n, j(400);
      }
      return j((await send(p, 5e3, JSON.stringify({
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
}
