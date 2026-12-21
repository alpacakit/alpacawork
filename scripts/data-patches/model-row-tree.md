# Apply the initial model row layout

The schema migration converts configured or referenced work types to top-level rows and omits untouched work types from the old initial setup. The patch places six rows under their approved parents and sets the browser row to `claude-chrome` with a final stop. It moves each existing workspace row with its ID and creates a new row with the approved name and description when the source is absent. Placements, requests, versions, and overrides keep their existing references.

## Rehearse against a live source

From the candidate checkout with its packages and backend built, run:

```sh
node scripts/data-patches/rehearse-model-row-tree.ts /absolute/source-workspace
```

The script opens the source database read-only and uses SQLite's online backup API. Production can keep running. The backup is created in a private temporary directory and contains only the control database. The script neutralizes captured execution state only in that disposable copy. It runs the normal migration, patch and workspace inspection against the copy without starting a service.

Check the reported destinations, the counts of placement and request references, and that there are zero unresolved references and zero changes on repeat. A row with `before: null` was created during the patch. The script deletes its copy when it exits.

## Apply in production

1. Build the candidate with `pnpm build`.
2. Wait for Runs to finish and stop the workspace service. Run `node apps/backend/dist/backend.js --workspace /absolute/workspace workspace maintenance --mode inspect` and confirm that `unfinishedRuns`, `contractUsers` and `runtimeUsers` are empty and `unpublishedStops` is zero. Back up the stopped workspace with `cp -a /absolute/workspace /absolute/pre-migration-backup`. Use a new destination on storage with room for the whole workspace. Keep that snapshot until verification is complete.
3. Switch to the candidate and run its `workspace maintenance --mode migrate` with the same explicit workspace. Once the migration finishes, back up the whole workspace again with `cp -a /absolute/workspace /absolute/post-migration-backup`. This is the return point for the patch alone.
4. From the built checkout, run `node scripts/data-patches/model-row-tree.ts /absolute/workspace`. Review the workspace path, six IDs and destinations. A row with `before: null` will be created. In production, confirm the model orders are empty before applying this patch. If a parent is missing or a destination exists, resolve the conflict before continuing.
5. Run the same command with `--apply`. The six row versions, the browser order and their history are saved in one transaction. Repeating the command after a successful apply returns an empty plan and makes no changes.
6. Run `node apps/backend/dist/backend.js --workspace /absolute/workspace workspace maintenance --mode inspect` again. Confirm that `unfinishedRuns`, `contractUsers` and `runtimeUsers` are empty and `unpublishedStops` is zero, then start the workspace service. Use `alpacawork model rules list`, `alpacawork model rules get --work '実行する/ブラウザ操作' --history all` and `alpacawork model rules preview --work '実行する/ブラウザ操作'` against that service. Confirm the ID still matches the preview in step 4 and the order contains only the browser profile and the stop. If that profile is unavailable, preview reports the unavailable candidate without selecting a different AI.

To restore a row deleted later, choose a live version recorded by or after the patch, with the row's new parent. Earlier versions still show the original parent in the history. Restoring one of those versions is rejected because it would move the row.

To undo the patch before resuming work, stop the workspace, move the patched directory aside and copy the post-migration backup to its original workspace path. To return to the prior schema before resuming work, restore the pre-migration backup with its matching release. Keep the moved directory until verification succeeds. Restoring an earlier copy after work resumes discards subsequent writes.
