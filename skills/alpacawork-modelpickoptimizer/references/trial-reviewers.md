# Default trial reviewers

Use the first available row when the user and project policy leave the trial reviewer open.

| Agent profile | Model | Effort |
| --- | --- | --- |
| `claude` | `opus` | `high` |
| `codex` | `gpt-6.2-sol` | `high` |

Check the effective agents in `alpacawork config get`. Skip entries with a missing or disabled profile, an unconfigured model or effort, or a known usage limit. Consider only the profiles listed here.

Update this table when the repository changes the model candidates it ships in `packages/contract/src/agent-adapters.ts`.
