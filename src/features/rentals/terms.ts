import { addMonths, differenceInCalendarMonths, format, parseISO, startOfMonth } from "date-fns";
import { toDecimal, type MoneyInput } from "@/lib/money";
import type { Enums } from "@/types/database";

export const LEASE_STATUS_LABELS: Record<Enums<"lease_status">, string> = {
  draft: "Draft", active: "Active", expired: "Expired", terminated: "Terminated", renewed: "Renewed",
};

export function rentSchedule(start: string, monthlyRent: MoneyInput, increment: MoneyInput, months: number) {
  const first = startOfMonth(parseISO(start));
  const base = toDecimal(monthlyRent);
  const multiplier = toDecimal(increment).div(100).add(1);
  return Array.from({ length: months }, (_, month) => ({
    period: format(addMonths(first, month), "yyyy-MM-dd"),
    rent: base.mul(multiplier.pow(Math.floor(month / 12))).toFixed(0),
  }));
}

type RentScheduleTerms = {
  start_date: string;
  end_date: string;
  rent_due_day: number;
  monthly_rent: MoneyInput;
  increment_pct: MoneyInput;
  tenant_commission_type: string;
  tenant_commission_pct: MoneyInput;
  tenant_commission_amount: MoneyInput;
  renewal_charge_tenant: MoneyInput;
};

/** Find the next billable period that has not already been settled. */
export function nextScheduledRent(lease: RentScheduleTerms, settledPeriods: ReadonlySet<string> | undefined, today: string) {
  const months = differenceInCalendarMonths(parseISO(lease.end_date), parseISO(lease.start_date)) + 1;
  const dueDay = String(lease.rent_due_day).padStart(2, "0");
  const firstPeriod = lease.start_date.slice(0, 7) + "-01";
  for (const { period, rent } of rentSchedule(lease.start_date, lease.monthly_rent, lease.increment_pct, months)) {
    const nominalDueDate = period.slice(0, 8) + dueDay;
    const dueDate = nominalDueDate < lease.start_date ? lease.start_date : nominalDueDate;
    if (dueDate < today || settledPeriods?.has(period)) continue;

    let amount = toDecimal(rent);
    if (period === firstPeriod) {
      amount = amount
        .plus(tenantCommissionAmount(lease.tenant_commission_type, lease.monthly_rent, lease.tenant_commission_pct, lease.tenant_commission_amount))
        .plus(toDecimal(lease.renewal_charge_tenant));
    }
    return { period, dueDate, amount: amount.toString() };
  }
  return null;
}

export function tenantCommissionAmount(type: string, startingRent: MoneyInput, percent: MoneyInput, fixed: MoneyInput) {
  if (type === "percent") return toDecimal(startingRent).mul(toDecimal(percent)).div(100).toDecimalPlaces(2);
  return type === "fixed" ? toDecimal(fixed) : toDecimal(0);
}

export function landlordBalance(collected: MoneyInput, commission: MoneyInput, payouts: MoneyInput) {
  return toDecimal(collected).minus(toDecimal(commission)).minus(toDecimal(payouts));
}

export function nextRentIncrease(start: string, end: string, today: string) {
  const first = parseISO(start);
  const years = Math.max(1, Number(today.slice(0, 4)) - first.getFullYear());
  const anniversary = (year: number) => format(addMonths(first, year * 12), "yyyy-MM-dd");
  const candidate = anniversary(years) > today ? anniversary(years) : anniversary(years + 1);
  return candidate <= end ? candidate : null;
}

export const paymentModeLabels = {
  cash: "Cash", cheque: "Cheque", pay_order: "Pay order", bank_transfer: "Bank transfer", online: "Online",
};
