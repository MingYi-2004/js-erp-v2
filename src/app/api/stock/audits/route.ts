import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { parseSheetSize } from "@/lib/sheetSize";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], pendingCount: 0 });
  }

  const { searchParams } = new URL(req.url);
  const statusFilter = (searchParams.get("status") || "待審核").trim();
  const canApprove = Boolean(session.is_admin || session.can_approve_audit);

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("pending_audits")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);

    if (!canApprove) {
      // 非審核人僅能檢視自己提交的盤點申請進度
      query = query.eq("submitted_by", session.display_name);
    }

    if (statusFilter && statusFilter !== "ALL") {
      query = query.eq("status", statusFilter);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message, items: [], pendingCount: 0 }, { status: 500 });
    }

    const rows = data ?? [];
    const skus = Array.from(new Set(rows.map((r) => String(r.sku || "")).filter(Boolean)));
    const specMap = new Map<string, { spec_summary: string; unit: string }>();
    const liveQtyMap = new Map<string, number>();

    if (skus.length > 0) {
      const [catRes, balRes] = await Promise.all([
        supabase.from("product_catalog").select("sku, spec_summary, unit").in("sku", skus),
        supabase
          .from("inventory_balances")
          .select("sku, site_code, stock_condition, color_code, on_hand_qty")
          .in("sku", skus),
      ]);
      for (const c of catRes.data ?? []) {
        specMap.set(c.sku, { spec_summary: c.spec_summary || "", unit: c.unit || "支" });
      }
      for (const b of balRes.data ?? []) {
        const key = `${b.sku}__${b.site_code}__${b.stock_condition || "成品"}__${b.color_code || "無"}`;
        liveQtyMap.set(key, b.on_hand_qty ?? 0);
      }
    }

    // 同步查待審核總數（供紅點徽章）
    let pendingCountQuery = supabase
      .from("pending_audits")
      .select("id", { count: "exact", head: true })
      .eq("status", "待審核");
    if (!canApprove) {
      pendingCountQuery = pendingCountQuery.eq("submitted_by", session.display_name);
    }
    const { count: pendingCount } = await pendingCountQuery;

    const enriched = rows.map((r) => {
      const key = `${r.sku}__${r.site_code}__${r.stock_condition || "成品"}__${r.color_code || "無"}`;
      return {
        ...r,
        spec_summary: specMap.get(r.sku)?.spec_summary || "",
        unit: specMap.get(r.sku)?.unit || "支",
        current_on_hand_qty: liveQtyMap.get(key) ?? 0,
      };
    });

    return NextResponse.json({
      items: enriched,
      pendingCount: pendingCount ?? 0,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取盤點申請失敗", items: [], pendingCount: 0 },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_approve_audit),
    "您的帳號無盤點核准權限"
  );
  if (!auth.ok) return auth.response;
  const reviewer = auth.session.display_name;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      id?: string;
      decision?: "approve" | "reject";
      review_note?: string;
    };

    const id = (body.id || "").trim();
    const decision = body.decision;
    const reviewNote = (body.review_note || "").trim();

    if (!id || (decision !== "approve" && decision !== "reject")) {
      return NextResponse.json({ error: "請提供有效的盤點申請 ID 與審核決定" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: audit, error: fetchErr } = await supabase
      .from("pending_audits")
      .select("*")
      .eq("id", id)
      .single();

    if (fetchErr || !audit) {
      return NextResponse.json({ error: "找不到該筆盤點申請" }, { status: 404 });
    }
    if (audit.status !== "待審核") {
      return NextResponse.json({ error: `此申請已處理（${audit.status}）` }, { status: 400 });
    }

    if (decision === "reject") {
      const mergedNote = reviewNote
        ? `${audit.note ? `${audit.note}｜` : ""}退回原因：${reviewNote}`
        : audit.note || "";
      const { data: updated, error: updErr } = await supabase
        .from("pending_audits")
        .update({
          status: "已退回",
          reviewed_by: reviewer,
          reviewed_at: new Date().toISOString(),
          note: mergedNote,
        })
        .eq("id", id)
        .eq("status", "待審核")
        .select()
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
      const { data: catInfo } = await supabase
        .from("product_catalog")
        .select("spec_summary, unit")
        .eq("sku", audit.sku)
        .maybeSingle();
      const specLabel = catInfo?.spec_summary ? `${audit.sku} ${catInfo.spec_summary}` : audit.sku;
      const unitLabel = (catInfo?.unit || "支").trim() || "支";
      const dimSuffix =
        audit.color_code && audit.color_code !== "無"
          ? parseSheetSize(audit.color_code)
            ? `｜尺寸：${audit.color_code}`
            : `（${audit.color_code}）`
          : "";
      await recordAuditLog(supabase, {
        ref_type: "inventory",
        ref_id: audit.id,
        action_label: "退回庫存盤點",
        detail_text: `${audit.site_code}｜${specLabel}${dimSuffix}：退回 ${audit.submitted_by} 的盤點申請（原申請 ${audit.requested_qty} ${unitLabel}）${
          reviewNote ? `｜原因：${reviewNote}` : ""
        }`,
        operator_name: reviewer,
      });
      return NextResponse.json({ ok: true, item: updated });
    }

    // 先原子搶佔此筆待審核申請（防止同一毫秒被另位主管併發退回或重複核准）
    const reviewedAt = new Date().toISOString();
    const { data: claimed, error: claimErr } = await supabase
      .from("pending_audits")
      .update({
        status: "已核准",
        reviewed_by: reviewer,
        reviewed_at: reviewedAt,
      })
      .eq("id", id)
      .eq("status", "待審核")
      .select()
      .maybeSingle();

    if (claimErr) {
      return NextResponse.json({ error: claimErr.message }, { status: 500 });
    }
    if (!claimed) {
      return NextResponse.json({ error: "此盤點申請已由其他主管處理完成" }, { status: 409 });
    }

    // 核准生效：讀取最新即時帳面數，以原子 RPC 寫入盤點差額
    const cond = audit.stock_condition || "成品";
    const color = audit.color_code || "無";
    const { data: balRow } = await supabase
      .from("inventory_balances")
      .select("on_hand_qty")
      .eq("sku", audit.sku)
      .eq("site_code", audit.site_code)
      .eq("stock_condition", cond)
      .eq("color_code", color)
      .maybeSingle();

    const liveQty = balRow?.on_hand_qty ?? 0;
    const delta = Number(audit.requested_qty) - liveQty;
    const txNote = [
      `核准盤點 ${liveQty} → ${audit.requested_qty}（申請：${audit.submitted_by}）`,
      audit.note ? audit.note : "",
      reviewNote ? `審核備註：${reviewNote}` : "",
    ]
      .filter(Boolean)
      .join("｜");

    const rpcRes = await supabase.rpc("exec_stock_movement", {
      p_sku: audit.sku,
      p_site_code: audit.site_code,
      p_action: "盤點",
      p_delta_qty: delta,
      p_operator_name: reviewer,
      p_stock_condition: cond,
      p_color_code: color,
      p_ref_type: "AUDIT",
      p_ref_id: audit.id,
      p_note: txNote,
      p_idempotency_key: `audit_approve_${audit.id}`,
    });

    if (rpcRes.error) {
      // 庫存 RPC 寫入失敗時自動還原回「待審核」，避免單據顯示已核准但帳面未動
      await supabase
        .from("pending_audits")
        .update({
          status: "待審核",
          reviewed_by: null,
          reviewed_at: null,
        })
        .eq("id", id)
        .eq("status", "已核准");
      return NextResponse.json({ error: rpcRes.error.message }, { status: 500 });
    }

    const { data: catInfo } = await supabase
      .from("product_catalog")
      .select("spec_summary, unit")
      .eq("sku", audit.sku)
      .maybeSingle();
    const specLabel = catInfo?.spec_summary ? `${audit.sku} ${catInfo.spec_summary}` : audit.sku;
    const unitLabel = (catInfo?.unit || "支").trim() || "支";
    const dimSuffix =
      color && color !== "無"
        ? parseSheetSize(color)
          ? `｜尺寸：${color}`
          : `（${color}）`
        : "";
    await recordAuditLog(supabase, {
      ref_type: "inventory",
      ref_id: audit.id,
      action_label: "核准庫存盤點",
      detail_text: `${audit.site_code}｜${specLabel}${dimSuffix}：盤點生效 ${liveQty} → ${audit.requested_qty} ${unitLabel}（差額 ${
        delta >= 0 ? "+" : ""
      }${delta}，申請：${audit.submitted_by}）${reviewNote ? `｜備註：${reviewNote}` : ""}`,
      operator_name: reviewer,
    });

    return NextResponse.json({ ok: true, item: claimed, result: rpcRes.data?.[0] ?? null });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "審核盤點申請失敗" },
      { status: 500 }
    );
  }
}
