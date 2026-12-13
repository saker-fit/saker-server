import { afterEach, expect, it, vi } from "vitest";
const state=vi.hoisted(()=>({owner:"PRIVATE-OWNER-ID",upsert:vi.fn(),adminResult:vi.fn()}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
vi.mock("next/navigation",()=>({redirect:vi.fn()}));
vi.mock("@/lib/auth/session",()=>({getSessionUser:async()=>({id:state.owner})}));
vi.mock("@/lib/supabase/server",()=>({createSupabaseServerClient:async()=>({from:()=>({upsert:state.upsert})})}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAction: async () => ({ id: "admin-1" }) }));
vi.mock("@/lib/supabase/admin",()=>({createSupabaseAdminClient:()=>({from:()=>{
 const query={select(){return query},order(){return query},range(){return query},ilike(){return query},eq(){return query},then(resolve:(value:unknown)=>unknown){return Promise.resolve(state.adminResult()).then(resolve);}};
 return query;
}})}));
import { updatePrivacySettingsAction } from "@/app/(platform)/actions";
import { diagnosticMachineClass, reportDiagnostic } from "@/lib/security/diagnostics";
import { getOfficialEvents } from "@/lib/admin/queries";
afterEach(()=>vi.restoreAllMocks());

it("keeps hostile provider text, details and owner/request data out of real action diagnostics without changing the safe UI failure",async()=>{
 const error=Object.assign(new Error("PRIVATE-TOKEN HEALTH-PAYLOAD"),{status:503,code:"PRIVATE-CODE",details:"PRIVATE-PROFILE",hint:"PRIVATE-QUERY",userId:state.owner,fileName:"PRIVATE-FILE.fit"});
 const log=vi.spyOn(console,"error").mockImplementation(()=>{});state.upsert.mockResolvedValue({error});
 expect(await updatePrivacySettingsAction({activityVisibility:"friends",arenaPresenceVisible:false})).toEqual({ok:false,message:"Privacy settings could not be saved. Please refresh and try again."});
 expect(log).toHaveBeenCalledWith("[saker-diagnostic]",{operation:"hub.privacy",outcome:"failed",machine_class:"unavailable",correlation_id:expect.stringMatching(/^[0-9a-f-]{36}$/i)});
 const serialized=JSON.stringify(log.mock.calls);for(const marker of ["PRIVATE-TOKEN","HEALTH-PAYLOAD","PRIVATE-PROFILE","PRIVATE-QUERY",state.owner,"PRIVATE-FILE","PRIVATE-CODE"])expect(serialized).not.toContain(marker);
});
it("allows only fixed transport classes and labels, never provider names/codes or forged operation outcomes",()=>{
 expect(diagnosticMachineClass({status:429})).toBe("rate_limited");expect(diagnosticMachineClass({status:401})).toBe("unauthenticated");expect(diagnosticMachineClass({code:"23505"})).toBe("conflict");
 expect(diagnosticMachineClass({name:"PRIVATE-NAME",code:"PRIVATE-CODE",message:"PRIVATE-ERROR"})).toBe("unknown");
 const log=vi.spyOn(console,"error").mockImplementation(()=>{});reportDiagnostic("PRIVATE-OWNER-OPERATION","PRIVATE-OUTCOME",{message:"PRIVATE-TOKEN",details:"HEALTH-PAYLOAD"});
 expect(log).toHaveBeenCalledWith("[saker-diagnostic]",expect.objectContaining({operation:"unclassified",outcome:"failed",machine_class:"unknown"}));
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/PRIVATE-|HEALTH-PAYLOAD/);
});
it("prevents unhandled loader errors from carrying provider data into automatic framework logs",async()=>{
 const error={code:"42501",message:"PRIVATE-ERROR OWNER-IDENTITY",details:"PRIVATE-HEALTH",hint:"PRIVATE-HINT",userId:state.owner};
 state.adminResult.mockReturnValue({data:null,error});const log=vi.spyOn(console,"error").mockImplementation(()=>{});
 let failure:Error|undefined;try{await getOfficialEvents({search:"PRIVATE-QUERY"});}catch(caught){failure=caught as Error;}
 expect(failure?.message).toBe("Failed to fetch official events. Please try again.");expect(failure?.cause).toBeUndefined();
 expect(JSON.stringify({message:failure?.message,cause:failure?.cause,logs:log.mock.calls})).not.toMatch(/PRIVATE-|OWNER-IDENTITY/);
 expect(log).toHaveBeenCalledWith("[saker-diagnostic]",expect.objectContaining({operation:"admin.query",machine_class:"permission_denied"}));
});
