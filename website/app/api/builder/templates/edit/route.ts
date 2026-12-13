import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSakerAccountUser } from '@/lib/auth/saker-account';
import { isGenericWorkoutType } from '@/lib/templates/sessionTypes';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { MutationRequestError, readMutationJson } from '@/lib/security/mutations';
import { RATE_LIMITS, checkRateLimit } from '@/lib/security/rate-limit';
const schema = z.object({requestId:z.uuid(),templateId:z.uuid(),templateVersionId:z.uuid(),origin:z.enum(['system','user']).optional(),
  edits:z.object({name:z.string().trim().min(1).max(200).optional(),defaultDurationMinutes:z.number().int().min(0).max(1440).optional(),genericWorkoutType:z.string().refine(isGenericWorkoutType).optional()}).strict().refine(v=>Object.keys(v).length>0)}).strict();
const headers={'Cache-Control':'private, no-store'};
export async function POST(request:Request) {
  const supabase=await createSupabaseServerClient();
  const {data:{user:authUser}}=await supabase.auth.getUser();
  const user=getSakerAccountUser(authUser);
  if(!user)return NextResponse.json({error:'Authentication required.'},{status:401,headers});
  try {
    const body=await readMutationJson(request,4096);
    const limit=await checkRateLimit(RATE_LIMITS.builderWrite,user.id);
    if(!limit.allowed)return NextResponse.json({error:'Too many saves in a short time. Wait a minute and try again.'},{status:429,headers:{...headers,'Retry-After':String(limit.retryAfterSeconds)}});
    const parsed=schema.safeParse(body);
    if(!parsed.success)return NextResponse.json({error:'Enter a valid name, duration and workout type.'},{status:400,headers});
    const {data,error}=await supabase.rpc('edit_builder_template',{p_request_id:parsed.data.requestId,p_template_id:parsed.data.templateId,p_version_id:parsed.data.templateVersionId,p_edits:parsed.data.edits});
    if(error)return NextResponse.json({error:error.code==='40001'?'This template changed. Reload it before editing.':'The template could not be saved. Please try again.'},{status:error.code==='40001'?409:400,headers});
    return NextResponse.json(data,{headers});
  }catch(error){return NextResponse.json({error:error instanceof MutationRequestError?error.message:'The template could not be saved. Please try again.'},{status:error instanceof MutationRequestError?error.status:400,headers});}
}
