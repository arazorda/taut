# Browser bundle implementation

## Production build

Use `tautc build --spa --opt --no-sourcemap --out dist --json` with an empty output directory. Publish the directory as one deployment. The server and the SPA compiler should use the same pinned SDK. The compiler's linker and minifier run in Blood. Release packaging uses the installed Node executable and built-in zlib, without npm dependencies. If Node is unavailable the build warns and leaves identity files and estimated gzip sizes. A packaging error from a running compressor fails the build.

The build summary and SPA manifest report JS request count, raw bytes, gzip level 9 and Brotli quality 11. The manifest's `files` lists logical files. `runtime_files` lists included runtime code, even when linked into the entry. Sum the encoded sizes per file to compare HTTP delivery. There are no deferred JS requests in these builds.

HTML, CSS and JavaScript get adjacent `.<source sha256>.br` and `.gz` files when smaller. Static GET and HEAD negotiate on Accept-Encoding. ETags identify the exact encoded bytes. Stable URLs revalidate with Cache-Control no-cache and Vary Accept-Encoding. A warm 304 sends zero body bytes. Stale sidecars are ignored after the source changes. Use fresh staging directories to avoid carrying old files across releases.

The optimizer removes hydration only for a direct production entry with no callable hydration path. A retained app facade can hydrate even a private root view. Public blocks, mapped builds, SSR and library builds retain adoption. The linker handles the compiler's static module dialect, follows imports in evaluation order and retains initializers and prototype writes. Independent facades, cycles or unsupported syntax retain ESM. The entry still exports `appSpec` and `mountSpa`. Each direct controller owns its cancellation signal. Destroying it aborts active commands and suppresses late replies.

The generated HTTP client reads real response streams with fatal UTF-8 decoding, a 32 MiB ceiling, depth 32 and at most 250,000 nodes. It rejects duplicate and unsafe object keys. An Int needs an integer token within the exact safe range. Decimal points and exponents are rejected for Int, even for 1.0 or 1e0. Float decoders accept floating tokens. A host test double providing only json() supplies already materialized values. It still undergoes typed boundary checks, but cannot recover discarded number text. Use Response objects for wire tests.

## Measuring a release

Use Node and Bun to run `compiler/tests/diff_browser_bundle.ts --bin /absolute/path/to/tautc` and `compiler/tests/diff_http_readers.ts --bin /absolute/path/to/tautc`. Both run as part of Gate 1. The first test independently decompresses the HTTP responses and checks cold budgets for the counter, one GET and repeated nested readers. The second exercises the public and internal JS clients. Measure application builds in separate fresh directories with the same flags, including one compressed stream per JS file. Keep the application version and SDK pin next to the measurements.

The Gate 1 byte limits apply to the production JS output, with one request per fixture. Keep the limits in `compiler/tests/diff_browser_bundle.ts` in sync with this table.

| Fixture | Gzip-9 limit | Brotli-11 limit |
| --- | ---: | ---: |
| Counter | 1,930 | 1,750 |
| One GET | 5,400 | 4,920 |
| Repeated readers and updates | 6,750 | 6,100 |

Spliit is a separate checkout and is measured manually. The repeated-reader fixture exercises schema sharing and large record updates in CI without depending on that checkout.

## Spliit and the two small apps

Each cell gives JS requests followed by raw / gzip-9 / Brotli-11 bytes. The first row comes from the research snapshot. The second uses the actual base of this implementation, which includes hydration. Earlier releases sent raw files. Compression in those two rows is for comparison. The precompression step changes delivery without changing JS source bytes.

| Build | Spliit | Counter | One GET |
| --- | ---: | ---: | ---: |
| Spliit pin `c031dbd` | 26 · 174,288 / 41,115 / 34,708 | 4 · 4,243 / 2,604 / 2,318 | 7 · 22,080 / 9,775 / 8,825 |
| Starting main `937f4ab` | 26 · 214,048 / 47,128 / 38,068 | 4 · 5,290 / 2,986 / 2,675 | 7 · 23,127 / 10,155 / 9,180 |
| 1. Precompression | 26 · 214,048 / 47,128 / 38,068 | 4 · 5,290 / 2,986 / 2,675 | 7 · 23,127 / 10,155 / 9,180 |
| 2. Client-only DOM | 26 · 174,765 / 41,366 / 34,919 | 4 · 4,300 / 2,632 / 2,343 | 7 · 22,137 / 9,799 / 8,851 |
| 3. Native link | 1 · 144,559 / 30,678 / 24,440 | 1 · 3,844 / 2,141 / 1,917 | 1 · 11,062 / 4,944 / 4,458 |
| 4. Checked readers and smaller helpers | 1 · 85,371 / 24,601 / 21,066 | 1 · 3,248 / 1,773 / 1,584 | 1 · 11,895 / 5,195 / 4,678 |
| 4 with Spliit opting into date-only parsing | 1 · 82,462 / 23,709 / 20,257 | unchanged | unchanged |

The unmodified app builds with the new SDK. In a second copy, change the calendar input in Spliit.Dates from adding midnight and parsing a UTC instant to calling `Core.Time.parse_iso_date(raw: raw)`. Use the returned year, month and day with the same 1970 through 9998 bounds. Keep the instant conversion for other callers. Test both the unchanged and opted-in app with `bun run build:js`, `bun run build:spa` and `bun run test:e2e`, pointing TAUTC and TAUT_STD to the matching release and standard library.

Run `research/check-spliit-bundles.mjs` with Node and Bun against the three JS output directories in order — baseline, opt-in, unchanged candidate. The probe compares 10,244 calendar inputs and 399 responses, then checks wire precision and malformed data. The Chrome suite alone cannot detect these differences.

The native linker keeps class initialization, module side effects and visible fields. It does less expression folding and inlining than the research tools. The bounded reader also adds bytes to a tiny GET. Removing guards, hiding failure identity, changing wire names and assuming single ownership of state were excluded. The sealed entry and deferred screens remain design choices.

## Proposal 5 — sealed page

Recommend an explicit production flag `--sealed-page <Module.App>` for a single self-starting HTML page. Keep the normal app entry as the default. Refuse the flag when a retained facade, widget, foreign call, SSR renderer or external state observer could expose a value that the optimizer would change. Require explicit opt-in on every build, so a library release cannot silently acquire the page ABI.

The sealed entry owns the root, startup, event listeners and teardown. It gives up programmatic mounting, multiple mounts, controller and snapshot access, dispatch, subscriptions, JS flags and public imports from the page bundle. Private fields may be renamed only after proving they cannot reach reflection, storage, logs or wire data. Keep all validation and error identities. A private failure marker is eligible only where the sole consumer is the same externally observable defect. No changes to JS library output.

The decision is whether the app can give up embedding and controller access and whether to express that choice as a build flag or a source declaration.

## Proposal 6 — deferred screens

Recommend one opt-in group of routes and one content-addressed ESM chunk. Keep the URL parser, shell, navigation generation, request ownership and write ledger in the initial file. Resolve direct links and history navigation through the same router. Start the import immediately on a group URL and show an accessible loading state with the correct URL. Share the pending promise. Only the current mount and navigation generation may install the loaded view. Ignore stale completions.

On network failure retain the URL, shell and drafts. Show a retry action that retries the load without reissuing a command. Keep mutations and idempotency keys in the shell across navigation. Settle each write once and route the result to its owner. Never replay a write on chunk retry. An ambiguous write requires reconciliation. Abort obsolete reads where safe.

Publish chunks before the new entry. Retain old hashed chunks for the supported tab lifetime. Revalidate HTML and the entry. If a chunk is gone, check the build ID and offer a reload once writes settle and drafts are saved. Never mix build versions or force a reload while a write is unresolved. If the ID is unchanged, keep the recoverable error and avoid reload loops.

The decisions are which routes share the first chunk, whether to prefetch on intent, how long to keep old chunks and how to persist unsaved drafts across an upgrade. Measure direct group links as well as the home page. A lower initial transfer can increase total bytes and add a round trip.
