# Give the saved snippets the time they were added

Each snippet now carries `addedAt`. The release that reads it refuses a list saved without it, and the release before refuses a list that has it, so the patch goes with the swap. It gives the snippets that have no time `1970-01-01T00:00:00.000Z`, so that none of them counts as new. Texts, keys, categories, counts and marks stay as they were. A workspace without `.alpacawork/snippets.json` needs no patch.

## Rehearse without stopping the source

Build the candidate packages with `pnpm build:packages`. Create a private directory, copy the workspace's `.alpacawork/snippets.json` to the same place inside it, and run both commands against the copy.

```sh
node scripts/data-patches/snippet-added-at.ts /absolute/copy
node scripts/data-patches/snippet-added-at.ts /absolute/copy --apply
```

`dated` is the number of snippets without a time. A repeated run reports 0. Remove the copy afterwards.

## Apply with the swap

1. Back up `.alpacawork/snippets.json`.
2. Stop the workspace service, run the command with `--apply` against the absolute workspace path, and start the candidate. When the swap starts the candidate by itself, run the command right after it: until then the snippets cannot be read or changed, and nothing is lost.
3. Open the list with `;` in the input. To roll back, stop the service and restore the backup with the previous release.
