import test from 'node:test';
import assert from 'node:assert/strict';
import {sendPlanToDevice} from '../../builder/sendToDevice.ts';
import {loadPlanFromSupabase} from '../../builder/loadFromDevice.ts';
import {buildSessionSnapshotFromCompiledSession} from '../../lib/templates/snapshots.ts';

// This transport supports READS and one atomic RPC only. A regression to any
// independent insert/update/delete immediately fails; real persistence,
// rollback/history/concurrency are verified by the PostgreSQL release suite.
class Query {
  filters:Array<(r:any)=>boolean>=[];single=false;orders:Array<[string,boolean]>=[];count=Infinity;start=0;end=Infinity;
  constructor(readonly client:Transport,readonly table:string){}
  select(){return this;} eq(k:string,v:any){this.filters.push(r=>String(r[k])===String(v));return this;}
  in(k:string,v:any[]){this.filters.push(r=>v.map(String).includes(String(r[k])));return this;}
  order(k:string,o?:{ascending?:boolean}){this.orders.push([k,o?.ascending??true]);return this;}
  limit(n:number){this.count=n;return this;} maybeSingle(){this.single=true;return this;} singleResult(){this.single=true;return this;}
  range(a:number,b:number){this.start=a;this.end=b+1;return this;}
  then(resolve:any){let rows=(this.client.tables[this.table]??[]).filter(r=>this.filters.every(f=>f(r)));
    rows=[...rows].sort((a,b)=>{for(const [k,asc] of this.orders){const n=String(a[k]??'').localeCompare(String(b[k]??''));if(n)return asc?n:-n;}return 0;});
    rows=rows.slice(0,this.count).slice(this.start,Math.min(this.end,this.start+37));
    return Promise.resolve(resolve({data:this.single?rows[0]??null:rows,error:null}));}
}
class Transport {
  calls:Array<{name:string;args:any}>=[];error:any=null;
  auth={getSession:async()=>({data:{session:{user:{id:'user-1'}}}})};
  constructor(public tables:Record<string,any[]>={}){}
  from(table:string){return new Query(this,table);}
  async rpc(name:string,args:any){this.calls.push({name,args});if(name==='get_builder_plan_revision')return {data:{revision:'revision-1',program:this.tables.training_programs?.[0]},error:null};
    return this.error?{data:null,error:this.error}:{data:{status:'saved',programId:42,revision:'revision-1',sessionIdentityByClientId:{}},error:null};}
  get payload(){return this.calls.find(c=>c.name==='publish_builder_plan')?.args.p_payload;}
}
const bench={id:'bench',canonical_name:'Bench Press',variation:'Base',equipment:'Barbell',search_aliases:['Barbell Bench Press']};
const plank={id:'plank',canonical_name:'Plank',variation:'Base',equipment:'Bodyweight',logged_metrics:['time'],search_aliases:[]};
function plan(protocol='Work: 30:00 @ Z2',type='run') {return {name:'Plan',description:'',startDate:'2026-10-05',weekCount:1,sessions:[{id:'s1',date:'1',week:1,phase:'Base',type,duration:30,exercise:'Session',protocol,notes:'Keep it easy'}]};}

test('compile review blocks the atomic call before any persistence',async()=>{
  const client=new Transport({exercises:[bench]});
  const result=await sendPlanToDevice(plan('Unknown Exercise: 5 @ 20kg','strength'),client);
  assert.equal(result.status,'review');assert.equal(client.calls.length,0);
});
for(const effort of ['RPE 11','RIR 11','RIR -1'])test('invalid '+effort+' is rejected before publication',async()=>{
  const client=new Transport({exercises:[bench]});const result=await sendPlanToDevice(plan('Bench Press: 5 @ 20kg '+effort,'strength'),client);
  assert.equal(result.status,'review');assert.equal(client.calls.length,0);
});
test('ambiguous catalog labels still require explicit resolution',async()=>{
  const client=new Transport({exercises:[bench,{...bench,id:'other',equipment:'Dumbbell'}]});
  assert.equal((await sendPlanToDevice(plan('Bench Press: 5','strength'),client)).status,'review');assert.equal(client.calls.length,0);
});
test('an entire validated plan is sent once with a durable caller retry identity',async()=>{
  const client=new Transport();const requestId='019aefee-0000-7000-8000-000000000501';
  const result=await sendPlanToDevice({...plan(),requestId},client);
  assert.equal(result.status,'saved');assert.equal(client.calls.length,1);assert.equal(client.calls[0].name,'publish_builder_plan');
  assert.equal(client.calls[0].args.p_request_id,requestId);assert.equal(client.payload.sessions[0].steps[0].duration_value,1800);
  assert.equal(client.payload.start_date,'2026-10-05');assert.equal(client.payload.sessions[0].snapshot.display.description,'Keep it easy');
});
test('RIR0, SI weight, rest and mobile set types survive the atomic DTO',async()=>{
  const client=new Transport({exercises:[bench]});
  await sendPlanToDevice(plan('Bench Press: 5 @ 20kg RIR 0 (warm-up), 8 @ 83.9kg RIR 2 (drop set), 10 @ 70kg RIR 0 (failure) [Rest: 120s]','strength'),client);
  const exercise=client.payload.sessions[0].exercises[0];
  assert.equal(exercise.exercise_id,'bench');assert.equal(exercise.user_exercise_id,null);assert.equal(exercise.rest_timer_seconds,120);
  assert.equal(exercise.sets[0].target_rir,0);assert.equal(exercise.sets[0].target_weight_kg,20);
  assert.deepEqual(exercise.sets.map((s:any)=>s.set_type),['W','D','F']);
  const snapshot=client.payload.sessions[0].snapshot;assert.equal(snapshot.content.blocks[0].exercises[0].warmupSets[0].targetRir,0);
});
test('duration-only strength retains seconds rather than inventing rep counts',async()=>{
  const client=new Transport({exercises:[plank]});await sendPlanToDevice(plan('Plank: 0:45, 1:30 [Rest: 30s]','strength'),client);
  assert.deepEqual(client.payload.sessions[0].exercises[0].sets.map((s:any)=>s.target_duration_seconds),[45,90]);
});
for(const [protocol,type,expected] of [['Work: 400m @ Z3','run',{duration_type:'distance',distance_unit:'m',target_type:'hr_zone'}],['Work: 20:00 @ 250w','bike',{duration_type:'time',distance_unit:null,target_type:'power'}]] as const)
 test('cardio '+type+' preserves explicit units and targets',async()=>{
  const client=new Transport();await sendPlanToDevice(plan(protocol,type),client);const step=client.payload.sessions[0].steps[0];for(const [k,v] of Object.entries(expected))assert.equal(step[k],v);
 });
test('recoveries remain guidance protocols without invented lifting records',async()=>{
  const client=new Transport();await sendPlanToDevice({...plan('Easy walk and gentle mobility','Recovery: Active'),sessions:[{...plan().sessions[0],type:'Recovery: Active',workoutFormat:'rest',sessionIntent:'recovery_active',protocol:'Easy walk and gentle mobility'}]},client);
  assert.equal(client.payload.sessions[0].exercises.length,0);assert.equal(client.payload.sessions[0].snapshot.contentType,'protocol_v1');
});
test('stale loaded snapshots are rebuilt from edited fields',async()=>{
  const client=new Transport();const current=plan();const stale=buildSessionSnapshotFromCompiledSession({session:{...current.sessions[0],exercise:'Old title',notes:'Old note',duration:10},liftingRows:[],stepRows:[]});
  await sendPlanToDevice({...current,sessions:[{...current.sessions[0],sessionSnapshot:stale}]},client);
  const snapshot=client.payload.sessions[0].snapshot;assert.equal(snapshot.display.name,'Session');assert.equal(snapshot.display.description,'Keep it easy');assert.equal(snapshot.display.defaultDurationMinutes,30);assert.equal(snapshot.content.steps[0].durationValue,1800);
});
test('nutrition uses an exact replacement set; omitted nutrition is explicitly independent',async()=>{
  const client=new Transport();await sendPlanToDevice({...plan(),nutritionTargets:{'1':{targetType:'dynamic',calories:0,protein:0,carbs:0,fat:0,tdeeOffset:0,proteinPerLb:1,carbPercentage:50}}},client);
  assert.equal(client.payload.nutrition_targets[0].day_index,0);assert.equal(client.payload.nutrition_targets[0].carb_percentage,.5);
  const omitted=new Transport();await sendPlanToDevice(plan(),omitted);assert.equal(omitted.payload.nutrition_targets,null);
  const empty=new Transport();await sendPlanToDevice({...plan(),nutritionTargets:{}},empty);assert.deepEqual(empty.payload.nutrition_targets,[]);
});
test('update preserves original identities and carries the revision captured at load',async()=>{
  const client=new Transport({training_programs:[{id:42,user_id:'user-1',start_date:'2026-10-01',is_active:true}],plan_sessions:[{id:7,plan_id:42}]});
  await sendPlanToDevice({...plan(),publishMode:'update_current',loadedDeviceProgramId:42,loadedDeviceRevision:'revision-1',loadedDeviceSessionIdentityByBuilderSessionId:{s1:{originalPlanSessionId:7}}},client);
  assert.equal(client.payload.expected_revision,'revision-1');assert.equal(client.payload.sessions[0].plan_session_id,7);
});
test('a changed active plan blocks publication; RPC concurrency conflict is actionable',async()=>{
  const client=new Transport({training_programs:[{id:99,user_id:'user-1',start_date:'2026-10-01',is_active:true}]});
  const result=await sendPlanToDevice({...plan(),publishMode:'update_current',loadedDeviceProgramId:42},client);assert.equal(result.status,'update_current_blocked');assert.equal(client.calls.length,0);
  const conflict=new Transport();conflict.error={code:'40001'};assert.equal((await sendPlanToDevice(plan(),conflict)).status,'update_current_blocked');
});
test('an RPC failure never falls back to independent table mutations',async()=>{
  const client=new Transport();client.error={code:'XX000',message:'injected failure'};
  await assert.rejects(sendPlanToDevice(plan(),client),/save could not be confirmed/);assert.equal(client.calls.length,1);
});
test('loading native RIR0 uses the explicit effort rather than dropping it',async()=>{
  const client=new Transport({training_programs:[{id:42,user_id:'user-1',start_date:'2026-10-05',is_active:true,name:'Plan'}],planned_workouts:[{id:9,program_id:42,is_current:true,workout_type:'lifting',scheduled_date:'2026-10-05',name:'Lift',duration_minutes:30}],exercises:[bench],planned_workout_exercises:[{id:10,planned_workout_id:9,exercise_id:'bench',exercise_name:'Bench Press',rest_timer_seconds:120,planned_workout_sets:[{set_number:1,target_reps:5,target_weight_kg:20,target_rir:0,target_rpe:null}]}]});
  const loaded=await loadPlanFromSupabase(client,{browserTimeZone:'America/Phoenix'});
  assert.match(loaded.plan.sessions[0].protocol,/RIR 0/);assert.equal(loaded.plan.sessions[0].date,'1');assert.equal(loaded.loadedDeviceMetadata.loadedDeviceRevision,'revision-1');
});
