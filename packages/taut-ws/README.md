# `taut-ws`

Zero-dependency Tier-2 optional ecosystem package for **typed, schema-validated WebSockets** explicitly separating **long-lived `Scope(r)` WebSockets** (Bun/Node/Browser) from **stateless Durable Object Hibernatable WebSockets** (`0` npm dependencies, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-ws = { path = "../packages/taut-ws", version = "0.1.0" }
```

## Taut Modules (`level L3`, 100% Z3 `Proved`)

- **`TautWs.Protocol`** (`realm shared`) — Proves explicit mode separation (`ScopedLongLived` vs `DoHibernatable`), auth-before-upgrade & Origin/capacity gating, §5.3 ingress frame caps (`1009` / `1008` / `1007`), bounded outbound `Channel` `OverflowPolicy` laws, RFC 6455 §7.4.1 sendable close-code validation, heartbeat timeout rules, and Durable Object 2,048-byte attachment caps.

## Zero-Dependency Runtime (`runtime/taut_ws.mjs`)

- **Model A (`ScopedLongLived`):** `startScopedWsServer`, `connectScopedWs`, `createScopedWsConnection` — auth before HTTP 101 upgrade, Origin allowlist, bounded outbound channel (`Suspend | DropOldest | DropNewest | Fail`), `<InMsg>.schema` / `<OutMsg>.schema` framing with §5.3 caps, heartbeat ping/pong, clean close codes, and `Scope(r)` teardown. Includes a zero-dep RFC 6455 HTTP upgrade server working natively on both Bun and Node.
- **Model B (`DoHibernatable`):** `createHibernatableWsHandler`, `createAttachmentCodec` — stateless Cloudflare Durable Object WebSocket Hibernation handler with explicit `<Attachment>.schema` codec (`<= 2,048 B`), never assuming JS heap state survives hibernation.
