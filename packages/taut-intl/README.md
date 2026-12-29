# `taut-intl`

Zero-dependency Tier-2 Taut package (`realm shared`) providing typed capability-scoped internationalization over standard JS `Intl`:

- **`TautIntl.Locale` (`level L3`, `realm shared`)** — Pure, Z3-verified (100% bare `Proved`) structural validators for BCP-47 `Locale` tags, explicit IANA `TimeZone` identifiers, and ISO-4217 `CurrencyCode`s, plus deterministic CLDR plural category selection.
- **`TautIntl.Intl` (`level L1`, `realm shared`)** — `cap Intl` covering `DateTimeFormat`, `NumberFormat` (decimal / percent / currency), `PluralRules`, `RelativeTimeFormat`, and `Collator`, with:
  - `LiveIntl` (`uses { Host }`): delegates to standard JS `Intl.*` with explicit `locale` and explicit `timeZone`.
  - `SimIntl` (`uses {}`): 100% deterministic, ICU-independent implementation for reproducible tests with zero host locale/timezone drift.
