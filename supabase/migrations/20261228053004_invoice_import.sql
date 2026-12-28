-- Electronic invoices are metadata on the original ledger rows. Both tables
-- keep their existing owner RLS policies. No elevated function privileges.
alter table public.transactions add column if not exists invoice_data jsonb;
alter table public.user_settings add column if not exists last_invoice_import jsonb;
alter table public.transactions
  drop constraint if exists transactions_payment_method_check,
  add constraint transactions_payment_method_check check (
    payment_method in ('cash', 'credit_card') or
    (payment_method = 'unknown' and account_id is null and credit_card_id is null)
  );
create unique index if not exists transactions_invoice_key_idx
  on public.transactions (user_id, (invoice_data->>'key')) where invoice_data is not null;
create index if not exists transactions_invoice_number_idx
  on public.transactions (user_id, (invoice_data->>'number')) where invoice_data is not null;

create or replace function public.import_invoices(p_operations jsonb, p_report jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  op jsonb;
  doc jsonb;
  action_name text;
  old_row public.transactions%rowtype;
  cycle uuid;
  invoice_date date;
  net numeric;
  added int := 0;
  changed int := 0;
  linked int := 0;
  result jsonb;
begin
  if owner_id is null or jsonb_typeof(p_operations) is distinct from 'array'
    or jsonb_typeof(p_report) is distinct from 'object' then
    raise exception 'Invalid invoice request';
  end if;
  -- Serialize per account and reject stale previews, including competing links.
  perform 1 from public.user_settings where user_id = owner_id for update;
  if not found then raise exception 'Missing settings'; end if;
  for op in select value from jsonb_array_elements(p_operations) loop
    doc := op->'invoice';
    action_name := op->>'action';
    invoice_date := (doc->>'date')::date;
    net := (doc->>'amount')::numeric;
    if not coalesce(
      doc->>'number' ~ '^[A-Z]{2}[0-9]{8}$' and doc->>'sellerId' ~ '^[0-9]{8}$'
      and doc->>'key' = (doc->>'number') || '|' || invoice_date::text || '|' || (doc->>'sellerId')
      and (doc->>'stamp')::timestamp is not null
      and doc->>'stamp' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$'
      and net >= 0 and trunc(net) = net and jsonb_array_length(doc->'items') > 0
      and (case when (doc->>'voided')::boolean then net = 0 else
        net <= (select sum((i->>'amount')::numeric) from jsonb_array_elements(doc->'items') i) end), false)
    then raise exception 'Invalid invoice'; end if;

    if action_name in ('insert','link') and exists (
      select 1 from public.transactions where user_id = owner_id and invoice_data is not null
        and invoice_data->>'number' = doc->>'number'
    ) then raise exception 'Invoice already recorded'; end if;
    if action_name = 'insert' then
      select id into cycle from public.budget_cycles
        where user_id = owner_id and start_date <= invoice_date and expected_pay_date >= invoice_date
        order by start_date desc, is_closed asc limit 1;
      if cycle is null then
        -- A first import can predate the first cycle. Keep its real posting
        -- date for history and exclude it from the current period summary.
        select id into cycle from public.budget_cycles
          where user_id = owner_id and not is_closed order by start_date desc limit 1;
      end if;
      insert into public.transactions
        (user_id, cycle_id, kind, date, title, amount, gross_amount, payment_method, invoice_data)
      values (owner_id, cycle, 'expense', invoice_date, coalesce(nullif(doc->>'note',''),nullif(doc->>'seller',''),'電子發票'),
        net, net, 'unknown', doc);
      added := added + 1;
      continue;
    end if;

    select * into old_row from public.transactions
      where user_id = owner_id and id = (op->>'id')::uuid for update;
    if not found or old_row.updated_at is distinct from (op->>'expected')::timestamptz then
      raise exception 'Ledger changed since preview';
    end if;
    if action_name = 'link' then
      if old_row.invoice_data is not null or old_row.kind not in ('expense','advance','installment')
        or old_row.gross_amount <> net or abs(old_row.date - invoice_date) > 3 then
        raise exception 'Invalid manual match';
      end if;
      update public.transactions set invoice_data = doc where id = old_row.id;
      linked := linked + 1;
    elsif action_name in ('update','touch') then
      if old_row.invoice_data->>'key' is distinct from doc->>'key'
        or (old_row.invoice_data->>'stamp')::timestamp >= (doc->>'stamp')::timestamp
        or ((old_row.invoice_data->>'voided')::boolean and not (doc->>'voided')::boolean) then
        raise exception 'Stale invoice';
      end if;
      if action_name = 'touch' then
        update public.transactions set invoice_data = jsonb_set(invoice_data, '{stamp}', doc->'stamp')
          where id = old_row.id;
        continue;
      end if;
      if old_row.kind <> 'expense' or old_row.gross_amount <> (old_row.invoice_data->>'amount')::numeric then
        -- Do not rewrite shared costs, installment schedules or manual overrides.
        update public.transactions set invoice_data = doc where id = old_row.id;
      else
        update public.transactions set invoice_data = doc, amount = net, gross_amount = net,
          title = case when old_row.invoice_data->>'linked' = 'false'
                        and old_row.title = old_row.invoice_data->>'note'
                       then coalesce(nullif(doc->>'note',''), old_row.title)
                       else old_row.title end
          where id = old_row.id;
        if net <> old_row.amount then
          if net = 0 then
            delete from public.credit_card_charges where user_id = owner_id and transaction_id = old_row.id
              and source_type = 'general' and status = 'pending';
          elsif old_row.amount = 0 and old_row.credit_card_id is not null then
            raise exception 'Review credit card charge first';
          else
            update public.credit_card_charges set amount = net where user_id = owner_id
              and transaction_id = old_row.id and source_type = 'general' and status = 'pending';
          end if;
        end if;
      end if;
      changed := changed + 1;
    else raise exception 'Invalid invoice action';
    end if;
  end loop;
  result := p_report || jsonb_build_object('at', now(), 'added', added, 'changed', changed, 'linked', linked);
  update public.user_settings set last_invoice_import = result where user_id = owner_id;
  return result;
end $$;

revoke all on function public.import_invoices(jsonb, jsonb) from public, anon;
grant execute on function public.import_invoices(jsonb, jsonb) to authenticated;
