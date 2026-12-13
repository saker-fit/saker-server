import { NextResponse } from "next/server";

import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { getCanonicalTemplateDetail } from "@/lib/templates/catalog";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const headers={'Cache-Control':'private, no-store'};
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
  const { id } = await context.params;
  const supabase = await createSupabaseServerClient();

  const versionResponse = await supabase
    .from("template_versions")
    .select("template_id")
    .eq("id", id)
    .maybeSingle();

  if(versionResponse.error)throw versionResponse.error;
  if (!versionResponse.data?.template_id) {
    return NextResponse.json({ error: "Template version not found." }, { status: 404,headers });
  }

  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  const detail = await getCanonicalTemplateDetail({
    client: supabase,
    userId: user?.id ?? null,
    templateId: String(versionResponse.data.template_id),
    versionId: id,
  });

  if (!detail) {
    return NextResponse.json({ error: "Template version not found." }, { status: 404 });
  }

  return NextResponse.json({ templateVersion: detail },{headers});
  } catch { return NextResponse.json({error:'Template data is temporarily unavailable. Please try again.'},{status:503,headers}); }
}
