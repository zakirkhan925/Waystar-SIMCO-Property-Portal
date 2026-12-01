import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { LeaseWizard } from "@/features/rentals/lease-wizard";
import { getLease, getLeaseOptions } from "@/features/rentals/queries";
import { getOwnershipHistory } from "@/features/sales/queries";
import { requireRole } from "@/lib/auth/session";

export const metadata = { title: "Edit lease" };

export default async function EditLeasePage({ params }: { params: Promise<{ leaseId: string }> }) {
  await requireRole("super_admin", "manager");
  const id = z.uuid().safeParse((await params).leaseId);
  if (!id.success) notFound();
  const lease = await getLease(id.data);
  if (!lease || lease.status !== "active") notFound();

  const [ownership, options] = await Promise.all([getOwnershipHistory(lease.unit_id), getLeaseOptions()]);
  const owners = ownership.filter((owner) => owner.valid_to === null);
  const landlords = owners.length
    ? owners.map((owner) => ({ value: owner.client_id, label: owner.clients?.full_name ?? "Current owner" }))
    : [{ value: "", label: "SIMCO" }];

  const agents = options.agents.map((row) => ({ value: row.id, label: row.full_name }));
  const dealers = options.dealers.map((row) => ({ value: row.id, label: row.name }));
  if (lease.agent_id && !agents.some((agent) => agent.value === lease.agent_id)) {
    agents.push({ value: lease.agent_id, label: "Current agent" });
  }
  if (lease.dealer_id && !dealers.some((dealer) => dealer.value === lease.dealer_id)) {
    dealers.push({ value: lease.dealer_id, label: "Current dealer" });
  }

  return <>
    <PageHeader title="Edit lease" crumbs={[
      { label: "Rentals", href: "/rentals" },
      { label: lease.agreement_no, href: `/rentals/${lease.id}` },
    ]} />
    <LeaseWizard unitId={lease.unit_id} landlords={landlords}
      agents={agents}
      dealers={dealers}
      increment={String(lease.increment_pct)} commission={String(lease.commission_pct)}
      edit={{ id: lease.id, renewed: lease.renewed_from_id !== null, tenant: { id: lease.tenant_client_id, full_name: lease.tenant_name ?? "Current tenant" },
        values: {
          landlord_client_id: lease.landlord_client_id ?? "", start_date: lease.start_date, end_date: lease.end_date,
          monthly_rent: String(lease.monthly_rent), rent_due_day: String(lease.rent_due_day),
          commission_type: lease.commission_type, commission_pct: String(lease.commission_pct),
          commission_amount: lease.commission_amount?.toString() ?? "", security_deposit: String(lease.security_deposit),
          tenant_commission_type: lease.tenant_commission_type,
          tenant_commission_pct: lease.tenant_commission_pct?.toString() ?? "",
          tenant_commission_amount: lease.tenant_commission_amount?.toString() ?? "",
          renewal_charge_tenant: String(lease.renewal_charge_tenant),
          renewal_charge_landlord: String(lease.renewal_charge_landlord),
          agent_id: lease.agent_id ?? "", dealer_id: lease.dealer_id ?? "", notes: lease.notes ?? "",
        } }} />
  </>;
}
