/** Periodic npm observation. Only the update Owner publishes offered candidates. */
import { randomUUID } from 'node:crypto';
import { loadJournal, terminal } from './journal.js';
import { observeNpmCandidate } from './npm-candidate.js';
import { readUpdateRecord, completedUpdate, replaceableUpdate } from './update-record.js';
import { offerUpdateLocked, updateDecision } from './update-operation.js';
import { newerNpmVersion } from './npm-registry.js';
import { CandidateRejection } from './npm-records.js';
import { readManifest } from './package-closure.js';
import { updateRuntime, type UpdateRuntime } from './update-runtime.js';
export async function discoverUpdate(runtime:UpdateRuntime,signal?:AbortSignal):Promise<'deferred'|void>{
 const {releases}=runtime.place,journal=loadJournal(runtime.place),state=readUpdateRecord(releases);
 const op=state.operation;
 if(journal&&!terminal(journal)||op&&!completedUpdate(releases,op,journal)&&!replaceableUpdate(releases,op,journal))return 'deferred';
 const current=journal?.phase==='committed'?journal.target:journal?.old;
 if(!current)return;
 const result=await observeNpmCandidate({releases,candidateId:randomUUID(),expectedActive:current,registry:{...runtime.registry,signal},environment:runtime.environment});
 try{return updateDecision(releases,()=>{
  const after=loadJournal(runtime.place);if(after&&!terminal(after)||after?.opId!==journal?.opId)return 'deferred' as const;
  if(result.ok)offerUpdateLocked(releases,newerNpmVersion(result.value.exactVersion,readManifest(current).version)?result.value:null,after);
 });}catch(error){
  if(error instanceof CandidateRejection&&error.kind==='operation_busy')return 'deferred';
  throw error;
 }
}
/** Caller owns and awaits this lifetime on serve shutdown. Failures are diagnostics, never GET repairs. */
export function monitorUpdates(workspace:string,report:(error:unknown)=>void){
 const cancellation=new AbortController();
 let closed=false,active:Promise<void>|null=null,timer:ReturnType<typeof setTimeout>|undefined;
 const tick=()=>{
  if(closed||active)return;
  let next=60*60*1000;
  active=Promise.resolve().then(()=>{const runtime=updateRuntime(workspace);return runtime?discoverUpdate(runtime,cancellation.signal):undefined;})
   .then(outcome=>{if(outcome==='deferred')next=60*1000;}).catch(report).finally(()=>{
    active=null;
    if(!closed){timer=setTimeout(tick,next);timer.unref();}
   });
 };
 tick();
 return async()=>{closed=true;clearTimeout(timer);cancellation.abort();await active;};
}
