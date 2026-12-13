import { beforeEach, expect, it, vi } from "vitest";
const state=vi.hoisted(()=>({getUser:vi.fn(),getSession:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase/server",()=>({createSupabaseServerClient:async()=>({auth:{getUser:state.getUser,getSession:state.getSession}})}));
import {firstParty} from "@/lib/connect-ai/first-party";
beforeEach(()=>{state.getUser.mockReset().mockResolvedValue({data:{user:{id:"owner",app_metadata:{provider:"email"}}},error:null});state.getSession.mockReset().mockResolvedValue({data:{session:{user:{id:"owner"},access_token:"private-token"}},error:null});});
it("uses an authoritative user and matching session",async()=>{expect(await firstParty()).toEqual({owner:"owner",token:"private-token"});});
it.each([{name:"AuthSessionMissingError"},{status:401},{status:400}])("keeps missing/invalid primary authentication unauthorized (%j)",async(error)=>{
 state.getUser.mockResolvedValue({data:{user:null},error});await expect(firstParty()).rejects.toMatchObject({status:401});
});
it.each([{name:"AuthRetryableFetchError",status:0},{name:"AuthRetryableFetchError",status:400},{status:429},{status:503}])("does not misclassify provider outages as signout (%j)",async(error)=>{
 state.getUser.mockResolvedValue({data:{user:null},error});await expect(firstParty()).rejects.toThrow(/temporarily unavailable/);
});
it.each([{status:429},{name:"AuthRetryableFetchError",status:400}])("keeps returned session-refresh rate/retry failures recoverable (%j)",async(error)=>{
 state.getSession.mockResolvedValueOnce({data:{session:null},error});await expect(firstParty()).rejects.toThrow(/temporarily unavailable/);
});
it("preserves returned session-refresh dependency failures and denies mismatched owners",async()=>{
 state.getSession.mockResolvedValueOnce({data:{session:null},error:{name:"AuthRetryableFetchError",status:503}});await expect(firstParty()).rejects.toThrow(/temporarily unavailable/);
 state.getSession.mockResolvedValueOnce({data:{session:{user:{id:"foreign"}}},error:null});await expect(firstParty()).rejects.toMatchObject({status:401});
});
