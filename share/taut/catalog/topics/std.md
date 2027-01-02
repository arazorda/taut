# Core & Std Quick Reference

Import modules explicitly (`import Core.Array`). Core ops use module-qualified calls (no `x.method()`).

## Core.Text (concat with `++`, no interpolation)
- `is_empty(s)->Bool` | `utf16_len(s)->Int` | `utf8_byte_len(s)->Int` | `scalar_count(s)->Int`
- `trim(s)` / `trim_start(s)` / `trim_end(s)->Text` | `has_whitespace(s)->Bool`
- `split(s, sep)->Array(Text)` | `split_once(s, sep)->Option((Text,Text))` | `lines(s)->Array(Text)` | `join(xs, sep)->Text`
- `contains(s, sub)` / `starts_with(s, pre)` / `ends_with(s, suf)->Bool` | `index_of_utf16(s, needle)->Option(Int)`
- `replace_all(s, a, b)` / `repeat(s, n)` / `to_lower_ascii(s)` / `to_upper_ascii(s)->Text`
- `slice_utf16(s, a, b)->Option(Text)` | `pad_start_scalars(s, n, p)->Text` | `scalars(s)->Array(Int)` | `from_scalars(xs)->Text`

## Core.Array (immutable; `Array.MAX_LEN`)
- `len(xs)->Int` | `get(xs, i)->a` | `first(xs)` / `last(xs)->Option(a)`
- `set(xs, i, value: v)` | `push(xs, value: v)` | `concat(a, ys: b)->Array(a)`
- `slice(xs, start: s, end: e)` | `take(xs, n)` | `drop(xs, n)` | `reverse(xs)->Array(a)`
- `contains(xs, x)->Bool` | `index_of(xs, x)->Option(Int)` | `find(xs, p)->Option(a)` | `find_index(xs, p)->Option(Int)`
- `map(xs, f)` | `try_map(xs, f)` | `filter(xs, p)` | `filter_map(xs, f)` | `flat_map(xs, f)`
- `fold(xs, init: acc, step: fn(a, x) => ...)` | `all(xs, p)` | `any(xs, p)` | `count_by(xs, p)->Int`
- `sort_by(xs, k)` | `dedupe_by(xs, k)` | `partition(xs, p)` | `group_by(xs, k)` | `zip(a, b)`
- Async: `map_seq_async(xs, f).await` | `map_par_async(xs, limit, f).await`

## Core.Int, Core.Decimal, Core.WrapInt32
- `Int`: `MIN`/`MAX`, `abs(x)`, `min(a,b)`, `max(a,b)`, `clamp(x,lo,hi)`, `pow(b,e)`, `div_euclid`/`rem_euclid`, `parse(s)->Option(Int)`, `to_text(n)->Text`
- `Float64.to_text(x)`. `Decimal`: `mul_int(d,n)`, `mul(a, b, to: s, round: HalfEven)`, `div(a, divisor: b, to: s, round: HalfEven)`, `parse(s, scale)`, `from_float(x, scale)->Option`, `to_text(d)`, `to_units(d)` (`12.34d` is 1234), `abs`/`min`/`max`/`compare`
- `WrapInt32`: `MIN`/`MAX`, `from_int`, `to_int`, `not`, `and`, `or`, `xor`, `shl`, `shr`, `ushr`

## Core.Option, Core.Outcome, Core.Map, Core.Set, Core.Bytes, Core.Time
- `Option`: `None | Some(a)`, `is_some`, `is_none`, `with_default`, `map`, `and_then`
- `Outcome`: `Ok(a) | Fail(e)`, `Outcome.attempt(fn() => ...)`, `is_ok`, `is_fail`, `map`, `map_fail`
- `Map(k,v)` (ordered WBT): `empty`, `singleton`, `get`, `insert`, `remove`, `contains_key`, `keys`, `values`, `entries`, `size`
- `Set(k)`: `empty`, `singleton`, `insert`, `remove`, `contains`, `union`, `intersect`, `diff`, `to_array`, `size`
- `Bytes`: `from_utf8(s: text)`, `to_utf8`, `to_hex`, `from_hex`, `to_base64url`, `from_base64url`, `equal_constant_time`
- `Time`: `Instant`, `MonoTime`, `Duration`, `format_iso_utc`, `parse_iso_utc`

## Std.* Modules (`tautc docs "Std.<name>"`)
- **UI:** `Std.Ui.{Router,Form,Storage,OpKey,Ssr,Pending,Resource,VirtualList,Gesture,Surface,Sim}`
- **Net/DB:** `Std.{Http,HttpServer,HttpClient,Server,Sql,SqlAsync,Outbox,Durable,Crypto}`
- **Async/Ops:** `Std.{Channel,Stream,PubSub,KeyedFeed,Pool,Cache,Batch,RateLimiter,CircuitBreaker,Schedule,Clock,Random,Config,Log,Metrics,Trace,Sync}`
