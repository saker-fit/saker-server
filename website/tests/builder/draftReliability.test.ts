import test from 'node:test';
import assert from 'node:assert/strict';
const memory=new Map<string,string>();let storageFailure=false;
(globalThis as any).window={addEventListener(){}};
(globalThis as any).localStorage={getItem:(key:string)=>memory.get(key)??null,setItem:(key:string,value:string)=>{if(storageFailure)throw new Error('quota');memory.set(key,value);}};
const {useBuilderStore,persistCurrentWorkspace}=await import('../../builder/store.ts');
const {buildSessionSnapshotFromCompiledSession}=await import('../../lib/templates/snapshots.ts');
const {buildBuilderPlanSignature}=await import('../../builder/draftSignature.ts');
test('loaded user-authored edits update display snapshots and invalidate changed prescriptions',()=>{
  const session={id:'run',date:'1',week:1,phase:'Base',type:'run',duration:30,durationMode:'manual' as const,exercise:'Original',notes:'Old',protocol:'Work: 30:00 @ Z2',sourceTemplateId:null};
  const snapshot=buildSessionSnapshotFromCompiledSession({session,liftingRows:[],stepRows:[]});
  for(const patch of [{exercise:'New'},{notes:'New'},{duration:45},{protocol:'Work: 45:00 @ Z2'}]){
    useBuilderStore.setState({sessions:[{...session,sessionSnapshot:snapshot}]});
    useBuilderStore.getState().updateSession('run',patch);
    const changed=useBuilderStore.getState().sessions[0];
    if('protocol' in patch)assert.equal(changed.sessionSnapshot,null);
    else {assert.equal(changed.sessionSnapshot?.display.name,changed.exercise);assert.equal(changed.sessionSnapshot?.display.description,changed.notes);assert.equal(changed.sessionSnapshot?.display.defaultDurationMinutes,changed.duration);}
  }
});
test('drafts, routines, dirty baseline and retry identity recover only for their owner',()=>{
  useBuilderStore.getState().reset();useBuilderStore.getState().setWorkspaceOwner('owner-a');
  useBuilderStore.getState().setCleanPlanSignature(buildBuilderPlanSignature(useBuilderStore.getState()));
  useBuilderStore.getState().setName('Private A draft');
  const request=useBuilderStore.getState().getPublishRequestId('payload-a');
  useBuilderStore.getState().saveRoutine({name:'Private A routine',color:'#fff',type:'run',duration:30,notes:'',exercises:[]});
  persistCurrentWorkspace();useBuilderStore.getState().setWorkspaceOwner('owner-b');
  assert.equal(useBuilderStore.getState().name,'');assert.equal(useBuilderStore.getState().savedRoutines.length,0);
  useBuilderStore.getState().setName('Private B draft');persistCurrentWorkspace();
  useBuilderStore.getState().setWorkspaceOwner('owner-a');
  const recovered=useBuilderStore.getState();assert.equal(recovered.name,'Private A draft');assert.equal(recovered.savedRoutines[0]?.name,'Private A routine');
  assert.notEqual(buildBuilderPlanSignature(recovered),recovered.cleanPlanSignature);
  assert.equal(recovered.getPublishRequestId('payload-a'),request);
});
test('storage failure keeps edits usable and reports recovery instructions',()=>{
  storageFailure=true;
  useBuilderStore.getState().saveRoutine({name:'Unsaved locally',color:'#fff',type:'run',duration:30,notes:'',exercises:[]});
  assert.ok(useBuilderStore.getState().savedRoutines.some(r=>r.name==='Unsaved locally'));
  assert.match(useBuilderStore.getState().localPersistenceError??'',/Export a copy/);
  storageFailure=false;
});
test('older unscoped routines require explicit matching-owner recovery and originals remain intact',()=>{
  const raw=JSON.stringify([{id:'older-1',name:'My older routine',color:'#fff',type:'run',duration:30,notes:'',exercises:[]}]);
  memory.set('saker-routines',raw);
  useBuilderStore.getState().setWorkspaceOwner('recovery-owner');
  assert.equal(useBuilderStore.getState().savedRoutines.length,0);
  assert.match(useBuilderStore.getState().recoverLegacyRoutines('different-owner'),/account changed/);
  assert.equal(useBuilderStore.getState().savedRoutines.length,0);
  assert.match(useBuilderStore.getState().recoverLegacyRoutines('recovery-owner'),/Recovered 1/);
  assert.equal(useBuilderStore.getState().savedRoutines[0].name,'My older routine');
  assert.equal(memory.get('saker-routines'),raw);
  useBuilderStore.getState().recoverLegacyRoutines('recovery-owner');
  assert.equal(useBuilderStore.getState().savedRoutines.length,1);
});
