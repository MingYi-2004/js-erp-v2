import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

export async function GET(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ suppliers: [] });
  }
  const { searchParams } = new URL(req.url);
  const includeInactive = searchParams.get("includeInactive") === "true";

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("suppliers")
      .select("id, name, supplier_type, contact_name, phone, note, is_active, password_hash")
      .order("name", { ascending: true });

    if (!includeInactive) {
      query = query.eq("is_active", true);
    }

    const { data, error } = await query;
    if (error) {
      // 若尚未建立 password_hash 欄位則降級查詢
      if (error.message.includes("password_hash")) {
        let fb = supabase
          .from("suppliers")
          .select("id, name, supplier_type, contact_name, phone, note, is_active")
          .order("name", { ascending: true });
        if (!includeInactive) fb = fb.eq("is_active", true);
        const fbRes = await fb;
        if (fbRes.error) {
          return NextResponse.json({ error: fbRes.error.message, suppliers: [] }, { status: 500 });
        }
        return NextResponse.json({
          suppliers: (fbRes.data ?? []).map((row) => ({ ...row, has_password: false })),
        });
      }
      return NextResponse.json({ error: error.message, suppliers: [] }, { status: 500 });
    }
    const safeSuppliers = (data ?? []).map(({ password_hash, ...rest }) => ({
      ...rest,
      has_password: Boolean(password_hash),
    }));
    return NextResponse.json({ suppliers: safeSuppliers });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取失敗", suppliers: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }
  try {
    const body = (await req.json()) as {
      name?: string;
      supplier_type?: string;
      contact_name?: string;
      phone?: string;
      note?: string;
    };
    const name = (body.name || "").trim();
    const supplierType = (body.supplier_type || "配件廠").trim();
    if (!name) {
      return NextResponse.json({ error: "請填寫協力廠名稱" }, { status: 400 });
    }
    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("suppliers")
      .insert({
        name,
        supplier_type: supplierType,
        contact_name: (body.contact_name || "").trim(),
        phone: (body.phone || "").trim(),
        note: (body.note || "").trim(),
        is_active: true,
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, supplier: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增協力廠失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }
  try {
    const body = (await req.json()) as {
      id?: string;
      name?: string;
      supplier_type?: string;
      contact_name?: string;
      phone?: string;
      note?: string;
      is_active?: boolean;
    };
    if (!body.id) {
      return NextResponse.json({ error: "缺少協力廠 ID" }, { status: 400 });
    }
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.supplier_type !== undefined) patch.supplier_type = body.supplier_type.trim();
    if (body.contact_name !== undefined) patch.contact_name = body.contact_name.trim();
    if (body.phone !== undefined) patch.phone = body.phone.trim();
    if (body.note !== undefined) patch.note = body.note.trim();
    if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("suppliers")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, supplier: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新協力廠失敗" },
      { status: 500 }
    );
  }
}
