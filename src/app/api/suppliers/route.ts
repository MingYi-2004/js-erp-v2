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
import type { SupplierContactItem } from "@/types/erp";

function isMissingContactsTableErr(msg: string): boolean {
  const m = (msg || "").toLowerCase();
  return (
    m.includes("supplier_contacts") &&
    (m.includes("does not exist") || m.includes("schema cache") || m.includes("could not find"))
  );
}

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
  opts?: { excludeContactId?: string; excludeLegacySupplierId?: string; suggestedPrefix?: string }
): Promise<string | null> {
  const idStr = effectiveLoginId.trim();
  if (!idStr) return null;
  const prefix = opts?.suggestedPrefix || "廠商簡稱";

  const [{ data: dupStaff }, contactsRes, supListRes] = await Promise.all([
    supabase.from("staff_members").select("id, display_name").eq("display_name", idStr).maybeSingle(),
    supabase
      .from("supplier_contacts")
      .select("id, supplier_id, contact_name, login_id"),
    supabase.from("suppliers").select("id, name, contact_name, login_id"),
  ]);

  if (dupStaff) {
    return `登入識別「${idStr}」與內部同事姓名重複；若為不同人，請於「防撞名登入識別帳號」填入區分代號（例：${prefix}-${idStr}）`;
  }

  const supRows = supListRes.error
    ? (await supabase.from("suppliers").select("id, name, contact_name")).data ?? []
    : supListRes.data ?? [];
  const supNameById = new Map<string, string>(supRows.map((s) => [String(s.id), String(s.name)]));

  if (!contactsRes.error && Array.isArray(contactsRes.data)) {
    const conflictContact = contactsRes.data.find((c) => {
      if (opts?.excludeContactId && c.id === opts.excludeContactId) return false;
      const otherLogin =
        String(c.login_id || "").trim() || String(c.contact_name || "").trim();
      return otherLogin === idStr;
    });
    if (conflictContact) {
      const otherSupName = supNameById.get(String(conflictContact.supplier_id)) || "其他協力廠";
      return `登入識別「${idStr}」與協力廠「${otherSupName}」既有帳號重複；若為不同人，請於「防撞名登入識別帳號」填入區分代號（例：${prefix}-${idStr}）`;
    }
    return null;
  }

  // 降級相容（尚未執行 026 SQL）
  const conflictSup = supRows.find((s) => {
    if (opts?.excludeLegacySupplierId && s.id === opts.excludeLegacySupplierId) return false;
    const otherLogin =
      String((s as { login_id?: string }).login_id || "").trim() ||
      String(s.contact_name || "").trim();
    return otherLogin === idStr;
  });
  if (conflictSup) {
    return `登入識別「${idStr}」與協力廠「${conflictSup.name}」聯絡人重複；若為不同人，請於「防撞名登入識別帳號」填入區分代號（例：${prefix}-${idStr}）`;
  }
  return null;
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ suppliers: [], contactsMigrationRequired: false });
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

    const [{ data, error }, contactsRes] = await Promise.all([
      query,
      supabase
        .from("supplier_contacts")
        .select(
          "id, supplier_id, contact_name, login_id, phone, can_confirm_material_pickup, note, is_active, password_hash, created_at"
        )
        .order("is_active", { ascending: false })
        .order("created_at", { ascending: true }),
    ]);

    let rawSuppliers = data ?? [];
    if (error) {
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
        rawSuppliers = (fbRes.data ?? []).map((row) => ({
          ...row,
          login_id: "",
          can_confirm_material_pickup: true,
          password_hash: null,
        }));
      } else {
        return NextResponse.json({ error: error.message, suppliers: [] }, { status: 500 });
      }
    }

    const contactsMigrationRequired = Boolean(
      contactsRes.error && isMissingContactsTableErr(contactsRes.error.message)
    );

    const canViewDetails = Boolean(
      auth.session.is_admin ||
        canSessionViewTab(auth.session, "suppliers") ||
        auth.session.can_order_supplier ||
        auth.session.can_manage_catalog
    );

    const contactsBySupplierId = new Map<string, SupplierContactItem[]>();
    if (!contactsRes.error && Array.isArray(contactsRes.data)) {
      for (const c of contactsRes.data) {
        if (!includeInactive && !c.is_active) continue;
        const supId = String(c.supplier_id);
        const list = contactsBySupplierId.get(supId) ?? [];
        list.push({
          id: String(c.id),
          supplier_id: supId,
          contact_name: String(c.contact_name || ""),
          login_id: String(c.login_id || ""),
          phone: String(c.phone || ""),
          can_confirm_material_pickup: c.can_confirm_material_pickup !== false,
          note: String(c.note || ""),
          is_active: c.is_active !== false,
          has_password: Boolean(c.password_hash),
        });
        contactsBySupplierId.set(supId, list);
      }
    }

    const safeSuppliers = rawSuppliers.map(({ password_hash, ...rest }) => {
      if (!canViewDetails) {
        return {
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
          contacts: [],
        };
      }

      let contacts = contactsBySupplierId.get(String(rest.id)) ?? [];
      // 若尚未執行 026 遷移，自動從既有 suppliers 欄位合成 1 筆虛擬聯絡人供列表顯示
      if (contactsMigrationRequired && contacts.length === 0) {
        contacts = [
          {
            id: String(rest.id),
            supplier_id: String(rest.id),
            supplier_name: String(rest.name),
            contact_name: String(rest.contact_name || ""),
            login_id: String(rest.login_id || ""),
            phone: String(rest.phone || ""),
            can_confirm_material_pickup: rest.can_confirm_material_pickup !== false,
            note: String(rest.note || ""),
            is_active: rest.is_active !== false,
            has_password: Boolean(password_hash),
          },
        ];
      } else {
        contacts = contacts.map((c) => ({ ...c, supplier_name: String(rest.name) }));
      }

      return {
        ...rest,
        login_id: String(rest.login_id || ""),
        can_confirm_material_pickup: rest.can_confirm_material_pickup !== false,
        has_password: Boolean(password_hash),
        contacts,
      };
    });

    return NextResponse.json({
      suppliers: safeSuppliers,
      contactsMigrationRequired,
    });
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
      supplier_id?: string;
      name?: string;
      supplier_type?: string;
      contact_name?: string;
      login_id?: string;
      can_confirm_material_pickup?: boolean;
      phone?: string;
      note?: string;
    };
    const name = (body.name || "").trim();
    const supplierType = (body.supplier_type || "配件廠").trim() || "配件廠";
    const contactName = (body.contact_name || "").trim();
    const loginId = (body.login_id || "").trim();
    const phone = (body.phone || "").trim();
    const note = (body.note || "").trim();
    const canConfirmPickup = body.can_confirm_material_pickup !== false;

    if (!name) {
      return NextResponse.json({ error: "請填寫協力廠名稱" }, { status: 400 });
    }
    if (!contactName) {
      return NextResponse.json({ error: "請填寫聯絡人姓名（登入帳號）" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 1. 檢查登入識別是否與內部同事或其他協力廠人員重複
    const effectiveLoginId = loginId || contactName;
    const conflictErr = await checkSupplierLoginIdConflict(supabase, effectiveLoginId, {
      suggestedPrefix: name,
    });
    if (conflictErr) {
      return NextResponse.json({ error: conflictErr }, { status: 409 });
    }

    // 2. 檢查該協力廠公司是否已存在（同一協力廠允許複數建立多位聯絡人！）
    const existingSupRes = body.supplier_id
      ? await supabase.from("suppliers").select("*").eq("id", body.supplier_id).maybeSingle()
      : await supabase.from("suppliers").select("*").eq("name", name).maybeSingle();
    const existingSup = existingSupRes.data;

    if (existingSup) {
      // 若使用者順手修正了廠商類別，同步更新至公司主檔（非必填）
      if (supplierType && supplierType !== existingSup.supplier_type) {
        const { error: typeErr } = await supabase
          .from("suppliers")
          .update({ supplier_type: supplierType })
          .eq("id", existingSup.id);
        if (typeErr && typeErr.message.includes("supplier_type")) {
          return NextResponse.json(
            { error: "請先於 Supabase SQL Editor 執行 026_supplier_contacts.sql 以支援自訂廠商類別" },
            { status: 400 }
          );
        }
      }

      const { data: newContact, error: contactErr } = await supabase
        .from("supplier_contacts")
        .insert({
          supplier_id: existingSup.id,
          contact_name: contactName,
          login_id: loginId,
          phone,
          can_confirm_material_pickup: canConfirmPickup,
          note,
          is_active: true,
        })
        .select("*")
        .single();

      if (contactErr) {
        if (isMissingContactsTableErr(contactErr.message)) {
          return NextResponse.json(
            {
              error:
                "請先於 Supabase SQL Editor 執行 026_supplier_contacts.sql，即可於同一協力廠底下建立多位獨立人員帳號",
            },
            { status: 503 }
          );
        }
        return NextResponse.json({ error: contactErr.message }, { status: 500 });
      }

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: String(newContact.id),
        action_label: "新增協力廠人員",
        detail_text: `協力廠「${existingSup.name}」新增人員「${contactName}」${
          loginId ? `（登入ID：${loginId}）` : ""
        }`,
        operator_name: auth.session.display_name,
      });

      const { password_hash: _cph, ...safeContact } = newContact;
      const { password_hash: _sph, ...safeSup } = existingSup;
      return NextResponse.json({
        ok: true,
        supplier: { ...safeSup, supplier_type: supplierType, has_password: Boolean(_sph) },
        contact: { ...safeContact, has_password: Boolean(_cph) },
      });
    }

    // 3. 建立全新協力廠公司主檔 ＋ 第一位聯絡人
    const insertRow: Record<string, unknown> = {
      name,
      supplier_type: supplierType,
      contact_name: contactName,
      login_id: loginId,
      can_confirm_material_pickup: canConfirmPickup,
      phone,
      note,
      is_active: true,
    };

    let { data: newSup, error: supErr } = await supabase
      .from("suppliers")
      .insert(insertRow)
      .select()
      .single();

    if (
      supErr &&
      (supErr.message.includes("login_id") ||
        supErr.message.includes("can_confirm_material_pickup"))
    ) {
      delete insertRow.login_id;
      delete insertRow.can_confirm_material_pickup;
      const retry = await supabase.from("suppliers").insert(insertRow).select().single();
      newSup = retry.data;
      supErr = retry.error;
    }

    if (supErr) {
      if (supErr.message.includes("supplier_type") && supErr.message.includes("check")) {
        return NextResponse.json(
          { error: "請先於 Supabase SQL Editor 執行 026_supplier_contacts.sql 以支援自訂手填廠商類別" },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: supErr.message }, { status: 500 });
    }

    let safeContact: SupplierContactItem | null = null;
    const { data: firstContact, error: firstContactErr } = await supabase
      .from("supplier_contacts")
      .insert({
        supplier_id: newSup.id,
        contact_name: contactName,
        login_id: loginId,
        phone,
        can_confirm_material_pickup: canConfirmPickup,
        note,
        is_active: true,
      })
      .select("*")
      .single();

    if (!firstContactErr && firstContact) {
      const { password_hash: _cph, ...restContact } = firstContact;
      safeContact = {
        ...(restContact as Omit<SupplierContactItem, "has_password">),
        has_password: Boolean(_cph),
      };
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: String(newSup.id),
      action_label: "新增協力廠",
      detail_text: `新增協力廠「${name}」（${supplierType}）並建立首位人員「${contactName}」`,
      operator_name: auth.session.display_name,
    });

    const { password_hash: _ph, ...safeSupplier } = newSup;
    return NextResponse.json({
      ok: true,
      supplier: { ...safeSupplier, has_password: Boolean(_ph) },
      contact: safeContact,
    });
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
      target?: "supplier" | "contact";
      id?: string;
      contact_id?: string;
      supplier_id?: string;
      name?: string;
      supplier_type?: string;
      contact_name?: string;
      login_id?: string;
      can_confirm_material_pickup?: boolean;
      phone?: string;
      note?: string;
      is_active?: boolean;
    };

    const supabase = getSupabaseServerClient();

    // 模式 A：修改單一協力廠聯絡人（姓名／登入 ID／電話／權限／備註／停用）
    if (body.target === "contact") {
      const contactId = (body.contact_id || body.id || "").trim();
      if (!contactId) {
        return NextResponse.json({ error: "缺少協力廠人員 ID" }, { status: 400 });
      }

      const { data: existingContact, error: findErr } = await supabase
        .from("supplier_contacts")
        .select("*")
        .eq("id", contactId)
        .maybeSingle();

      if (findErr) {
        if (isMissingContactsTableErr(findErr.message)) {
          return NextResponse.json(
            { error: "請先於 Supabase SQL Editor 執行 026_supplier_contacts.sql" },
            { status: 503 }
          );
        }
        return NextResponse.json({ error: findErr.message }, { status: 500 });
      }
      if (!existingContact) {
        return NextResponse.json({ error: "找不到該位協力廠人員" }, { status: 404 });
      }

      const { data: parentSup } = await supabase
        .from("suppliers")
        .select("id, name, supplier_type")
        .eq("id", existingContact.supplier_id)
        .maybeSingle();

      const contactPatch: Record<string, unknown> = {};
      if (body.contact_name !== undefined) {
        const cn = body.contact_name.trim();
        if (!cn) return NextResponse.json({ error: "聯絡人姓名不可為空" }, { status: 400 });
        contactPatch.contact_name = cn;
      }
      if (body.login_id !== undefined) contactPatch.login_id = body.login_id.trim();
      if (body.phone !== undefined) contactPatch.phone = body.phone.trim();
      if (body.note !== undefined) contactPatch.note = body.note.trim();
      if (body.can_confirm_material_pickup !== undefined) {
        contactPatch.can_confirm_material_pickup = Boolean(body.can_confirm_material_pickup);
      }
      if (body.is_active !== undefined) contactPatch.is_active = Boolean(body.is_active);

      if (body.contact_name !== undefined || body.login_id !== undefined) {
        const nextContactName =
          body.contact_name !== undefined
            ? body.contact_name.trim()
            : String(existingContact.contact_name || "").trim();
        const nextLoginId =
          body.login_id !== undefined
            ? body.login_id.trim()
            : String(existingContact.login_id || "").trim();
        const conflictErr = await checkSupplierLoginIdConflict(
          supabase,
          nextLoginId || nextContactName,
          {
            excludeContactId: contactId,
            suggestedPrefix: parentSup?.name || "廠商簡稱",
          }
        );
        if (conflictErr) {
          return NextResponse.json({ error: conflictErr }, { status: 409 });
        }
      }

      // 若同時修改所屬協力廠類別，一併更新公司主檔
      if (body.supplier_type !== undefined && parentSup) {
        const nextType = body.supplier_type.trim() || "配件廠";
        if (nextType !== parentSup.supplier_type) {
          const { error: typeErr } = await supabase
            .from("suppliers")
            .update({ supplier_type: nextType })
            .eq("id", parentSup.id);
          if (typeErr && typeErr.message.includes("supplier_type")) {
            return NextResponse.json(
              { error: "請先於 Supabase SQL Editor 執行 026_supplier_contacts.sql 以支援自訂廠商類別" },
              { status: 400 }
            );
          }
        }
      }

      const { data: updatedContact, error: updErr } = await supabase
        .from("supplier_contacts")
        .update(contactPatch)
        .eq("id", contactId)
        .select("*")
        .single();

      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 500 });
      }

      invalidateLiveSessionCache(contactId);

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: contactId,
        action_label:
          body.is_active === false
            ? "停用協力廠人員"
            : body.is_active === true
            ? "啟用協力廠人員"
            : "修改協力廠人員",
        detail_text: `協力廠「${parentSup?.name || ""}」人員「${updatedContact.contact_name}」${
          body.is_active === false
            ? "已停用"
            : body.is_active === true
            ? "已恢復啟用"
            : "資料已更新"
        }`,
        operator_name: auth.session.display_name,
      });

      const { password_hash: _ph, ...safeContact } = updatedContact;
      return NextResponse.json({
        ok: true,
        contact: { ...safeContact, has_password: Boolean(_ph) },
      });
    }

    // 模式 B：修改協力廠公司主檔（改名連動、類別、停用／啟用，並相容舊單人編輯）
    if (!body.id) {
      return NextResponse.json({ error: "缺少協力廠 ID" }, { status: 400 });
    }
    let existingSupRes = await supabase
      .from("suppliers")
      .select("id, name, supplier_type, contact_name, login_id, is_active")
      .eq("id", body.id)
      .maybeSingle();
    if (existingSupRes.error && existingSupRes.error.message.includes("login_id")) {
      const fb = await supabase
        .from("suppliers")
        .select("id, name, supplier_type, contact_name, is_active")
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
    if (body.supplier_type !== undefined) {
      patch.supplier_type = body.supplier_type.trim() || "配件廠";
    }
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
        {
          excludeLegacySupplierId: body.id,
          suggestedPrefix: (patch.name as string) || existingSup?.name || "廠商簡稱",
        }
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
      if (error.message.includes("supplier_type") && error.message.includes("check")) {
        return NextResponse.json(
          { error: "請先於 Supabase SQL Editor 執行 026_supplier_contacts.sql 以支援自訂手填廠商類別" },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (renamedFrom && renamedTo) {
      await cascadeSupplierRename(supabase, renamedFrom, renamedTo);
    }
    // 公司改名或啟停異動時清除快取，讓旗下所有聯絡人權限／名稱立即生效
    invalidateLiveSessionCache();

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
