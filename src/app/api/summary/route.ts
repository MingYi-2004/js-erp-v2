import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { isMessageDoneForUser, isMessageInboxForUser } from "@/lib/commsVisibility";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ pendingComms: 0, pendingMemos: 0, pendingAudits: 0 });
  }
  try {
    const supabase = getSupabaseServerClient();
    const canApproveAudit = Boolean(auth.session.is_admin || auth.session.can_approve_audit);
    const owner = auth.session.display_name;
    let commsQueryRes = await supabase
      .from("internal_messages")
      .select("sender_name, recipient_name, recipient_names, is_done, dismissed_by")
      .eq("is_done", false);

    if (commsQueryRes.error && commsQueryRes.error.message.includes("dismissed_by")) {
      commsQueryRes = await supabase
        .from("internal_messages")
        .select("sender_name, recipient_name, recipient_names, is_done")
        .eq("is_done", false) as typeof commsQueryRes;
    }

    const [memosRes, auditsRes] = await Promise.all([
      supabase
        .from("team_memos")
        .select("id", { count: "exact", head: true })
        .eq("owner_name", owner)
        .eq("is_done", false),
      canApproveAudit
        ? supabase
            .from("pending_audits")
            .select("id", { count: "exact", head: true })
            .eq("status", "待審核")
        : Promise.resolve({ count: 0, error: null }),
    ]);

    const visiblePendingComms = (commsQueryRes.data ?? []).filter(
      (m) => !isMessageDoneForUser(m, owner) && isMessageInboxForUser(m, owner)
    ).length;

    return NextResponse.json({
      pendingComms: visiblePendingComms,
      pendingMemos: memosRes.error ? 0 : memosRes.count ?? 0,
      pendingAudits: auditsRes.error ? 0 : auditsRes.count ?? 0,
    });
  } catch {
    return NextResponse.json({ pendingComms: 0, pendingMemos: 0, pendingAudits: 0 });
  }
}
