import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

interface PendingRow {
  id: string;
  factory_code: string;
  ship_date: string;
  customer_name: string;
  main_qty: number;
  part_qty: number;
  spec_note: string;
}

interface ParsedMoPair {
  customer: string;
  mo_no: string;
}

function normalizeMo(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("OO")) return cleaned;
  if (/^\d{7,12}$/.test(cleaned)) return `OO${cleaned}`;
  return cleaned;
}

function matchPairsToPending(pairs: ParsedMoPair[], pending: PendingRow[]) {
  const usedScheduleIds = new Set<string>();
  const matched: Array<{
    schedule_id: string;
    customer_name: string;
    factory_code: string;
    ship_date: string;
    mo_no: string;
  }> = [];
  const unmatched: ParsedMoPair[] = [];

  for (const pair of pairs) {
    const cNorm = pair.customer.replace(/\s+/g, "").toLowerCase();
    const found = pending.find((p) => {
      if (usedScheduleIds.has(p.id)) return false;
      const pNorm = p.customer_name.replace(/\s+/g, "").toLowerCase();
      return pNorm === cNorm || pNorm.includes(cNorm) || cNorm.includes(pNorm);
    });
    if (found) {
      usedScheduleIds.add(found.id);
      matched.push({
        schedule_id: found.id,
        customer_name: found.customer_name,
        factory_code: found.factory_code,
        ship_date: found.ship_date,
        mo_no: pair.mo_no,
      });
    } else {
      unmatched.push(pair);
    }
  }
  return { matched, unmatched };
}

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const supabase = getSupabaseServerClient();
  const contentType = req.headers.get("content-type") || "";

  try {
    // 模式 1：上傳上華 .xlsx / .xls 檔案解析比對
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "請選擇 Excel 檔案" }, { status: 400 });
      }

      const buf = Buffer.from(await file.arrayBuffer());
      const wb = XLSX.read(buf, { type: "buffer" });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) {
        return NextResponse.json({ error: "Excel 檔案無工作表" }, { status: 400 });
      }
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], {
        header: 1,
        defval: "",
      });

      // 自動偵測含「OO+數字 或 7~12碼製造單號」與「客戶名」的列
      const pairs: ParsedMoPair[] = [];
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const cells = row.map((c) => String(c ?? "").trim()).filter(Boolean);
        if (cells.length < 2) continue;

        const moCell = cells.find((c) => /^(OO)?\d{7,12}$/i.test(c.replace(/\s+/g, "")));
        if (!moCell) continue;

        // 找同列中的中文字串作為客戶名（排除表頭字）
        const custCell = cells.find(
          (c) =>
            c !== moCell &&
            /[\u4e00-\u9fff]/.test(c) &&
            !["製造單號", "客戶名稱", "客戶", "日期", "廠區", "品名"].includes(c)
        );
        if (custCell) {
          pairs.push({ customer: custCell, mo_no: normalizeMo(moCell) });
        }
      }

      const { data: pendingData } = await supabase
        .from("production_schedules")
        .select("id, factory_code, ship_date, customer_name, main_qty, part_qty, spec_note")
        .eq("is_voided", false)
        .eq("shanghua_mo_no", "")
        .order("ship_date", { ascending: true });

      const result = matchPairsToPending(pairs, (pendingData ?? []) as PendingRow[]);
      return NextResponse.json({
        ok: true,
        parsedCount: pairs.length,
        ...result,
      });
    }

    const body = (await req.json()) as {
      mode?: "commit" | "ocr";
      matches?: Array<{ schedule_id: string; mo_no: string }>;
      imageBase64?: string;
      mimeType?: string;
    };

    // 模式 2：確認批次寫入配對好的單號
    if (body.mode === "commit" && Array.isArray(body.matches)) {
      let updatedCount = 0;
      for (const m of body.matches) {
        const mo = normalizeMo(m.mo_no || "");
        if (!m.schedule_id || !mo) continue;
        const { error } = await supabase
          .from("production_schedules")
          .update({ shanghua_mo_no: mo })
          .eq("id", m.schedule_id);
        if (!error) updatedCount++;
      }
      return NextResponse.json({ ok: true, updatedCount });
    }

    // 模式 3：截圖 Ctrl+V Gemini AI 辨識
    if (body.mode === "ocr" && body.imageBase64) {
      const apiKey = process.env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return NextResponse.json(
          { error: "尚未設定 GEMINI_API_KEY，可先使用「上傳 .xlsx」或 Enter 連打補單號" },
          { status: 400 }
        );
      }

      const geminiResp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: '請辨識這張上華 ERP 畫面截圖中的「客戶名稱」與「製造單號」（通常為 OO 開頭或 7~12 碼數字），只回傳純 JSON 陣列格式：[{"customer":"客戶名","mo_no":"OO1151213001"}]，不要加任何說明文字。',
                  },
                  {
                    inline_data: {
                      mime_type: body.mimeType || "image/png",
                      data: body.imageBase64,
                    },
                  },
                ],
              },
            ],
          }),
        }
      );

      if (!geminiResp.ok) {
        return NextResponse.json({ error: "Gemini 影像辨識失敗，請稍後重試" }, { status: 502 });
      }

      const gJson = (await geminiResp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = gJson.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
      const jsonMatch = rawText.match(/\[[\s\S]*\]/);
      let pairs: ParsedMoPair[] = [];
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]) as Array<{ customer?: string; mo_no?: string }>;
          pairs = parsed
            .filter((p) => p.customer && p.mo_no)
            .map((p) => ({
              customer: String(p.customer).trim(),
              mo_no: normalizeMo(String(p.mo_no)),
            }));
        } catch {
          pairs = [];
        }
      }

      const { data: pendingData } = await supabase
        .from("production_schedules")
        .select("id, factory_code, ship_date, customer_name, main_qty, part_qty, spec_note")
        .eq("is_voided", false)
        .eq("shanghua_mo_no", "")
        .order("ship_date", { ascending: true });

      const result = matchPairsToPending(pairs, (pendingData ?? []) as PendingRow[]);
      return NextResponse.json({
        ok: true,
        parsedCount: pairs.length,
        ...result,
      });
    }

    return NextResponse.json({ error: "無效的請求格式" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "單號匯入失敗" },
      { status: 500 }
    );
  }
}
