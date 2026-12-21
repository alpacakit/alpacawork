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

1. Use a local terminal outside an alpacawork Run. Wait for `alpacawork run list` to report no unfinished Runs. Keep the managed service running for the deployment preflight. Pause new requests and model-setting changes until step 6 is complete.
2. Print the deployment plan for the approved commit. Redirect stdin to make this a plan-only invocation.

   ```sh
   source='/home/leap/workspace/alpacawork#APPROVED_COMMIT_SHA'
   alpacawork deploy "$source" </dev/null
   ```

   Check that the plan names `/home/leap/workspace/.alpacawork-data` and that its current and target releases are correct. Run the same deployment with its confirmation value:

   ```sh
   alpacawork deploy "$source" --confirm 'VALUE_FROM_PLAN'
   ```

   Deploy checks the running service, stops it, takes its own pre-migration database-group backup, migrates the databases, and starts the target service. Wait for deployment to succeed. During the brief interval before the patch, the target uses the migrated layout: retained work rows are still at the top level, and untouched rows such as `簡単な作業` may be absent. Keep new requests paused.
3. Confirm the model orders are empty with `alpacawork model rules list`. Check `alpacawork run list` again and wait for any new Runs to finish. Stop the managed service and confirm it is stopped:

   ```sh
   alpacawork stop
   alpacawork status
   ```

   From a checkout built at the deployed SHA, run the stopped inspection. Confirm that `unfinishedRuns`, `contractUsers` and `runtimeUsers` are empty and `unpublishedStops` is zero.

   ```sh
   workspace=/home/leap/workspace/.alpacawork-data
   node apps/backend/dist/backend.js --workspace "$workspace" workspace maintenance --mode inspect
   ```

   Copy the stopped workspace to a private directory with enough space, outside the workspace. This is the same-release backup for undoing the patch. Use a new destination. The online backup in the rehearsal section is for testing against a live source.

   ```sh
   backup_parent=$(mktemp -d "$HOME/alpacawork-model-row-backup.XXXXXX")
   cp -a "$workspace" "$backup_parent/post-migration"
   ```

4. Print the patch plan and verify the workspace path, six row IDs, and destinations. A row with `before: null` will be created. Resolve any missing parent or destination conflict before applying.

   ```sh
   node scripts/data-patches/model-row-tree.ts "$workspace"
   ```

   After reviewing the plan, apply it:

   ```sh
   node scripts/data-patches/model-row-tree.ts "$workspace" --apply
   ```

   The six row versions, the browser order and their history are saved in one transaction. Repeating the apply returns an empty plan and makes no changes.
5. Run the stopped inspection again. Confirm the same four checks from step 3, then start the managed service and check its status.

   ```sh
   node apps/backend/dist/backend.js --workspace "$workspace" workspace maintenance --mode inspect
   ```

   Once the inspection passes:

   ```sh
   alpacawork start
   alpacawork status
   ```

6. Confirm the six rows are in their planned locations. Check that the browser row has its planned ID and its order contains only the browser profile and the stop. If the profile is unavailable, preview reports that candidate as unavailable without selecting a different AI. Resume work after these checks succeed.

   ```sh
   alpacawork model rules list
   alpacawork model rules get --work '実行する/ブラウザ操作' --history all
   alpacawork model rules preview --work '実行する/ブラウザ操作'
   ```

To restore a row deleted later, choose a live version recorded by or after the patch, with the row's new parent. Earlier versions still show the original parent in the history. Restoring one of those versions is rejected because it would move the row.

### Recover on the deployed release

Once deploy starts overwriting managed skills, continue with that same target release. For an interrupted deployment, finish or repair the switch on that target before applying the patch. Deploy's pre-migration database-group backup is outside the patch recovery procedure.

To undo only the patch before resuming work, confirm the service is stopped, move the patched workspace aside and copy the post-migration backup from step 3 back to the original workspace path. Keep the deployed release and its managed skills. Inspect the restored workspace before starting it and retain the moved directory until verification succeeds. After work resumes, correct the data on the deployed release to preserve subsequent writes.
