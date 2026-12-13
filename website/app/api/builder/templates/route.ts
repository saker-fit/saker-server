import { NextResponse } from "next/server";

import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { listCanonicalTemplateLibrary } from "@/lib/templates/catalog";
import { isCanonicalTemplateReadEnabled } from "@/lib/templates/featureFlags";
import { getBundledSystemTemplateLibraryItems } from "@/lib/templates/systemTemplates";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const headers = {'Cache-Control':'private, no-store'};
export async function GET(request: Request) {
  const url = new URL(request.url);
  const includeHidden = url.searchParams.get("includeHidden") === "1";
  const includeArchived = url.searchParams.get("includeArchived") === "1";

  if (!isCanonicalTemplateReadEnabled()) {
    return NextResponse.json({
      templates: getBundledSystemTemplateLibraryItems(),
      source: "bundled",
      fallback: true,
    }, {headers});
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  if (!user) {
    return NextResponse.json({
      templates: getBundledSystemTemplateLibraryItems(),
      source: "bundled",
    }, {headers});
  }

  try {
    const templates = await listCanonicalTemplateLibrary({
      client: supabase,
      userId: user.id,
      includeHidden,
      includeArchived,
    });

    return NextResponse.json({
      templates,
      source: "canonical",
    }, {headers});
  } catch {
    return NextResponse.json({
      error: 'Your templates could not be loaded. Please try again.',
    }, {status:503,headers});
  }
}
