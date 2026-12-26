import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  canSessionViewTab,
  invalidateLiveSessionCache,
  requireAdmin,
  requireStaff,
} from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";

async function cascadeSupplierRename(
  supabase: SupabaseClient,
  oldName: string,
  nextName: string
): Promise<void> {
  if (!oldName || !nextName || oldName === nextName) return;
  await Promise.allSettled([
    supabase
      .from("purchase_orders")
      .update({ supplier_name: nextName })
      .eq("supplier_name", oldName),
    supabase
      .from("product_catalog")
      .update({ default_supplier: nextName })
      .eq("default_supplier", oldName),
    supabase
      .from("recurring_po_rules")
      .update({ supplier_name: nextName })
      .eq("supplier_name", oldName),
    supabase
      .from("staff_members")
      .update({ supplier_name: nextName })
      .eq("supplier_name", oldName),
  ]);
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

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
    const canViewDetails = Boolean(
      auth.session.is_admin ||
        canSessionViewTab(auth.session, "suppliers") ||
        auth.session.can_order_supplier ||
        auth.session.can_manage_catalog
    );
    const safeSuppliers = (data ?? []).map(({ password_hash, ...rest }) =>
      canViewDetails
        ? { ...rest, has_password: Boolean(password_hash) }
        : {
            id: rest.id,
            name: rest.name,
            supplier_type: rest.supplier_type,
            contact_name: "",
            phone: "",
            note: "",
            is_active: rest.is_active,
            has_password: false,
          }
    );
    return NextResponse.json({ suppliers: safeSuppliers });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取失敗", suppliers: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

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

    // 單一入口登入防撞名：不可與既有協力廠或內部同事姓名重複
    const [{ data: dupSup }, { data: dupStaff }] = await Promise.all([
      supabase.from("suppliers").select("id").eq("name", name).maybeSingle(),
      supabase.from("staff_members").select("id").eq("display_name", name).maybeSingle(),
    ]);
    if (dupSup) {
      return NextResponse.json({ error: `協力廠「${name}」已存在` }, { status: 409 });
    }
    if (dupStaff) {
      return NextResponse.json(
        { error: `「${name}」與內部同事姓名重複，請使用不同名稱以避免登入混淆` },
        { status: 409 }
      );
    }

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
    const { password_hash: _ph, ...safeSupplier } = data;
    return NextResponse.json({ ok: true, supplier: { ...safeSupplier, has_password: Boolean(_ph) } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增協力廠失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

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
    const supabase = getSupabaseServerClient();
    const { data: existingSup } = await supabase
      .from("suppliers")
      .select("id, name, is_active")
      .eq("id", body.id)
      .maybeSingle();

    const patch: Record<string, unknown> = {};
    let renamedFrom = "";
    let renamedTo = "";
    if (body.name !== undefined) {
      const nextName = body.name.trim();
      if (!nextName) return NextResponse.json({ error: "協力廠名稱不可為空" }, { status: 400 });
      const [{ data: dupSup }, { data: dupStaff }] = await Promise.all([
        supabase.from("suppliers").select("id").eq("name", nextName).neq("id", body.id).maybeSingle(),
        supabase.from("staff_members").select("id").eq("display_name", nextName).maybeSingle(),
      ]);
      if (dupSup) {
        return NextResponse.json({ error: `協力廠「${nextName}」已存在` }, { status: 409 });
      }
      if (dupStaff) {
        return NextResponse.json(
          { error: `「${nextName}」與內部同事姓名重複，請使用不同名稱` },
          { status: 409 }
        );
      }
      patch.name = nextName;
      if (existingSup?.name && existingSup.name !== nextName) {
        renamedFrom = String(existingSup.name);
        renamedTo = nextName;
      }
    }
    if (body.supplier_type !== undefined) patch.supplier_type = body.supplier_type.trim();
    if (body.contact_name !== undefined) patch.contact_name = body.contact_name.trim();
    if (body.phone !== undefined) patch.phone = body.phone.trim();
    if (body.note !== undefined) patch.note = body.note.trim();
    if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

    const { data, error } = await supabase
      .from("suppliers")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (renamedFrom && renamedTo) {
      await cascadeSupplierRename(supabase, renamedFrom, renamedTo);
    }
    invalidateLiveSessionCache(body.id);

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: body.id,
      action_label: renamedFrom ? "協力廠改名連動" : "修改協力廠資料",
      detail_text: renamedFrom
        ? `協力廠「${renamedFrom}」更名為「${renamedTo}」（已同步更新採購單、預設協力廠與定期下訂規則）`
        : `更新協力廠「${data.name}」資料${body.is_active === false ? "（已停用）" : ""}`,
      operator_name: auth.session.display_name,
    });

    const { password_hash: _ph, ...safeSupplier } = data;
    return NextResponse.json({ ok: true, supplier: { ...safeSupplier, has_password: Boolean(_ph) } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新協力廠失敗" },
      { status: 500 }
    );
  }
}
