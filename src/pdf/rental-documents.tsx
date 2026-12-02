import { Document, Text, View } from "@react-pdf/renderer";
import { differenceInCalendarMonths, parseISO } from "date-fns";
import type { getLeaseActivity, Lease } from "@/features/rentals/queries";
import { LEASE_STATUS_LABELS, paymentModeLabels, rentSchedule } from "@/features/rentals/terms";
import { formatDate } from "@/lib/dates";
import { formatPKR, toDecimal } from "@/lib/money";
import type { Tables } from "@/types/database";
import { DocHead, DocPage, Particulars, RefRow, Signatures, TitleBlock, pdfSafe, s } from "./components";
import { ownerStatementSummary, tenantStatementSummary } from "./rental-statement";
import type { DocPageContext } from "./types";

export const RENTAL_COMPANY = "Waystar Royco Marketing Pvt Ltd";

export type RentalDocument =
  | { type: "lease_agreement" }
  | { type: "rent_invoice"; invoice: Tables<"v_rent_invoice_balances"> }
  | { type: "rent_receipt"; payment: Tables<"v_rent_payment_totals">; chargeNotes: string[] }
  | { type: "owner_statement" | "tenant_statement"; activity: Awaited<ReturnType<typeof getLeaseActivity>> };

function RentalTable({ title, headers, rows, widths, notes }: {
  title: string; headers: string[]; rows: string[][]; widths?: number[]; notes?: (string | null)[];
}) {
  if (!rows.length) {
    return <View wrap={false}>
      <Text style={s.heading}>{title}</Text>
      <View style={s.table}><Text style={{ padding: 3 }}>No entries recorded.</Text></View>
    </View>;
  }

  const cells = headers.map((_, index) => ({
    width: `${widths?.[index] ?? 100 / headers.length}%`,
    padding: 3,
    fontSize: 8.5,
  }));
  const headerRow = (
    <View style={[s.tr, { backgroundColor: "#f3f4f6" }]}>
      {headers.map((heading, index) => <Text key={heading} style={[s.bold, cells[index], { fontSize: 8 }]}>{heading}</Text>)}
    </View>
  );
  const bodyRow = (row: string[], index: number) => (
    <View wrap={false} key={index}>
      <View style={notes?.[index] || index === rows.length - 1 ? s.trLast : s.tr}>
        {row.map((value, column) => <Text key={column} style={cells[column]}>{pdfSafe(value)}</Text>)}
      </View>
      {notes?.[index] && <View style={index === rows.length - 1 ? s.trLast : s.tr}>
        <Text style={{ padding: 3, fontSize: 8.5 }}>{pdfSafe(notes[index])}</Text>
      </View>}
    </View>
  );

  // A short table moves to the next page as one piece. A long one may run across pages, but its
  // heading, column titles and first row always stay together, so a page never ends on a bare header.
  if (rows.length <= SHORT_TABLE_ROWS) {
    return (
      <View wrap={false}>
        <Text style={s.heading}>{title}</Text>
        <View style={s.table}>
          {headerRow}
          {rows.map(bodyRow)}
        </View>
      </View>
    );
  }
  return (
    <View>
      <View wrap={false}>
        <Text style={s.heading}>{title}</Text>
        <View style={[s.table, { borderBottomWidth: 0, marginBottom: 0 }]}>
          {headerRow}
          {bodyRow(rows[0], 0)}
        </View>
      </View>
      <View style={[s.table, { borderTopWidth: 0 }]}>
        {rows.slice(1).map((row, index) => bodyRow(row, index + 1))}
      </View>
    </View>
  );
}

const SHORT_TABLE_ROWS = 8;

function LeaseTerms({ lease, compact }: { lease: Lease; compact: boolean }) {
  const months = differenceInCalendarMonths(parseISO(lease.end_date), parseISO(lease.start_date)) + 1;
  const schedule = rentSchedule(lease.start_date, lease.monthly_rent, lease.increment_pct, months);
  const years = schedule.flatMap((month, index) => index % 12 ? [] : [[String(index / 12 + 1), formatDate(month.period), formatPKR(month.rent)]]);
  return (
    <>
      <Particulars compact={compact} heading="LEASE TERMS" rows={[
        ["Start date", formatDate(lease.start_date)], ["End date", formatDate(lease.end_date)],
        ["Status", LEASE_STATUS_LABELS[lease.status]], ["Starting monthly rent", formatPKR(schedule[0]?.rent ?? lease.monthly_rent)],
        ["Rent due day", `Day ${lease.rent_due_day} of each month`], ["Yearly increase", `${lease.increment_pct}%`],
        ["Agreed security deposit", formatPKR(lease.security_deposit)],
      ]} />
      <RentalTable title="YEARLY RENT SCHEDULE" headers={["Lease year", "First billing month", "Monthly rent (PKR)"]} rows={years} />
      <Signatures compact={compact} labels={[`Authorised Signatory — ${RENTAL_COMPANY}`, "Landlord", "Tenant"]} />
    </>
  );
}

function paymentStatus(payment: Tables<"v_rent_payment_totals">) {
  if (payment.status === "reversed") return "Reversed";
  if (payment.instrument_status === "bounced") return "Bounced";
  if (payment.instrument_status === "pending") return "Pending clearance";
  return "Cleared";
}

function chargeWithNote(amount: Parameters<typeof formatPKR>[0], note?: string | null) {
  return [formatPKR(amount), note?.replaceAll("; ", "\n")].filter(Boolean).join("\n");
}

function RentalStatement({ document, lease, compact }: {
  document: Extract<RentalDocument, { activity: unknown }>; lease: Lease; compact: boolean;
}) {
  const { deposits, invoices, ledger, payments, payouts } = document.activity;
  const tenant = document.type === "tenant_statement";
  const totals = tenantStatementSummary(ledger, invoices);
  const owner = ownerStatementSummary(ledger, lease.renewal_charge_landlord);
  const receipts = tenant ? payments : [...payments].sort((a, b) =>
    (a.effective_date ?? "").localeCompare(b.effective_date ?? "")
      || (a.receipt_no ?? "").localeCompare(b.receipt_no ?? ""));
  const commission = lease.commission_type === "fixed"
    ? `${formatPKR(lease.commission_amount)} (one-time)` : `${lease.commission_pct}%`;

  return <>
    <Particulars compact={compact} heading={tenant ? "TENANT BALANCE" : "OWNER BALANCE"} rows={tenant ? [
      ["Rent billed", formatPKR(totals.billed)],
      ["Other charges billed", formatPKR(totals.otherCharges)],
      ["Penalties", formatPKR(totals.penalties)],
      ["Waived", formatPKR(totals.waived)],
      ["Paid (cleared receipts)", formatPKR(totals.paid)],
      ["Outstanding", formatPKR(totals.outstanding)],
      ["Overdue", formatPKR(totals.overdue)],
      ["Agreed deposit", formatPKR(lease.security_deposit)],
      ["Deposit held", formatPKR(totals.deposit)],
    ] : [
      ["Rent collected", formatPKR(owner.collected)],
      ["Commission earned", formatPKR(owner.commission)],
      ["Commission basis", commission],
      ["Landlord renewal charge (deduction)", formatPKR(owner.renewalDeduction)],
      ["Deposit held", formatPKR(owner.deposit)],
      ["Payouts made", formatPKR(owner.payouts)],
      ["Balance owed", formatPKR(owner.owed)],
    ]} />
    {tenant && <RentalTable title="RENT BILLS" widths={[20, 11, 11, 9, 10, 7, 7, 9, 8, 8]}
      notes={invoices.map((bill) => bill.other_charges_note)}
      headers={["Bill no.", "Period", "Due date", "Rent", "Other charges", "Penalty", "Waived", "Paid", "Balance", "Status"]}
      rows={invoices.map((bill) => [
        bill.invoice_no ?? "", formatDate(bill.period), formatDate(bill.due_date), formatPKR(bill.rent_amount),
        formatPKR(bill.other_charges),
        formatPKR(bill.late_fee), formatPKR(bill.waived_amount), formatPKR(bill.amount_paid), formatPKR(bill.outstanding),
        toDecimal(bill.outstanding).isZero() ? "Paid" : bill.days_overdue ? "Overdue"
          : toDecimal(bill.amount_paid).gt(0) ? "Partly paid" : "Due",
      ])} />}
    <RentalTable title="RENT RECEIPTS"
      widths={tenant ? [15, 23, 13, 16, 16, 17] : [15, 23, 13, 17, 16, 16]}
      headers={tenant ? ["Date", "Receipt no.", "Mode", "Instrument no.", "Amount", "Status"]
        : ["Date", "Receipt no.", "Mode", "Rent collected", "Commission", "Status"]}
      rows={receipts.map((payment) => [
        formatDate(payment.received_on), payment.receipt_no ?? "", payment.mode ? paymentModeLabels[payment.mode] : "",
        ...(tenant ? [payment.instrument_no ?? "", formatPKR(payment.amount)]
          : [formatPKR(payment.rent_collected), formatPKR(payment.commission_earned)]),
        paymentStatus(payment),
      ])} />
    <RentalTable title="DEPOSIT ENTRIES" headers={["Date", "Type", "Reference", "Amount", "Reason"]}
      rows={deposits.map((row) => [
        formatDate(row.txn_date), { received: "Received", adjusted: "Adjusted", refunded: "Refunded" }[row.type],
        row.reference_no ?? "", formatPKR(row.type === "refunded" ? toDecimal(row.amount).negated() : row.amount),
        row.reason,
      ])} />
    {tenant
      ? <Text>Please report any discrepancy within 15 days.</Text>
      : <RentalTable title="PAYOUTS" headers={["Paid on", "Mode", "Reference", "Amount", "Status"]}
        rows={payouts.map((payout) => [
          formatDate(payout.paid_on), paymentModeLabels[payout.mode], payout.reference_no,
          formatPKR(payout.amount), payout.status === "reversed" ? "Reversed" : "Paid",
        ])} />}
  </>;
}

export function RentalDocumentPdf({ ctx, lease, document }: {
  ctx: DocPageContext; lease: Lease; document: RentalDocument;
}) {
  const compact = ctx.layout.mode !== "plain";
  const landlord = lease.landlord_client_id ? lease.landlord_name : "SIMCO";
  const showTenantDetails = document.type === "tenant_statement" || document.type === "lease_agreement";

  return (
    <Document title={`${ctx.template.title} ${ctx.refNo}`} author={RENTAL_COMPANY} creator="Waystar Property Portal">
      <DocPage ctx={ctx}>
        <DocHead ctx={ctx}>
          <TitleBlock ctx={ctx} subtitle={"activity" in document
            ? `Statement as of ${formatDate(ctx.date)}` : RENTAL_COMPANY} />
          <RefRow ctx={ctx} />
        </DocHead>
        <Particulars compact={compact} heading="PARTIES AND PROPERTY" rows={[
          ["Tenant", lease.tenant_name],
          ...(showTenantDetails && lease.tenant_id_no ? [["Tenant CNIC", lease.tenant_id_no] as [string, string]] : []),
          ...(showTenantDetails && lease.tenant_phone ? [["Tenant mobile", lease.tenant_phone] as [string, string]] : []),
          ["Landlord", landlord], ["Project", ctx.project.displayName],
          ["Unit", lease.units?.unit_no],
          ...("activity" in document ? [
            ["Lease term", `${formatDate(lease.start_date)} to ${formatDate(lease.end_date)}`] as [string, string],
            ["Current rent", formatPKR(lease.current_rent)] as [string, string],
          ] : []),
          ...(document.type === "lease_agreement" ? [] : [["Lease agreement", lease.agreement_no] as [string, string]]),
        ]} />

        {document.type === "lease_agreement" && <LeaseTerms lease={lease} compact={compact} />}

        {document.type === "rent_invoice" && <Particulars compact={compact} heading="RENT INVOICE" rows={[
          ["Billing period", formatDate(document.invoice.period)], ["Due on", formatDate(document.invoice.due_date)],
          ["Rent", formatPKR(document.invoice.rent_amount)],
          ["Other charges", chargeWithNote(document.invoice.other_charges, document.invoice.other_charges_note)],
          ["Late penalty", formatPKR(document.invoice.late_fee)],
          ["Waived", formatPKR(document.invoice.waived_amount)], ["Total billed", formatPKR(document.invoice.amount_due)],
          ["Paid", formatPKR(document.invoice.amount_paid)], ["Outstanding", formatPKR(document.invoice.outstanding)],
        ]} />}

        {document.type === "rent_receipt" && <Particulars compact={compact} heading="PAYMENT DETAILS" rows={[
          ["Amount received", formatPKR(document.payment.amount)],
          ["Other charges paid", formatPKR(document.payment.charges_collected)],
          ...(document.chargeNotes.length ? [["Billed charges", document.chargeNotes.join("\n").replaceAll("; ", "\n")] as [string, string]] : []),
          ["Received on", formatDate(document.payment.received_on)],
          ["Payment mode", document.payment.mode ? paymentModeLabels[document.payment.mode] : null],
          ...(document.payment.bank_name ? [["Bank", document.payment.bank_name] as [string, string]] : []),
          ...(document.payment.instrument_no ? [["Instrument no.", document.payment.instrument_no] as [string, string]] : []),
          ...(document.payment.instrument_date ? [["Instrument date", formatDate(document.payment.instrument_date)] as [string, string]] : []),
          ["Status", document.payment.status === "reversed" ? "Reversed"
            : document.payment.instrument_status === "bounced" ? "Bounced"
            : document.payment.instrument_status === "pending" ? "Pending clearance" : "Cleared"],
        ]} />}

        {"activity" in document && <RentalStatement document={document} lease={lease} compact={compact} />}
      </DocPage>
    </Document>
  );
}
