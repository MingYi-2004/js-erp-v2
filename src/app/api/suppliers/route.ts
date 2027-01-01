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
    supabase
      .from("supplier_material_pickups")
      .update({ supplier_name: nextName })
      .eq("supplier_name", oldName),
  ]);
}

async function checkSupplierLoginIdConflict(
  supabase: SupabaseClient,
  effectiveLoginId: string,
  excludeSupplierId?: string
): Promise<string | null> {
  const idStr = effectiveLoginId.trim();
  if (!idStr) return null;
  const [{ data: dupStaff }, supListRes] = await Promise.all([
    supabase.from("staff_members").select("id").eq("display_name", idStr).maybeSingle(),
    supabase.from("suppliers").select("id, name, contact_name, login_id"),
  ]);
  const allSups = supListRes.error
    ? (await supabase.from("suppliers").select("id, name, contact_name")).data ?? []
    : supListRes.data ?? [];
  if (dupStaff) {
    return `登入識別「${idStr}」與內部同事姓名重複，請於「防撞名登入帳號」填入區分代號（例：廠商簡稱-${idStr}）`;
  }
  const conflictSup = allSups.find((s) => {
    if (excludeSupplierId && s.id === excludeSupplierId) return false;
    const otherLogin = String((s as { login_id?: string }).login_id || "").trim() || String(s.contact_name || "").trim();
    return otherLogin === idStr;
  });
  if (conflictSup) {
    return `登入識別「${idStr}」與協力廠「${conflictSup.name}」的聯絡人撞名，請於「防撞名登入帳號」填入區分代號`;
  }
  return null;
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
      .select(
        "id, name, supplier_type, contact_name, login_id, can_confirm_material_pickup, phone, note, is_active, password_hash"
      )
      .order("name", { ascending: true });

    if (!includeInactive) {
      query = query.eq("is_active", true);
    }

    const { data, error } = await query;
    if (error) {
      // 若尚未建立 023 或 005 欄位則自動降級查詢
      if (
        error.message.includes("password_hash") ||
        error.message.includes("login_id") ||
        error.message.includes("can_confirm_material_pickup")
      ) {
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
          suppliers: (fbRes.data ?? []).map((row) => ({
            ...row,
            login_id: "",
            can_confirm_material_pickup: true,
            has_password: false,
          })),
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
        ? {
            ...rest,
            login_id: String(rest.login_id || ""),
            can_confirm_material_pickup: rest.can_confirm_material_pickup !== false,
            has_password: Boolean(password_hash),
          }
        : {
            id: rest.id,
            name: rest.name,
            supplier_type: rest.supplier_type,
            contact_name: "",
            login_id: "",
            can_confirm_material_pickup: true,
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
      login_id?: string;
      can_confirm_material_pickup?: boolean;
      phone?: string;
      note?: string;
    };
    const name = (body.name || "").trim();
    const supplierType = (body.supplier_type || "配件廠").trim();
    const contactName = (body.contact_name || "").trim();
    const loginId = (body.login_id || "").trim();
    if (!name) {
      return NextResponse.json({ error: "請填寫協力廠名稱" }, { status: 400 });
    }
    const supabase = getSupabaseServerClient();

    const { data: dupSup } = await supabase
      .from("suppliers")
      .select("id")
      .eq("name", name)
      .maybeSingle();
    if (dupSup) {
      return NextResponse.json({ error: `協力廠「${name}」已存在` }, { status: 409 });
    }

    const effectiveLoginId = loginId || contactName;
    const conflictErr = await checkSupplierLoginIdConflict(supabase, effectiveLoginId);
    if (conflictErr) {
      return NextResponse.json({ error: conflictErr }, { status: 409 });
    }

    const insertRow: Record<string, unknown> = {
      name,
      supplier_type: supplierType,
      contact_name: contactName,
      login_id: loginId,
      can_confirm_material_pickup: body.can_confirm_material_pickup !== false,
      phone: (body.phone || "").trim(),
      note: (body.note || "").trim(),
      is_active: true,
    };

    let { data, error } = await supabase
      .from("suppliers")
      .insert(insertRow)
      .select()
      .single();

    if (
      error &&
      (error.message.includes("login_id") ||
        error.message.includes("can_confirm_material_pickup"))
    ) {
      delete insertRow.login_id;
      delete insertRow.can_confirm_material_pickup;
      const retry = await supabase.from("suppliers").insert(insertRow).select().single();
      data = retry.data;
      error = retry.error;
    }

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
      login_id?: string;
      can_confirm_material_pickup?: boolean;
      phone?: string;
      note?: string;
      is_active?: boolean;
    };
    if (!body.id) {
      return NextResponse.json({ error: "缺少協力廠 ID" }, { status: 400 });
    }
    const supabase = getSupabaseServerClient();
    let existingSupRes = await supabase
      .from("suppliers")
      .select("id, name, contact_name, login_id, is_active")
      .eq("id", body.id)
      .maybeSingle();
    if (existingSupRes.error && existingSupRes.error.message.includes("login_id")) {
      const fb = await supabase
        .from("suppliers")
        .select("id, name, contact_name, is_active")
        .eq("id", body.id)
        .maybeSingle();
      existingSupRes = {
        ...fb,
        data: fb.data ? { ...fb.data, login_id: "" } : null,
      } as typeof existingSupRes;
    }
    const existingSup = existingSupRes.data;

    const patch: Record<string, unknown> = {};
    let renamedFrom = "";
    let renamedTo = "";
    if (body.name !== undefined) {
      const nextName = body.name.trim();
      if (!nextName) return NextResponse.json({ error: "協力廠名稱不可為空" }, { status: 400 });
      const { data: dupSup } = await supabase
        .from("suppliers")
        .select("id")
        .eq("name", nextName)
        .neq("id", body.id)
        .maybeSingle();
      if (dupSup) {
        return NextResponse.json({ error: `協力廠「${nextName}」已存在` }, { status: 409 });
      }
      patch.name = nextName;
      if (existingSup?.name && existingSup.name !== nextName) {
        renamedFrom = String(existingSup.name);
        renamedTo = nextName;
      }
    }
    if (body.supplier_type !== undefined) patch.supplier_type = body.supplier_type.trim();
    if (body.contact_name !== undefined) patch.contact_name = body.contact_name.trim();
    if (body.login_id !== undefined) patch.login_id = body.login_id.trim();
    if (body.can_confirm_material_pickup !== undefined) {
      patch.can_confirm_material_pickup = Boolean(body.can_confirm_material_pickup);
    }
    if (body.phone !== undefined) patch.phone = body.phone.trim();
    if (body.note !== undefined) patch.note = body.note.trim();
    if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

    if (body.contact_name !== undefined || body.login_id !== undefined) {
      const nextContact =
        body.contact_name !== undefined
          ? body.contact_name.trim()
          : String(existingSup?.contact_name || "").trim();
      const nextLogin =
        body.login_id !== undefined
          ? body.login_id.trim()
          : String(existingSup?.login_id || "").trim();
      const conflictErr = await checkSupplierLoginIdConflict(
        supabase,
        nextLogin || nextContact,
        body.id
      );
      if (conflictErr) {
        return NextResponse.json({ error: conflictErr }, { status: 409 });
      }
    }

    let { data, error } = await supabase
      .from("suppliers")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (
      error &&
      (error.message.includes("login_id") ||
        error.message.includes("can_confirm_material_pickup"))
    ) {
      delete patch.login_id;
      delete patch.can_confirm_material_pickup;
      const retry = await supabase
        .from("suppliers")
        .update(patch)
        .eq("id", body.id)
        .select()
        .single();
      data = retry.data;
      error = retry.error;
    }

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
