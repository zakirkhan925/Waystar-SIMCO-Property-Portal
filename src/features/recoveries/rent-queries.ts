import "server-only";
import { format, parseISO } from "date-fns";
import { nextScheduledRent } from "@/features/rentals/terms";
import { readBatches } from "@/lib/query-batches";
import { createClient } from "@/lib/supabase/server";

const RENT_AGING_BUCKETS: Record<string, string> = {
  current: "not_due",
  "1-30": "0_30",
  "31-60": "31_60",
  "61-90": "61_90",
  "90+": "90_plus",
};

const leaseDetails = "projects(name), units(unit_no), clients!leases_tenant_client_id_fkey(full_name, phone, whatsapp)" as const;
const rentDetails = `id, lease_id, invoice_no, due_date, outstanding::text, days_overdue, ageing_bucket, v_lease_party_names(tenant_name), leases(${leaseDetails})` as const;
const scheduledDetails = `id, start_date, end_date, rent_due_day, monthly_rent::text, increment_pct::text, tenant_commission_type, tenant_commission_pct::text, tenant_commission_amount::text, renewal_charge_tenant::text, ${leaseDetails}` as const;

type LeaseDetails = {
  projects: { name: string } | null;
  units: { unit_no: string | null } | null;
  clients: { full_name: string; phone: string; whatsapp: string | null } | null;
};

function rentalRow(leaseId: string | null, lease: LeaseDetails | null, tenantName?: string | null) {
  return {
    kind: "rent" as const,
    href: `/rentals/${leaseId}`,
    client_name: tenantName ?? lease?.clients?.full_name ?? null,
    client_phone: lease?.clients?.phone ?? null,
    client_whatsapp: lease?.clients?.whatsapp ?? null,
    unit_no: lease?.units?.unit_no ?? null,
    project_name: lease?.projects?.name ?? null,
    principal_outstanding: null,
    late_fee_outstanding: null,
  };
}

export async function listRentRecoveries(today: string, projectId?: string) {
  const supabase = await createClient();
  const month = today.slice(0, 7) + "-01";
  const [bills, activeLeases, settledBills] = await Promise.all([
    readBatches((from, to) => {
      let query = supabase.from("v_rent_receivables").select(rentDetails);
      if (projectId) query = query.eq("project_id", projectId);
      return query.order("id").range(from, to);
    }),
    readBatches((from, to) => {
      let query = supabase.from("leases").select(scheduledDetails).eq("status", "active").gte("end_date", today);
      if (projectId) query = query.eq("project_id", projectId);
      return query.order("id").range(from, to);
    }),
    readBatches((from, to) => {
      let query = supabase.from("v_rent_invoice_balances").select("lease_id, period").gte("period", month).lte("outstanding", 0);
      if (projectId) query = query.eq("project_id", projectId);
      return query.order("id").range(from, to);
    }),
  ]);

  const leasesWithUpcomingBills = new Set(bills.filter((bill) => bill.ageing_bucket === "current").map((bill) => bill.lease_id));
  const settledPeriods = new Map<string, Set<string>>();
  for (const { lease_id, period } of settledBills) {
    if (!lease_id || !period) continue;
    const periods = settledPeriods.get(lease_id) ?? new Set<string>();
    periods.add(period);
    settledPeriods.set(lease_id, periods);
  }

  const issued = bills.map((bill) => ({
    ...rentalRow(bill.lease_id, bill.leases, bill.v_lease_party_names?.tenant_name),
    id: bill.id,
    label: bill.invoice_no,
    due_date: bill.due_date,
    outstanding: bill.outstanding,
    days_overdue: bill.days_overdue,
    aging_bucket: RENT_AGING_BUCKETS[bill.ageing_bucket ?? ""],
    scheduled: false,
  }));
  const scheduled = activeLeases.flatMap((lease) => {
    if (leasesWithUpcomingBills.has(lease.id)) return [];
    const next = nextScheduledRent(lease, settledPeriods.get(lease.id), today);
    return next ? [{
      ...rentalRow(lease.id, lease),
      id: `${lease.id}-${next.period}`,
      label: format(parseISO(next.period), "MMMM yyyy"),
      due_date: next.dueDate,
      outstanding: next.amount,
      days_overdue: 0,
      aging_bucket: "not_due",
      scheduled: true,
    }] : [];
  });
  return [...issued, ...scheduled];
}
