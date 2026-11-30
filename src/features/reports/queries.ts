import "server-only";
import { listPaymentReportRows } from "@/features/payments/queries";
import { recoverySummary } from "@/features/recoveries/queries";
import { listProjectsBrief } from "@/features/users/queries";
import { readBatches } from "@/lib/query-batches";
import { createClient } from "@/lib/supabase/server";
import { aggregateCollections, aggregateProjectReports, aggregateRefunds, aggregateRentals } from "./aggregation";
import type { ReportFilters } from "./filters";

export async function loadReports(filters: ReportFilters) {
  const supabase = await createClient();
  const { project, from, to } = filters;
  const inPeriod = (date: string | null) => date !== null &&
    (from === "any" || date >= from) && (to === "any" || date <= to);
  const [allProjects, units, sales, cancellations, transfers, refunds, payments, recoveries, rentInvoices, rentPayments, rentBalances] = await Promise.all([
    listProjectsBrief(),
    readBatches((start, end) => {
      let query = supabase.from("units").select("project_id, status, base_price::text").is("deleted_at", null);
      if (project) query = query.eq("project_id", project);
      return query.order("id").range(start, end);
    }),
    readBatches((start, end) => {
      let query = supabase.from("sales").select("project_id, final_price::text").is("deleted_at", null);
      if (project) query = query.eq("project_id", project);
      if (from !== "any") query = query.gte("booking_date", from);
      if (to !== "any") query = query.lte("booking_date", to);
      return query.order("id").range(start, end);
    }),
    readBatches((start, end) => {
      let query = supabase.from("cancellations").select("project_id");
      if (project) query = query.eq("project_id", project);
      if (from !== "any") query = query.gte("cancelled_on", from);
      if (to !== "any") query = query.lte("cancelled_on", to);
      return query.order("id").range(start, end);
    }),
    readBatches((start, end) => {
      let query = supabase.from("transfers").select("project_id");
      if (project) query = query.eq("project_id", project);
      if (from !== "any") query = query.gte("transfer_date", from);
      if (to !== "any") query = query.lte("transfer_date", to);
      return query.order("id").range(start, end);
    }),
    readBatches((start, end) => {
      let query = supabase.from("cancellations").select("refund_status, refund_due::text, refunded_on").neq("refund_status", "waived");
      if (project) query = query.eq("project_id", project);
      return query.order("id").range(start, end);
    }),
    listPaymentReportRows(filters),
    recoverySummary(project),
    readBatches((start, end) => {
      let query = supabase.from("v_rent_invoice_balances").select("project_id, rent_amount::text, other_charges::text, outstanding::text, days_overdue");
      if (project) query = query.eq("project_id", project);
      if (from !== "any") query = query.gte("due_date", from);
      if (to !== "any") query = query.lte("due_date", to);
      return query.order("id").range(start, end);
    }),
    readBatches((start, end) => {
      let query = supabase.from("v_rent_payment_totals").select("project_id, rent_collected::text, charges_collected::text, commission_earned::text");
      if (project) query = query.eq("project_id", project);
      if (from !== "any") query = query.gte("effective_date", from);
      if (to !== "any") query = query.lte("effective_date", to);
      return query.order("id").range(start, end);
    }),
    readBatches((start, end) => {
      let query = supabase.from("v_lease_ledger").select("project_id, owed_to_landlord::text, waystar_revenue::text");
      if (project) query = query.eq("project_id", project);
      return query.order("lease_id").range(start, end);
    }),
  ]);

  const projects = allProjects.filter(({ id }) => !project || id === project);
  return {
    allProjects,
    projects: aggregateProjectReports(projects, { units, sales, cancellations, transfers }),
    collections: aggregateCollections(projects, payments),
    recoveries,
    rentals: aggregateRentals(projects, { invoices: rentInvoices, payments: rentPayments, balances: rentBalances }),
    refunds: aggregateRefunds(refunds.filter((row) => row.refund_status !== "paid" || inPeriod(row.refunded_on))),
  };
}
