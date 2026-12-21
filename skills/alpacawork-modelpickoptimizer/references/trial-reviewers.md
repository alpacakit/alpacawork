# Default trial reviewers

Use the first available row when the user and project policy leave the trial reviewer open.

| Agent profile | Model | Effort |
| --- | --- | --- |
| `claude` | `opus` | `high` |
| `codex` | `gpt-6.2-sol` | `high` |

Check `agents` and `offers.<agent>` in `alpacawork config get` (see ["Checking selectable values" in alpacawork's Configuration](../../alpacawork/references/config.md#checking-selectable-values)). Skip entries with a missing or disabled profile, a model or effort not offered in `offers.<agent>`, or a known usage limit. Consider only the profiles listed here.

Update this table when the repository changes the built-in model lists it ships in `packages/contract/src/bundled-agent-models.ts`.
