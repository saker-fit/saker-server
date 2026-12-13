import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { User } from "@supabase/supabase-js";

const { getUser, rpc, otp, adminRpc } = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn(), otp: vi.fn(), adminRpc: vi.fn() }));
vi.mock("server-only",()=>({}));
vi.mock("next/headers",()=>({headers:async()=>new Headers({host:"app.saker.fit"})}));
vi.mock("@/lib/supabase/server",()=>({createSupabaseServerClient:async()=>({auth:{getUser,signInWithOtp:otp},rpc})}));
vi.mock("@/lib/supabase/admin",()=>({createSupabaseAdminClient:()=>({rpc:adminRpc})}));
vi.mock("@/app/auth/verify-email/form",()=>({default:()=> <button>Send verification link</button>}));
import { getEmailOwnershipStatus, recordVerifiedEmailOwnership } from "@/lib/auth/email-ownership";
import { sendEmailOwnershipLink } from "@/app/auth/verify-email/actions";
import VerifyEmailPage from "@/app/auth/verify-email/page";

const owner={id:"real-provider-owner",email:"old-account@example.invalid",email_confirmed_at:"2020-01-01",user_metadata:{email_verified:true},app_metadata:{provider:"email"}} as unknown as User;
describe("legacy account email ownership",()=>{
 beforeEach(()=>{
  getUser.mockReset().mockResolvedValue({data:{user:owner},error:null});
  rpc.mockReset().mockImplementation(async(name)=>({data:name==="saker_account_access_allowed"?true:{verified:false,enforcement_required:true},error:null}));
  otp.mockReset().mockResolvedValue({error:null});adminRpc.mockReset().mockResolvedValue({data:true,error:null});
 });
 it("sends to the provider's current email and ignores submitted foreign owner/email/redirect",async()=>{
  const form=new FormData();form.set("email","foreign@example.invalid");form.set("owner","foreign");form.set("authOrigin","https://evil.example");
  const result=await sendEmailOwnershipLink({ok:false,message:""},form);
  expect(result.ok).toBe(true);expect(result.message).toMatch(/incomplete/);
  expect(otp).toHaveBeenCalledWith({email:owner.email,options:{shouldCreateUser:false,emailRedirectTo:"https://app.saker.fit/auth/confirm?next=%2Fauth%2Fverify-email"}});
  expect(adminRpc).not.toHaveBeenCalled();
 });
 it("passes the posted Turnstile token, since email links are CAPTCHA-protected",async()=>{
  const form=new FormData();form.set("cf-turnstile-response","otp-token");
  expect((await sendEmailOwnershipLink({ok:false,message:""},form)).ok).toBe(true);
  expect(otp.mock.calls[0][0].options.captchaToken).toBe("otp-token");
  otp.mockResolvedValueOnce({error:{code:"captcha_failed",message:"captcha protection"}});
  expect((await sendEmailOwnershipLink({ok:false,message:""},form)).message).toBe("Complete the security check and try again.");
 });
 it("does not treat an old confirmed timestamp or fake metadata as proof",async()=>{
  render(await VerifyEmailPage({searchParams:Promise.resolve({})}));
  expect(screen.getByRole("button",{name:"Send verification link"})).toBeInTheDocument();
  expect(screen.queryByText(/Ownership of .* is verified/)).not.toBeInTheDocument();
 });
 it("does not send when Auth, live session or proof lookup is unavailable",async()=>{
  getUser.mockRejectedValueOnce(new Error("network"));expect((await sendEmailOwnershipLink({ok:false,message:""},new FormData())).ok).toBe(false);
  rpc.mockResolvedValueOnce({data:false,error:null});expect((await sendEmailOwnershipLink({ok:false,message:""},new FormData())).ok).toBe(false);
  rpc.mockImplementation(async(name)=>({data:name==="saker_account_access_allowed"?true:null,error:name==="saker_email_ownership_status"?{message:"down"}:null}));
  expect((await sendEmailOwnershipLink({ok:false,message:""},new FormData())).ok).toBe(false);expect(otp).not.toHaveBeenCalled();
 });
 it("makes delivery failures incomplete and retryable",async()=>{
  otp.mockResolvedValueOnce({error:{status:429}});expect((await sendEmailOwnershipLink({ok:false,message:""},new FormData())).message).toMatch(/try again/);
  otp.mockRejectedValueOnce(new Error("network"));expect((await sendEmailOwnershipLink({ok:false,message:""},new FormData())).message).toMatch(/incomplete/);
 });
 it("shows proof persistence failure with a fresh-link retry and never a success",async()=>{
  render(await VerifyEmailPage({searchParams:Promise.resolve({status:"retry"})}));
  expect(screen.getByRole("alert")).toHaveTextContent("verification could not be saved");
  expect(screen.getByRole("button",{name:"Send verification link"})).toBeInTheDocument();
 });
 it("shows an explicit status retry on dependency failure",async()=>{
  rpc.mockResolvedValue({data:null,error:{message:"down"}});
  render(await VerifyEmailPage({searchParams:Promise.resolve({})}));
  expect(screen.getByRole("alert")).toHaveTextContent("incomplete");expect(screen.getByRole("link",{name:"Retry verification status"})).toBeInTheDocument();
 });
 it("cannot infer successful status from malformed RPC data",async()=>{
  await expect(getEmailOwnershipStatus({rpc:async()=>({data:{verified:true},error:null})})).rejects.toThrow(/unavailable/);
 });
 it("records exact authoritative provider owner/email only through the server service RPC",async()=>{
  expect(await recordVerifiedEmailOwnership(owner)).toBe(true);
  expect(adminRpc).toHaveBeenCalledWith("saker_record_email_ownership",{p_user:owner.id,p_email:owner.email});
  adminRpc.mockClear();expect(await recordVerifiedEmailOwnership(null)).toBe(false);expect(await recordVerifiedEmailOwnership({...owner,is_anonymous:true})).toBe(false);
  expect(adminRpc).not.toHaveBeenCalled();
  adminRpc.mockResolvedValue({data:null,error:{message:"email changed"}});expect(await recordVerifiedEmailOwnership(owner)).toBe(false);
 });
 it("allows verified old accounts to continue without a password change or another email",async()=>{
  rpc.mockImplementation(async(name)=>({data:name==="saker_account_access_allowed"?true:{verified:true,enforcement_required:true},error:null}));
  expect((await sendEmailOwnershipLink({ok:false,message:""},new FormData())).message).toMatch(/already verified/);expect(otp).not.toHaveBeenCalled();
  render(await VerifyEmailPage({searchParams:Promise.resolve({})}));
  expect(screen.getByText(/Your password does not need to change/)).toBeInTheDocument();expect(screen.getByRole("link",{name:"Continue to Connect AI"})).toBeInTheDocument();
 });
});
