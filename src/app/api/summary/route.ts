import { NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ pendingComms: 0, pendingMemos: 0 });
  }
  try {
    const supabase = getSupabaseServerClient();
    const [commsRes, memosRes] = await Promise.all([
      supabase
        .from("internal_messages")
        .select("id", { count: "exact", head: true })
        .eq("is_done", false),
      supabase
        .from("team_memos")
        .select("id", { count: "exact", head: true })
        .eq("is_done", false),
    ]);

    return NextResponse.json({
      pendingComms: commsRes.count ?? 0,
      pendingMemos: memosRes.error ? 0 : memosRes.count ?? 0,
    });
  } catch {
    return NextResponse.json({ pendingComms: 0, pendingMemos: 0 });
  }
}
