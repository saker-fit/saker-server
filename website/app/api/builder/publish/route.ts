import { NextResponse } from 'next/server';
import { sendPlanToDevice } from '@/builder/sendToDevice';
import { publishPayloadSchema } from '@/builder/publishPayload';
import { getSakerAccountUser } from '@/lib/auth/saker-account';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { MutationRequestError, readMutationJson } from '@/lib/security/mutations';
import { RATE_LIMITS, checkRateLimit } from '@/lib/security/rate-limit';
const headers = {'Cache-Control':'private, no-store'};
export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {data:{user:authUser}} = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);
  if (!user) return NextResponse.json({error:'Authentication required.'},{status:401,headers});
  try {
    const body = await readMutationJson(request);
    const limit = await checkRateLimit(RATE_LIMITS.builderWrite, user.id);
    if (!limit.allowed) return NextResponse.json({error:'Too many saves in a short time. Your draft has been kept. Wait a minute and try again.'},{status:429,headers:{...headers,'Retry-After':String(limit.retryAfterSeconds)}});
    const parsed = publishPayloadSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({error:'The plan request contains invalid values. Review the plan and try again.'},{status:400,headers});
    const result = await sendPlanToDevice(parsed.data as unknown as Parameters<typeof sendPlanToDevice>[0],supabase,{currentUserId:user.id});
    return NextResponse.json(result,{headers});
  } catch (error) {
    const status = error instanceof MutationRequestError ? error.status : 400;
    return NextResponse.json({error:error instanceof MutationRequestError ? error.message : 'The save could not be confirmed. Your draft has been kept. Retry the same request to confirm the result.'},{status,headers});
  }
}
