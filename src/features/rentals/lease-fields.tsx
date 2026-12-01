"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Constants } from "@/types/database";
import { todayPK } from "@/lib/dates";
import { formatPKR, parseMoney } from "@/lib/money";
import { paymentModeLabels, tenantCommissionAmount } from "./terms";

export type Option = { value: string; label: string };
export type Field = {
  name: string; label: string; type?: "date" | "money" | "number" | "textarea";
  value?: string; min?: string; max?: string; required?: boolean; options?: Option[];
};

export function RentalField({ field, onChange }: { field: Field; onChange?: (value: string) => void }) {
  const id = useId();
  const props = { id, name: field.name, defaultValue: field.value, required: field.required ?? true,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      onChange?.(event.target.value) };
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{field.label}</Label>
      {field.options ? (
        <select {...props} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
          {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : field.type === "textarea" ? (
        <Textarea {...props} rows={2} />
      ) : (
        <Input {...props} type={field.type === "money" ? "text" : field.type}
          inputMode={field.type === "money" ? "decimal" : undefined} min={field.min} max={field.max} />
      )}
    </div>
  );
}

export function termFields(values: Partial<Record<"start_date" | "end_date" | "monthly_rent" | "security_deposit" |
  "rent_due_day" | "increment_pct" | "notes", string>>): Field[] {
  return [
    { name: "start_date", label: "Start date", type: "date", value: values.start_date ?? todayPK() },
    { name: "end_date", label: "End date", type: "date", value: values.end_date },
    { name: "monthly_rent", label: "Monthly rent (PKR)", type: "money", value: values.monthly_rent },
    { name: "rent_due_day", label: "Rent due day", type: "number", min: "1", max: "28", value: values.rent_due_day ?? "1" },
    { name: "increment_pct", label: "Yearly increase (%)", type: "money", value: values.increment_pct ?? "10" },
    { name: "security_deposit", label: "Security deposit (PKR)", type: "money", value: values.security_deposit ?? "0" },
    { name: "notes", label: "Notes", type: "textarea", value: values.notes, required: false },
  ];
}

export function CommissionFields({ type: initialType, percent, amount }: {
  type?: string; percent: string; amount?: string;
}) {
  const [type, setType] = useState(initialType ?? "percent");
  const [percentage, setPercentage] = useState(percent);
  const [fixedAmount, setFixedAmount] = useState(amount ?? "");
  return <>
    <RentalField field={{ name: "commission_type", label: "Landlord commission", value: type,
      options: [{ value: "percent", label: "Percentage" }, { value: "fixed", label: "Fixed amount" }] }}
      onChange={setType} />
    {type === "fixed"
      ? <RentalField key="fixed" field={{ name: "commission_amount", label: "Fixed commission (PKR)",
        type: "money", value: fixedAmount }} onChange={setFixedAmount} />
      : <RentalField key="percent" field={{ name: "commission_pct", label: "Commission (%)",
        type: "money", value: percentage }} onChange={setPercentage} />}
  </>;
}

export function TenantCommissionFields({ type: initialType, percent, amount, startingRent }: {
  type?: string; percent?: string; amount?: string; startingRent: string;
}) {
  const [type, setType] = useState(initialType ?? "none");
  const [percentage, setPercentage] = useState(percent ?? "");
  const [fixedAmount, setFixedAmount] = useState(amount ?? "");
  const total = tenantCommissionAmount(type, parseMoney(startingRent), parseMoney(percentage), parseMoney(fixedAmount));
  return <>
    <RentalField field={{ name: "tenant_commission_type", label: "Tenant commission", value: type, options: [
      { value: "none", label: "None" },
      { value: "percent", label: "Percentage of one month's rent" },
      { value: "fixed", label: "Fixed amount" },
    ] }} onChange={setType} />
    {type === "percent" && <RentalField key="percent" field={{ name: "tenant_commission_pct",
      label: "Tenant commission (%)", type: "money", value: percentage }} onChange={setPercentage} />}
    {type === "fixed" && <RentalField key="fixed" field={{ name: "tenant_commission_amount",
      label: "Tenant commission (PKR)", type: "money", value: fixedAmount }} onChange={setFixedAmount} />}
    <p className="text-sm text-muted-foreground sm:col-span-2" aria-live="polite">
      Tenant commission on first bill {formatPKR(total)}
    </p>
  </>;
}

export function renewalChargeFields(tenant = "0", landlord = "0"): Field[] {
  return [
    { name: "renewal_charge_tenant", label: "Renewal admin & documentation charges — tenant", type: "money", value: tenant },
    { name: "renewal_charge_landlord", label: "Renewal admin & documentation charges — landlord", type: "money", value: landlord },
  ];
}

export const paymentModeField: Field = {
  name: "mode", label: "Payment mode",
  options: Constants.public.Enums.payment_mode.map((value) => ({ value, label: paymentModeLabels[value] })),
};
