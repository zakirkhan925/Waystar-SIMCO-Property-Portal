alter table public.leases
  add column commission_type text not null default 'percent' check (commission_type in ('percent', 'fixed')),
  add column commission_amount numeric(14,2),
  add constraint leases_commission_amount check (
    (commission_type = 'fixed' and commission_amount is not null and commission_amount >= 0)
    or (commission_type = 'percent' and commission_amount is null)
  );

create or replace view public.v_rent_payment_totals with (security_invoker = true) as
with collected as (
  select p.*, l.project_id,
         coalesce(p.cleared_on, p.received_on) as effective_date,
         case when private.payment_is_cleared(p.status, p.instrument_status)
           then p.amount - coalesce(a.penalty, 0) else 0 end as rent_collected,
         case when private.payment_is_cleared(p.status, p.instrument_status)
           then coalesce(a.penalty, 0) else 0 end as penalties_collected
  from public.rent_payments p
  join public.leases l on l.id = p.lease_id
  left join lateral (
    select sum(amount) as penalty from public.rent_payment_allocations
    where rent_payment_id = p.id and component = 'late_fee'
  ) a on true
)
select p.*, case when l.commission_type = 'fixed' then
         least(p.rent_collected, greatest(0, l.commission_amount - coalesce(
           sum(p.rent_collected) over (
             partition by p.lease_id order by p.effective_date, p.receipt_no
             rows between unbounded preceding and 1 preceding
           ), 0)))
       else round(p.rent_collected * l.commission_pct / 100, 2) end as commission_earned
from collected p
join public.leases l on l.id = p.lease_id;

create or replace view public.v_lease_ledger with (security_invoker = true) as
select l.id as lease_id, l.project_id,
       coalesce(i.rent_billed, 0) as rent_billed,
       coalesce(p.rent_collected, 0) as rent_collected,
       coalesce(p.penalties_collected, 0) as penalties_collected,
       coalesce(p.pending_clearance, 0) as pending_clearance,
       coalesce(i.outstanding, 0) as outstanding,
       coalesce(i.overdue, 0) as overdue,
       coalesce(d.held, 0) as deposit_held,
       coalesce(p.commission_earned, 0) as commission_earned,
       coalesce(o.paid_out, 0) as paid_out,
       coalesce(p.rent_collected, 0) - coalesce(p.commission_earned, 0) + coalesce(d.held, 0) - coalesce(o.paid_out, 0) as owed_to_landlord
from public.leases l
left join lateral (
  select sum(rent_amount) as rent_billed, sum(outstanding) as outstanding,
         sum(outstanding) filter (where days_overdue > 0) as overdue
  from public.v_rent_invoice_balances where lease_id = l.id
) i on true
left join lateral (
  select sum(rent_collected) as rent_collected, sum(commission_earned) as commission_earned,
         sum(penalties_collected) as penalties_collected,
         sum(amount) filter (where status = 'valid' and instrument_status = 'pending') as pending_clearance
  from public.v_rent_payment_totals where lease_id = l.id
) p on true
left join lateral (
  select sum(case when type = 'refunded' then -amount else amount end) as held
  from public.deposit_transactions where lease_id = l.id
) d on true
left join lateral (
  select sum(amount) as paid_out from public.owner_payouts where lease_id = l.id and status = 'valid'
) o on true;

create or replace function private.refresh_rent_ledger(p_lease uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_payment record;
  v_invoice record;
  v_left numeric;
  v_take numeric;
  v_component text;
  v_total record;
begin
  delete from public.rent_payment_allocations a using public.rent_payments p
  where a.rent_payment_id = p.id and p.lease_id = p_lease;

  for v_payment in
    select * from public.rent_payments
    where lease_id = p_lease and private.payment_is_cleared(status, instrument_status)
    order by coalesce(cleared_on, received_on), receipt_no
  loop
    v_left := v_payment.amount;
    for v_invoice in
      select i.id,
        i.rent_amount - coalesce(sum(a.amount) filter (where a.component = 'rent'), 0) as rent,
        i.late_fee - i.waived_amount - coalesce(sum(a.amount) filter (where a.component = 'late_fee'), 0) as late_fee
      from public.rent_invoices i
      left join public.rent_payment_allocations a on a.rent_invoice_id = i.id
      where i.lease_id = p_lease
      group by i.id
      having i.amount_due > coalesce(sum(a.amount), 0)
      order by i.period
    loop
      foreach v_component in array array['rent', 'late_fee'] loop
        v_take := least(v_left, case when v_component = 'rent' then v_invoice.rent else v_invoice.late_fee end);
        if v_take > 0 then
          insert into public.rent_payment_allocations (rent_payment_id, rent_invoice_id, component, amount)
          values (v_payment.id, v_invoice.id, v_component, v_take);
          v_left := v_left - v_take;
        end if;
      end loop;
      exit when v_left = 0;
    end loop;
  end loop;

  select * into v_total from public.v_lease_ledger where lease_id = p_lease;
  insert into public.commissions (project_id, lease_id, agent_id, dealer_id, rate_pct, base_amount, amount, earned_amount)
  select project_id, id, agent_id, dealer_id, commission_pct, v_total.rent_billed,
         case when commission_type = 'fixed' then commission_amount
              else round(v_total.rent_billed * commission_pct / 100, 2) end,
         v_total.commission_earned
  from public.leases where id = p_lease
  on conflict (lease_id) where lease_id is not null do update set
    agent_id = excluded.agent_id, dealer_id = excluded.dealer_id, rate_pct = excluded.rate_pct,
    base_amount = excluded.base_amount, amount = excluded.amount, earned_amount = excluded.earned_amount;
end $$;

create or replace function private.insert_lease(p jsonb, p_renewed_from uuid) returns public.leases
language plpgsql security definer set search_path = '' as $$
declare
  v_unit public.units;
  v_lease public.leases;
  v_settings public.company_settings;
  v_landlord uuid := nullif(p->>'landlord_client_id', '')::uuid;
  v_tenant uuid := nullif(p->>'tenant_client_id', '')::uuid;
  v_start date := (p->>'start_date')::date;
  v_end date := (p->>'end_date')::date;
  v_rent numeric(14,2) := (p->>'monthly_rent')::numeric;
begin
  if not private.has_role('super_admin','manager') then
    raise exception 'Only Managers can create leases' using errcode = '42501';
  end if;
  select * into v_unit from public.units where id = (p->>'unit_id')::uuid and deleted_at is null for update;
  if v_unit.id is null or not private.can_access_project(v_unit.project_id) then
    raise exception 'Unit not found or access denied' using errcode = '42501';
  end if;
  if exists (select 1 from public.leases where unit_id = v_unit.id and status = 'active') then
    raise exception 'This unit already has an active lease';
  end if;
  if v_unit.status not in ('available', 'on_hold', 'sold') then
    raise exception 'A % unit cannot be leased', v_unit.status;
  end if;
  if v_unit.status = 'sold' then
    if not exists (select 1 from public.unit_ownerships
                   where unit_id = v_unit.id and client_id = v_landlord and valid_to is null) then
      raise exception 'Choose a current owner as landlord for this sold unit';
    end if;
  elsif v_landlord is not null then
    raise exception 'SIMCO must be the landlord for an unsold unit';
  end if;
  if not exists (select 1 from public.clients where id = v_tenant and deleted_at is null) then
    raise exception 'Choose a tenant';
  end if;
  if v_start is null or v_end is null or v_end < v_start then
    raise exception 'Enter a valid lease start and end date';
  end if;
  if v_rent is null or v_rent < 1 then
    raise exception 'Monthly rent must be at least one rupee';
  end if;

  select * into v_settings from public.company_settings limit 1;
  insert into public.leases (
    unit_id, project_id, agreement_no, landlord_client_id, tenant_client_id, start_date, end_date,
    monthly_rent, current_rent, security_deposit, increment_pct, rent_due_day, commission_pct,
    commission_type, commission_amount, agent_id, dealer_id, renewed_from_id, notes)
  values (
    v_unit.id, v_unit.project_id, private.next_doc_no(v_unit.project_id, 'LSE'),
    v_landlord, v_tenant, v_start, v_end, v_rent, round(v_rent, 0),
    coalesce((p->>'security_deposit')::numeric, 0),
    coalesce((p->>'increment_pct')::numeric, v_settings.default_rent_increment_pct, 10),
    coalesce((p->>'rent_due_day')::smallint, 1),
    coalesce((p->>'commission_pct')::numeric, v_settings.default_lease_commission_pct, 5),
    coalesce(p->>'commission_type', 'percent'), (p->>'commission_amount')::numeric,
    nullif(p->>'agent_id', '')::uuid, nullif(p->>'dealer_id', '')::uuid, p_renewed_from, nullif(p->>'notes', ''))
  returning * into v_lease;
  insert into public.lease_events (lease_id, type, event_date)
  values (v_lease.id, 'created', private.today_pk());
  perform private.generate_rent_invoices(v_lease.id, private.today_pk());
  if v_start > private.today_pk() then
    perform private.refresh_rent_ledger(v_lease.id);
  end if;
  if v_lease.end_date < private.today_pk() then
    update public.leases set status = 'expired' where id = v_lease.id;
    insert into public.lease_events (lease_id, type, event_date)
    values (v_lease.id, 'expired', v_lease.end_date);
  end if;
  perform private.refresh_unit_status(v_unit.id);
  return (select l from public.leases l where id = v_lease.id);
end $$;

create or replace function public.renew_lease(p jsonb) returns public.leases
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := (p->>'lease_id')::uuid;
  v_old public.leases;
  v_new public.leases;
  v_start date := (p->>'start_date')::date;
begin
  perform 1 from public.units where id = (select unit_id from public.leases where id = v_id) for update;
  v_old := private.lock_lease(v_id, true);
  if v_old.status not in ('active','expired') then raise exception 'Only active or expired leases can be renewed'; end if;
  if v_start is null or v_start <= v_old.end_date then
    raise exception 'The renewal must start after the previous lease ends';
  end if;
  -- TODO(owner): confirm how to schedule renewals before the current term expires.
  if v_old.end_date >= private.today_pk() then
    raise exception 'Renew the lease after its current term ends';
  end if;
  perform private.generate_rent_invoices(v_id, v_old.end_date);
  update public.leases set status = 'renewed' where id = v_id;
  perform private.refresh_unit_status(v_old.unit_id);
  v_new := private.insert_lease(to_jsonb(v_old) || p || jsonb_build_object(
    'unit_id', v_old.unit_id, 'commission_type', coalesce(p->>'commission_type', 'percent'),
    'commission_amount', p->'commission_amount'), v_id);
  insert into public.lease_events (lease_id, type, event_date, details)
  values (v_id, 'renewed', private.today_pk(), v_new.agreement_no);
  return v_new;
end $$;

create or replace function public.terminate_lease(p_lease uuid, p_date date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_lease public.leases;
begin
  perform 1 from public.units where id = (select unit_id from public.leases where id = p_lease) for update;
  v_lease := private.lock_lease(p_lease, true);
  if v_lease.status <> 'active' then raise exception 'Only an active lease can be terminated'; end if;
  if v_lease.start_date > private.today_pk() then
    if p_date is distinct from v_lease.start_date then
      raise exception 'Cancel a future lease using its start date';
    end if;
    if exists (
      select 1 from public.rent_invoices i where i.lease_id = p_lease
        and (i.late_fee > 0 or exists (
          select 1 from public.rent_payment_allocations a where a.rent_invoice_id = i.id))
    ) then
      raise exception 'A lease with allocated payments or penalties cannot be cancelled';
    end if;
  else
    if p_date is null or p_date not between v_lease.start_date and least(v_lease.end_date, private.today_pk()) then
      raise exception 'Enter a termination date within the lease term and no later than today';
    end if;
    -- TODO(owner): decide how to handle invoices already issued after a backdated termination.
    if exists (select 1 from public.rent_invoices where lease_id = p_lease and period > p_date) then
      raise exception 'This lease already has invoices for later months';
    end if;
    perform private.generate_rent_invoices(p_lease, p_date);
  end if;
  p_reason := private.rental_reason(p_reason);
  update public.leases set status = 'terminated', terminated_on = p_date, termination_reason = p_reason
  where id = p_lease;
  insert into public.lease_events (lease_id, type, event_date, details)
  values (p_lease, 'terminated', p_date, p_reason);
  perform private.refresh_unit_status(v_lease.unit_id);
end $$;

create function public.update_lease(p_lease uuid, p jsonb, p_reason text) returns public.leases
language plpgsql security definer set search_path = '' as $$
declare
  v_old public.leases;
  v_new public.leases;
  v_first date;
  v_last date;
  v_through date;
  v_year int;
begin
  perform 1 from public.units where id = (select unit_id from public.leases where id = p_lease) for update;
  v_old := private.lock_lease(p_lease, true);
  if v_old.status <> 'active' then raise exception 'Only an active lease can be edited'; end if;
  perform private.rental_reason(p_reason);
  if p ? 'unit_id' then raise exception 'Terminate this lease and create a new lease to change the unit'; end if;

  v_new := jsonb_populate_record(v_old, p || jsonb_build_object(
    'landlord_client_id', case when p ? 'landlord_client_id' then nullif(p->>'landlord_client_id', '')::uuid else v_old.landlord_client_id end,
    'agent_id', case when p ? 'agent_id' then nullif(p->>'agent_id', '')::uuid else v_old.agent_id end,
    'dealer_id', case when p ? 'dealer_id' then nullif(p->>'dealer_id', '')::uuid else v_old.dealer_id end,
    'notes', case when p ? 'notes' then nullif(p->>'notes', '') else v_old.notes end
  ));
  if not exists (select 1 from public.clients where id = v_new.tenant_client_id and deleted_at is null) then
    raise exception 'Choose a tenant';
  end if;
  if v_new.start_date is null or v_new.end_date is null or v_new.end_date < v_new.start_date then
    raise exception 'Enter a valid lease start and end date';
  end if;
  if v_new.end_date < private.today_pk() then
    raise exception 'The end date cannot be before today. Terminate the lease instead';
  end if;
  if v_new.monthly_rent is null or v_new.monthly_rent < 1 then
    raise exception 'Monthly rent must be at least one rupee';
  end if;
  if exists (select 1 from public.unit_ownerships where unit_id = v_old.unit_id and valid_to is null) then
    if not exists (select 1 from public.unit_ownerships where unit_id = v_old.unit_id
      and valid_to is null and client_id = v_new.landlord_client_id) then
      raise exception 'Choose a current owner as landlord';
    end if;
  elsif v_new.landlord_client_id is not null then
    raise exception 'SIMCO must be the landlord for a unit without a current owner';
  end if;

  v_first := date_trunc('month', v_new.start_date)::date;
  v_last := date_trunc('month', v_new.end_date)::date;
  if exists (
    select 1 from public.rent_invoices i
    where i.lease_id = p_lease and i.period not between v_first and v_last
      and (i.late_fee > 0 or exists (
        select 1 from public.issued_documents d where d.rent_invoice_id = i.id))
  ) then
    raise exception 'The new term would remove a rent bill with a penalty or an issued copy';
  end if;

  update public.leases set
    tenant_client_id = v_new.tenant_client_id, landlord_client_id = v_new.landlord_client_id,
    start_date = v_new.start_date, end_date = v_new.end_date, monthly_rent = v_new.monthly_rent,
    rent_due_day = v_new.rent_due_day, increment_pct = v_new.increment_pct,
    commission_type = v_new.commission_type, commission_pct = v_new.commission_pct,
    commission_amount = v_new.commission_amount, security_deposit = v_new.security_deposit,
    agent_id = v_new.agent_id, dealer_id = v_new.dealer_id, notes = v_new.notes
  where id = p_lease;

  delete from public.rent_payment_allocations a using public.rent_invoices i
  where a.rent_invoice_id = i.id and i.lease_id = p_lease and i.period not between v_first and v_last;
  delete from public.rent_invoices where lease_id = p_lease and period not between v_first and v_last;

  update public.rent_invoices set
    rent_amount = round(v_new.monthly_rent * power(1 + v_new.increment_pct / 100,
      extract(year from age(period, v_first))::int), 0),
    due_date = period + (v_new.rent_due_day - 1)
  where lease_id = p_lease;

  delete from public.lease_events where lease_id = p_lease and type = 'rent_increased';
  select greatest(private.today_pk(), max(period)) into v_through
    from public.rent_invoices where lease_id = p_lease;
  perform private.generate_rent_invoices(p_lease, v_through);
  v_year := greatest(0, extract(year from age(
    date_trunc('month', least(v_through, v_new.end_date))::date, v_first))::int);
  update public.leases set
    current_rent = round(v_new.monthly_rent * power(1 + v_new.increment_pct / 100, v_year), 0)
  where id = p_lease returning * into v_new;
  perform private.refresh_rent_ledger(p_lease);
  return v_new;
end $$;

revoke execute on function public.update_lease(uuid, jsonb, text) from public, anon;
grant execute on function public.update_lease(uuid, jsonb, text) to authenticated;
