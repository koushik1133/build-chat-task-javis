import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Images are skipped only where they are real files (the site root, /brand, /icons). A blanket "ends in .png"
    // rule would also skip the session check on pages such as /crm/x.png.
    "/((?!_next/static|_next/image|favicon.ico|api/health|google.*\\.html$|(?:brand|icons)/.*\\.(?:svg|png|jpg|jpeg|gif|webp)$|[^/]+\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
