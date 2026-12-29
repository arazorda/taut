# `taut-cli`

First-party Tier-2 package (`0` runtime dependencies, `0 B` compiler/stdlib tax, pure `.tt`, `realm shared`) for declarative typed CLI arguments, flags, subcommands, deterministic `--help`, structured exit codes, and Levenshtein typo suggestions.

## Installation (`taut.toml`)

```toml
[dependencies]
taut-cli = { path = "../packages/taut-cli", version = "0.1.0" }
```

## Modules (`realm shared`, `uses {}`)

- **`TautCli.Spec`** (`level L3`, 100% bare Z3 `Proved`) — Declarative `CliSpec`, `FlagDef`, `ArgDef`, `SubcommandDef`, `FlagKind`/`FlagValue`, `CliError`, and Z3-proved structured exit-code mapping (`0` ok/help/version, `1` runtime error, `2` usage error).
- **`TautCli.Help`** (`level L1`) — Deterministic auto-generated `--help` formatter (`format_help`, `format_subcommand_help`) and error diagnostic formatter (`format_error`) with typo suggestions.
- **`TautCli.Parse`** (`level L1`) — Pure `parse(spec, argv: Array(Text)) -> Outcome(ParsedCli, CliError)` supporting long flags (`--flag`, `--flag=value`, `--no-flag`), short flags (`-f`, `-f=value`, `-vf`), `--` end-of-options, subcommands, typed `Bool`/`Text`/`Int` parsing, defaults, required checks, and Levenshtein typo suggestions (`edit_distance`, `suggest_closest`).

## Verification

```sh
tautc fmt --check packages/taut-cli
tautc check packages/taut-cli
tautc verify --ci --no-cache packages/taut-cli/src/TautCli/Spec.tt
```
