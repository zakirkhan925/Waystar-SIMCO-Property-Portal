import { toDecimal, type MoneyInput } from "@/lib/money";
import type { Tables } from "@/types/database";

type Ledger = Tables<"v_lease_ledger">;
type BillCharges = Pick<Tables<"v_rent_invoice_balances">, "late_fee" | "waived_amount" | "other_charges">;

export function tenantStatementSummary(ledger: Ledger, bills: BillCharges[]) {
  const charges = bills.reduce(({ penalties, waived, other }, bill) => ({
    penalties: penalties.plus(toDecimal(bill.late_fee)),
    waived: waived.plus(toDecimal(bill.waived_amount)),
    other: other.plus(toDecimal(bill.other_charges)),
  }), { penalties: toDecimal(0), waived: toDecimal(0), other: toDecimal(0) });

  return {
    billed: toDecimal(ledger.rent_billed).toFixed(2),
    otherCharges: charges.other.toFixed(2),
    penalties: charges.penalties.toFixed(2),
    waived: charges.waived.toFixed(2),
    paid: toDecimal(ledger.rent_collected).plus(toDecimal(ledger.penalties_collected))
      .plus(toDecimal(ledger.charges_collected)).toFixed(2),
    outstanding: toDecimal(ledger.outstanding).toFixed(2),
    overdue: toDecimal(ledger.overdue).toFixed(2),
    deposit: toDecimal(ledger.deposit_held).toFixed(2),
  };
}

export function ownerStatementSummary(ledger: Ledger, landlordRenewalCharge: MoneyInput) {
  return {
    collected: toDecimal(ledger.rent_collected).toFixed(2),
    commission: toDecimal(ledger.commission_earned).toFixed(2),
    renewalDeduction: toDecimal(landlordRenewalCharge).negated().toFixed(2),
    deposit: toDecimal(ledger.deposit_held).toFixed(2),
    payouts: toDecimal(ledger.paid_out).toFixed(2),
    owed: toDecimal(ledger.owed_to_landlord).toFixed(2),
  };
}
