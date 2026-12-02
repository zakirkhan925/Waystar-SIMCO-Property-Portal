import { leaseChangeSchema } from "@/features/rentals/schemas";
import { describe, expect, it } from "vitest";
import { landlordBalance, nextRentIncrease, nextScheduledRent, rentSchedule, tenantCommissionAmount } from "@/features/rentals/terms";

describe("rent schedule", () => {
  it("rounds to rupees and compounds every 12 months", () => {
    const schedule = rentSchedule("2024-02-29", "50000", "10", 25);
    expect(schedule[0]).toEqual({ period: "2024-02-01", rent: "50000" });
    expect(schedule[11].rent).toBe("50000");
    expect(schedule[12].rent).toBe("55000");
    expect(schedule[24].rent).toBe("60500");
    expect(rentSchedule("2026-01-01", "50000.50", "0", 1)[0].rent).toBe("50001");
  });

  it("shows only a future anniversary within the lease", () => {
    expect(nextRentIncrease("2024-02-29", "2026-03-01", "2024-12-31")).toBe("2025-02-28");
    expect(nextRentIncrease("2024-02-29", "2026-03-01", "2025-02-28")).toBe("2026-02-28");
    expect(nextRentIncrease("2024-02-29", "2025-02-27", "2024-12-31")).toBeNull();
  });
});

describe("next scheduled rent", () => {
  const lease = {
    start_date: "2026-12-12", end_date: "2028-01-31", rent_due_day: 5,
    monthly_rent: "30000", increment_pct: "10", tenant_commission_type: "percent",
    tenant_commission_pct: "50", tenant_commission_amount: null, renewal_charge_tenant: "5000",
  };

  it("shows the first rent at the start of a mid-month lease, with first-bill charges", () => {
    expect(nextScheduledRent(lease, undefined, "2026-12-01"))
      .toEqual({ period: "2026-12-01", dueDate: "2026-12-12", amount: "50000" });
  });

  it("skips a settled period and applies the yearly rent increase", () => {
    expect(nextScheduledRent(lease, new Set(["2027-11-01"]), "2027-11-01"))
      .toEqual({ period: "2027-12-01", dueDate: "2027-12-05", amount: "33000" });
  });

  it("does not show a new period after the lease ends", () => {
    expect(nextScheduledRent(lease, undefined, "2028-02-01")).toBeNull();
  });
});

describe("landlord balance", () => {
  it("subtracts commission and payouts using decimal arithmetic", () => {
    expect(landlordBalance("50000", "2500", "10000").toString()).toBe("37500");
    expect(landlordBalance("0.30", "0.10", "0.20").toString()).toBe("0");
    expect(landlordBalance(0, 0, "10000").toString()).toBe("-10000");
  });
});

describe("lease commission input", () => {
  const renewal = {
    intent: "renew", start_date: "2026-12-01", end_date: "2027-12-01", monthly_rent: "25,000",
    rent_due_day: "1", security_deposit: "0", increment_pct: "10", notes: "",
  };

  it("requires the fixed amount to be entered for each lease", () => {
    expect(leaseChangeSchema.safeParse({ ...renewal, commission_type: "fixed" }).success).toBe(false);
    expect(leaseChangeSchema.safeParse({ ...renewal, commission_type: "fixed", commission_amount: "-1" }).success).toBe(false);
    expect(leaseChangeSchema.parse({ ...renewal, commission_type: "fixed", commission_amount: "30,000" }))
      .toMatchObject({ commission_amount: "30000.00" });
  });

  it("validates tenant commission and the two renewal fees independently", () => {
    expect(leaseChangeSchema.parse(renewal)).toMatchObject({ tenant_commission_type: "none" });
    expect(leaseChangeSchema.parse({ ...renewal, tenant_commission_type: "percent", tenant_commission_pct: "50",
      renewal_charge_tenant: "10,000", renewal_charge_landlord: "5,000" }))
      .toMatchObject({ tenant_commission_pct: "50.00", renewal_charge_tenant: "10000.00", renewal_charge_landlord: "5000.00" });
    expect(leaseChangeSchema.safeParse({ ...renewal, tenant_commission_type: "percent", tenant_commission_pct: "101" }).success).toBe(false);
    expect(leaseChangeSchema.safeParse({ ...renewal, tenant_commission_type: "fixed" }).success).toBe(false);
    expect(leaseChangeSchema.safeParse({ ...renewal, tenant_commission_amount: "5" }).success).toBe(false);
    expect(leaseChangeSchema.safeParse({ ...renewal, renewal_charge_landlord: "-1" }).success).toBe(false);
  });

  it("accepts a percentage without a fixed amount", () => {
    expect(leaseChangeSchema.parse({ ...renewal, commission_type: "percent", commission_pct: "5" }))
      .toMatchObject({ commission_pct: "5.00" });
    expect(leaseChangeSchema.safeParse({ ...renewal, commission_type: "percent", commission_pct: "5",
      commission_amount: "30000" }).success).toBe(false);
  });
});

describe("tenant commission amount", () => {
  it("uses one month's starting rent and rounds to paisa", () => {
    expect(tenantCommissionAmount("percent", "30000.01", "50", null).toFixed(2)).toBe("15000.01");
  });

  it("uses the typed amount for fixed commission and zero for none", () => {
    expect(tenantCommissionAmount("fixed", "30000", null, "20000").toFixed(2)).toBe("20000.00");
    expect(tenantCommissionAmount("none", "30000", null, null).toFixed(2)).toBe("0.00");
  });
});
