# `taut-intl`

Zero-dependency Tier-2 Taut package (`realm shared`) providing typed capability-scoped internationalization over standard JS `Intl`:

- **`TautIntl.Show` (`realm shared`)** — `money(locale:, currency:, digits:, minor:)`, `money_with(…)` for a symbol of your own, `day(locale:, style:, iso:)`, `time(locale:, zone:, at:)` and `day_at(zone:, at:)`. Also `whole_money(…)` without decimals, `month(locale:, style:, has_year:, iso:)`, `percent(locale:, part:, whole:)` and `plural(locale:, n:)` for the form of a word. Plain functions without a capability, so a `view` can call them. `TautIntl.Browser.time_zone()` (`realm client`) is the zone of the visitor. The server and the browser should give the same text, so they need the same locale data.
- **`TautIntl.Locale` (`realm shared`)** — Pure, Z3-verified structural validators for BCP-47 `Locale` tags, explicit IANA `TimeZone` identifiers, and ISO-4217 `CurrencyCode`s, plus deterministic CLDR plural category selection.
- **`TautIntl.Intl` (`realm shared`)** — `cap Intl` covering `DateTimeFormat`, `NumberFormat` (decimal / percent / currency), `PluralRules`, `RelativeTimeFormat`, and `Collator`, with:
  - `LiveIntl` (`uses { Host }`): delegates to standard JS `Intl.*` with explicit `locale` and explicit `timeZone`.
  - `SimIntl` (`uses {}`): 100% deterministic, ICU-independent implementation for reproducible tests with zero host locale/timezone drift.
