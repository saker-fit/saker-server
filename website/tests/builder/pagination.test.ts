import test from 'node:test';
import assert from 'node:assert/strict';
import {readAllRows,readRowsForIds} from '../../lib/data/pagination.ts';
test('complete reads respect an unknown hosted ceiling smaller than the requested page',async()=>{
  const source=Array.from({length:1001},(_,id)=>({id}));const offsets:number[]=[];
  const rows=await readAllRows(()=>({range(from:number,to:number){offsets.push(from);return Promise.resolve({data:source.slice(from,Math.min(to+1,from+37)),error:null});}}));
  assert.deepEqual(rows,source);assert.equal(offsets.at(-1),1001);assert.equal(new Set(rows.map(row=>row.id)).size,1001);
});
test('a failed later page never becomes an apparently complete partial result',async()=>{
  await assert.rejects(readAllRows(()=>({range(from:number){return Promise.resolve(from===0?{data:[{id:1}],error:null}:{data:null,error:new Error('offline')});}})),/offline/);
});
test('maximum row budget fails explicitly instead of silently truncating totals',async()=>{
  await assert.rejects(readAllRows(()=>({range(){return Promise.resolve({data:Array(37).fill({id:1}),error:null});}}),100),/too large/);
});
test('dependent lookups bound URL/filter size and deduplicate equivalent IDs',async()=>{
  const chunks:Array<Array<string|number>>=[];
  const rows=await readRowsForIds([...Array.from({length:1001},(_,i)=>i),1,'1'],ids=>{chunks.push(ids);return {then(resolve:any){return Promise.resolve(resolve({data:ids.map(id=>({id})),error:null}));}};});
  assert.equal(rows.length,1001);assert.ok(chunks.every(chunk=>chunk.length<=100));
});
