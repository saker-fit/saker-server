// Explicit local acceptance harness; never connects to a hosted database.
// node --experimental-transform-types tests/builder/postgresConcurrency.mjs supabase_db_reliability-api
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {sendPlanToDevice} from '../../builder/sendToDevice.ts';
const container=process.argv[2];
if(!/^supabase_db_[a-z0-9_-]+$/i.test(container??''))throw new Error('A disposable local Supabase database container is required.');
const owner='019aefee-0000-7000-8000-000000000701';
const command=process.platform==='win32'?'docker.exe':'docker';
const args=['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'];
function pg(sql){return execFileSync(command,args,{input:sql,encoding:'utf8'}).trim();}
function parallelPg(sql){return new Promise((resolve,reject)=>{
 const child=spawn(command,args,{stdio:['pipe','pipe','pipe']});let out='',err='';
 child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
 child.on('error',reject);child.on('close',code=>code===0?resolve(JSON.parse(out.trim())):reject(new Error(err.trim())));
 child.stdin.end(sql);
});}
const claims=`SET request.jwt.claims='{"sub":"${owner}","role":"authenticated"}';`;
function publication(id,payload){return `${claims} SELECT public.publish_builder_plan('${id}',$payload$${JSON.stringify(payload)}$payload$::jsonb);`;}
let payload;
const query={select(){return this},eq(){return this},order(){return this},range(){return this},then(resolve){return Promise.resolve(resolve({data:[],error:null}));}};
await sendPlanToDevice({name:'Parallel Builder QA',description:'',weekCount:1,startDate:'2026-10-05',sessions:[{id:'run',date:'1',week:1,phase:'Base',type:'run',duration:30,exercise:'Easy Run',notes:'',protocol:'30min @ Z2'}]},
 {from(){return {...query}},rpc(_name,args){payload=args.p_payload;return Promise.resolve({data:{status:'saved'},error:null});}},
 {currentUserId:owner});
assert.ok(payload,'website compiler must accept the concurrent fixture');
try {
 pg(`INSERT INTO auth.users(id,aud,role,email) VALUES('${owner}','authenticated','authenticated','builder-concurrency@example.invalid');`);
 const duplicate=publication('019aefee-0000-7000-8000-000000000702',payload);
 const [first,retry]=await Promise.all([parallelPg(duplicate),parallelPg(duplicate)]);
 assert.deepEqual(first,retry,'same request must replay the same complete receipt under concurrency');
 assert.deepEqual(JSON.parse(pg(`SELECT jsonb_build_object('programs',(SELECT count(*) FROM public.training_programs WHERE user_id='${owner}'),'workouts',(SELECT count(*) FROM public.planned_workouts WHERE user_id='${owner}' AND is_current),'receipts',(SELECT count(*) FROM private.web_builder_receipts WHERE user_id='${owner}'));`)),{programs:1,workouts:1,receipts:1});
 const update=structuredClone(payload);update.mode='update_current';update.loaded_program_id=first.programId;update.expected_revision=first.revision;update.start_date=null;
 update.sessions[0].plan_session_id=first.sessionIdentityByClientId.run.originalPlanSessionId;
 const a=structuredClone(update),b=structuredClone(update);a.name='Concurrent winner A';b.name='Concurrent winner B';
 const outcomes=await Promise.allSettled([parallelPg(publication('019aefee-0000-7000-8000-000000000703',a)),parallelPg(publication('019aefee-0000-7000-8000-000000000704',b))]);
 assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1,'exactly one update may commit against one revision');
 const failure=outcomes.find(r=>r.status==='rejected');assert.match(failure.reason.message,/changed|reload/i,'losing writer must receive the actionable stale-revision conflict');
 const persisted=JSON.parse(pg(`SELECT jsonb_build_object('name',(SELECT name FROM public.training_programs WHERE user_id='${owner}' AND is_active),'programs',(SELECT count(*) FROM public.training_programs WHERE user_id='${owner}'),'workouts',(SELECT count(*) FROM public.planned_workouts WHERE user_id='${owner}' AND is_current),'receipts',(SELECT count(*) FROM private.web_builder_receipts WHERE user_id='${owner}'));`));
 assert.ok(['Concurrent winner A','Concurrent winner B'].includes(persisted.name));assert.equal(persisted.programs,1);assert.equal(persisted.workouts,1);assert.equal(persisted.receipts,2);
 console.log('PASS: truly parallel duplicate publishes commit once and replay one receipt; competing updates against one revision produce one winner and one safe conflict, with no duplicate plans or workouts.');
} finally {
 pg(`DELETE FROM public.training_programs WHERE user_id='${owner}'; DELETE FROM auth.users WHERE id='${owner}';`);
 assert.equal(pg(`SELECT count(*) FROM auth.users WHERE id='${owner}';`),'0');
}
