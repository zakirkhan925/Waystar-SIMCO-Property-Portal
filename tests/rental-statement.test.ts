import { describe, expect, it } from "vitest";
import { ownerStatementSummary, tenantStatementSummary } from "@/pdf/rental-statement";

describe("rental statement summaries", () => {
  const ledger = {
    lease_id: "lease", project_id: "project", rent_billed: 200, rent_collected: 125.12,
    penalties_collected: 4.38, charges_collected: 0, waystar_revenue: 34.38, pending_clearance: 200, outstanding: 77.25, overdue: 31.25,
    deposit_held: 100, commission_earned: 30, paid_out: 75, owed_to_landlord: 120.12,
  };

  it("combines cleared rent and penalties for tenant payments and preserves ledger balances", () => {
    const bills = [{ late_fee: 5.13, waived_amount: 0.75 }, { late_fee: 2.12, waived_amount: 0 }];
    expect(tenantStatementSummary(ledger, bills)).toEqual({
      billed: "200.00", penalties: "7.25", waived: "0.75", paid: "129.50",
      outstanding: "77.25", overdue: "31.25", deposit: "100.00",
    });
  });

  it("shows deposit-inclusive owner balances and excludes penalties and pending receipts", () => {
    expect(ownerStatementSummary(ledger)).toEqual({
      collected: "125.12", commission: "30.00", deposit: "100.00", payouts: "75.00", owed: "120.12",
    });
  });
});
