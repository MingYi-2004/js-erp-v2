import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";

function isMissingCarrierTableError(msg?: string | null): boolean {
  if (!msg) return false;
  return msg.includes("carrier_vendors") || msg.includes("does not exist");
}

/**
 * 外車廠商檔案管理 API
 * - GET：需「外車檔案：觀看」或「外車檔案：建立／編輯」權限
 * - POST / PATCH：需「外車檔案：建立／編輯」權限
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_view_carriers || s.can_manage_carriers),
    "您的帳號無觀看外車廠商檔案權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ vendors: [], migrationRequired: false });
  }

  const { searchParams } = new URL(req.url);
  const includeInactive = searchParams.get("includeInactive") === "true";

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("carrier_vendors")
      .select("*")
      .order("is_active", { ascending: false })
      .order("name", { ascending: true });

    if (!includeInactive) {
      query = query.eq("is_active", true);
    }

    const { data, error } = await query;
    if (error) {
      if (isMissingCarrierTableError(error.message)) {
        return NextResponse.json({ vendors: [], migrationRequired: true });
      }
      return NextResponse.json({ error: error.message, vendors: [] }, { status: 500 });
    }

    return NextResponse.json({ vendors: data ?? [], migrationRequired: false });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取外車檔案失敗", vendors: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_manage_carriers),
    "您的帳號無建立／編輯外車廠商檔案權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      name?: string;
      contact_name?: string;
      phone?: string;
      default_plate?: string;
      note?: string;
    };

    const name = (body.name || "").trim();
    if (!name) {
      return NextResponse.json({ error: "請填寫外車廠商／車行名稱" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("carrier_vendors")
      .insert({
        name,
        contact_name: (body.contact_name || "").trim(),
        phone: (body.phone || "").trim(),
        default_plate: (body.default_plate || "").trim(),
        note: (body.note || "").trim(),
        is_active: true,
        created_by: auth.session.display_name,
      })
      .select("*")
      .single();

    if (error) {
      if (isMissingCarrierTableError(error.message)) {
        return NextResponse.json(
          { error: "尚未執行 016_carrier_vendors_and_photos.sql，請先於 Supabase SQL Editor 執行" },
          { status: 503 }
        );
      }
      if (error.message.includes("duplicate") || error.message.includes("unique")) {
        return NextResponse.json({ error: `外車廠商「${name}」已存在` }, { status: 409 });
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: String(data.id),
      action_label: "新增外車廠商",
      detail_text: `新增外車檔案「${name}」${
        data.phone ? ` · 電話 ${data.phone}` : ""
      }${data.default_plate ? ` · 車牌 ${data.default_plate}` : ""}`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true, vendor: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增外車廠商失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_manage_carriers),
    "您的帳號無建立／編輯外車廠商檔案權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      id?: string;
      name?: string;
      contact_name?: string;
      phone?: string;
      default_plate?: string;
      note?: string;
      is_active?: boolean;
    };

    const id = (body.id || "").trim();
    if (!id) {
      return NextResponse.json({ error: "缺少外車廠商 ID" }, { status: 400 });
    }

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.name !== undefined) {
      const nextName = body.name.trim();
      if (!nextName) return NextResponse.json({ error: "車行名稱不可為空" }, { status: 400 });
      patch.name = nextName;
    }
    if (body.contact_name !== undefined) patch.contact_name = body.contact_name.trim();
    if (body.phone !== undefined) patch.phone = body.phone.trim();
    if (body.default_plate !== undefined) patch.default_plate = body.default_plate.trim();
    if (body.note !== undefined) patch.note = body.note.trim();
    if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("carrier_vendors")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();

    if (error) {
      if (error.message.includes("duplicate") || error.message.includes("unique")) {
        return NextResponse.json({ error: "外車廠商名稱重複" }, { status: 409 });
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: id,
      action_label:
        body.is_active !== undefined && Object.keys(patch).length === 2
          ? body.is_active
            ? "啟用外車廠商"
            : "停用外車廠商"
          : "修改外車廠商",
      detail_text: `更新外車檔案「${data.name}」`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true, vendor: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新外車廠商失敗" },
      { status: 500 }
    );
  }
}
