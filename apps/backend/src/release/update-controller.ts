/** Detached acquisition/application controller. Switch journal alone advances application and recovery. */
import { connectionPath, readConnection } from '@alpacawork/contract/connection';
import { acquisitionCategory, allowsAutomaticOperation } from './update-policy.js';
import { automaticUpdatesEnabled, readUpdatePolicy } from './update-settings.js';
import { join } from 'node:path';
import { recordUpdateTelemetry } from '../telemetry/update.js';
import { openSync, closeSync, mkdirSync } from 'node:fs';
import { platform } from '@alpacawork/core';
import { randomUUID } from 'node:crypto';
import { currentRelease, updateDecision, awaitUpdateDecision } from './update-operation.js';
import { CandidateRejection } from './npm-records.js';
import { stageConfirmedNpmCandidate } from './npm-candidate.js';
import { loadJournal, saveJournal, recovering, stoppedContinuationTarget, terminal } from './journal.js';
import { switchTo, continueStoppedSwitch, prune, SwitchRunsActive, AutoSwitchDeferred } from './switch.js';
import { readUpdateRecord, readUpdateRecordSnapshot, handoffUpdateRecordVersion, saveUpdateRecord, updateJournal, updateTarget, completedUpdate, compactUpdateRecord, isReplaceableAutomaticOperation, recordUpdateFailure, controllerAlive, isNpmCandidate, type UpdateOperation, type UpdateRecord } from './update-record.js';
import { resolveUpdateRuntime, updateRuntime, type UpdateRuntime } from './update-runtime.js';
import { thisRelease } from './location.js';
import { backendEntry } from '../app-paths.js';
import { runMaintenance } from './maintenance-process.js';
import { assertUpdateHandoff, UpdateCompatibilityError } from './update-capabilities.js';
export { controllerAlive } from './update-record.js';
function operation(runtime: UpdateRuntime, opId: string, state = readUpdateRecord(runtime.place.releases)): UpdateOperation | null {
 const saved=state.operation;
 if(!saved||saved.opId!==opId)return null;
 if(saved.workspace!==runtime.place.workspace||saved.skills.root!==runtime.writer.root)throw new Error('Update installation differs from original authorization');
 return saved;
}

async function reserveAutomaticSwitch(runtime: UpdateRuntime, opId: string) {
  const connection = readConnection(connectionPath(runtime.place.workspace));
  const response = await fetch(new URL('/api/runtime/reserve-update', connection.url), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ opId }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Automatic switch reservation failed (${response.status})`);
  const outcome = await response.json() as { kind: 'deferred' | 'reserved' };
  if (outcome.kind === 'deferred') throw new AutoSwitchDeferred();
  const journal = loadJournal(runtime.place);
  if (outcome.kind !== 'reserved' || !journal || journal.opId !== opId) throw new Error('Reserved update journal is missing');
  return journal;
}

/** Parent saves PID+started while holding L. The child claims under the same L. */
export async function launchUpdateController(workspace:string,opId:string):Promise<boolean> {
 const runtime=resolveUpdateRuntime(workspace),{releases}=runtime.place;
 let launched;
 try { launched=updateDecision(releases,()=>{
  const { state, version } = readUpdateRecordSnapshot(releases);
  const saved=operation(runtime,opId,state);
  if(!saved)return null;
  const application=updateJournal(releases,saved);
  if(completedUpdate(releases,saved,application)||controllerAlive(saved))return null;
  if(application&&recovering(application))return null;
  const target=stoppedContinuationTarget(application);
  if(target&&target!==updateTarget(releases,saved))throw new Error('Handoff target differs from original authorization');
  mkdirSync(join(releases,'.updates'),{recursive:true});
  const log=openSync(join(releases,'.updates','controller.log'),'a',0o600);
  try{
   const {child,group}=platform.run.spawnGroup(process.execPath,
    [backendEntry('release/update-controller',target??undefined),target?'continue':'run',workspace,opId],
    {env:{...process.env},stdio:['ignore','ignore',log]},{kind:'owned',unit:'alpacawork-update-'+opId+'-'+randomUUID()});
   const spawned=new Promise<void>((done,reject)=>{child.once('error',reject);child.once('spawn',done);});
   try{
    if(!group?.started)throw new Error('Spawned controller identity is unavailable');
    saved.controller={pid:group.pid,started:group.started};
    saveUpdateRecord(releases,state,handoffUpdateRecordVersion(version,target!==null));
   }catch(error){void spawned.catch(()=>{});if(group)platform.run.forceStop(group);throw error;}
   return{child,spawned};
  }finally{closeSync(log);}
 }); } catch(error) {
  // Acceptance is already durable. A competing release decision must not fail its replay.
  if(error instanceof CandidateRejection&&error.kind==='operation_busy')return false;
  throw error;
 }
 if(!launched)return false;
 await launched.spawned;launched.child.unref();
 return true;
}
export async function runUpdateController(runtime:UpdateRuntime,opId:string,mode:'run'|'continue'='run'):Promise<import('./switch.js').Serving|null>{
 const {releases,workspace}=runtime.place;
 const continuing = mode === 'continue';
 let handedOff=false;
 let webBuild: string | null = null;
 const claim=await awaitUpdateDecision(releases,()=>{
  const { state, version } = readUpdateRecordSnapshot(releases);
  const saved=operation(runtime,opId,state);
  if(!saved)return null;
  const j=updateJournal(releases,saved);if(completedUpdate(releases,saved,j)||j&&recovering(j))return null;
  const started=platform.run.started(process.pid);if(!started)throw new Error('Controller identity is unavailable');
  if(controllerAlive(saved)&&(saved.controller!.pid!==process.pid||saved.controller!.started!==started))return null;
  saved.failure = null;
  if (saved.phase === 'failed') saved.phase = saved.stagedAt === null ? 'fetching' : 'staged';
  saved.controller = { pid: process.pid, started };
  saveUpdateRecord(releases, state, handoffUpdateRecordVersion(version, continuing));
  return { saved, version };
 });
 if(!claim)return null;
 const { saved, version: claimedVersion } = claim;
 const releaseClaim = (op: UpdateOperation) => {
  if (op.controller?.pid === process.pid) op.controller = null;
 };
 async function change(work: (op: UpdateOperation, state: UpdateRecord) => void): Promise<void> {
  await awaitUpdateDecision(releases, () => {
   const { state, version } = readUpdateRecordSnapshot(releases), op = state.operation;
   if (!op || op.opId !== opId) return;
   work(op, state);
   compactUpdateRecord(releases, state, undefined, webBuild);
   saveUpdateRecord(releases, state, handoffUpdateRecordVersion(version, continuing, claimedVersion));
  });
 }
 try{
  const target=updateTarget(releases,saved),journal=updateJournal(releases,saved);
  if(continuing||journal&&!['waiting_runs','prepared','aborted'].includes(journal.phase)){
   const j=journal;
   if(!j||j.opId!==opId||j.target!==thisRelease()||j.target!==target||j.phase==='waiting_runs'||j.phase==='prepared')throw new Error('Target continuation identity/phase differs');
   const ready=await continueStoppedSwitch(runtime.place,j);
   webBuild = ready.webBuild ?? null;
   await change(releaseClaim);
   await recordUpdateTelemetry(workspace,loadJournal(runtime.place)?.phase==='committed');
   // Cleanup uses the target's code and the same release lock as CLI prune/reservations.
   // The update is already committed: a cleanup fault is diagnostic, never an application failure.
   try{await awaitUpdateDecision(releases,()=>prune(releases,0,runtime.place.say,workspace));}
   catch(error){console.error('Post-update prune failed; update remains committed:',error);}
   return ready;
  }
  if(currentRelease(releases)!==saved.candidate.expectedActive)throw new Error('Update active release changed');
  if (isReplaceableAutomaticOperation(releases, saved, journal) &&
      !allowsAutomaticOperation(saved.origin, () => automaticUpdatesEnabled(readUpdatePolicy(releases)))) return null;
  const fetched = isNpmCandidate(saved.candidate) && saved.phase === 'fetching' ? saved.candidate : null;
  if(fetched){
   const c=fetched,result=await stageConfirmedNpmCandidate({releases,confirmation:{opId,candidateId:c.candidateId,metadataDigest:c.metadataDigest,expectedActive:c.expectedActive},registry:runtime.registry});
   if(result.ok===false)throw new AcquisitionFailure(result.error.kind,result.error.cause,result.error.httpStatus);
   await change((op,state)=>{
    op.phase='staged';op.stagedAt ??= new Date().toISOString();
    state.unreachableSince=null;
   });
  }
  const origin = operation(runtime, opId)?.origin;
  if (!origin || fetched && origin === 'auto') return null;
  assertUpdateHandoff(target,runtime.place);
  return await switchTo(runtime.place,target,undefined,{opId,
   ...(origin === 'auto' ? { reserveAutomatically: () => reserveAutomaticSwitch(runtime, opId) } : {}),
   reservePrepared:async j=>updateDecision(releases,()=>{
   const saved = operation(runtime, opId);
   if (!saved || saved.origin !== 'manual') throw new AutoSwitchDeferred();
   saveJournal(runtime.place,j);
  }),afterStopped:async()=>{
   await change(op=>{op.controller=null;});handedOff=true;
   const ready=JSON.parse(await runMaintenance(process.execPath,[backendEntry('release/update-controller',target),'continue',workspace,opId],
    {...process.env},runtime.place.say,'Update target continuation'));
   if(ready===null)throw new AutoSwitchDeferred();
   if(typeof ready.generation!=='string')throw new Error('Target continuation did not return readiness');return ready;
  }});
 }catch(error){
  const journal = updateJournal(releases, saved);
  const safeToDefer = !journal || journal.phase === 'aborted';
  if (safeToDefer && (error instanceof AutoSwitchDeferred || saved.origin === 'auto' && error instanceof SwitchRunsActive)) {
   await change(op => { op.phase = 'staged'; op.failure = null; });
   return null;
  }
  if (error instanceof AcquisitionFailure && error.kind === 'operation_terminal') return null;
  runtime.place.say('Update controller failed: '+String(error));console.error('Update controller failed',error);
  if(!handedOff){await recordUpdateTelemetry(workspace,false);await change((op,state)=>{
   const category = error instanceof AcquisitionFailure ? error.category : 'other';
   // A switch that went back names what refused it as its cause.
   const runsActive = [error, error instanceof Error ? error.cause : null].find(each => each instanceof SwitchRunsActive);
   recordUpdateFailure(releases,state,op,journal,{kind:error instanceof AcquisitionFailure?error.kind:error instanceof UpdateCompatibilityError?'unsupported':'application_failed',
    category,cause:error instanceof AcquisitionFailure?error.detail??error.message:error instanceof Error?error.message:'unknown',
    ...(runsActive?{runConflict:runsActive.runConflict}:{})});
  });}
  throw error;
 }finally{
  if(!handedOff)await change(releaseClaim);
 }
}
class AcquisitionFailure extends Error {
 readonly category: ReturnType<typeof acquisitionCategory>;
 constructor(readonly kind:string,readonly detail?:string,status?:number){
  super(kind);
  this.category = acquisitionCategory(detail ?? kind, status);
 }
}
/** Startup resumes manual updates or a reserved handoff once; failures require explicit retry. */
export async function resumeKnownUpdates(workspace:string):Promise<void>{
 const runtime = updateRuntime(workspace);
 if (!runtime) return;
 const { releases } = runtime.place;
 const op = readUpdateRecord(releases).operation;
 if (!op || op.phase === 'failed') return;
 const journal = updateJournal(releases, op);
 if (op.origin === 'manual' || journal && !terminal(journal) && journal.phase !== 'waiting_runs') await launchUpdateController(workspace, op.opId);
}
