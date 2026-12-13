import { NextResponse } from "next/server";

import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { getCanonicalTemplateDetail } from "@/lib/templates/catalog";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const headers={'Cache-Control':'private, no-store'};
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
  const { id } = await context.params;
  const url = new URL(request.url);
  const versionId = url.searchParams.get("versionId");

  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  const detail = await getCanonicalTemplateDetail({
    client: supabase,
    userId: user?.id ?? null,
    templateId: id,
    versionId,
  });

  if (!detail) {
    return NextResponse.json({ error: "Template not found." }, { status: 404,headers });
  }

  return NextResponse.json({ template: detail },{headers});
  } catch { return NextResponse.json({error:'Template data is temporarily unavailable. Please try again.'},{status:503,headers}); }
}
