import { describe, expect, it } from "vitest";
import { ownerStatementSummary, tenantStatementSummary } from "@/pdf/rental-statement";

describe("rental statement summaries", () => {
  const ledger = {
    lease_id: "lease", project_id: "project", rent_billed: 200, rent_collected: 125.12,
    penalties_collected: 4.38, charges_collected: 2.50, waystar_revenue: 39.38, pending_clearance: 200, outstanding: 77.25, overdue: 31.25,
    deposit_held: 100, commission_earned: 30, paid_out: 75, owed_to_landlord: 117.62,
  };

  it("combines cleared rent, other charges and penalties for tenant payments and preserves ledger balances", () => {
    const bills = [{ late_fee: 5.13, waived_amount: 0.75, other_charges: 8.50 },
      { late_fee: 2.12, waived_amount: 0, other_charges: 0 }];
    expect(tenantStatementSummary(ledger, bills)).toEqual({
      billed: "200.00", otherCharges: "8.50", penalties: "7.25", waived: "0.75", paid: "132.00",
      outstanding: "77.25", overdue: "31.25", deposit: "100.00",
    });
  });

  it("shows the renewal deduction and deposit-inclusive owner balance", () => {
    expect(ownerStatementSummary(ledger, "2.50")).toEqual({
      collected: "125.12", commission: "30.00", renewalDeduction: "-2.50", deposit: "100.00", payouts: "75.00", owed: "117.62",
    });
  });
});
