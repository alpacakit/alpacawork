# Apply the agent model list settings

Build the candidate packages with `pnpm build:packages`. The patch converts the five standard list-backed profiles in `config.yaml`. The preview uses the candidate release's bundled catalog. The patch records `use: false` for bundled models absent from the previous settings. Models first discovered after the patch are enabled by default. The report compares the chosen initial model, model order, and the available and initial values for each retained model. Other profile fields, custom adapter profiles, and the database stay as they were.

## Rehearse without stopping the source

Create a private directory and place the rehearsal `config.yaml` there. To rehearse cache removal, also create a dummy file at `.alpacawork/agent-model-lists.json` inside that directory. Run both commands against the copy.

```sh
node scripts/data-patches/agent-model-lists.ts /absolute/copy
node scripts/data-patches/agent-model-lists.ts /absolute/copy --apply
```

Review the before/after values and any unavailable choices. The preview reports the path in `obsoleteCache` if the obsolete catalog cache exists. Confirm the rewritten YAML and that applying the patch removed the cache. A repeated run reports no changes and `obsoleteCache: null`. Remove the copy after reviewing the report.

## Apply to the stopped workspace

1. Wait for Runs to finish and stop the workspace service. Back up `config.yaml` separately before changing it.
2. Run the preview against the absolute workspace path. Review candidate differences for the actual catalog.
3. After approval, run the same command with `--apply`. The script replaces `config.yaml` atomically when it needs conversion, then removes the obsolete catalog cache at `.alpacawork/agent-model-lists.json` if present.
4. Start the candidate and inspect the AI settings. To roll back the patch before resuming work, stop the service and restore the previous `config.yaml` with the matching release.
