# Apply the agent model list settings

Build the candidate packages with `pnpm build:packages`. The patch converts the five standard list-backed profiles in `config.yaml`. The preview uses the candidate release's bundled catalog. The patch records `use: false` for bundled models absent from the previous settings. Models first discovered after the patch are enabled by default. The report compares the chosen initial model, model order, and the available and initial values for each retained model. Other profile fields, custom adapter profiles, and the database stay as they were.

## Rehearse without stopping the source

Create a private directory, then copy only `config.yaml` into it. Run both commands against the copy.

```sh
node scripts/data-patches/agent-model-lists.ts /absolute/copy
node scripts/data-patches/agent-model-lists.ts /absolute/copy --apply
```

Review the before/after values and any unavailable choices. Confirm the result through the candidate’s `config get` in a synthetic workspace, or read the rewritten YAML. A repeated run on the converted copy reports no changes. Remove the copy after reviewing the report.

## Apply to the stopped workspace

1. Wait for Runs to finish and stop the workspace service. Back up `config.yaml` separately before changing it.
2. Run the preview against the absolute workspace path. Review candidate differences for the actual catalog.
3. After approval, run the same command with `--apply`. The script replaces `config.yaml` atomically.
4. Start the candidate and inspect the AI settings. To roll back the patch before resuming work, stop the service and restore the previous `config.yaml` with the matching release.
