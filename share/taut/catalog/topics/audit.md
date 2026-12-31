# Audit

`tautc audit --json` lists trust boundaries. `--witnesses` shows rendered states, `--interactions` shows handlers and `--filmstrip` shows state transitions.

`tautc audit --ci --diff <base> --json <project>` compares a project with a trusted source tree. It derives rules, policy and wire compatibility from both trees, so regenerating a lock cannot approve a change. Add `--witnesses`, `--interactions` or `--filmstrip` to include that report for both sides.

| Verdict | Meaning |
| --- | --- |
| `PolicyUnchanged` | Claims, assumptions, interfaces and wire formats match. Changed bodies are listed for ordinary review. |
| `ReviewRequired` | A claim, assumption, trust boundary, public interface or the pinned standard library changed. |
| `WireIncompatible` | Old and new versions cannot exchange the same data. |

A public view needs review when its controls send different messages, its content parameters change or it starts using `Html.trusted`. Changing a label does not.

`equivalence` compares public function bodies. `Unknown` means the comparison could not decide or did not cover a changed declaration such as a view. It never means equal.

Run `tautc verify --ci` separately to check the current project against its lock.
