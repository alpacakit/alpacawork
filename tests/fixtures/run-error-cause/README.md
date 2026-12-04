# Synthetic error-cause fixtures

These JSON and JSONL inputs are fictional protocol examples. All session, thread, input and request identities, paths, timestamps, reset dates, usage and costs are fixed synthetic values. No saved Run output is included.

- `codex-stdout.jsonl`: a thread and input followed by a model-capacity error and failed turn.
- `codex-events.json`: a standalone error without a thread witness or a terminal turn event. Tests add a synthetic thread/turn prefix to test attribution; without that witness the cause must remain unclassified.
- `claude-stdout.jsonl`: an API-error assistant and an `is_error: true` result. Its `subtype: success` deliberately conflicts with the error flag.

The bridge supplies the capacity cause. Claude supplies an API error kind and a rejected rate-limit event. The negative and lifecycle variants in `run-error-cause.test.ts` exercise control projections and HTTP task views without launching agents.
