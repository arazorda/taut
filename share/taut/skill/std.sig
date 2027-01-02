# Taut Core & Stdlib Public Signature Grep Index (auto-generated)
# Format: <id> :: <signature>

Assert.that :: fn(Bool, Text) -> Unit
ClassList.from :: fn(Array(StaticText)) -> ClassList
ClassList.join :: fn(ClassList, ClassList) -> ClassList
ClassList.of :: fn(StaticText) -> ClassList
Core.Array.MAX_LEN :: const Int = 4294967295
Core.Array.all :: fn(Array(a), fn(a) -> Bool) -> Bool
Core.Array.any :: fn(Array(a), fn(a) -> Bool) -> Bool
Core.Array.build :: fn(fn(ArrayBuilder(r, a)) -> Unit) -> Array(a)
Core.Array.concat :: fn(Array(a), ys: Array(a)) -> Array(a)
Core.Array.contains :: fn(Array(a), a) -> Bool
Core.Array.count_by :: fn(Array(a), fn(a) -> Bool) -> Int
Core.Array.dedupe_by :: fn(Array(a), fn(a) -> k) -> Array(a)
Core.Array.drop :: fn(Array(a), Int) -> Array(a)
Core.Array.filter :: fn(Array(a), fn(a) -> Bool) -> Array(a)
Core.Array.filter_map :: fn(Array(a), fn(a) -> Option(b)) -> Array(b)
Core.Array.find :: fn(Array(a), fn(a) -> Bool) -> Option(a)
Core.Array.find_index :: fn(Array(a), fn(a) -> Bool) -> Option(Int)
Core.Array.first :: fn(Array(a)) -> Option(a)
Core.Array.flat_map :: fn(Array(a), fn(a) -> Array(b)) -> Array(b)
Core.Array.fold :: fn(Array(a), init: b, step: fn(b, a) -> b) -> b
Core.Array.get :: fn(Array(a), Int) -> a
Core.Array.group_by :: fn(Array(a), fn(a) -> k) -> Array((k, Array(a)))
Core.Array.index_of :: fn(Array(a), a) -> Option(Int)
Core.Array.is_permutation_of :: fn(Array(a), Array(a)) -> Bool
Core.Array.last :: fn(Array(a)) -> Option(a)
Core.Array.len :: fn(Array(a)) -> Int
Core.Array.map :: fn(Array(a), fn(a) -> b) -> Array(b)
Core.Array.map_par_async :: fn(Array(a), Int, fn(a) -> b uses { Async }) -> Array(b) uses { Async }
Core.Array.map_seq_async :: fn(Array(a), fn(a) -> b uses { Async }) -> Array(b) uses { Async }
Core.Array.partition :: fn(Array(a), fn(a) -> Bool) -> (Array(a), Array(a))
Core.Array.prefix_sum_by :: contract fn(Array(a), Int, fn(a) -> Int) -> Int
Core.Array.push :: fn(Array(a), value: a) -> Array(a)
Core.Array.reverse :: fn(Array(a)) -> Array(a)
Core.Array.set :: fn(Array(a), Int, value: a) -> Array(a)
Core.Array.slice :: fn(Array(a), start: Int, end: Int) -> Array(a)
Core.Array.sort_by :: fn(Array(a), fn(a) -> k) -> Array(a)
Core.Array.sum_by :: contract fn(Array(a), fn(a) -> Int) -> Int
Core.Array.take :: fn(Array(a), Int) -> Array(a)
Core.Array.try_map :: fn(Array(a), fn(a) -> b fails E) -> Array(b) fails E
Core.Array.zip :: fn(Array(a), Array(b)) -> Array((a, b))
Core.ArrayBuilder.len :: fn(ArrayBuilder(r, a)) -> Int
Core.ArrayBuilder.push :: fn(ArrayBuilder(r, a), a) -> Unit
Core.Bytes.Bytes :: pub struct Bytes { data: Array(Int), }
Core.Bytes.BytesError :: pub error BytesError = | InvalidHex | InvalidBase64Url | InvalidLength | InvalidUtf8
Core.Bytes.byte_slice :: pub fn byte_slice(b: Bytes, start: Int, end: Int) -> Bytes
Core.Bytes.concat :: pub fn concat(a: Bytes, b: Bytes) -> Bytes
Core.Bytes.empty :: pub fn empty() -> Bytes
Core.Bytes.equal_constant_time :: pub fn equal_constant_time(a: Bytes, b: Bytes) -> Bool
Core.Bytes.from_array :: pub fn from_array(data: Array(Int)) -> Bytes
Core.Bytes.from_base64url :: pub fn from_base64url(raw: Text) -> Bytes fails BytesError
Core.Bytes.from_hex :: pub fn from_hex(raw: Text) -> Bytes fails BytesError
Core.Bytes.from_transferred :: pub fn from_transferred(b: Bytes) -> Bytes
Core.Bytes.from_utf8 :: pub fn from_utf8(s: Text) -> Bytes
Core.Bytes.get :: pub fn get(b: Bytes, idx: Int) -> Int
Core.Bytes.is_empty :: pub fn is_empty(b: Bytes) -> Bool
Core.Bytes.len :: pub fn len(b: Bytes) -> Int
Core.Bytes.slice :: pub fn slice(b: Bytes, start: Int, end: Int) -> Bytes
Core.Bytes.to_array :: pub fn to_array(b: Bytes) -> Array(Int)
Core.Bytes.to_base64url :: pub fn to_base64url(b: Bytes) -> Text
Core.Bytes.to_hex :: pub fn to_hex(b: Bytes) -> Text
Core.Bytes.to_utf8 :: pub fn to_utf8(b: Bytes) -> Outcome(Text, BytesError)
Core.Decimal.abs :: fn(Decimal53(s)) -> Decimal53(s)
Core.Decimal.compare :: fn(Decimal53(s), Decimal53(s)) -> Int
Core.Decimal.decimal_string_schema :: fn(Int) -> Schema(Decimal53(scale))
Core.Decimal.div :: fn(Decimal53(s1), divisor: Decimal53(s2), to: Scale, round: RoundingMode) -> Decimal53(Scale)
Core.Decimal.from_float :: fn(Float64, Int) -> Option(Decimal53(s))
Core.Decimal.max :: fn(Decimal53(s), Decimal53(s)) -> Decimal53(s)
Core.Decimal.min :: fn(Decimal53(s), Decimal53(s)) -> Decimal53(s)
Core.Decimal.mul :: fn(Decimal53(s1), Decimal53(s2), to: Scale, round: RoundingMode) -> Decimal53(Scale)
Core.Decimal.mul_int :: fn(Decimal53(s), Int) -> Decimal53(s)
Core.Decimal.parse :: fn(Text, Int) -> Option(Decimal53(s))
Core.Decimal.to_text :: fn(Decimal53(s)) -> Text
Core.Decimal.to_units :: fn(Decimal53(s)) -> Int
Core.Float64.to_text :: fn(Float64) -> Text
Core.Float64.total_cmp :: fn(lhs: Float64, rhs: Float64) -> Int
Core.Int.MAX :: const Int = 9007199254740991
Core.Int.MIN :: const Int = -9007199254740991
Core.Int.abs :: fn(Int) -> Int
Core.Int.clamp :: fn(Int, Int, Int) -> Int
Core.Int.div_euclid :: fn(lhs: Int, rhs: Int) -> Int
Core.Int.max :: fn(Int, Int) -> Int
Core.Int.min :: fn(Int, Int) -> Int
Core.Int.parse :: fn(Text) -> Option(Int)
Core.Int.pow :: fn(Int, Int) -> Int
Core.Int.rem_euclid :: fn(lhs: Int, rhs: Int) -> Int
Core.Int.to_text :: fn(Int) -> Text
Core.Int32.MAX :: const Int32 = 2147483647
Core.Int32.MIN :: const Int32 = -2147483648
Core.Map.DuplicateKey :: pub error DuplicateKey = | DuplicateKey
Core.Map.Map :: pub type Map(k, v) = | Tip | Bin { size: Int, key: k, value: v, left: Map(k, v), right: Map(k, v) }
Core.Map.contains :: pub fn contains(_ m: Map(k, v), key: k) -> Bool where k: Ord
Core.Map.difference_keys :: pub fn difference_keys(_ left: Map(k, v), right: Map(k, v)) -> Map(k, v) where k: Ord
Core.Map.empty :: pub fn empty() -> Map(k, v)
Core.Map.entries :: pub fn entries(_ m: Map(k, v)) -> Array((k, v))
Core.Map.filter :: pub fn filter(_ m: Map(k, v), pred: fn(k, v) -> Bool fails x uses sync e) -> Map(k, v) fails x uses sync e
Core.Map.fold :: pub fn fold(_ m: Map(k, v), init: acc, step: fn(acc, k, v) -> acc fails x uses sync e) -> acc fails x uses sync e
Core.Map.from_entries :: pub fn from_entries(_ items: Array((k, v))) -> Map(k, v) where k: Ord
Core.Map.from_unique_entries :: pub fn from_unique_entries(_ items: Array((k, v))) -> Map(k, v) where k: Ord fails DuplicateKey
Core.Map.get :: pub fn get(_ m: Map(k, v), key: k) -> Option.Option(v) where k: Ord
Core.Map.height :: pub fn height(_ m: Map(k, v)) -> Int
Core.Map.insert :: pub fn insert(_ m: Map(k, v), key: k, value: v) -> Map(k, v) where k: Ord
Core.Map.intersection_left :: pub fn intersection_left(_ left: Map(k, v), right: Map(k, v)) -> Map(k, v) where k: Ord
Core.Map.is_empty :: pub fn is_empty(_ m: Map(k, v)) -> Bool
Core.Map.is_submap_keys :: pub fn is_submap_keys(_ sub: Map(k, v), of: Map(k, v)) -> Bool where k: Ord
Core.Map.keys :: pub fn keys(_ m: Map(k, v)) -> Array(k)
Core.Map.map_values :: pub fn map_values(_ m: Map(k, v), f: fn(k, v) -> v2 fails x uses sync e) -> Map(k, v2) fails x uses sync e
Core.Map.max_entry :: pub fn max_entry(_ m: Map(k, v)) -> Option.Option((k, v))
Core.Map.min_entry :: pub fn min_entry(_ m: Map(k, v)) -> Option.Option((k, v))
Core.Map.remove :: pub fn remove(_ m: Map(k, v), key: k) -> Map(k, v) where k: Ord
Core.Map.singleton :: pub fn singleton(key: k, value: v) -> Map(k, v)
Core.Map.size :: pub fn size(_ m: Map(k, v)) -> Int
Core.Map.union_left :: pub fn union_left(_ left: Map(k, v), right: Map(k, v)) -> Map(k, v) where k: Ord
Core.Map.union_with :: pub fn union_with(_ left: Map(k, v), right: Map(k, v), combine: fn(v, v) -> v fails x uses sync e) -> Map(k, v) where k: Ord fails x uses sync e
Core.Map.update :: pub fn update(_ m: Map(k, v), key: k, f: fn(Option.Option(v)) -> Option.Option(v) fails x uses sync e) -> Map(k, v) where k: Ord fails x uses sync e
Core.Map.values :: pub fn values(_ m: Map(k, v)) -> Array(v)
Core.Option.Option :: pub type Option(a) = | None | Some(a)
Core.Option.and_then :: pub fn and_then(_ opt: Option(a), f: fn(a) -> Option(b) fails x uses sync e) -> Option(b) fails x uses sync e
Core.Option.filter :: pub fn filter(_ opt: Option(a), pred: fn(a) -> Bool fails x uses sync e) -> Option(a) fails x uses sync e
Core.Option.is_none :: pub fn is_none(_ opt: Option(a)) -> Bool
Core.Option.is_some :: pub fn is_some(_ opt: Option(a)) -> Bool
Core.Option.map :: pub fn map(_ opt: Option(a), f: fn(a) -> b fails x uses sync e) -> Option(b) fails x uses sync e
Core.Option.to_outcome :: pub fn to_outcome(_ opt: Option(a), err: err) -> Outcome(a, err)
Core.Option.unwrap_or_else :: pub fn unwrap_or_else(_ opt: Option(a), fallback: fn() -> a fails x uses sync e) -> a fails x uses sync e
Core.Option.with_default :: pub fn with_default(_ opt: Option(a), default: a) -> a
Core.Outcome.all :: pub fn all(_ items: Array(Outcome(a, err))) -> Outcome(Array(a), err)
Core.Outcome.and_then :: pub fn and_then(_ res: Outcome(a, err), f: fn(a) -> Outcome(b, err) fails x uses sync e) -> Outcome(b, err) fails x uses sync e
Core.Outcome.attempt :: fn(fn() -> a fails E) -> Outcome(a, E)
Core.Outcome.is_fail :: pub fn is_fail(_ res: Outcome(a, err)) -> Bool
Core.Outcome.is_ok :: pub fn is_ok(_ res: Outcome(a, err)) -> Bool
Core.Outcome.map :: pub fn map(_ res: Outcome(a, err), f: fn(a) -> b fails x uses sync e) -> Outcome(b, err) fails x uses sync e
Core.Outcome.map_error :: pub fn map_error(_ res: Outcome(a, err), f: fn(err) -> err2 fails x uses sync e) -> Outcome(a, err2) fails x uses sync e
Core.Outcome.recover :: pub fn recover(_ res: Outcome(a, err), f: fn(err) -> a fails x uses sync e) -> a fails x uses sync e
Core.Outcome.with_default :: pub fn with_default(_ res: Outcome(a, err), default: a) -> a
Core.Set.Set :: pub struct Set(k) { inner: Map.Map(k, Bool), }
Core.Set.contains :: pub fn contains(_ s: Set(k), value: k) -> Bool where k: Ord
Core.Set.difference :: pub fn difference(_ a: Set(k), other: Set(k)) -> Set(k) where k: Ord
Core.Set.empty :: pub fn empty() -> Set(k)
Core.Set.filter :: pub fn filter(_ s: Set(k), pred: fn(k) -> Bool fails x uses sync e) -> Set(k) fails x uses sync e
Core.Set.fold :: pub fn fold(_ s: Set(k), init: acc, step: fn(acc, k) -> acc fails x uses sync e) -> acc fails x uses sync e
Core.Set.from_array :: pub fn from_array(_ items: Array(k)) -> Set(k) where k: Ord
Core.Set.insert :: pub fn insert(_ s: Set(k), value: k) -> Set(k) where k: Ord
Core.Set.intersection :: pub fn intersection(_ a: Set(k), other: Set(k)) -> Set(k) where k: Ord
Core.Set.is_empty :: pub fn is_empty(_ s: Set(k)) -> Bool
Core.Set.is_subset :: pub fn is_subset(_ a: Set(k), of: Set(k)) -> Bool where k: Ord
Core.Set.map :: pub fn map(_ s: Set(k), f: fn(k) -> k2 fails x uses sync e) -> Set(k2) where k2: Ord fails x uses sync e
Core.Set.remove :: pub fn remove(_ s: Set(k), value: k) -> Set(k) where k: Ord
Core.Set.singleton :: pub fn singleton(_ value: k) -> Set(k)
Core.Set.size :: pub fn size(_ s: Set(k)) -> Int
Core.Set.to_array :: pub fn to_array(_ s: Set(k)) -> Array(k)
Core.Set.union :: pub fn union(_ a: Set(k), other: Set(k)) -> Set(k) where k: Ord
Core.Text.compare_scalar :: fn(lhs: Text, rhs: Text) -> Int
Core.Text.compare_utf16 :: fn(lhs: Text, rhs: Text) -> Int
Core.Text.contains :: fn(Text, Text) -> Bool
Core.Text.ends_with :: fn(Text, Text) -> Bool
Core.Text.from_scalars :: fn(Array(Int)) -> Text
Core.Text.has_whitespace :: fn(Text) -> Bool
Core.Text.index_of_utf16 :: fn(Text, Text) -> Option(Int)
Core.Text.is_empty :: fn(Text) -> Bool
Core.Text.join :: fn(Array(Text), Text) -> Text
Core.Text.lines :: fn(Text) -> Array(Text)
Core.Text.pad_start_scalars :: fn(Text, Int, Text) -> Text
Core.Text.repeat :: fn(Text, Int) -> Text
Core.Text.replace_all :: fn(Text, Text, Text) -> Text
Core.Text.scalar_count :: fn(Text) -> Int
Core.Text.scalars :: fn(Text) -> Array(Int)
Core.Text.slice_utf16 :: fn(Text, Int, Int) -> Option(Text)
Core.Text.split :: fn(Text, Text) -> Array(Text)
Core.Text.split_once :: fn(Text, Text) -> Option((Text, Text))
Core.Text.starts_with :: fn(Text, Text) -> Bool
Core.Text.to_lower_ascii :: fn(Text) -> Text
Core.Text.to_upper_ascii :: fn(Text) -> Text
Core.Text.trim :: fn(Text) -> Text
Core.Text.trim_end :: fn(Text) -> Text
Core.Text.trim_start :: fn(Text) -> Text
Core.Text.utf16_len :: fn(Text) -> Int
Core.Text.utf8_byte_len :: fn(Text) -> Int
Core.Time.CivilDate :: pub struct CivilDate { year: Int, month: Int, day: Int, }
Core.Time.CivilDateTime :: pub struct CivilDateTime { year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int, millisecond: Int, }
Core.Time.Duration :: pub struct Duration { millis: Int, }
Core.Time.Instant :: pub struct Instant { epoch_ms: Int, }
Core.Time.MonoTime :: pub struct MonoTime { monotonic_ms: Int, }
Core.Time.TimeParseError :: pub error TimeParseError = | InvalidFormat | OutOfRange
Core.Time.add :: pub fn add(t: Instant, d: Duration) -> Instant
Core.Time.civil_date_le :: pub fn civil_date_le(y1: Int, m1: Int, d1: Int, y2: Int, m2: Int, d2: Int) -> Bool
Core.Time.civil_date_lt :: pub fn civil_date_lt(y1: Int, m1: Int, d1: Int, y2: Int, m2: Int, d2: Int) -> Bool
Core.Time.days_from_civil :: pub fn days_from_civil(year: Int, month: Int, day: Int) -> Int
Core.Time.days_in_month :: pub fn days_in_month(year: Int, month: Int) -> Int
Core.Time.diff :: pub fn diff(later: Instant, earlier: Instant) -> Duration
Core.Time.duration_add :: pub fn duration_add(a: Duration, b: Duration) -> Duration
Core.Time.duration_sub :: pub fn duration_sub(a: Duration, b: Duration) -> Duration
Core.Time.duration_to_ms :: pub fn duration_to_ms(d: Duration) -> Int
Core.Time.elapsed_since :: pub fn elapsed_since(later: MonoTime, earlier: MonoTime) -> Duration
Core.Time.fn :: pub spec fn days_from_civil_spec(
Core.Time.format_iso_utc :: pub fn format_iso_utc(inst: Instant) -> Text
Core.Time.from_utc_parts :: pub fn from_utc_parts(year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int, millisecond: Int) -> Instant fails TimeParseError
Core.Time.hours :: pub fn hours(n: Int) -> Duration
Core.Time.instant_from_ms :: pub fn instant_from_ms(epoch_ms: Int) -> Instant
Core.Time.instant_to_ms :: pub fn instant_to_ms(t: Instant) -> Int
Core.Time.is_after :: pub fn is_after(a: Instant, b: Instant) -> Bool
Core.Time.is_before :: pub fn is_before(a: Instant, b: Instant) -> Bool
Core.Time.is_leap_year :: pub fn is_leap_year(year: Int) -> Bool
Core.Time.minutes :: pub fn minutes(n: Int) -> Duration
Core.Time.mono_from_ms :: pub fn mono_from_ms(monotonic_ms: Int) -> MonoTime
Core.Time.mono_to_ms :: pub fn mono_to_ms(m: MonoTime) -> Int
Core.Time.ms :: pub fn ms(n: Int) -> Duration
Core.Time.parse_iso_date :: pub fn parse_iso_date(raw: Text) -> CivilDate fails TimeParseError
Core.Time.parse_iso_utc :: pub fn parse_iso_utc(raw: Text) -> Instant fails TimeParseError
Core.Time.seconds :: pub fn seconds(n: Int) -> Duration
Core.Time.sub :: pub fn sub(t: Instant, d: Duration) -> Instant
Core.Time.to_utc_parts :: pub fn to_utc_parts(inst: Instant) -> CivilDateTime
Core.WrapInt32.MAX :: const WrapInt32 = 2147483647
Core.WrapInt32.MIN :: const WrapInt32 = -2147483648
Core.WrapInt32.and :: fn(WrapInt32, WrapInt32) -> WrapInt32
Core.WrapInt32.from_int :: fn(Int) -> WrapInt32
Core.WrapInt32.not :: fn(WrapInt32) -> WrapInt32
Core.WrapInt32.or :: fn(WrapInt32, WrapInt32) -> WrapInt32
Core.WrapInt32.shl :: fn(WrapInt32, Int) -> WrapInt32
Core.WrapInt32.shr :: fn(WrapInt32, Int) -> WrapInt32
Core.WrapInt32.to_int :: fn(WrapInt32) -> Int
Core.WrapInt32.ushr :: fn(WrapInt32, Int) -> WrapInt32
Core.WrapInt32.xor :: fn(WrapInt32, WrapInt32) -> WrapInt32
Debug.show :: fn(a) -> Text
Html.trusted :: fn(StaticText) -> StaticText
ImgAlt.Description :: ctor(Text) -> ImgAlt
Json.decode_string :: fn(Schema(a), Text) -> a
Json.parse :: fn(Schema(a), Text) -> Option(a)
Ref.get :: fn(Ref(a)) -> a
Ref.new :: fn(a) -> Ref(a)
Ref.set :: fn(Ref(a), a) -> Unit
Schedule.retry :: fn(Int, fn() -> a fails E) -> a fails E
Scope.on_abort :: fn(Scope(r), fn() -> Unit) -> Unit
Scope.on_exit :: fn(Scope(r), fn() -> Unit) -> Unit
Scope.on_exit_cause :: fn(Scope(r), fn(ExitCause) -> Unit) -> Unit
Scope.sleep :: fn(Int) -> Unit uses { Async }
Scope.spawn :: fn(Scope(r), fn() -> a uses { Async }) -> Task(r, a) uses { Async }
Scope.step_read :: fn(Text, fn() -> a) -> a uses { Async }
Scope.step_write :: fn(Text, fn() -> a) -> a uses { Async, Write }
Scope.timeout :: fn(Int, fn() -> a uses { Async }) -> a uses { Async }
Secret.expose :: fn(Secret(a)) -> a
Secret.wrap :: fn(a) -> Secret(a)
Shell.arg :: fn(StaticText) -> StaticText
Sql.query :: fn(StaticText, Array(a)) -> { sql: StaticText, params: Array(a) }
Std.Batch.BatchConfig :: pub struct BatchConfig { max_batch_size: Int, flush_delay_ms: Int, }
Std.Batch.BatchError :: pub type BatchError(e) = | ResolverError(e) | Closed | Cancelled | InvalidConfig | ResultLengthMismatch | ResolverDefect(Text)
Std.Batch.BatchStats :: pub struct BatchStats { batch_calls: Int, total_requests: Int, deduplicated_requests: Int, cancelled_requests: Int, aborted_batches: Int, pending_keys: Int, in_flight_batches: Int, }
Std.Batch.Batcher :: pub struct Batcher(k, v, e) { id: Int, scope: Scope, }
Std.Batch.close :: pub fn close(batcher: Batcher(k, v, e)) -> Unit
Std.Batch.default_config :: pub fn default_config() -> BatchConfig
Std.Batch.is_closed :: pub fn is_closed(batcher: Batcher(k, v, e)) -> Bool
Std.Batch.make :: pub fn make(scope: Scope(r), config: BatchConfig, resolve_batch: fn(Array(k)) -> Array(Outcome(v, e)) uses { Async }) -> Outcome(Batcher(k, v, e), BatchError(e))
Std.Batch.request :: pub fn request(batcher: Batcher(k, v, e), key: k) -> Outcome(v, BatchError(e)) uses { Async }
Std.Batch.request_many :: pub fn request_many(batcher: Batcher(k, v, e), keys: Array(k)) -> Array(Outcome(v, BatchError(e))) uses { Async }
Std.Batch.stats :: pub fn stats(batcher: Batcher(k, v, e)) -> BatchStats
Std.Cache.Cache :: pub struct Cache(k, v, e) { id: Int, dpor_prefix: Text, scope: Scope, }
Std.Cache.CacheConfig :: pub struct CacheConfig { max_entries: Int, ttl_ms: Int, negative_ttl_ms: Int, max_inflight: Int, }
Std.Cache.CacheError :: pub error CacheError = | InvalidConfig | Closed | InflightLimitExceeded
Std.Cache.CacheStats :: pub struct CacheStats { hits: Int, misses: Int, inflight: Int, entries: Int, evictions: Int, loads: Int, load_failures: Int, cancelled_loads: Int, }
Std.Cache.default_config :: pub fn default_config(max_entries: Int, ttl_ms: Int) -> CacheConfig
Std.Cache.get :: pub fn get(cache: Cache(k, v, e), key: k) -> Outcome(v, e) fails CacheError uses { Async }
Std.Cache.invalidate :: pub fn invalidate(cache: Cache(k, v, e), key: k) -> Bool
Std.Cache.invalidate_all :: pub fn invalidate_all(cache: Cache(k, v, e)) -> Unit
Std.Cache.make :: pub fn make(scope: Scope(r), config: CacheConfig, loader: fn(k) -> Outcome(v, e) uses { Async, ..u }) -> Cache(k, v, e) fails CacheError uses { Async, ..u }
Std.Cache.make_async :: pub fn make_async(scope: Scope(r), config: CacheConfig, loader: fn(k) -> Outcome(v, e) uses { Async, ..u }) -> Cache(k, v, e) fails CacheError uses { Async, ..u }
Std.Cache.make_sync :: pub fn make_sync(scope: Scope(r), config: CacheConfig, loader: fn(k) -> Outcome(v, e)) -> Cache(k, v, e) fails CacheError
Std.Cache.make_sync_with_key :: pub fn make_sync_with_key(scope: Scope(r), config: CacheConfig, key_of: fn(k) -> Text, loader: fn(k) -> Outcome(v, e)) -> Cache(k, v, e) fails CacheError
Std.Cache.make_with_key :: pub fn make_with_key(scope: Scope(r), config: CacheConfig, key_of: fn(k) -> Text, loader: fn(k) -> Outcome(v, e) uses { Async, ..u }) -> Cache(k, v, e) fails CacheError uses { Async, ..u }
Std.Cache.peek :: pub fn peek(cache: Cache(k, v, e), key: k) -> Core.Option.Option(v)
Std.Cache.set :: pub fn set(cache: Cache(k, v, e), key: k, value: v) -> Unit
Std.Cache.stats :: pub fn stats(cache: Cache(k, v, e)) -> CacheStats
Std.Channel.Channel :: pub struct Channel(a) { id: Int, dpor_key: Text, policy: OverflowPolicy, scope: Scope, }
Std.Channel.ChannelError :: pub error ChannelError = | InvalidCapacity | Full | Closed
Std.Channel.OverflowPolicy :: pub type OverflowPolicy = | Suspend | DropOldest | DropNewest | Fail
Std.Channel.bounded :: pub fn bounded(scope: Scope(r), capacity: Int, policy: OverflowPolicy) -> Channel(a) fails ChannelError
Std.Channel.cap :: pub fn cap(ch: Channel(a)) -> Int
Std.Channel.close :: pub fn close(ch: Channel(a)) -> Unit uses { Async }
Std.Channel.close_now :: pub fn close_now(ch: Channel(a)) -> Unit
Std.Channel.is_closed :: pub fn is_closed(ch: Channel(a)) -> Bool
Std.Channel.len :: pub fn len(ch: Channel(a)) -> Int
Std.Channel.policy_code :: pub fn policy_code(policy: OverflowPolicy) -> Int
Std.Channel.recv :: pub fn recv(ch: Channel(a)) -> Core.Option.Option(a) uses { Async }
Std.Channel.send :: pub fn send(ch: Channel(a), item: a) -> Unit fails ChannelError uses { Async }
Std.Channel.try_send :: pub fn try_send(ch: Channel(a), item: a) -> Unit fails ChannelError
Std.CircuitBreaker.AllowDecision :: pub type AllowDecision = | Admit(ProbeToken) | Reject
Std.CircuitBreaker.Config :: pub struct Config { failure_threshold: Int, cooldown_ms: Int, max_probes: Int, success_threshold: Int, }
Std.CircuitBreaker.ProbeToken :: pub struct ProbeToken { epoch: Int, }
Std.CircuitBreaker.State :: pub type State = | Closed { epoch: Int, consecutive_failures: Int } | Open { epoch: Int, opened_at_ms: Int } | HalfOpen { epoch: Int, in_flight_probes: Int, successes: Int }
Std.CircuitBreaker.allow :: pub fn allow(_ state: State, cfg: Config, now_ms: Int) -> (State, AllowDecision)
Std.CircuitBreaker.config :: pub fn config(failure_threshold: Int, cooldown_ms: Int, max_probes: Int, success_threshold: Int) -> Config
Std.CircuitBreaker.current_epoch :: pub fn current_epoch(_ state: State) -> Int
Std.CircuitBreaker.init :: pub fn init(cfg: Config) -> State
Std.CircuitBreaker.is_closed :: pub fn is_closed(_ state: State) -> Bool
Std.CircuitBreaker.is_half_open :: pub fn is_half_open(_ state: State) -> Bool
Std.CircuitBreaker.is_open :: pub fn is_open(_ state: State) -> Bool
Std.CircuitBreaker.on_cancel :: pub fn on_cancel(_ state: State, token: ProbeToken) -> State
Std.CircuitBreaker.on_failure :: pub fn on_failure(_ state: State, cfg: Config, token: ProbeToken, now_ms: Int) -> State
Std.CircuitBreaker.on_success :: pub fn on_success(_ state: State, cfg: Config, token: ProbeToken) -> State
Std.CircuitBreaker.remaining_cooldown_ms :: pub fn remaining_cooldown_ms(_ state: State, cfg: Config, now_ms: Int) -> Int
Std.CircuitBreaker.valid_state :: pub fn valid_state(_ state: State, cfg: Config) -> Bool
Std.Clipboard.read_text :: pub fn read_text() -> Outcome(Text, Text) uses { Host, Async }
Std.Clipboard.write_text :: pub fn write_text(value: Text) -> Outcome(Unit, Text) uses { Host, Async, Write }
Std.Clock.Clock :: pub cap Clock in realm shared
Std.Clock.SimClock :: pub layer SimClock provides { Clock } = provide { Clock: { now: fn() => Core.Time.instant_from_ms(epoch_ms: Services.sim_clock_now()), monotonic: fn() => Core.Time.mono_from_ms(monotonic_ms: Services.sim_clock_monoton...
Std.Clock.elapsed_since :: pub fn elapsed_since(start: Core.Time.MonoTime) -> Core.Time.Duration uses { Clock }
Std.Clock.now_iso_utc :: pub fn now_iso_utc() -> Text uses { Clock }
Std.Config.Config :: pub cap Config in realm server
Std.Config.ConfigError :: pub error ConfigError = | ValidationFailed(Array(ConfigFieldError)) | InvalidSchema | InvalidSource
Std.Config.ConfigFieldError :: pub struct ConfigFieldError { path: Text, kind: Text, message: Text, }
Std.Config.LiveConfig :: pub layer LiveConfig provides { Config } uses { Host } = provide { Config: { snapshot_json: fn() => Services.live_config_snapshot() } }
Std.Config.SimConfig :: pub layer SimConfig provides { Config } = provide { Config: { snapshot_json: fn() => Services.sim_config_snapshot() } }
Std.Config.decode_json :: pub fn decode_json(schema: ConfigSchema(a), raw_json: Text) -> Outcome(a, ConfigError)
Std.Config.load :: pub fn load(schema: ConfigSchema(a)) -> Outcome(a, ConfigError) uses { Config }
Std.Config.load_or_fail :: pub fn load_or_fail(schema: ConfigSchema(a)) -> a fails ConfigError uses { Config }
Std.Crypto.Crypto :: pub cap Crypto in realm shared
Std.Crypto.CryptoError :: pub error CryptoError = | InvalidInput | InvalidKey | InvalidBase64Url | InvalidToken | AlgorithmNotAllowed | InvalidSignature | TokenExpired | TokenNotYetValid | InvalidAudience | InvalidIssuer | JwksFetchFailed | Ke...
Std.Crypto.JwtAlg :: pub type JwtAlg = | HS256 | RS256
Std.Crypto.JwtClaims :: pub struct JwtClaims { sub: Text, iss: Text, aud: Text, exp: Int, nbf: Int, iat: Int, jti: Text, payload_json: Text, }
Std.Crypto.JwtVerifyOptions :: pub struct JwtVerifyOptions { allowed_algs: Array(JwtAlg), expected_iss: Text, expected_aud: Text, clock_skew_seconds: Int, }
Std.Crypto.SimCrypto :: pub layer SimCrypto provides { Crypto } = provide { Crypto: { sha256: sim_sha256_op, hmac_sha256: sim_hmac_sha256_op, jwt_sign_hs256: sim_jwt_sign_hs256_op, jwt_verify_hs256: sim_jwt_verify_hs256_op, jwt_verify_rs256_...
Std.Crypto.base64url_decode :: pub fn base64url_decode(raw: Text) -> Core.Bytes.Bytes fails CryptoError
Std.Crypto.base64url_encode :: pub fn base64url_encode(data: Core.Bytes.Bytes) -> Text
Std.Crypto.equal_constant_time :: pub fn equal_constant_time(a: Core.Bytes.Bytes, b: Core.Bytes.Bytes) -> Bool
Std.Crypto.hmac_sha256 :: pub fn hmac_sha256(key: Secret(Core.Bytes.Bytes), data: Core.Bytes.Bytes) -> Core.Bytes.Bytes uses { Crypto, Async }
Std.Crypto.sha256 :: pub fn sha256(data: Core.Bytes.Bytes) -> Core.Bytes.Bytes uses { Crypto, Async }
Std.Crypto.sign_jwt_hs256 :: pub fn sign_jwt_hs256(secret: Secret(Core.Bytes.Bytes), payload_json: Text) -> Text fails CryptoError uses { Crypto, Async }
Std.Crypto.verify_jwt_hs256 :: pub fn verify_jwt_hs256(token: Text, secret: Secret(Core.Bytes.Bytes), opts: JwtVerifyOptions) -> JwtClaims fails CryptoError uses { Crypto, Std.Clock.Clock, Async }
Std.Crypto.verify_jwt_jwks :: pub fn verify_jwt_jwks(token: Text, jwks_url: Url, cache_ttl_ms: Int, opts: JwtVerifyOptions) -> JwtClaims fails CryptoError uses { Crypto, Std.Clock.Clock, Async }
Std.Crypto.verify_jwt_rs256 :: pub fn verify_jwt_rs256(token: Text, public_jwk_json: Text, opts: JwtVerifyOptions) -> JwtClaims fails CryptoError uses { Crypto, Std.Clock.Clock, Async }
Std.Durable.DurableEnvelope :: pub struct DurableEnvelope { tenant: Text, saga_id: Text, machine_name: Text, schema_version: Int, schema_hash: Text, status: SagaStatus, state_code: Int, step_seq: Int, comp_steps_taken: Int, max_comp_steps: Int, sta...
Std.Durable.DurableError :: pub error DurableError = | WireIncompatible { expected_version: Int, actual_version: Int, expected_hash: Text, actual_hash: Text } | TerminalSaga { saga_id: Text } | InvalidStepSeq { expected_seq: Int, actual_seq: Int...
Std.Durable.DurableOpKey :: pub struct DurableOpKey { tenant: Text, saga_id: Text, step_seq: Int, action_name: Text, }
Std.Durable.DurableStep :: pub struct DurableStep { step_seq: Int, state_name: StaticText, action_name: Text, payload_json: Text, is_compensation: Bool, }
Std.Durable.DurableTransition :: pub struct DurableTransition { next_envelope: DurableEnvelope, outbox_cmd: Core.Option.Option(OutboxCommand), from_state_code: Int, to_state_code: Int, }
Std.Durable.OutboxCommand :: pub struct OutboxCommand { op_key: DurableOpKey, payload_json: Text, trace_ctx: Core.Option.Option(Text), }
Std.Durable.SagaStatus :: pub type SagaStatus = | Pending | Running | Compensating | Completed | Compensated | Failed
Std.Durable.StepOutcome :: pub type StepOutcome = | Advance { next_state_code: Int, next_action: Text, payload_json: Text } | Complete { final_state_code: Int } | Compensate { next_state_code: Int, comp_action: Text, payload_json: Text, reason:...
Std.Durable.TrackedEdges :: pub type TrackedEdges = | Empty | NonEmpty(Array(TransitionEdge))
Std.Durable.TransitionCounterTable :: pub struct TransitionCounterTable { state_count: Int, msg_count: Int, edge_count: Int, distinct_label_sets: Int, total_recorded: Int, seen_edges: TrackedEdges, overflow_count: Int, }
Std.Durable.TransitionEdge :: pub struct TransitionEdge { machine: StaticText, from_state: StaticText, msg: StaticText, to_state: StaticText, }
Std.Durable.TransitionMetric :: pub struct TransitionMetric { metric_name: StaticText, delta: Int, machine: StaticText, from_state: StaticText, msg: StaticText, to_state: StaticText, labels: Array(Std.Metrics.MetricLabel), }
Std.Durable.TransitionRecordOutcome :: pub struct TransitionRecordOutcome { table: TransitionCounterTable, is_new_edge: Bool, overflowed: Bool, }
Std.Durable.advance_op_key :: pub fn advance_op_key(prev: DurableOpKey, next_action: Text) -> DurableOpKey
Std.Durable.apply_step :: pub fn apply_step(env: DurableEnvelope, expected_version: Int, expected_hash: Text, expected_step_seq: Int, step_outcome: StepOutcome, next_state_json: Text, trace_ctx: Core.Option.Option(Text)) -> DurableTransition f...
Std.Durable.can_advance :: pub fn can_advance(env: DurableEnvelope, expected_version: Int, expected_hash: Text) -> Bool
Std.Durable.compensation_remaining :: pub fn compensation_remaining(_ env: DurableEnvelope) -> Int
Std.Durable.edge_count_in :: pub fn edge_count_in(xs: Array(TransitionEdge), edge: TransitionEdge) -> Int
Std.Durable.has_seen_edge :: pub fn has_seen_edge(table: TransitionCounterTable, edge: TransitionEdge) -> Bool
Std.Durable.init_envelope :: pub fn init_envelope(tenant: Text, saga_id: Text, machine_name: Text, schema_version: Int, schema_hash: Text, initial_state_code: Int, max_comp_steps: Int, initial_state_json: Text) -> DurableEnvelope
Std.Durable.is_cardinality_bounded :: pub fn is_cardinality_bounded(_ table: TransitionCounterTable) -> Bool
Std.Durable.is_schema_compatible :: pub fn is_schema_compatible(expected_version: Int, expected_hash: Text, persisted_version: Int, persisted_hash: Text) -> Bool
Std.Durable.is_terminal :: pub fn is_terminal(_ status: SagaStatus) -> Bool
Std.Durable.make_edge :: pub fn make_edge(machine_name: StaticText, from_state: StaticText, msg: StaticText, to_state: StaticText) -> TransitionEdge
Std.Durable.make_step :: pub fn make_step(step_seq: Int, state_name: StaticText, action_name: Text, payload_json: Text, is_compensation: Bool) -> DurableStep
Std.Durable.max_transition_cardinality :: pub fn max_transition_cardinality(state_count: Int, msg_count: Int) -> Int
Std.Durable.new_counter_table :: pub fn new_counter_table(state_count: Int, msg_count: Int, edge_count: Int) -> TransitionCounterTable
Std.Durable.next_op_key :: pub fn next_op_key(tenant: Text, saga_id: Text, step_seq: Int, action_name: Text) -> DurableOpKey
Std.Durable.record_metric_transition :: pub fn record_metric_transition(table: TransitionCounterTable, metric: TransitionMetric) -> TransitionRecordOutcome
Std.Durable.record_table_transition :: pub fn record_table_transition(table: TransitionCounterTable, edge: TransitionEdge) -> TransitionRecordOutcome
Std.Durable.record_trace :: pub fn record_trace(table: TransitionCounterTable, edges: Array(TransitionEdge)) -> TransitionCounterTable
Std.Durable.record_transition :: pub fn record_transition(machine_name: StaticText, from_state: StaticText, msg: StaticText, to_state: StaticText) -> TransitionMetric
Std.Durable.same_edge :: pub fn same_edge(_ a: TransitionEdge, _ b: TransitionEdge) -> Bool
Std.Durable.same_op_key :: pub fn same_op_key(_ a: DurableOpKey, _ b: DurableOpKey) -> Bool
Std.Durable.same_opt_text :: pub fn same_opt_text(_ a: Core.Option.Option(Text), _ b: Core.Option.Option(Text)) -> Bool
Std.Durable.status_code :: pub fn status_code(_ status: SagaStatus) -> Int
Std.Durable.status_from_code :: pub fn status_from_code(_ code: Int) -> Core.Option.Option(SagaStatus)
Std.Durable.tracked_edge_count :: pub fn tracked_edge_count(_ edges: TrackedEdges) -> Int
Std.Durable.transition_metric_name :: pub fn transition_metric_name() -> StaticText
Std.Durable.transition_static_labels :: pub fn transition_static_labels(_ tm: TransitionMetric) -> Array(Std.Metrics.StaticLabel)
Std.Durable.validate_schema_version :: pub fn validate_schema_version(expected_version: Int, expected_hash: Text, persisted_version: Int, persisted_hash: Text) -> Unit fails DurableError
Std.File.File :: pub struct File { id: Text, name: Text, media_type: Text, size: Int, }
Std.File.sample :: pub fn sample(name: Text, media_type: Text, size: Int) -> File
Std.Host.Client.LiveClock :: pub layer LiveClock provides { Std.Clock.Clock } uses { Host } = provide { Std.Clock.Clock: { now: fn() => Core.Time.instant_from_ms(epoch_ms: Services.live_clock_now()), monotonic: fn() => Core.Time.mono_from_ms(mono...
Std.Host.Client.LiveCrypto :: pub layer LiveCrypto provides { Std.Crypto.Crypto } uses { Host } = provide { Std.Crypto.Crypto: { sha256: live_sha256_op, hmac_sha256: live_hmac_sha256_op, jwt_sign_hs256: live_jwt_sign_hs256_op, jwt_verify_hs256: li...
Std.Host.Client.LiveLog :: pub layer LiveLog provides { Std.Log.Log } uses { Host } = provide { Std.Log.Log: { debug: fn(message: StaticText, fields: Array(Std.Log.LogField)) => Services.live_log_emit(level: "debug", message: message, fields: f...
Std.Host.Client.LiveMetrics :: pub layer LiveMetrics provides { Std.Metrics.Metrics } uses { Host } = provide { Std.Metrics.Metrics: { counter_inc: fn(name: StaticText, delta: Int, labels: Array(Std.Metrics.MetricLabel)) => Services.live_metrics_co...
Std.Host.Client.LiveRandom :: pub layer LiveRandom provides { Std.Random.Random } uses { Host } = provide { Std.Random.Random: { bytes: fn(n: Int) => unwrap_random_bytes(r: Services.live_random_bytes_raw(n: n))?, int_range: fn(lo: Int, hi: Int) =>...
Std.Host.Client.LiveTrace :: pub layer LiveTrace provides { Std.Trace.Trace } uses { Host } =
Std.Host.ClientHttp.LiveHttp :: pub layer LiveHttp provides { Std.Http.HttpClient } uses { Host } = provide { Std.Http.HttpClient: { request: live_http_request_op } }
Std.Host.Password.hash :: pub fn hash(_ password: Secret(Text)) -> Text uses { Host, Async }
Std.Host.Password.is_outdated :: pub fn is_outdated(_ stored: Text) -> Bool
Std.Host.Password.verify :: pub fn verify(_ password: Secret(Text), stored: Option(Text)) -> Bool uses { Async }
Std.Host.Server.LiveClock :: pub layer LiveClock provides { Std.Clock.Clock } uses { Host } = provide { Std.Clock.Clock: { now: fn() => Core.Time.instant_from_ms(epoch_ms: Services.live_clock_now()), monotonic: fn() => Core.Time.mono_from_ms(mono...
Std.Host.Server.LiveCrypto :: pub layer LiveCrypto provides { Std.Crypto.Crypto } uses { Host } = provide { Std.Crypto.Crypto: { sha256: live_sha256_op, hmac_sha256: live_hmac_sha256_op, jwt_sign_hs256: live_jwt_sign_hs256_op, jwt_verify_hs256: li...
Std.Host.Server.LiveLog :: pub layer LiveLog provides { Std.Log.Log } uses { Host } = provide { Std.Log.Log: { debug: fn(message: StaticText, fields: Array(Std.Log.LogField)) => Services.live_log_emit(level: "debug", message: message, fields: f...
Std.Host.Server.LiveMetrics :: pub layer LiveMetrics provides { Std.Metrics.Metrics } uses { Host } = provide { Std.Metrics.Metrics: { counter_inc: fn(name: StaticText, delta: Int, labels: Array(Std.Metrics.MetricLabel)) => Services.live_metrics_co...
Std.Host.Server.LiveRandom :: pub layer LiveRandom provides { Std.Random.Random } uses { Host } = provide { Std.Random.Random: { bytes: fn(n: Int) => unwrap_random_bytes(r: Services.live_random_bytes_raw(n: n))?, int_range: fn(lo: Int, hi: Int) =>...
Std.Host.Server.LiveTrace :: pub layer LiveTrace provides { Std.Trace.Trace } uses { Host } =
Std.Host.ServerFile.FileError :: pub type FileError =
Std.Host.ServerFile.read :: pub fn read(_ file: Std.File.File, max_bytes: Int) -> Outcome(Core.Bytes.Bytes, FileError) uses { Host, Async }
Std.Host.ServerFile.save :: pub fn save(_ file: Std.File.File, path: Text) -> Outcome(Unit, FileError) uses { Host, Write, Async }
Std.Host.ServerHttp.LiveHttp :: pub layer LiveHttp provides { Std.Http.HttpClient } uses { Host } = provide { Std.Http.HttpClient: { request: live_http_request_op } }
Std.Host.Session.clear :: pub fn clear() -> Unit uses { Host, Write }
Std.Host.Session.current :: pub fn current() -> Option(Text) uses { Host }
Std.Host.Session.start :: pub fn start(max_age_seconds: Int) -> Text uses { Host, Write }
Std.Http.HttpClient :: pub cap HttpClient in realm shared
Std.Http.HttpError :: pub type HttpError(e) = | Transport(Text) | Timeout | Status { code: Int, err: e } | UnexpectedStatus(Int) | MalformedJson(Text) | SchemaMismatch(Text)
Std.Http.HttpMethod :: pub type HttpMethod = | Get | Post | Put | Patch | Delete
Std.Http.HttpResponse :: pub struct HttpResponse { status: Int, headers: Array((Text, Text)), body: Text, }
Std.Http.RawHttpRequest :: pub struct RawHttpRequest { method: Text, url: Text, headers: Array((Text, Text)), body: Text, hasBody: Bool, idempotencyKey: Text, timeoutMs: Int, }
Std.Http.RawHttpResponse :: pub struct RawHttpResponse { ok: Bool, status: Int, headerList: Array((Text, Text)), bodyText: Text, kind: Text, message: Text, }
Std.Http.SimHttp :: pub layer SimHttp provides { HttpClient } = provide { HttpClient: { request: sim_request_op } }
Std.Http.TracedHttp :: pub layer TracedHttp provides { HttpClient } uses { HttpClient, Std.Trace.Trace } = provide
Std.Http.decode_json :: pub fn decode_json(schema: Schema(a, rd, re), raw: Text) -> Outcome(a, HttpError(Never))
Std.Http.delete :: pub fn delete(url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey), timeout_ms: Int, decode: Schema(a, rd, re), status_err: fn(Int) -> Core.O...
Std.Http.encode_json :: pub fn encode_json(schema: Schema(a, rd, re), value: a) -> Text
Std.Http.get :: pub fn get(url: Text, headers: Array((Text, Text)), timeout_ms: Int, decode: Schema(a, rd, re), status_err: fn(Int) -> Core.Option.Option(e)) -> Outcome(a, HttpError(e)) uses { HttpClient, Async }
Std.Http.patch :: pub fn patch(url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey), timeout_ms: Int, decode: Schema(a, rd, re), status_err: fn(Int) -> Core.Op...
Std.Http.post :: pub fn post(url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey), timeout_ms: Int, decode: Schema(a, rd, re), status_err: fn(Int) -> Core.Opt...
Std.Http.put :: pub fn put(url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey), timeout_ms: Int, decode: Schema(a, rd, re), status_err: fn(Int) -> Core.Opti...
Std.Http.request_json :: pub fn request_json(method: HttpMethod, url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey), timeout_ms: Int, decode: Schema(a, rd, re), sta...
Std.Http.request_raw :: pub fn request_raw(method: HttpMethod, url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey), timeout_ms: Int) -> Outcome(HttpResponse, HttpEr...
Std.HttpClient.Breaker :: pub opaque type Breaker = Ref(BreakerData)
Std.HttpClient.ClientConfig :: pub struct ClientConfig { attempt_timeout_ms: Int, total_deadline_ms: Int, max_response_bytes: Int, allow_private_ips: Bool, allowed_hosts: Array(Text), max_redirects: Int, trace_propagation: TracePropagation, }
Std.HttpClient.ClientError :: pub type ClientError = | SsrfBlocked(Text) | Transport(Text) | Timeout | Aborted(Text) | ResponseTooLarge { max_bytes: Int, seen_bytes: Int } | CircuitOpen { retry_after_ms: Int } | RedirectBlocked(Text) | InvalidConf...
Std.HttpClient.ClientRequest :: pub struct ClientRequest { method: HttpMethod, url: Text, headers: Array((Text, Text)), body: Core.Option.Option(Core.Bytes.Bytes), traceparent: Core.Option.Option(Text), idempotency_key: Core.Option.Option(Std.Ui.OpK...
Std.HttpClient.ClientResponse :: pub struct ClientResponse { status: Int, headers: Array((Text, Text)), body: Core.Bytes.Bytes, final_url: Text, }
Std.HttpClient.HttpMethod :: pub type HttpMethod = | Get | Head | Post | Put | Patch | Delete | Options
Std.HttpClient.LiveHttpClient :: pub layer LiveHttpClient provides { OutboundHttp } uses { Host } = provide { OutboundHttp: { send_read: live_send_read_op, send_write: live_send_write_op, send_idempotent_write: live_send_idempotent_write_op, send_str...
Std.HttpClient.OutboundHttp :: pub cap OutboundHttp in realm server
Std.HttpClient.RawClientRequest :: pub struct RawClientRequest { method: Text, url: Text, headers: Array((Text, Text)), body: Core.Bytes.Bytes, hasBody: Bool, timeoutMs: Int, maxBytes: Int, allowPrivate: Bool, allowedHosts: Array(Text), maxRedirects: I...
Std.HttpClient.RawClientResponse :: pub struct RawClientResponse { ok: Bool, status: Int, headers: Array((Text, Text)), body: Core.Bytes.Bytes, finalUrl: Text, kind: Text, message: Text, seenBytes: Int, }
Std.HttpClient.ReadMethod :: pub type ReadMethod = | Get | Head
Std.HttpClient.SimHttpClient :: pub layer SimHttpClient provides { OutboundHttp } = provide { OutboundHttp: { send_read: sim_send_read_op, send_write: sim_send_write_op, send_idempotent_write: sim_send_idempotent_write_op, send_stream_read: sim_send...
Std.HttpClient.StreamMeta :: pub struct StreamMeta { status: Int, headers: Array((Text, Text)), final_url: Text, total_bytes: Int, }
Std.HttpClient.TracePropagation :: pub type TracePropagation = | SameOrigin(Text) | Allowlist(Array(Text)) | Disabled
Std.HttpClient.TracedHttpClient :: pub layer TracedHttpClient(origin_policy: TracePropagation) provides { OutboundHttp } uses { OutboundHttp, Std.Trace.Trace } =
Std.HttpClient.breaker_snapshot :: pub fn breaker_snapshot(_ breaker: Breaker) -> Std.CircuitBreaker.State
Std.HttpClient.default_config :: pub fn default_config() -> ClientConfig
Std.HttpClient.find_header :: pub fn find_header(headers: Array((Text, Text)), name: Text) -> Core.Option.Option(Text)
Std.HttpClient.get :: pub fn get(url: Text, config: ClientConfig) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async }
Std.HttpClient.get_stream :: pub fn get_stream(url: Text, config: ClientConfig, on_chunk: fn(Core.Bytes.Bytes) -> Unit) -> Outcome(StreamMeta, ClientError) uses { OutboundHttp, Async }
Std.HttpClient.get_with_breaker :: pub fn get_with_breaker(url: Text, config: ClientConfig, schedule: Std.Schedule.Schedule, breaker: Breaker, now_ms: Int, jitter_permille: Int) -> (Std.CircuitBreaker.State, Outcome(ClientResponse, ClientError)) uses {...
Std.HttpClient.get_with_retry :: pub fn get_with_retry(url: Text, config: ClientConfig, schedule: Std.Schedule.Schedule, now_ms: Int, jitter_permille: Int) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async }
Std.HttpClient.head :: pub fn head(url: Text, config: ClientConfig) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async }
Std.HttpClient.idempotency_key_header :: pub fn idempotency_key_header(key: Std.Ui.OpKey.OpKey) -> Text
Std.HttpClient.is_retryable_method :: pub fn is_retryable_method(_ method: HttpMethod) -> Bool
Std.HttpClient.is_retryable_status :: pub fn is_retryable_status(_ status: Int) -> Bool
Std.HttpClient.is_valid_traceparent :: pub fn is_valid_traceparent(raw: Text) -> Bool
Std.HttpClient.new_breaker :: pub fn new_breaker(cfg: Std.CircuitBreaker.Config) -> Breaker
Std.HttpClient.parse_retry_after :: pub fn parse_retry_after(header_value: Text, now_ms: Int, max_wait_ms: Int) -> Core.Option.Option(Int)
Std.HttpClient.reconfigure_breaker :: pub fn reconfigure_breaker(_ breaker: Breaker, cfg: Std.CircuitBreaker.Config) -> Bool
Std.HttpClient.request :: pub fn request(req: ClientRequest) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async, Write, NonIdempotent }
Std.HttpClient.request_idempotent_write :: pub fn request_idempotent_write(req: ClientRequest, idempotency_key: Std.Ui.OpKey.OpKey) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async, Write }
Std.HttpClient.request_read :: pub fn request_read(method: ReadMethod, url: Text, headers: Array((Text, Text)), traceparent: Core.Option.Option(Text), config: ClientConfig) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async }
Std.HttpClient.request_with_breaker :: pub fn request_with_breaker(req: ClientRequest, schedule: Std.Schedule.Schedule, breaker: Breaker, now_ms: Int, jitter_permille: Int) -> (Std.CircuitBreaker.State, Outcome(ClientResponse, ClientError)) uses { Outbound...
Std.HttpClient.request_with_retry :: pub fn request_with_retry(req: ClientRequest, schedule: Std.Schedule.Schedule, now_ms: Int, jitter_permille: Int) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async, Write, NonIdempotent }
Std.HttpClient.request_write :: pub fn request_write(req: ClientRequest) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Async, Write, NonIdempotent }
Std.HttpClient.should_propagate_trace :: pub fn should_propagate_trace(policy: TracePropagation, target_url: Text) -> Bool
Std.HttpClient.traced_get :: pub fn traced_get(url: Text, config: ClientConfig) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Std.Trace.Trace, Async }
Std.HttpClient.traced_request :: pub fn traced_request(req: ClientRequest) -> Outcome(ClientResponse, ClientError) uses { OutboundHttp, Std.Trace.Trace, Async, Write, NonIdempotent }
Std.HttpClient.validate_url :: pub fn validate_url(url: Text, allow_private_ips: Bool, allowed_hosts: Array(Text)) -> Outcome(Text, ClientError)
Std.HttpServer.AppPage :: pub type AppPage(flags) = | Show(flags) | Missing(flags) | Redirect(Text)
Std.HttpServer.CsrfVerdict :: pub type CsrfVerdict = | Allowed | RejectedOriginMismatch | RejectedOriginNull | RejectedMissingOrigin | RejectedNoAllowedOrigin
Std.HttpServer.Field :: pub struct Field { name: Text, value: Text, }
Std.HttpServer.FileResponse :: pub type FileResponse = | Send { dir: Text, file: Text, download: Core.Option.Option(Text), headers: Array(Field) } | Missing
Std.HttpServer.GetRoute :: pub type GetRoute = | Raw { path: Text, handler: Text } | File { path: Text, handler: Text } | Page { path: Text, handler: Text, view_name: Text } | App { path: Text, handler: Text, app: Text }
Std.HttpServer.MultipartLimits :: pub struct MultipartLimits { max_file_bytes: Int, max_files: Int, max_field_bytes: Int, }
Std.HttpServer.PageRequest :: pub struct PageRequest { path: Text, params: Array(Field), query: Array(Field), cookies: Array(Field), languages: Array(Text), headers: Array(Field), }
Std.HttpServer.RunningServer :: pub struct RunningServer { handle_id: Int, port: Int, url: Text, }
Std.HttpServer.ServeOptions :: pub struct ServeOptions { hostname: Text, port: Int, allowed_origin: Text, max_body_bytes: Int, keep_alive_ms: Int, static_dir: Core.Option.Option(Text), spa_fallback: Core.Option.Option(Text), health_path: Core.Optio...
Std.HttpServer.ServerConfig :: pub struct ServerConfig { hostname: Text, port: Int, allowed_origin: Text, max_body_bytes: Int, keep_alive_ms: Int, }
Std.HttpServer.ServerError :: pub type ServerError = | NotFound | MethodNotAllowed { allow: Text } | PayloadTooLarge | UnsupportedMediaType | UnprocessableEntity(Text) | ForbiddenCsrf(CsrfVerdict) | Unauthorized | InternalDefect { trace_id: Text }
Std.HttpServer.SseFrame :: pub type SseFrame = | Meta { instance_id: Text } | Event { id: Text, data: Text } | KeepAlive | StreamError(Text) | StreamDefect { trace_id: Text }
Std.HttpServer.StatusCode :: pub domain StatusCode = Int in 100..=599
Std.HttpServer.TextResponse :: pub struct TextResponse { status: Int, headers: Array(Field), body: Text, }
Std.HttpServer.best_language :: pub fn best_language(_ wanted: Array(Text), offered: Array(Text), default: Text) -> Text
Std.HttpServer.check_csrf :: pub fn check_csrf(method: Text, has_cookie: Bool, origin: Core.Option.Option(Text), sec_fetch_site: Core.Option.Option(Text), allowed_origin: Text) -> CsrfVerdict
Std.HttpServer.close :: pub fn close(srv: RunningServer) -> Unit uses { Host, Async }
Std.HttpServer.close_server :: pub fn close_server(srv: RunningServer) -> Unit uses { Host, Async }
Std.HttpServer.default_config :: pub fn default_config(allowed_origin: Text) -> ServerConfig
Std.HttpServer.default_multipart_limits :: pub fn default_multipart_limits() -> MultipartLimits
Std.HttpServer.default_serve_options :: pub fn default_serve_options(allowed_origin: Text) -> ServeOptions
Std.HttpServer.format_sse_frame :: pub fn format_sse_frame(_ frame: SseFrame) -> Text
Std.HttpServer.is_unsafe_method :: pub fn is_unsafe_method(_ method: Text) -> Bool
Std.HttpServer.port :: pub fn port(srv: RunningServer) -> Int
Std.HttpServer.serve_modules :: pub fn serve_modules(base_dir: Text, route_modules: Array(Text), opts: ServeOptions) -> Outcome(RunningServer, Text) uses { Host, Async }
Std.HttpServer.status_code_of :: pub fn status_code_of(_ err: ServerError) -> Int
Std.HttpServer.url :: pub fn url(srv: RunningServer) -> Text
Std.KeyedFeed.KeyedFeed :: pub struct KeyedFeed(k, a) { id: Int, dpor_prefix: Text, scope: Scope, }
Std.KeyedFeed.KeyedFeedError :: pub error KeyedFeedError = | InvalidCapacity | Closed
Std.KeyedFeed.active_key_count :: pub fn active_key_count(feed: KeyedFeed(k, a)) -> Int
Std.KeyedFeed.create :: pub fn create(scope: Scope(r), capacity: Int, policy: Std.Channel.OverflowPolicy, on_start: fn(k) -> Unit, on_stop: fn(k) -> Unit) -> KeyedFeed(k, a) fails KeyedFeedError
Std.KeyedFeed.end :: pub fn end(feed: KeyedFeed(k, a), key: k) -> Unit uses { Async }
Std.KeyedFeed.producer_start_count :: pub fn producer_start_count(feed: KeyedFeed(k, a), key: k) -> Int
Std.KeyedFeed.producer_stop_count :: pub fn producer_stop_count(feed: KeyedFeed(k, a), key: k) -> Int
Std.KeyedFeed.publish :: pub fn publish(feed: KeyedFeed(k, a), key: k, item: a) -> Int uses { Async }
Std.KeyedFeed.snapshot_then_changes :: pub fn snapshot_then_changes(scope: Scope(r), open_sub: fn() -> Std.Stream.Stream(c) fails x uses e, load: fn() -> s fails x uses e) -> Std.Stream.Stream(Std.Stream.FeedEvent(s, c)) fails x uses { Async, ..e }
Std.KeyedFeed.subscribe :: pub fn subscribe(feed: KeyedFeed(k, a), scope: Scope(r), key: k) -> Std.Stream.Stream(a) fails KeyedFeedError uses { Async }
Std.KeyedFeed.subscribe_managed :: pub fn subscribe_managed(feed: KeyedFeed(k, a), scope: Scope(r), key: k, run_producer: fn(k) -> Unit uses { Async }) -> Std.Stream.Stream(a) fails KeyedFeedError uses { Async }
Std.KeyedFeed.subscribe_with_policy :: pub fn subscribe_with_policy(feed: KeyedFeed(k, a), scope: Scope(r), key: k, capacity: Int, policy: Std.Channel.OverflowPolicy) -> Std.Stream.Stream(a) fails KeyedFeedError uses { Async }
Std.KeyedFeed.subscriber_count :: pub fn subscriber_count(feed: KeyedFeed(k, a), key: k) -> Int uses { Async }
Std.KeyedFeed.with_managed_subscription :: pub fn with_managed_subscription(feed: KeyedFeed(k, a), key: k, run_producer: fn(k) -> Unit uses { Async }, body: fn(Std.Stream.Stream(a)) -> b fails KeyedFeedError uses e) -> b fails KeyedFeedError uses { Async, ..e }
Std.KeyedFeed.with_subscription :: pub fn with_subscription(feed: KeyedFeed(k, a), key: k, body: fn(Std.Stream.Stream(a)) -> b fails KeyedFeedError uses e) -> b fails KeyedFeedError uses { Async, ..e }
Std.KeyedFeed.with_subscription_try :: pub fn with_subscription_try(feed: KeyedFeed(k, a), key: k, body: fn(Std.Stream.Stream(a)) -> b fails x uses e) -> b fails { KeyedFeedError, ..x } uses { Async, ..e }
Std.Log.FilteredLog :: pub layer FilteredLog(min_level: LogLevel) provides { Log } uses { Log } =
Std.Log.Log :: pub cap Log in realm shared
Std.Log.LogField :: pub type LogField = | Str(StaticText, Text) | Int(StaticText, Int) | Float(StaticText, Float64) | Bool(StaticText, Bool)
Std.Log.LogLevel :: pub type LogLevel = | Debug | Info | Warn | Error
Std.Log.SimLog :: pub layer SimLog provides { Log } = provide { Log: { debug: fn(message: StaticText, fields: Array(LogField)) => Services.sim_log_emit(level: "debug", message: message, fields: fields), info: fn(message: StaticText, fi...
Std.Log.debug_with :: pub fn debug_with(message: StaticText, fields_thunk: fn() -> Array(LogField)) -> Unit uses { Log }
Std.Log.enabled :: pub fn enabled(level: LogLevel) -> Bool uses { Log }
Std.Log.err_with :: pub fn err_with(message: StaticText, fields_thunk: fn() -> Array(LogField)) -> Unit uses { Log }
Std.Log.field_static :: pub fn field_static(key: StaticText, value: Text) -> LogField
Std.Log.field_static_bool :: pub fn field_static_bool(key: StaticText, value: Bool) -> LogField
Std.Log.field_static_float :: pub fn field_static_float(key: StaticText, value: Float64) -> LogField
Std.Log.field_static_int :: pub fn field_static_int(key: StaticText, value: Int) -> LogField
Std.Log.info_with :: pub fn info_with(message: StaticText, fields_thunk: fn() -> Array(LogField)) -> Unit uses { Log }
Std.Log.log_with :: pub fn log_with(level: LogLevel, message: StaticText, fields_thunk: fn() -> Array(LogField)) -> Unit uses { Log }
Std.Log.warn_with :: pub fn warn_with(message: StaticText, fields_thunk: fn() -> Array(LogField)) -> Unit uses { Log }
Std.Log.with_field :: pub fn with_field(key: StaticText, value: Text, body: fn() -> a fails x uses e) -> a fails x uses { Log, ..e }
Std.Log.with_fields :: pub fn with_fields(fields: Array(LogField), body: fn() -> a fails x uses e) -> a fails x uses { Log, ..e }
Std.Metrics.CounterSnapshot :: pub struct CounterSnapshot { name: Text, labels: Text, value: Float64, }
Std.Metrics.GaugeSnapshot :: pub struct GaugeSnapshot { name: Text, labels: Text, value: Float64, }
Std.Metrics.HistogramSnapshot :: pub struct HistogramSnapshot { name: Text, labels: Text, bounds: Array(Float64), counts: Array(Int), cumulative: Bool, count: Int, sum: Float64, min: Float64, max: Float64, }
Std.Metrics.MetricLabel :: pub struct MetricLabel { key: StaticText, value: Text, }
Std.Metrics.MetricStats :: pub struct MetricStats { exported_count: Int, dropped_count: Int, cardinality_overflow_count: Int, }
Std.Metrics.Metrics :: pub cap Metrics in realm shared
Std.Metrics.MetricsSnapshot :: pub struct MetricsSnapshot { counters: Array(CounterSnapshot), gauges: Array(GaugeSnapshot), histograms: Array(HistogramSnapshot), stats: MetricStats, }
Std.Metrics.SimMetrics :: pub layer SimMetrics provides { Metrics } = provide { Metrics: { counter_inc: fn(name: StaticText, delta: Int, labels: Array(MetricLabel)) => Services.sim_metrics_counter_inc(name: name, delta: delta, labels: labels),...
Std.Metrics.StaticLabel :: pub struct StaticLabel { key: StaticText, value: StaticText, }
Std.Metrics.counter_inc_static :: pub fn counter_inc_static(name: StaticText, delta: Int, labels: Array(StaticLabel)) -> Unit uses { Metrics }
Std.Metrics.dynamic_label :: pub fn dynamic_label(key: StaticText, value: Text) -> MetricLabel
Std.Metrics.gauge_set_static :: pub fn gauge_set_static(name: StaticText, value: Float64, labels: Array(StaticLabel)) -> Unit uses { Metrics }
Std.Metrics.histogram_observe_static :: pub fn histogram_observe_static(name: StaticText, value: Float64, labels: Array(StaticLabel)) -> Unit uses { Metrics }
Std.Metrics.label :: pub fn label(key: StaticText, value: Text) -> MetricLabel
Std.Metrics.snapshot :: pub fn snapshot() -> MetricsSnapshot uses { Metrics }
Std.Metrics.static_label :: pub fn static_label(key: StaticText, value: StaticText) -> StaticLabel
Std.Metrics.stats :: pub fn stats() -> MetricStats uses { Metrics }
Std.Outbox.AckDecision :: pub type AckDecision = | AckAccepted | AckRejectedStaleLease | AckRejectedWrongStatus
Std.Outbox.ClaimDecision :: pub type ClaimDecision = | Claimable { next_lease_until_ms: Int } | NotClaimable
Std.Outbox.DedupDecision :: pub type DedupDecision = | ProcessOnce | AlreadyProcessed
Std.Outbox.FailureDecision :: pub type FailureDecision = | ScheduleRetry { next_attempts: Int, available_at_ms: Int } | MoveToDlq { final_attempts: Int } | FailureIgnored
Std.Outbox.OutboxConfig :: pub struct OutboxConfig { lease_duration_ms: Int, max_retries: Int, batch_size: Int, base_backoff_ms: Int, max_backoff_ms: Int, }
Std.Outbox.OutboxKey :: pub struct OutboxKey { tenant: Text, op_key: Text, event_type: Text, event_seq: Int, }
Std.Outbox.OutboxRecord :: pub struct OutboxRecord { id: Int, tenant: Text, op_key: Text, event_type: Text, event_seq: Int, payload_json: Text, trace_ctx: Core.Option.Option(Text), status: OutboxStatus, attempts: Int, max_retries: Int, lease_un...
Std.Outbox.OutboxStatus :: pub type OutboxStatus = | Pending | Leased | Acked | DeadLettered
Std.Outbox.compute_backoff_ms :: pub fn compute_backoff_ms(cfg: OutboxConfig, next_attempts: Int) -> Int
Std.Outbox.decide_ack :: pub fn decide_ack(status: OutboxStatus, owner_worker: Text, caller_worker: Text, current_token: Int, claim_token: Int, lease_until_ms: Int, now_ms: Int) -> AckDecision
Std.Outbox.decide_claim :: pub fn decide_claim(status: OutboxStatus, lease_until_ms: Int, available_at_ms: Int, now_ms: Int, cfg: OutboxConfig) -> ClaimDecision
Std.Outbox.decide_consumer_dedup :: pub fn decide_consumer_dedup(already_recorded: Bool) -> DedupDecision
Std.Outbox.decide_failure :: pub fn decide_failure(cfg: OutboxConfig, status: OutboxStatus, attempts: Int, max_retries: Int, now_ms: Int) -> FailureDecision
Std.Outbox.default_config :: pub fn default_config() -> OutboxConfig
Std.Outbox.is_lease_expired :: pub fn is_lease_expired(status: OutboxStatus, lease_until_ms: Int, now_ms: Int) -> Bool
Std.Outbox.is_valid_trace_ctx :: pub fn is_valid_trace_ctx(trace_ctx: Core.Option.Option(Text), byte_len: Int) -> Bool
Std.Outbox.make_key :: pub fn make_key(tenant: Text, op_key: Text, event_type: Text, event_seq: Int) -> Core.Option.Option(OutboxKey)
Std.Outbox.next_event_seq :: pub fn next_event_seq(current_seq: Int) -> Int
Std.Outbox.status_code :: pub fn status_code(_ status: OutboxStatus) -> Int
Std.Outbox.status_from_code :: pub fn status_from_code(_ code: Int) -> Core.Option.Option(OutboxStatus)
Std.Pool.Pool :: pub opaque type Pool(a) = PoolInner
Std.Pool.PoolConfig :: pub struct PoolConfig { min_size: Int, max_size: Int, idle_ttl_ms: Int, acquire_timeout_ms: Int, }
Std.Pool.PoolError :: pub error PoolError = | InvalidConfig(Text) | AcquireTimeout | PoolClosed | OpenFailed(Text) | ValidateFailed(Text)
Std.Pool.PoolItemState :: pub type PoolItemState = | Opening | Idle | Leased | Draining | Quarantined | Closed
Std.Pool.PoolStats :: pub struct PoolStats { opening: Int, idle: Int, leased: Int, quarantined: Int, waiters: Int, total_borrows: Int, total_timeouts: Int, }
Std.Pool.close :: pub fn close(pool: Pool(a)) -> Unit uses { Async }
Std.Pool.default_config :: pub fn default_config() -> PoolConfig
Std.Pool.is_closed :: pub fn is_closed(pool: Pool(a)) -> Bool
Std.Pool.make :: pub fn make(scope: Scope(r), config: PoolConfig, open: fn() -> Outcome(a, Text) uses { Async }, validate: fn(a) -> Bool uses { Async }, destroy: fn(a) -> Unit uses { Async }) -> Pool(a) fails PoolError uses { Async }
Std.Pool.stats :: pub fn stats(pool: Pool(a)) -> PoolStats
Std.Pool.with_resource :: pub fn with_resource(scope: Scope(r), pool: Pool(a), use: fn(a) -> b fails x uses e) -> b fails { PoolError, ..x } uses { Async, ..e }
Std.PubSub.PubSub :: pub struct PubSub(a) { id: Int, dpor_key: Text, scope: Scope, }
Std.PubSub.PubSubError :: pub error PubSubError = | InvalidCapacity | Closed
Std.PubSub.close :: pub fn close(pubsub: PubSub(a)) -> Unit uses { Async }
Std.PubSub.create :: pub fn create(scope: Scope(r)) -> PubSub(a)
Std.PubSub.publish :: pub fn publish(pubsub: PubSub(a), item: a) -> Int uses { Async }
Std.PubSub.subscribe :: pub fn subscribe(pubsub: PubSub(a), scope: Scope(r), capacity: Int, policy: Std.Channel.OverflowPolicy) -> Std.Stream.Stream(a) fails PubSubError uses { Async }
Std.PubSub.subscriber_count :: pub fn subscriber_count(pubsub: PubSub(a)) -> Int uses { Async }
Std.PubSub.with_subscription :: pub fn with_subscription(pubsub: PubSub(a), capacity: Int, policy: Std.Channel.OverflowPolicy, body: fn(Std.Stream.Stream(a)) -> b fails PubSubError uses e) -> b fails PubSubError uses { Async, ..e }
Std.PubSub.with_subscription_try :: pub fn with_subscription_try(pubsub: PubSub(a), capacity: Int, policy: Std.Channel.OverflowPolicy, body: fn(Std.Stream.Stream(a)) -> b fails x uses e) -> b fails { PubSubError, ..x } uses { Async, ..e }
Std.Random.Random :: pub cap Random in realm shared
Std.Random.RandomError :: pub error RandomError = | InvalidLength | InvalidRange
Std.Random.SimRandom :: pub layer SimRandom provides { Random } = provide { Random: { bytes: fn(n: Int) => unwrap_bytes(r: Services.sim_random_bytes_raw(n: n))?, int_range: fn(lo: Int, hi: Int) => unwrap_int(r: Services.sim_random_int_range_...
Std.Random.uuid_v4 :: pub fn uuid_v4() -> Text fails RandomError uses { Random }
Std.Random.uuid_v7 :: pub fn uuid_v7(now: Core.Time.Instant) -> Text fails RandomError uses { Random }
Std.Random.uuid_v7_now :: pub fn uuid_v7_now() -> Text fails RandomError uses { Std.Clock.Clock, Random }
Std.RateLimiter.Config :: pub struct Config { rate_per_period: Int, period_ms: Int, burst: Int, }
Std.RateLimiter.LimitDecision :: pub type LimitDecision = | Allowed | Limited { retry_after_ms: Int }
Std.RateLimiter.State :: pub struct State { last_ms: Int, debt_ticks: Int, evictable_at_ms: Int, }
Std.RateLimiter.ceil_div :: pub fn ceil_div(num: Int, den: Int) -> Int
Std.RateLimiter.config :: pub fn config(rate_per_period: Int, period_ms: Int, burst: Int) -> Config
Std.RateLimiter.evictable_matches_tat :: pub fn evictable_matches_tat(_ state: State, cfg: Config, now_ms: Int) -> Bool
Std.RateLimiter.from_interval_ms :: pub fn from_interval_ms(interval_ms: Int, burst: Int) -> Config
Std.RateLimiter.init :: pub fn init(now_ms: Int) -> State
Std.RateLimiter.is_evictable :: pub fn is_evictable(_ state: State, now_ms: Int) -> Bool
Std.RateLimiter.per_second :: pub fn per_second(rate_per_second: Int, burst: Int) -> Config
Std.RateLimiter.readmit_after_retry :: pub fn readmit_after_retry(_ state: State, cfg: Config, now_ms: Int, cost: Int) -> Bool
Std.RateLimiter.remaining_burst :: pub fn remaining_burst(_ state: State, cfg: Config, now_ms: Int) -> Int
Std.RateLimiter.try_acquire :: pub fn try_acquire(_ state: State, cfg: Config, now_ms: Int, cost: Int) -> (State, LimitDecision)
Std.RateLimiter.valid_state :: pub fn valid_state(_ state: State, cfg: Config) -> Bool
Std.Router.back :: pub fn back() -> Outcome(Unit, Text) uses { Host, Write, NonIdempotent }
Std.Router.current_path :: pub fn current_path() -> Outcome(Text, Text) uses { Host }
Std.Router.forward :: pub fn forward() -> Outcome(Unit, Text) uses { Host, Write, NonIdempotent }
Std.Router.origin :: pub fn origin() -> Text uses { Host }
Std.Router.push :: pub fn push(path: Text) -> Outcome(Unit, Text) uses { Host, Write, NonIdempotent }
Std.Router.replace :: pub fn replace(path: Text) -> Outcome(Unit, Text) uses { Host, Write, NonIdempotent }
Std.Schedule.BoundedDelay :: pub struct BoundedDelay { delay_ms: Int, }
Std.Schedule.ExpConfig :: pub struct ExpConfig { base_ms: Int, cap_ms: Int, jitter: JitterMode, }
Std.Schedule.JitterMode :: pub type JitterMode = | None | Equal | Full
Std.Schedule.Schedule :: pub type Schedule = | Fixed { delay_ms: Int } | Exponential(ExpConfig) | MaxAttempts { limit: Int } | MaxElapsed { max_ms: Int } | AndThen { ops: Array(Int) } | Intersect { ops: Array(Int) }
Std.Schedule.ScheduleDecision :: pub type ScheduleDecision = | Wait(Int) | Stop
Std.Schedule.SchedulePhase :: pub struct SchedulePhase { has_exp: Bool, base_ms: Int, cap_ms: Int, jitter: JitterMode, min_delay_ms: Int, max_attempts: Int, max_elapsed_ms: Int, }
Std.Schedule.ScheduleState :: pub struct ScheduleState { attempt: Int, stopped_at: Array(Int), }
Std.Schedule.and_then :: pub fn and_then(first: Schedule, second: Schedule) -> Schedule
Std.Schedule.apply_jitter_ms :: pub fn apply_jitter_ms(raw_delay_ms: Int, mode: JitterMode, jitter_permille: Int) -> Int
Std.Schedule.delay_or :: pub fn delay_or(_ dec: ScheduleDecision, fallback_ms: Int) -> Int
Std.Schedule.effective_jitter_permille :: pub fn effective_jitter_permille(mode: JitterMode, jitter_permille: Int) -> Int
Std.Schedule.exp_backoff_ms :: pub fn exp_backoff_ms(base_ms: Int, cap_ms: Int, attempt: Int) -> Int
Std.Schedule.exponential :: pub fn exponential(base_ms: Int, cap_ms: Int) -> Schedule
Std.Schedule.exponential_with_jitter :: pub fn exponential_with_jitter(base_ms: Int, cap_ms: Int, jitter: JitterMode) -> Schedule
Std.Schedule.fixed :: pub fn fixed(delay_ms: Int) -> Schedule
Std.Schedule.init_state :: pub fn init_state(_ sched: Schedule) -> ScheduleState
Std.Schedule.intersect :: pub fn intersect(left: Schedule, right: Schedule) -> Schedule
Std.Schedule.is_wait :: pub fn is_wait(_ dec: ScheduleDecision) -> Bool
Std.Schedule.max_attempts :: pub fn max_attempts(limit: Int) -> Schedule
Std.Schedule.max_elapsed :: pub fn max_elapsed(max_ms: Int) -> Schedule
Std.Schedule.next_phase_attempt :: pub fn next_phase_attempt(attempt: Int, left_budget: Int) -> Int
Std.Schedule.retry_decision :: pub fn retry_decision(_ sched: Schedule, attempt: Int, elapsed_ms: Int, jitter_permille: Int, retryable: Bool) -> ScheduleDecision
Std.Schedule.retry_decision_state :: pub fn retry_decision_state(_ sched: Schedule, state: ScheduleState, elapsed_ms: Int, jitter_permille: Int, retryable: Bool) -> (ScheduleState, ScheduleDecision)
Std.Schedule.scale_permille :: pub fn scale_permille(raw_delay_ms: Int, permille: Int) -> Int
Std.Schedule.step :: pub fn step(_ sched: Schedule, attempt: Int, elapsed_ms: Int, jitter_permille: Int) -> ScheduleDecision
Std.Schedule.step_phase :: pub fn step_phase(_ p: SchedulePhase, attempt: Int, elapsed_ms: Int, jitter_permille: Int) -> ScheduleDecision
Std.Schedule.step_state :: pub fn step_state(_ sched: Schedule, state: ScheduleState, elapsed_ms: Int, jitter_permille: Int) -> (ScheduleState, ScheduleDecision)
Std.Schedule.to_phase :: pub fn to_phase(_ sched: Schedule) -> SchedulePhase
Std.Server.IngressTrace :: pub struct IngressTrace { trace_id: Text, span_id: Text, parent_span_id: Core.Option.Option(Text), remote_link: Core.Option.Option(SpanLink), tracestate: Text, sampled: Bool, remote_valid: Bool, traceparent: Text, }
Std.Server.IngressTraceConfig :: pub struct IngressTraceConfig { remote_policy: RemoteParentPolicy, sampler: SamplerPolicy, max_per_sec: Int, burst: Int, }
Std.Server.LifecycleConfig :: pub struct LifecycleConfig { drain_timeout_ms: Int, flush_timeout_ms: Int, max_in_flight: Int, }
Std.Server.ParsedTraceparent :: pub struct ParsedTraceparent { valid: Bool, version: Text, trace_id: Text, parent_id: Text, flags: Text, sampled: Bool, }
Std.Server.ProbeResult :: pub struct ProbeResult { status: Int, body: Text, }
Std.Server.RemoteParentPolicy :: pub type RemoteParentPolicy = | LinkOnly | TrustContinue
Std.Server.SamplerHandle :: pub opaque type SamplerHandle = SamplerHandleInner
Std.Server.SamplerPolicy :: pub type SamplerPolicy = | Off | Ratio(Int) | TrustedParent
Std.Server.SamplerStats :: pub struct SamplerStats { total: Int, sampled: Int, rate_limited_drops: Int, tokens_remaining: Int, }
Std.Server.ServerHandle :: pub opaque type ServerHandle = ServerHandleInner
Std.Server.ServerState :: pub type ServerState = | Running | Draining | Stopped
Std.Server.ServerStats :: pub struct ServerStats { state: ServerState, in_flight: Int, deferred_count: Int, total_requests: Int, shed_requests: Int, }
Std.Server.ShutdownReport :: pub struct ShutdownReport { ok: Bool, exit_code: Int, drain_timed_out: Bool, remaining_in_flight: Int, teardown_errors: Int, flush_timed_out: Bool, flush_errors_swallowed: Int, }
Std.Server.SpanLink :: pub struct SpanLink { trace_id: Text, span_id: Text, flags: Text, }
Std.Server.begin_request :: pub fn begin_request(srv: ServerHandle) -> Bool
Std.Server.create :: pub fn create(config: LifecycleConfig) -> ServerHandle
Std.Server.create_sampler :: pub fn create_sampler(config: IngressTraceConfig) -> SamplerHandle
Std.Server.default_ingress_config :: pub fn default_ingress_config() -> IngressTraceConfig
Std.Server.default_lifecycle_config :: pub fn default_lifecycle_config() -> LifecycleConfig
Std.Server.defer :: pub fn defer(srv: ServerHandle, req_ctx: c, cb: fn() -> Unit) -> Text
Std.Server.destroy :: pub fn destroy(srv: ServerHandle) -> Unit
Std.Server.destroy_sampler :: pub fn destroy_sampler(sampler: SamplerHandle) -> Unit
Std.Server.end_request :: pub fn end_request(srv: ServerHandle) -> Unit
Std.Server.extract_ingress_trace :: pub fn extract_ingress_trace(sampler: SamplerHandle, traceparent: Text, tracestate: Text, now_ms: Int) -> IngressTrace
Std.Server.install_signal_handlers :: pub fn install_signal_handlers(srv: ServerHandle) -> Bool uses { Host }
Std.Server.on_teardown :: pub fn on_teardown(srv: ServerHandle, scope: Scope(r), cb: fn() -> Unit) -> Unit
Std.Server.on_teardown_async :: pub fn on_teardown_async(srv: ServerHandle, scope: Scope(r), cb: fn() -> Unit uses { Async }) -> Unit
Std.Server.on_telemetry_flush :: pub fn on_telemetry_flush(srv: ServerHandle, scope: Scope(r), cb: fn() -> Unit) -> Unit
Std.Server.on_telemetry_flush_async :: pub fn on_telemetry_flush_async(srv: ServerHandle, scope: Scope(r), cb: fn() -> Unit uses { Async }) -> Unit
Std.Server.parse_traceparent :: pub fn parse_traceparent(raw: Text) -> ParsedTraceparent
Std.Server.probe_healthz :: pub fn probe_healthz(srv: ServerHandle) -> ProbeResult
Std.Server.probe_readyz :: pub fn probe_readyz(srv: ServerHandle) -> ProbeResult
Std.Server.sampler_stats :: pub fn sampler_stats(sampler: SamplerHandle) -> SamplerStats
Std.Server.sanitize_tracestate :: pub fn sanitize_tracestate(raw: Text) -> Text
Std.Server.shutdown :: pub fn shutdown(srv: ServerHandle) -> ShutdownReport uses { Async }
Std.Server.stats :: pub fn stats(srv: ServerHandle) -> ServerStats
Std.Sql.Db :: pub cap Db in realm server
Std.Sql.DurableObjectDb :: pub layer DurableObjectDb(scope: Scope(r)) provides { Db } uses { Host } fails SqlError =
Std.Sql.FileDb :: pub layer FileDb(scope: Scope(r)) provides { Db } uses { Host } fails SqlError =
Std.Sql.MemoryDb :: pub layer MemoryDb(scope: Scope(r)) provides { Db } fails SqlError =
Std.Sql.Migration :: pub struct Migration { version: Int, name: StaticText, sql: StaticText, }
Std.Sql.SimSql :: pub layer SimSql(scope: Scope(r)) provides { Db } fails SqlError =
Std.Sql.Sql :: pub opaque type Sql(mode) = SqlInner
Std.Sql.SqlError :: pub error SqlError = | ReadOnlyViolation(Text) | SyntaxError(Text) | ConstraintViolation(Text) | Decode(Text) | NotFound | MultipleRows(Int) | TransactionError(Text) | MigrationTampered(Int, Text) | MigrationMissing(I...
Std.Sql.SqlParam :: pub type SqlParam = | Null | Int(Int) | Float(Float64) | Text(Text) | Bool(Bool) | Bytes(Core.Bytes.Bytes) | JsonArray(Array(SqlParam))
Std.Sql.SqlRead :: pub type SqlRead = | SqlRead
Std.Sql.SqlWrite :: pub type SqlWrite = | SqlWrite
Std.Sql.TracedDb :: pub layer TracedDb provides { Db } uses { Db, Std.Trace.Trace } = provide
Std.Sql.Tx :: pub opaque type Tx(r) = TxInner
Std.Sql.TxScope :: pub type TxScope = | TxScope
Std.Sql.after_commit :: pub fn after_commit(tx: Tx(r), f: fn() -> Unit uses sync e) -> Unit uses { Db, ..sync e }
Std.Sql.all :: pub fn all(q: Sql(SqlRead), row: Schema(a, rd, re)) -> Array(a) fails SqlError uses { Db }
Std.Sql.all_writing :: pub fn all_writing(q: Sql(SqlWrite), row: Schema(a, rd, re)) -> Array(a) fails SqlError uses { Db, Write }
Std.Sql.as_write :: pub fn as_write(q: Sql(SqlRead)) -> Sql(SqlWrite)
Std.Sql.concat :: pub fn concat(parts: Array(Sql(m))) -> Sql(m)
Std.Sql.configure_durable_object :: pub fn configure_durable_object(binding_name: Text) -> Unit uses { Host }
Std.Sql.configure_file_path :: pub fn configure_file_path(path: Text) -> Unit uses { Host }
Std.Sql.configure_sim_key :: pub fn configure_sim_key(db_key: Text) -> Unit
Std.Sql.durable_object :: pub fn durable_object(binding_name: Text, body: fn() -> a fails { SqlError, ..x } uses { Db, ..e }) -> a fails { SqlError, ..x } uses { Host, ..e }
Std.Sql.error_text :: pub fn error_text(_ why: SqlError) -> Text
Std.Sql.execute :: pub fn execute(q: Sql(SqlWrite)) -> Int fails SqlError uses { Db, Write }
Std.Sql.file :: pub fn file(path: Text, body: fn() -> a fails { SqlError, ..x } uses { Db, ..e }) -> a fails { SqlError, ..x } uses { Host, ..e }
Std.Sql.maybe_one :: pub fn maybe_one(q: Sql(SqlRead), row: Schema(a, rd, re)) -> Core.Option.Option(a) fails SqlError uses { Db }
Std.Sql.memory :: pub fn memory(body: fn() -> a fails { SqlError, ..x } uses { Db, ..e }) -> a fails { SqlError, ..x } uses e
Std.Sql.migrate :: pub fn migrate(migrations: Array(Migration)) -> Unit fails SqlError uses { Db, Write }
Std.Sql.one :: pub fn one(q: Sql(SqlRead), row: Schema(a, rd, re)) -> a fails SqlError uses { Db }
Std.Sql.read :: pub fn read(sql: StaticText, params: Array(SqlParam)) -> Sql(SqlRead)
Std.Sql.sim :: pub fn sim(db_key: Text, body: fn() -> a fails { SqlError, ..x } uses { Db, ..e }) -> a fails { SqlError, ..x } uses e
Std.Sql.transaction :: pub fn transaction(body: fn(Tx(TxScope)) -> a fails { SqlError, ..x } uses sync e) -> a fails { SqlError, ..x } uses { Db, Write, ..sync e }
Std.Sql.when :: pub fn when(cond: Bool, piece: Sql(m)) -> Sql(m)
Std.Sql.write :: pub fn write(sql: StaticText, params: Array(SqlParam)) -> Sql(SqlWrite)
Std.SqlAsync.AsyncDb :: pub cap AsyncDb in realm server
Std.SqlAsync.AsyncSql :: pub opaque type AsyncSql(mode) = AsyncSqlInner
Std.SqlAsync.AsyncTx :: pub opaque type AsyncTx(r) = AsyncTxInner
Std.SqlAsync.AsyncTxScope :: pub type AsyncTxScope = | AsyncTxScope
Std.SqlAsync.CommitOutcome :: pub type CommitOutcome(a, e) = | Committed(a) | RolledBack(e) | CommitUnknown
Std.SqlAsync.RawAsyncCommit :: pub struct RawAsyncCommit { status: Int, err_code: Int, message: Text, }
Std.SqlAsync.RawAsyncCount :: pub struct RawAsyncCount { err_code: Int, message: Text, changes: Int, }
Std.SqlAsync.RawAsyncCursor :: pub struct RawAsyncCursor { err_code: Int, message: Text, cursor_id: Int, }
Std.SqlAsync.RawAsyncCursorNext :: pub struct RawAsyncCursorNext { err_code: Int, message: Text, done: Bool, row: RawAsyncRow, row_bytes: Int, }
Std.SqlAsync.RawAsyncRow :: pub opaque type RawAsyncRow = Text
Std.SqlAsync.RawAsyncRows :: pub struct RawAsyncRows { err_code: Int, message: Text, detail_int: Int, rows: Array(RawAsyncRow), }
Std.SqlAsync.RawAsyncStatus :: pub struct RawAsyncStatus { err_code: Int, message: Text, detail_int: Int, }
Std.SqlAsync.RawAsyncTxBegin :: pub struct RawAsyncTxBegin { err_code: Int, message: Text, conn_id: Int, tx_id: Int, }
Std.SqlAsync.all :: pub fn all(q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> Array(a) fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.all_writing :: pub fn all_writing(q: AsyncSql(Std.Sql.SqlWrite), row: Schema(a, rd, re)) -> Array(a) fails Std.Sql.SqlError uses { AsyncDb, Write, Async }
Std.SqlAsync.as_write :: pub fn as_write(q: AsyncSql(Std.Sql.SqlRead)) -> AsyncSql(Std.Sql.SqlWrite)
Std.SqlAsync.concat :: pub fn concat(parts: Array(AsyncSql(m))) -> AsyncSql(m)
Std.SqlAsync.execute :: pub fn execute(q: AsyncSql(Std.Sql.SqlWrite)) -> Int fails Std.Sql.SqlError uses { AsyncDb, Write, Async }
Std.SqlAsync.maybe_one :: pub fn maybe_one(q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> Core.Option.Option(a) fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.migrate :: pub fn migrate(migrations: Array(Std.Sql.Migration)) -> Unit fails Std.Sql.SqlError uses { AsyncDb, Write, Async }
Std.SqlAsync.one :: pub fn one(q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> a fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.read :: pub fn read(sql: StaticText, params: Array(Std.Sql.SqlParam)) -> AsyncSql(Std.Sql.SqlRead)
Std.SqlAsync.read_transaction :: pub fn read_transaction(body: fn(AsyncTx(AsyncTxScope)) -> Outcome(a, e) fails Std.Sql.SqlError uses { AsyncDb, Async, ..u }) -> CommitOutcome(a, e) fails Std.Sql.SqlError uses { AsyncDb, Async, ..u }
Std.SqlAsync.stream :: pub fn stream(scope: Scope(r), q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re), max_rows: Int, max_bytes: Int) -> Std.Stream.Stream(Outcome(a, Std.Sql.SqlError)) fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.stream_with_idle_timeout :: pub fn stream_with_idle_timeout(scope: Scope(r), q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re), max_rows: Int, max_bytes: Int, idle_timeout_ms: Int) -> Std.Stream.Stream(Outcome(a, Std.Sql.SqlError)) fails Std....
Std.SqlAsync.transaction :: pub fn transaction(body: fn(AsyncTx(AsyncTxScope)) -> Outcome(a, e) fails Std.Sql.SqlError uses { AsyncDb, Write, Async, ..u }) -> CommitOutcome(a, e) fails Std.Sql.SqlError uses { AsyncDb, Write, Async, ..u }
Std.SqlAsync.tx_all :: pub fn tx_all(tx: AsyncTx(r), q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> Array(a) fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.tx_all_writing :: pub fn tx_all_writing(tx: AsyncTx(r), q: AsyncSql(Std.Sql.SqlWrite), row: Schema(a, rd, re)) -> Array(a) fails Std.Sql.SqlError uses { AsyncDb, Write, Async }
Std.SqlAsync.tx_execute :: pub fn tx_execute(tx: AsyncTx(r), q: AsyncSql(Std.Sql.SqlWrite)) -> Int fails Std.Sql.SqlError uses { AsyncDb, Write, Async }
Std.SqlAsync.tx_maybe_one :: pub fn tx_maybe_one(tx: AsyncTx(r), q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> Core.Option.Option(a) fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.tx_one :: pub fn tx_one(tx: AsyncTx(r), q: AsyncSql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> a fails Std.Sql.SqlError uses { AsyncDb, Async }
Std.SqlAsync.when :: pub fn when(cond: Bool, piece: AsyncSql(m)) -> AsyncSql(m)
Std.SqlAsync.write :: pub fn write(sql: StaticText, params: Array(Std.Sql.SqlParam)) -> AsyncSql(Std.Sql.SqlWrite)
Std.Storage.indexed_get :: pub fn indexed_get(db: Text, key: Text) -> Outcome(Core.Option.Option(Text), Text) uses { Host, Async }
Std.Storage.indexed_remove :: pub fn indexed_remove(db: Text, key: Text) -> Outcome(Unit, Text) uses { Host, Async, Write }
Std.Storage.indexed_set :: pub fn indexed_set(db: Text, key: Text, value: Text) -> Outcome(Unit, Text) uses { Host, Async, Write }
Std.Storage.local_get :: pub fn local_get(key: Text) -> Outcome(Core.Option.Option(Text), Text) uses { Host }
Std.Storage.local_remove :: pub fn local_remove(key: Text) -> Outcome(Unit, Text) uses { Host, Write }
Std.Storage.local_set :: pub fn local_set(key: Text, value: Text) -> Outcome(Unit, Text) uses { Host, Write }
Std.Stream.FeedEvent :: pub type FeedEvent(s, c) = | Snapshot(s) | Change(c)
Std.Stream.Stream :: pub struct Stream(a) { id: Int, dpor_key: Text, scope: Scope, }
Std.Stream.StreamError :: pub error StreamError = | InvalidArgument | Closed
Std.Stream.batch_window :: pub fn batch_window(scope: Scope(r), stream: Stream(a), ms: Int, max: Int) -> Stream(Array(a)) fails StreamError
Std.Stream.close :: pub fn close(stream: Stream(a)) -> Unit
Std.Stream.collect :: pub fn collect(stream: Stream(a)) -> Array(a) uses { Async }
Std.Stream.each :: pub fn each(stream: Stream(a), f: fn(a) -> Unit fails x uses sync e) -> Unit fails x uses { Async, ..sync e }
Std.Stream.each_async :: pub fn each_async(stream: Stream(a), f: fn(a) -> Unit fails x uses { Async }) -> Unit fails x uses { Async }
Std.Stream.empty :: pub fn empty(scope: Scope(r)) -> Stream(a)
Std.Stream.filter :: pub fn filter(stream: Stream(a), pred: fn(a) -> Bool) -> Stream(a)
Std.Stream.from_array :: pub fn from_array(scope: Scope(r), items: Array(a)) -> Stream(a)
Std.Stream.from_channel :: pub fn from_channel(ch: Std.Channel.Channel(a)) -> Stream(a)
Std.Stream.map :: pub fn map(stream: Stream(a), f: fn(a) -> b) -> Stream(b)
Std.Stream.merge :: pub fn merge(scope: Scope(r), left: Stream(a), right: Stream(a)) -> Stream(a) uses { Async }
Std.Stream.next :: pub fn next(stream: Stream(a)) -> Core.Option.Option(a) uses { Async }
Std.Stream.prepend_one :: pub fn prepend_one(scope: Scope(r), first: a, rest: Stream(a)) -> Stream(a)
Std.Stream.snapshot_then_changes :: pub fn snapshot_then_changes(scope: Scope(r), subscribe: fn() -> Stream(c) fails x uses e, load: fn() -> s fails x uses e) -> Stream(FeedEvent(s, c)) fails x uses { Async, ..e }
Std.Stream.take :: pub fn take(stream: Stream(a), n: Int) -> Stream(a)
Std.Stream.take_until :: pub fn take_until(stream: Stream(a), pred: fn(a) -> Bool) -> Stream(a)
Std.Stream.wrap_handle :: pub fn wrap_handle(scope: Scope(r), id: Int, dpor_key: Text) -> Stream(a)
Std.Sync.Deferred :: pub struct Deferred(a) { id: Int, dpor_key: Text, scope: Scope, }
Std.Sync.FiberMap :: pub struct FiberMap(k) { id: Int, dpor_key: Text, scope: Scope, }
Std.Sync.Latch :: pub struct Latch { id: Int, dpor_key: Text, scope: Scope, }
Std.Sync.Mutex :: pub struct Mutex { sem: Semaphore, }
Std.Sync.RaceResult :: pub type RaceResult(a, b) = | Left(a) | Right(b)
Std.Sync.RestartPolicy :: pub struct RestartPolicy { max_restarts: Int, window_ms: Int, base_delay_ms: Int, max_delay_ms: Int, }
Std.Sync.Semaphore :: pub struct Semaphore { id: Int, max_permits: Int, dpor_key: Text, scope: Scope, }
Std.Sync.Supervisor :: pub struct Supervisor { id: Int, dpor_key: Text, scope: Scope, }
Std.Sync.SupervisorStats :: pub struct SupervisorStats { active_fibers: Int, total_restarts: Int, tripped_count: Int, }
Std.Sync.SyncError :: pub error SyncError = | InvalidPermits | ExceedsMaxPermits | Closed | EmptyTasks | AllFailed | CrashLoop | InvalidConfig
Std.Sync.deferred_await :: pub fn deferred_await(d: Deferred(a)) -> a uses { Async }
Std.Sync.deferred_is_done :: pub fn deferred_is_done(d: Deferred(a)) -> Bool
Std.Sync.deferred_make :: pub fn deferred_make(scope: Scope(r)) -> Deferred(a)
Std.Sync.deferred_succeed :: pub fn deferred_succeed(d: Deferred(a), val: a) -> Bool uses { Async }
Std.Sync.deferred_succeed_now :: pub fn deferred_succeed_now(d: Deferred(a), val: a) -> Bool
Std.Sync.fibermap_await_all :: pub fn fibermap_await_all(fm: FiberMap(k)) -> Unit uses { Async }
Std.Sync.fibermap_cancel :: pub fn fibermap_cancel(fm: FiberMap(k), key: k) -> Bool uses { Async }
Std.Sync.fibermap_make :: pub fn fibermap_make(scope: Scope(r)) -> FiberMap(k)
Std.Sync.fibermap_run_latest :: pub fn fibermap_run_latest(fm: FiberMap(k), key: k, body: fn() -> Unit uses e) -> Unit fails SyncError uses { Async, ..e }
Std.Sync.fibermap_size :: pub fn fibermap_size(fm: FiberMap(k)) -> Int
Std.Sync.latch_await :: pub fn latch_await(l: Latch) -> Unit uses { Async }
Std.Sync.latch_close :: pub fn latch_close(l: Latch) -> Unit uses { Async }
Std.Sync.latch_close_now :: pub fn latch_close_now(l: Latch) -> Unit
Std.Sync.latch_is_open :: pub fn latch_is_open(l: Latch) -> Bool
Std.Sync.latch_make :: pub fn latch_make(scope: Scope(r), open: Bool) -> Latch
Std.Sync.latch_open :: pub fn latch_open(l: Latch) -> Unit uses { Async }
Std.Sync.latch_open_now :: pub fn latch_open_now(l: Latch) -> Unit
Std.Sync.mutex_make :: pub fn mutex_make(scope: Scope(r)) -> Mutex
Std.Sync.mutex_try_with_lock :: pub fn mutex_try_with_lock(mutex: Mutex, body: fn() -> a fails SyncError uses e) -> Core.Option.Option(a) fails SyncError uses { Async, ..e }
Std.Sync.mutex_try_with_lock_try :: pub fn mutex_try_with_lock_try(mutex: Mutex, body: fn() -> a fails x uses e) -> Core.Option.Option(a) fails { SyncError, ..x } uses { Async, ..e }
Std.Sync.mutex_with_lock :: pub fn mutex_with_lock(mutex: Mutex, body: fn() -> a fails SyncError uses e) -> a fails SyncError uses { Async, ..e }
Std.Sync.mutex_with_lock_try :: pub fn mutex_with_lock_try(mutex: Mutex, body: fn() -> a fails x uses e) -> a fails { SyncError, ..x } uses { Async, ..e }
Std.Sync.race :: pub fn race(scope: Scope(r), left: fn() -> a fails x uses e, right: fn() -> b fails x uses e) -> RaceResult(a, b) fails x uses { Async, ..e }
Std.Sync.race_first_ok :: pub fn race_first_ok(scope: Scope(r), tasks: Array(fn() -> Outcome(a, err) uses { Async })) -> a fails SyncError uses { Async }
Std.Sync.semaphore_available :: pub fn semaphore_available(sem: Semaphore) -> Int
Std.Sync.semaphore_make :: pub fn semaphore_make(scope: Scope(r), permits: Int) -> Semaphore fails SyncError
Std.Sync.semaphore_max_permits :: pub fn semaphore_max_permits(sem: Semaphore) -> Int
Std.Sync.semaphore_try_with_permits :: pub fn semaphore_try_with_permits(sem: Semaphore, count: Int, body: fn() -> a fails SyncError uses e) -> Core.Option.Option(a) fails SyncError uses { Async, ..e }
Std.Sync.semaphore_try_with_permits_try :: pub fn semaphore_try_with_permits_try(sem: Semaphore, count: Int, body: fn() -> a fails x uses e) -> Core.Option.Option(a) fails { SyncError, ..x } uses { Async, ..e }
Std.Sync.semaphore_with_permits :: pub fn semaphore_with_permits(sem: Semaphore, count: Int, body: fn() -> a fails SyncError uses e) -> a fails SyncError uses { Async, ..e }
Std.Sync.semaphore_with_permits_try :: pub fn semaphore_with_permits_try(sem: Semaphore, count: Int, body: fn() -> a fails x uses e) -> a fails { SyncError, ..x } uses { Async, ..e }
Std.Sync.supervise_restart :: pub fn supervise_restart(sup: Supervisor, policy: RestartPolicy, body: fn(Int) -> Outcome(Unit, err) uses { Async, ..e }) -> Unit fails SyncError uses { Async, ..e }
Std.Sync.supervisor_make :: pub fn supervisor_make(scope: Scope(r)) -> Supervisor
Std.Sync.supervisor_stats :: pub fn supervisor_stats(sup: Supervisor) -> SupervisorStats
Std.Trace.SimTrace :: pub layer SimTrace provides { Trace } =
Std.Trace.SpanContext :: pub struct SpanContext { trace_id: Text, span_id: Text, trace_flags: Int, }
Std.Trace.SpanHandle :: pub struct SpanHandle { tracer_id: Int, trace_id: Text, span_id: Text, }
Std.Trace.SpanKind :: pub type SpanKind = | Internal | Server | Client | Producer | Consumer
Std.Trace.SpanLink :: pub struct SpanLink { trace_id: Text, span_id: Text, }
Std.Trace.SpanStatus :: pub type SpanStatus = | Ok | Error(Text)
Std.Trace.Trace :: pub cap Trace in realm shared
Std.Trace.TraceAttr :: pub type TraceAttr = | Str(StaticText, Text) | Int(StaticText, Int) | Float(StaticText, Float64) | Bool(StaticText, Bool)
Std.Trace.Traceparent :: pub type Traceparent = | NoTraceparent | Traceparent(Text)
Std.Trace.attr_static :: pub fn attr_static(key: StaticText, value: Text) -> TraceAttr
Std.Trace.attr_static_bool :: pub fn attr_static_bool(key: StaticText, value: Bool) -> TraceAttr
Std.Trace.attr_static_float :: pub fn attr_static_float(key: StaticText, value: Float64) -> TraceAttr
Std.Trace.attr_static_int :: pub fn attr_static_int(key: StaticText, value: Int) -> TraceAttr
Std.Trace.current_context :: pub fn current_context() -> Core.Option.Option(SpanContext) uses { Trace }
Std.Trace.format_traceparent :: pub fn format_traceparent(ctx: SpanContext) -> Text
Std.Trace.parse_traceparent :: pub fn parse_traceparent(raw: Text) -> Core.Option.Option(SpanContext)
Std.Trace.set_attr :: pub fn set_attr(attr: TraceAttr) -> Unit uses { Trace }
Std.Trace.span_link_from_context :: pub fn span_link_from_context(ctx: SpanContext) -> SpanLink
Std.Trace.with_span :: pub fn with_span(name: StaticText, attrs: Array(TraceAttr), body: fn() -> a fails x uses e) -> a fails x uses { Trace, ..e }
Std.Trace.with_span_opts :: pub fn with_span_opts(name: StaticText, kind: SpanKind, links: Array(SpanLink), attrs: Array(TraceAttr), body: fn() -> a fails x uses e) -> a fails x uses { Trace, ..e }
Std.Trace.without_tracing :: pub fn without_tracing(body: fn() -> a fails x uses e) -> a fails x uses { Trace, ..e }
Std.Ui.Form.DraftField :: pub struct DraftField { initial: Text, reset_rev: Int, }
Std.Ui.Form.FieldError :: pub struct FieldError { field: Text, message: Text, }
Std.Ui.Form.FormResult :: pub type FormResult(a) = | Valid(a) | Invalid(Array(FieldError))
Std.Ui.Form.InputMode :: pub type InputMode = | DecimalInput | TextInput | EmailInput | TelInput | SearchInput
Std.Ui.Form.ModelField :: pub struct ModelField(a) { raw: Text, parsed: Core.Option.Option(a), dirty: Bool, }
Std.Ui.Form.commit_model :: pub fn commit_model(_ field: ModelField(a), canonical_raw: Text, value: a) -> ModelField(a)
Std.Ui.Form.edit_model :: pub fn edit_model(_ field: ModelField(a), raw: Text, parsed: Core.Option.Option(a)) -> ModelField(a)
Std.Ui.Form.error_count :: pub fn error_count(_ res: FormResult(a)) -> Int
Std.Ui.Form.has_parsed :: pub fn has_parsed(_ field: ModelField(a)) -> Bool
Std.Ui.Form.html_input_type :: pub fn html_input_type(_ mode: InputMode) -> Text
Std.Ui.Form.init_draft :: pub fn init_draft(_ initial: Text) -> DraftField
Std.Ui.Form.init_model :: pub fn init_model(_ raw: Text, parsed: Core.Option.Option(a)) -> ModelField(a)
Std.Ui.Form.input_mode_attr :: pub fn input_mode_attr(_ mode: InputMode) -> Text
Std.Ui.Form.is_dirty :: pub fn is_dirty(_ field: ModelField(a)) -> Bool
Std.Ui.Form.is_valid :: pub fn is_valid(_ res: FormResult(a)) -> Bool
Std.Ui.Form.reset :: pub fn reset(_ field: DraftField, next_initial: Text) -> DraftField
Std.Ui.Gesture.Axis :: pub type Axis = | X | Y | Both
Std.Ui.Gesture.DragSpec :: pub struct DragSpec(m) { axis: Axis, css_var: StaticText, min_px: Int, max_px: Int, on_drop: fn(Int) -> m, }
Std.Ui.Gesture.axis_tracks_x :: pub fn axis_tracks_x(_ axis: Axis) -> Bool
Std.Ui.Gesture.axis_tracks_y :: pub fn axis_tracks_y(_ axis: Axis) -> Bool
Std.Ui.Gesture.clamp_drag_offset :: pub fn clamp_drag_offset(_ offset_px: Int, min_px: Int, max_px: Int) -> Int
Std.Ui.Gesture.drag :: pub fn drag(axis: Axis, css_var: StaticText, min_px: Int, max_px: Int, on_drop: fn(Int) -> m) -> DragSpec(m)
Std.Ui.OpKey.OpKey :: pub struct OpKey { install_id: Text, seq: Int, }
Std.Ui.OpKey.Seq :: pub domain Seq = Int in 0..=9_007_199_254_740_991
Std.Ui.OpKey.initial :: pub fn initial(_ install_id: Text) -> OpKey
Std.Ui.OpKey.next :: pub fn next(_ k: OpKey) -> OpKey
Std.Ui.OpKey.same_attempt :: pub fn same_attempt(_ a: OpKey, _ b: OpKey) -> Bool
Std.Ui.OpKey.seq_of :: pub fn seq_of(_ k: OpKey) -> Int
Std.Ui.Pending.Entry :: pub struct Entry(op) { key: Std.Ui.OpKey.OpKey, op: op, status: OpStatus, }
Std.Ui.Pending.OpStatus :: pub type OpStatus = | InFlight | Uncertain
Std.Ui.Pending.ReplayResult :: pub type ReplayResult(a) = | Applied(a) | Superseded(a) | Conflict(a) | Invalidated(a)
Std.Ui.Pending.Stack :: pub struct Stack(op) { next_key: Std.Ui.OpKey.OpKey, entries: Array(Entry(op)), }
Std.Ui.Pending.ack_through :: pub fn ack_through(_ stack: Stack(op), seq: Int) -> Stack(op)
Std.Ui.Pending.add :: pub fn add(_ stack: Stack(op), _ op: op) -> (Stack(op), Std.Ui.OpKey.OpKey)
Std.Ui.Pending.drop :: pub fn drop(_ stack: Stack(op), key: Std.Ui.OpKey.OpKey) -> Stack(op)
Std.Ui.Pending.empty :: pub fn empty(_ install_id: Text) -> Stack(op)
Std.Ui.Pending.has_uncertain :: pub fn has_uncertain(_ stack: Stack(op)) -> Bool
Std.Ui.Pending.mark_uncertain :: pub fn mark_uncertain(_ stack: Stack(op), key: Std.Ui.OpKey.OpKey) -> Stack(op)
Std.Ui.Pending.over :: pub fn over(_ stack: Stack(op), base: a, apply: fn(a, op) -> ReplayResult(a)) -> a
Std.Ui.Pending.pending_count :: pub fn pending_count(_ stack: Stack(op)) -> Int
Std.Ui.Pending.replay_value :: pub fn replay_value(_ res: ReplayResult(a)) -> a
Std.Ui.Pending.settle :: pub fn settle(_ stack: Stack(op), key: Std.Ui.OpKey.OpKey) -> Stack(op)
Std.Ui.Resource.Refresh :: pub type Refresh(e) = | Idle | Refreshing | RefreshFailed(e)
Std.Ui.Resource.Resource :: pub type Resource(a, e) = | Loading | Available { value: a, refresh: Refresh(e) } | Unavailable(e)
Std.Ui.Resource.StaleTag :: pub type StaleTag = | Fresh | Stale | Placeholder
Std.Ui.Resource.available :: pub fn available(_ value: a) -> Resource(a, e)
Std.Ui.Resource.fail_refresh :: pub fn fail_refresh(_ r: Resource(a, e), _ err: e) -> Resource(a, e)
Std.Ui.Resource.finish_refresh :: pub fn finish_refresh(_ r: Resource(a, e), _ value: a) -> Resource(a, e)
Std.Ui.Resource.flush_on_principal_change :: pub fn flush_on_principal_change(_ r: Resource(a, e)) -> Resource(a, e)
Std.Ui.Resource.is_failed_refresh :: pub fn is_failed_refresh(_ rf: Refresh(e)) -> Bool
Std.Ui.Resource.is_fresh :: pub fn is_fresh(_ tag: StaleTag) -> Bool
Std.Ui.Resource.is_idle_refresh :: pub fn is_idle_refresh(_ rf: Refresh(e)) -> Bool
Std.Ui.Resource.is_placeholder :: pub fn is_placeholder(_ tag: StaleTag) -> Bool
Std.Ui.Resource.is_refreshing :: pub fn is_refreshing(_ r: Resource(a, e)) -> Bool
Std.Ui.Resource.is_refreshing_state :: pub fn is_refreshing_state(_ rf: Refresh(e)) -> Bool
Std.Ui.Resource.loading :: pub fn loading() -> Resource(a, e)
Std.Ui.Resource.map :: pub fn map(_ r: Resource(a, e), _ f: fn(a) -> b fails x uses sync e_row) -> Resource(b, e) fails x uses sync e_row
Std.Ui.Resource.start_refresh :: pub fn start_refresh(_ r: Resource(a, e)) -> Resource(a, e)
Std.Ui.Resource.unavailable :: pub fn unavailable(_ err: e) -> Resource(a, e)
Std.Ui.Resource.value_or :: pub fn value_or(_ r: Resource(a, e), _ fallback: a) -> a
Std.Ui.Route.AppRoute :: pub struct AppRoute(s, m) { enter: fn(Text) -> Array(m), address: fn(s) -> Text, title: fn(s) -> Text, language: fn(s) -> Text, }
Std.Ui.Route.app_route :: pub fn app_route(codec: Std.Ui.Router.RouteCodec(r), current: fn(s) -> r, go: fn(r) -> m, title: fn(s) -> Text) -> AppRoute(s, m)
Std.Ui.Route.decode :: pub fn decode(_ raw: Text) -> Text
Std.Ui.Route.encode :: pub fn encode(_ raw: Text, keep: Text) -> Text
Std.Ui.Route.href :: pub fn href(_ url: Std.Ui.Router.UrlPath) -> Url
Std.Ui.Route.parse_url :: pub fn parse_url(_ address: Text) -> Std.Ui.Router.UrlPath
Std.Ui.Route.print_url :: pub fn print_url(_ url: Std.Ui.Router.UrlPath) -> Text
Std.Ui.Route.with_language :: pub fn with_language(_ route: AppRoute(s, m), language: fn(s) -> Text) -> AppRoute(s, m)
Std.Ui.Router.NavOutcome :: pub type NavOutcome(r, e) = | Succeeded(r) | Denied(e) | Missing | Failed(e) | TimedOut
Std.Ui.Router.NavState :: pub struct NavState(r) { displayed: r, requested: Core.Option.Option(r), gen: Int, }
Std.Ui.Router.RouteCodec :: pub struct RouteCodec(r) { parse: fn(UrlPath) -> Core.Option.Option(r), print: fn(r) -> UrlPath, }
Std.Ui.Router.SettleDecision :: pub type SettleDecision = | IgnoreSuperseded | CommitRoute | KeepDisplayedAndClear
Std.Ui.Router.UrlPath :: pub struct UrlPath { path: Text, query: Array((Text, Text)), hash: Text, }
Std.Ui.Router.cancel_nav :: pub fn cancel_nav(_ state: NavState(r)) -> NavState(r)
Std.Ui.Router.classify_settle :: pub fn classify_settle(active_gen: Int, reply_gen: Int, outcome_reply: NavOutcome(r, e)) -> SettleDecision
Std.Ui.Router.current_gen :: pub fn current_gen(_ state: NavState(r)) -> Int
Std.Ui.Router.displayed_route :: pub fn displayed_route(_ state: NavState(r)) -> r
Std.Ui.Router.initial :: pub fn initial(_ route: r) -> NavState(r)
Std.Ui.Router.is_unsettled :: pub fn is_unsettled(_ state: NavState(r)) -> Bool
Std.Ui.Router.request_nav :: pub fn request_nav(_ state: NavState(r), target: r) -> NavState(r)
Std.Ui.Router.settle_nav :: pub fn settle_nav(_ state: NavState(r), gen: Int, outcome_reply: NavOutcome(r, e)) -> NavState(r)
Std.Ui.Router.simple_url :: pub fn simple_url(_ path: Text) -> UrlPath
Std.Ui.Router.url_path :: pub fn url_path(_ path: Text, query: Array((Text, Text)), hash: Text) -> UrlPath
Std.Ui.Sim.BrowserBoundaryEvent :: pub type BrowserBoundaryEvent = | CompositionStarted | DraftChanged | RemoteRefreshCompleted | CompositionCommitted
Std.Ui.Sim.BrowserDraftGuard :: pub struct BrowserDraftGuard { composing: Bool, local_draft: Text, remote_pending: Bool, }
Std.Ui.Sim.ChargeCounters :: pub struct ChargeCounters { attempts_reserved: Int, provider_charges: Int, receipts_issued: Int, }
Std.Ui.Sim.Checkpoint :: pub type Checkpoint = | IntentPersisted | RequestSubmitted | ProviderAccepted | ServerCommitted | ResponseReceived
Std.Ui.Sim.FaultScenario :: pub type FaultScenario = | FreshReload | ConcurrentTabDistinctOpKey | DelayedEarlierReply | DeploySkewPrevClientNewServer | AccountSwitch | ClearedBrowserStorage | BrowserBoundaryEvents
Std.Ui.Sim.SimStep :: pub struct SimStep { checkpoint: Checkpoint, scenario: FaultScenario, seq: Int, }
Std.Ui.Sim.apply_boundary_event :: pub fn apply_boundary_event(_ guard: BrowserDraftGuard, _ ev: BrowserBoundaryEvent, incoming_text: Text) -> BrowserDraftGuard
Std.Ui.Sim.checkpoint_order :: pub fn checkpoint_order(_ cp: Checkpoint) -> Int
Std.Ui.Sim.initial_counters :: pub fn initial_counters() -> ChargeCounters
Std.Ui.Sim.is_valid_shrink :: pub fn is_valid_shrink(original_len: Int, shrunk_len: Int) -> Bool
Std.Ui.Sim.next_checkpoint :: pub fn next_checkpoint(_ cp: Checkpoint) -> Core.Option.Option(Checkpoint)
Std.Ui.Sim.no_double_charge :: pub fn no_double_charge(_ c: ChargeCounters) -> Bool
Std.Ui.Sim.record_receipt :: pub fn record_receipt(_ c: ChargeCounters) -> ChargeCounters
Std.Ui.Sim.reserve_or_resume_charge :: pub fn reserve_or_resume_charge(_ c: ChargeCounters) -> ChargeCounters
Std.Ui.Sim.scenario_flushes_user_data :: pub fn scenario_flushes_user_data(_ sc: FaultScenario) -> Bool
Std.Ui.Ssr.CachePolicy :: pub type CachePolicy = | Private | PublicCached { max_age_s: Int, swr_s: Int }
Std.Ui.Ssr.HoleDecision :: pub type HoleDecision = | AdoptHtml | PatchFromModel
Std.Ui.Ssr.RegionKind :: pub type RegionKind = | Static | Resumable | Eager
Std.Ui.Ssr.classify_region :: pub fn classify_region(event_reachable: Bool, update_reachable: Bool, schema_serializable: Bool, has_foreign_island: Bool) -> RegionKind
Std.Ui.Ssr.decide_hole_adoption :: pub fn decide_hole_adoption(moved_mask: Int, hole_read_mask: Int, current_rev: Int, parent_rev: Int) -> HoleDecision
Std.Ui.Ssr.derive_cache_policy :: pub fn derive_cache_policy(is_get: Bool, is_public_auth: Bool, has_write: Bool, has_non_idemp: Bool, has_private_cap: Bool, max_age_s: Int, swr_s: Int) -> CachePolicy
Std.Ui.Ssr.is_public_cache :: pub fn is_public_cache(_ policy: CachePolicy) -> Bool
Std.Ui.Ssr.is_zero_js_region :: pub fn is_zero_js_region(_ kind: RegionKind) -> Bool
Std.Ui.Ssr.should_adopt_html :: pub fn should_adopt_html(_ decision: HoleDecision) -> Bool
Std.Ui.Ssr.should_wait_for_all :: pub fn should_wait_for_all(is_bot: Bool, force_wait: Bool) -> Bool
Std.Ui.Storage.DurabilityTier :: pub type DurabilityTier = | BestEffort | Persistent | Evicted
Std.Ui.Storage.LocalState :: pub struct LocalState(a, op) { durability: DurabilityTier, snapshot: VersionedEnvelope(a), outbox: Array(OutboxEntry(op)), }
Std.Ui.Storage.MigrationCheck :: pub type MigrationCheck = | SchemaMatch | NeedsMigration | IncompatibleVersion
Std.Ui.Storage.OutboxEntry :: pub struct OutboxEntry(op) { key: Std.Ui.OpKey.OpKey, payload: op, attempts: Int, }
Std.Ui.Storage.VersionedEnvelope :: pub struct VersionedEnvelope(a) { schema_version: Int, payload: a, }
Std.Ui.Storage.ack :: pub fn ack(_ state: LocalState(a, op), key: Std.Ui.OpKey.OpKey) -> LocalState(a, op)
Std.Ui.Storage.ack_through :: pub fn ack_through(_ state: LocalState(a, op), seq: Int) -> LocalState(a, op)
Std.Ui.Storage.enqueue :: pub fn enqueue(_ state: LocalState(a, op), key: Std.Ui.OpKey.OpKey, payload: op) -> LocalState(a, op)
Std.Ui.Storage.envelope :: pub fn envelope(schema_version: Int, payload: a) -> VersionedEnvelope(a)
Std.Ui.Storage.increment_attempts :: pub fn increment_attempts(_ entry: OutboxEntry(op)) -> OutboxEntry(op)
Std.Ui.Storage.initial_state :: pub fn initial_state(schema_version: Int, payload: a, durability: DurabilityTier) -> LocalState(a, op)
Std.Ui.Storage.is_evicted :: pub fn is_evicted(_ tier: DurabilityTier) -> Bool
Std.Ui.Storage.is_persistent :: pub fn is_persistent(_ tier: DurabilityTier) -> Bool
Std.Ui.Storage.make_outbox_entry :: pub fn make_outbox_entry(key: Std.Ui.OpKey.OpKey, payload: op) -> OutboxEntry(op)
Std.Ui.Storage.mark_durability :: pub fn mark_durability(_ state: LocalState(a, op), tier: DurabilityTier) -> LocalState(a, op)
Std.Ui.Storage.migrate_check :: pub fn migrate_check(stored_version: Int, current_version: Int) -> MigrationCheck
Std.Ui.Storage.outbox_len :: pub fn outbox_len(_ state: LocalState(a, op)) -> Int
Std.Ui.Storage.update_snapshot :: pub fn update_snapshot(_ state: LocalState(a, op), snapshot: VersionedEnvelope(a)) -> LocalState(a, op)
Std.Ui.Sub.IntervalMs :: pub domain IntervalMs = Int in 1..=2_147_483_647
Std.Ui.Sub.KeyPress :: pub struct KeyPress { key: Text, ctrl: Bool, meta: Bool, shift: Bool, alt: Bool, typing: Bool, }
Std.Ui.Sub.Signal :: pub struct Signal { text: Text, flag: Bool, number: Int, press: KeyPress, }
Std.Ui.Sub.Sub :: pub struct Sub(m) { key: Text, kind: Text, arg: Text, on_signal: fn(Signal) -> m, }
Std.Ui.Sub.every :: pub fn every(_ key: Text, ms: IntervalMs, msg: fn(Int) -> m) -> Sub(m)
Std.Ui.Sub.history :: pub fn history(_ key: Text, msg: fn(Text) -> m) -> Sub(m)
Std.Ui.Sub.in_view :: pub fn in_view(_ key: Text, id: Text, msg: fn(Bool) -> m) -> Sub(m)
Std.Ui.Sub.key_down :: pub fn key_down(_ key: Text, msg: fn(KeyPress) -> m) -> Sub(m)
Std.Ui.Sub.media :: pub fn media(_ key: Text, query: Text, msg: fn(Bool) -> m) -> Sub(m)
Std.Ui.Sub.online :: pub fn online(_ key: Text, msg: fn(Bool) -> m) -> Sub(m)
Std.Ui.Sub.server_events :: pub fn server_events(_ key: Text, url: Text, msg: fn(Text) -> m) -> Sub(m)
Std.Ui.Sub.shortcut :: pub fn shortcut(_ key: Text, combo: Text, msg: m) -> Sub(m)
Std.Ui.Sub.storage :: pub fn storage(_ key: Text, name: Text, msg: fn(Text) -> m) -> Sub(m)
Std.Ui.Sub.visible :: pub fn visible(_ key: Text, msg: fn(Bool) -> m) -> Sub(m)
Std.Ui.Surface.FrameMetrics :: pub struct FrameMetrics { width: Int, height: Int, dpr_x100: Int, }
Std.Ui.Surface.SurfaceSpec :: pub struct SurfaceSpec { id: StaticText, metrics: FrameMetrics, pointer_capture: Bool, coalesced_input: Bool, }
Std.Ui.Surface.frame_metrics :: pub fn frame_metrics(width: Int, height: Int, dpr_x100: Int) -> FrameMetrics
Std.Ui.Surface.is_empty_viewport :: pub fn is_empty_viewport(_ m: FrameMetrics) -> Bool
Std.Ui.Surface.physical_height_px :: pub fn physical_height_px(_ m: FrameMetrics) -> Int
Std.Ui.Surface.physical_width_px :: pub fn physical_width_px(_ m: FrameMetrics) -> Int
Std.Ui.Surface.resize :: pub fn resize(_ spec: SurfaceSpec, metrics: FrameMetrics) -> SurfaceSpec
Std.Ui.Surface.surface_spec :: pub fn surface_spec(id: StaticText, metrics: FrameMetrics, pointer_capture: Bool, coalesced_input: Bool) -> SurfaceSpec
Std.Ui.VirtualList.VirtualConfig :: pub struct VirtualConfig { total_count: Int, viewport_px: Int, row_height_px: Int, overscan: Int, }
Std.Ui.VirtualList.VisibleWindow :: pub struct VisibleWindow { start_idx: Int, end_idx: Int, top_spacer_px: Int, bottom_spacer_px: Int, total_height_px: Int, }
Std.Ui.VirtualList.compute_window :: pub fn compute_window(cfg: VirtualConfig, scroll_top_px: Int) -> VisibleWindow
Std.Ui.VirtualList.first_visible_row :: pub fn first_visible_row(cfg: VirtualConfig, scroll_top_px: Int) -> Int
Std.Ui.VirtualList.scroll_offset_for_index :: pub fn scroll_offset_for_index(cfg: VirtualConfig, index: Int) -> Int
Std.Ui.VirtualList.visible_row_budget :: pub fn visible_row_budget(cfg: VirtualConfig) -> Int
Std.Ui.VirtualList.window_count :: pub fn window_count(_ w: VisibleWindow) -> Int
Task.join :: fn(Task(r, a)) -> a uses { Async }
Url.parse :: fn(Text) -> Url
Url.parse_literal :: fn(StaticText) -> Url
View.empty :: const View(Never)
View.fragment :: fn(Array(View(m))) -> View(m)
View.map :: fn(View(a), fn(a) -> b) -> View(b)
text :: special fn(Text) -> View(Never)
use_lemma :: contract special fn(LemmaCall) -> Unit
with_layer :: special fn(Layer, fn() -> a) -> a
with_scope :: special fn(fn(Scope(r)) -> a uses { Async }) -> a uses { Async }
