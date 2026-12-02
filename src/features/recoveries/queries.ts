import "server-only";
import { addDays, format, parseISO } from "date-fns";
import { createClient } from "@/lib/supabase/server";
import { todayPK } from "@/lib/dates";
import { toDecimal } from "@/lib/money";
import { readBatches } from "@/lib/query-batches";
import { listRentRecoveries } from "./rent-queries";

export type RecoveryBucket = "all" | "upcoming" | "due_week" | "overdue" | "0_30" | "31_60" | "61_90" | "90_plus";
export type RecoveryType = "all" | "sale" | "rent";

async function listSalesRecoveries(bucket: RecoveryBucket, projectId: string | undefined, weekEnd: string, cap: number) {
  const supabase = await createClient();
  let query = supabase.from("v_receivables").select("*");
  if (projectId) query = query.eq("project_id", projectId);
  if (bucket === "overdue") query = query.neq("aging_bucket", "not_due");
  else if (bucket === "due_week") query = query.eq("aging_bucket", "not_due").lte("due_date", weekEnd);
  else if (bucket === "upcoming") query = query.eq("aging_bucket", "not_due").not("due_date", "is", null);
  else if (bucket !== "all") query = query.eq("aging_bucket", bucket);

  const { data, error } = await query.order("due_date").order("installment_id").limit(cap);
  if (error) throw error;
  return data.map((row) => ({
    ...row, kind: "sale" as const, id: row.installment_id, href: `/sales/${row.sale_id}`, scheduled: false,
  }));
}

async function readSalesSummary(projectId?: string) {
  const supabase = await createClient();
  return readBatches((from, to) => {
    let query = supabase.from("v_receivables").select("aging_bucket, outstanding::text, late_fee_outstanding::text");
    if (projectId) query = query.eq("project_id", projectId);
    return query.order("installment_id").range(from, to);
  });
}

export async function loadRecoveries(bucket: RecoveryBucket, type: RecoveryType, projectId?: string, cap = 500) {
  const today = todayPK();
  const weekEnd = format(addDays(parseISO(today), 7), "yyyy-MM-dd");
  const [sales, salesSummary, rent] = await Promise.all([
    type === "rent" ? [] : listSalesRecoveries(bucket, projectId, weekEnd, cap),
    type === "rent" ? [] : readSalesSummary(projectId),
    type === "sale" ? [] : listRentRecoveries(today, projectId),
  ]);
  const visibleRent = rent.filter((row) => {
    if (bucket === "all") return true;
    if (bucket === "overdue") return row.aging_bucket !== "not_due";
    if (bucket === "due_week") return row.aging_bucket === "not_due" && row.due_date && row.due_date <= weekEnd;
    return row.aging_bucket === (bucket === "upcoming" ? "not_due" : bucket);
  });
  const rows = [...sales, ...visibleRent]
    .sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"))
    .slice(0, cap);

  return { rows, summary: summarizeRecoveries([...salesSummary, ...rent]) };
}

export type RecoveryRow = Awaited<ReturnType<typeof loadRecoveries>>["rows"][number];

export async function recoverySummary(projectId?: string) {
  return summarizeRecoveries(await readSalesSummary(projectId));
}

function summarizeRecoveries(rows: { aging_bucket: string | null; outstanding: string | null; late_fee_outstanding: string | null }[]) {
  const totals = { not_due: toDecimal(0), "0_30": toDecimal(0), "31_60": toDecimal(0), "61_90": toDecimal(0), "90_plus": toDecimal(0) };
  const counts = { not_due: 0, "0_30": 0, "31_60": 0, "61_90": 0, "90_plus": 0 };
  let lateCharges = toDecimal(0);
  for (const row of rows) {
    const b = row.aging_bucket ?? "not_due";
    if (!(b in totals)) throw new Error("Unknown receivables ageing bucket.");
    const bucket = b as keyof typeof totals;
    totals[bucket] = totals[bucket].plus(toDecimal(row.outstanding));
    counts[bucket] += 1;
    lateCharges = lateCharges.plus(toDecimal(row.late_fee_outstanding));
  }
  const overdue = totals["0_30"].plus(totals["31_60"]).plus(totals["61_90"]).plus(totals["90_plus"]);
  return { totals, counts, lateCharges, overdue, outstanding: overdue.plus(totals.not_due) };
}
