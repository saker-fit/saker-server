// Explicit disposable-local acceptance harness, not an ordinary unit test.
// node --experimental-transform-types tests/builder/postgresRoundTrip.mjs supabase_db_reliability-api
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {sendPlanToDevice} from '../../builder/sendToDevice.ts';
import {loadPlanFromSupabase} from '../../builder/loadFromDevice.ts';
const container=process.argv[2];
if(!/^supabase_db_[a-z0-9_-]+$/i.test(container??''))throw new Error('A disposable local Supabase database container is required.');
const owner='019aefee-0000-7000-8000-000000000601',exerciseId='019aefee-0000-7000-8000-000000000602';
const custom={id:exerciseId,user_id:owner,slug:'qa-builder-press',canonical_name:'QA Press',variation:null,equipment:'Barbell',logged_metrics:['reps','weight']};
let payload;
const compilerQuery={select(){return this},eq(){return this},order(){return this},then(resolve){return Promise.resolve(resolve({data:[custom],error:null}));}};
await sendPlanToDevice({name:'SQL round trip',description:'',weekCount:1,startDate:'2026-10-05',requestId:'019aefee-0000-7000-8000-000000000603',sessions:[{
 id:'lift',date:'1',week:1,phase:'Base',type:'strength',duration:30,exercise:'Initial Lift',notes:'Initial notes',protocol:'QA Press: 5 @ 20kg RIR 0 [Rest: 90s]',
}]},{from(table){return table==='exercises'?{...compilerQuery,then(resolve){return Promise.resolve(resolve({data:[],error:null}));}}:{...compilerQuery};},
 rpc(_name,args){payload=args.p_payload;return Promise.resolve({data:{status:'saved'},error:null});}},{currentUserId:owner});
assert.ok(payload,'website compiler must accept the fixture');
const sql=`BEGIN;
INSERT INTO auth.users(id,aud,role,email) VALUES('${owner}','authenticated','authenticated','builder-roundtrip@example.invalid');
SET LOCAL request.jwt.claims='{"sub":"${owner}","role":"authenticated"}';
INSERT INTO public.user_exercises(id,user_id,slug,canonical_name,equipment,logged_metrics,primary_muscle,movement_pattern,plane_of_motion,laterality)
 VALUES('${exerciseId}','${owner}','qa-builder-press','QA Press','Barbell',ARRAY['reps','weight'],'Chest','Horizontal Push','Sagittal','Bilateral');
CREATE TEMP TABLE qa_builder_result(result jsonb);
INSERT INTO qa_builder_result SELECT public.publish_builder_plan('019aefee-0000-7000-8000-000000000603',$payload$${JSON.stringify(payload)}$payload$::jsonb);
DO $ai$ DECLARE d jsonb; sets jsonb; exercises jsonb; action jsonb; connection jsonb; proposal jsonb; applied jsonb;
BEGIN
  connection:=public.saker_ai_connections('create','{"issuer":"https://saker.fit/mcp","audience":"https://api.saker.fit/api/v1","permissions":["profile:read","planner:read","planner:write"]}');
  d:=saker_semantic.execute('https://saker.fit/mcp',(connection->>'id')::uuid,'saker_website','https://api.saker.fit/api/v1','detail',jsonb_build_object('id',(SELECT sync_id FROM public.planned_workouts WHERE user_id='${owner}' AND is_current)))->'item';
  sets:=jsonb_set(jsonb_set(jsonb_set(jsonb_set(d#>'{exercises,0,sets,0}','{target_reps}','8'),'{target_weight_kg}','25'),'{target_rpe}','null'),'{target_rir}','3');
  exercises:=jsonb_set(d->'exercises','{0,sets}',jsonb_build_array(sets));
  action:=jsonb_build_object('action','update','id',d->'id','expected_version',d->'version','workout',jsonb_build_object('name','Reviewed Lift','duration_minutes',45,'notes','Actual AI update'),'exercises',exercises);
  proposal:=saker_semantic.execute('https://saker.fit/mcp',(connection->>'id')::uuid,'saker_website','https://api.saker.fit/api/v1','preview',jsonb_build_object('request_id','019aefee-0000-7000-8000-000000000604','actions',jsonb_build_array(action)));
  ASSERT proposal->>'status'='preview','actual AI preview must succeed';
  ASSERT (SELECT name FROM public.planned_workouts WHERE user_id='${owner}' AND is_current)='Initial Lift','preview must not mutate plan';
  BEGIN PERFORM saker_semantic.execute('https://saker.fit/mcp',(connection->>'id')::uuid,'saker_website','https://api.saker.fit/api/v1','apply',jsonb_build_object('preview_id',proposal->'preview_id'));RAISE EXCEPTION 'unapproved apply must fail';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
  applied:=saker_semantic.execute('https://saker.fit/mcp',(connection->>'id')::uuid,'saker_website','https://api.saker.fit/api/v1','apply',jsonb_build_object('preview_id',proposal->'preview_id'),(proposal->>'preview_id')::uuid);
  ASSERT applied->>'status'='applied';
END; $ai$;
SELECT jsonb_build_object('training_programs',(SELECT jsonb_agg(to_jsonb(p)) FROM public.training_programs p WHERE user_id='${owner}'),
 'plan_sessions',(SELECT jsonb_agg(to_jsonb(s)) FROM public.plan_sessions s WHERE plan_id IN(SELECT id FROM public.training_programs WHERE user_id='${owner}')),
 'planned_workouts',(SELECT jsonb_agg(to_jsonb(w)) FROM public.planned_workouts w WHERE user_id='${owner}'),
 'planned_workout_exercises',(SELECT jsonb_agg(to_jsonb(e)||jsonb_build_object('planned_workout_sets',(SELECT jsonb_agg(to_jsonb(s) ORDER BY set_number) FROM public.planned_workout_sets s WHERE planned_workout_exercise_id=e.id))) FROM public.planned_workout_exercises e WHERE user_id='${owner}'),
 'user_exercises',(SELECT jsonb_agg(to_jsonb(e)) FROM public.user_exercises e WHERE user_id='${owner}'),
 'revision',public.get_builder_plan_revision((SELECT id FROM public.training_programs WHERE user_id='${owner}' AND is_active)));
COMMIT;`;
function pg(sql){return execFileSync(process.platform==='win32'?'docker.exe':'docker',['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8'});}
let rows;
try {
rows=JSON.parse(pg(sql).trim());
const reader={auth:{getSession:async()=>({data:{session:{user:{id:owner}}}})},
 rpc:async(name,args)=>{
   if(name==='publish_builder_plan')return {data:JSON.parse(pg(`SET request.jwt.claims='{"sub":"${owner}","role":"authenticated"}'; SELECT public.publish_builder_plan('${args.p_request_id}',$republish$${JSON.stringify(args.p_payload)}$republish$::jsonb);`).trim()),error:null};
   return {data:rows.revision,error:null};
 },
 from(table){const filters=[];const query={select(){return query},eq(k,v){filters.push(row=>String(row[k])===String(v));return query},in(k,ids){filters.push(row=>ids.map(String).includes(String(row[k])));return query},order(){return query},limit(){return query},maybeSingle(){query.one=true;return query},then(resolve){const data=(rows[table]??[]).filter(row=>filters.every(f=>f(row)));return Promise.resolve(resolve({data:query.one?data[0]??null:data,error:null}));}};return query;}};
const loaded=await loadPlanFromSupabase(reader,{browserTimeZone:'America/Phoenix'});
assert.equal(loaded.plan.sessions[0].exercise,'Reviewed Lift');
assert.equal(loaded.plan.sessions[0].duration,45);
assert.equal(loaded.plan.sessions[0].notes,'Actual AI update');
assert.match(loaded.plan.sessions[0].protocol,/8.*RIR 3/);
assert.doesNotMatch(loaded.plan.sessions[0].protocol,/RIR 0/);
assert.equal(loaded.plan.sessions[0].sessionSnapshot.content.blocks[0].exercises[0].workingSets[0].targetWeightKg,25);
const republished=await sendPlanToDevice({name:loaded.plan.name,description:loaded.plan.description,weekCount:1,sessions:loaded.plan.sessions,exerciseSelectionsBySession:loaded.plan.exerciseSelectionsBySession,publishMode:'update_current',loadedDeviceProgramId:loaded.loadedDeviceMetadata.loadedDeviceProgramId,loadedDeviceRevision:loaded.loadedDeviceMetadata.loadedDeviceRevision,loadedDeviceSessionIdentityByBuilderSessionId:loaded.loadedDeviceMetadata.loadedDeviceSessionIdentityByImportedSessionId,requestId:'019aefee-0000-7000-8000-000000000605'},reader,{currentUserId:owner});
assert.equal(republished.status,'saved');
const persisted=JSON.parse(pg(`SELECT jsonb_build_object('name',p.name,'duration',p.duration_minutes,'notes',p.notes,'reps',s.target_reps,'kg',s.target_weight_kg,'rir',s.target_rir,'snapshot',p.session_snapshot) FROM public.planned_workouts p JOIN public.planned_workout_exercises e ON e.planned_workout_id=p.id JOIN public.planned_workout_sets s ON s.planned_workout_exercise_id=e.id WHERE p.user_id='${owner}' AND p.is_current;`).trim());
assert.equal(persisted.name,'Reviewed Lift');assert.equal(persisted.notes,'Actual AI update');assert.equal(persisted.duration,45);assert.equal(persisted.reps,8);assert.equal(persisted.kg,25);assert.equal(persisted.rir,3);
console.log('PASS: actual website compiler → atomic PostgreSQL publish → semantic AI preview/approval/apply → fresh website loader → real republish; header, exact SI weight, reps and RIR preserved.');
} finally {
 pg(`DELETE FROM public.training_programs WHERE user_id='${owner}'; DELETE FROM private.ai_plan_previews WHERE user_id='${owner}'; DELETE FROM private.ai_connections WHERE user_id='${owner}'; DELETE FROM auth.users WHERE id='${owner}';`);
 const residue=pg(`SELECT count(*) FROM auth.users WHERE id='${owner}';`).trim();assert.equal(residue,'0');
}
