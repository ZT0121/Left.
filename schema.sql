create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  default_mother_support numeric(12, 0) not null default 20000 check (default_mother_support >= 0),
  default_minimum_savings numeric(12, 0) not null default 5000 check (default_minimum_savings >= 0),
  last_salary numeric(12, 0) check (last_salary >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.budget_cycles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  start_date date not null,
  expected_pay_date date not null,
  salary_income numeric(12, 0) not null check (salary_income >= 0),
  mother_support numeric(12, 0) not null default 20000 check (mother_support >= 0),
  minimum_savings numeric(12, 0) not null default 5000 check (minimum_savings >= 0),
  is_closed boolean not null default false,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (expected_pay_date >= start_date)
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cycle_id uuid not null references public.budget_cycles(id) on delete cascade,
  kind text not null check (kind in ('expense', 'advance')),
  date date not null,
  title text not null default '一般支出',
  amount numeric(12, 0) not null check (amount >= 0),
  gross_amount numeric(12, 0) not null check (gross_amount >= amount),
  participant_count integer check (participant_count is null or participant_count > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.reimbursements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cycle_id uuid not null references public.budget_cycles(id) on delete cascade,
  transaction_id uuid references public.transactions(id) on delete cascade,
  title text not null default '待收款',
  amount numeric(12, 0) not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending', 'received')),
  received_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  closing_day integer not null check (closing_day between 1 and 31),
  payment_day integer not null check (payment_day between 1 and 31),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  type text not null default 'bank' check (type in ('bank', 'wallet', 'cash', 'other')),
  opening_balance numeric(12, 0) not null default 0 check (opening_balance >= 0),
  balance_date date not null default current_date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- NULL means manual payment. Changing the default never rewrites paid bills.
alter table public.credit_cards
  add column if not exists autopay_account_id uuid references public.accounts(id) on delete set null;

create table if not exists public.account_transfers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cycle_id uuid not null references public.budget_cycles(id) on delete cascade,
  from_account_id uuid not null references public.accounts(id) on delete cascade,
  to_account_id uuid not null references public.accounts(id) on delete cascade,
  date date not null,
  title text not null default '轉帳／儲值',
  amount numeric(12, 0) not null check (amount > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_account_id <> to_account_id)
);

create table if not exists public.income_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cycle_id uuid not null references public.budget_cycles(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete set null,
  date date not null,
  title text not null,
  income_type text not null default 'other' check (income_type in ('salary', 'mother', 'other')),
  amount numeric(12, 0) not null check (amount > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.monthly_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  amount numeric(12, 0) not null check (amount > 0),
  billing_cycle text not null default 'monthly' check (billing_cycle in ('monthly', 'quarterly', 'yearly')),
  charge_month integer check (charge_month is null or charge_month between 1 and 12),
  charge_day integer not null check (charge_day between 1 and 31),
  payment_method text not null default 'cash' check (payment_method in ('cash', 'credit_card')),
  credit_card_id uuid references public.credit_cards(id) on delete set null,
  account_id uuid references public.accounts(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (payment_method = 'credit_card' and credit_card_id is not null and account_id is null)
    or (payment_method = 'cash' and credit_card_id is null)
  ),
  check (
    (billing_cycle = 'monthly' and charge_month is null)
    or (billing_cycle in ('quarterly', 'yearly') and charge_month is not null)
  )
);

alter table public.monthly_subscriptions
  add column if not exists billing_cycle text not null default 'monthly'
    check (billing_cycle in ('monthly', 'quarterly', 'yearly')),
  add column if not exists charge_month integer
    check (charge_month is null or charge_month between 1 and 12);

-- Allow quarterly subscriptions on both existing and new installations.
do $$
declare constraint_row record;
begin
  for constraint_row in
    select conname from pg_constraint
    where conrelid = 'public.monthly_subscriptions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%billing_cycle%'
  loop
    execute format('alter table public.monthly_subscriptions drop constraint %I', constraint_row.conname);
  end loop;
end $$;
alter table public.monthly_subscriptions
  add constraint monthly_subscriptions_billing_cycle_check
    check (billing_cycle in ('monthly', 'quarterly', 'yearly')),
  add constraint monthly_subscriptions_billing_month_check
    check ((billing_cycle = 'monthly' and charge_month is null)
      or (billing_cycle in ('quarterly', 'yearly') and charge_month is not null));

create table if not exists public.installment_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  card_id uuid not null references public.credit_cards(id) on delete cascade,
  title text not null,
  purchase_date date not null,
  total_amount numeric(12, 0) not null check (total_amount > 0),
  installment_count integer not null check (installment_count > 0),
  first_due_date date not null,
  fee_total numeric(12, 0) not null default 0 check (fee_total >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_card_charges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cycle_id uuid not null references public.budget_cycles(id) on delete cascade,
  card_id uuid not null references public.credit_cards(id) on delete cascade,
  transaction_id uuid references public.transactions(id) on delete set null,
  installment_plan_id uuid references public.installment_plans(id) on delete cascade,
  installment_number integer check (installment_number is null or installment_number > 0),
  source_type text not null check (source_type in ('general', 'advance', 'installment', 'opening_bill', 'fee')),
  title text not null,
  charge_date date not null,
  due_date date,
  amount numeric(12, 0) not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending', 'paid')),
  paid_at date,
  payment_account_id uuid references public.accounts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (installment_plan_id, installment_number)
);

alter table public.credit_card_charges
  add column if not exists payment_account_id uuid references public.accounts(id) on delete set null;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subscription_id uuid not null references public.push_subscriptions(id) on delete cascade,
  reminder_key text not null,
  sent_at timestamptz not null default now(),
  unique (subscription_id, reminder_key)
);

create table if not exists public.email_transaction_candidates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cycle_id uuid not null references public.budget_cycles(id) on delete cascade,
  card_id uuid references public.credit_cards(id) on delete set null,
  candidate_key text not null,
  candidate_kind text not null default 'purchase' check (candidate_kind in ('purchase', 'statement')),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'skipped', 'duplicate')),
  source_type text not null default 'manual_email' check (source_type in ('email', 'manual_email')),
  source_count integer not null default 1 check (source_count > 0),
  source_refs jsonb not null default '[]'::jsonb,
  occurred_at date not null,
  due_date date,
  merchant text not null,
  amount numeric(12, 0) not null check (amount > 0),
  currency text not null default 'TWD',
  raw_subject text,
  raw_excerpt text,
  duplicate_of uuid references public.email_transaction_candidates(id) on delete set null,
  matched_transaction_id uuid references public.transactions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, candidate_key)
);

alter table public.email_transaction_candidates
  add column if not exists candidate_kind text not null default 'purchase',
  add column if not exists due_date date;

notify pgrst, 'reload schema';

create table if not exists public.gmail_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  gmail_email text,
  refresh_token text not null,
  scope text,
  connected_at timestamptz not null default now(),
  last_sync_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.gmail_oauth_states (
  state text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  redirect_to text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.push_config (
  singleton boolean primary key default true check (singleton),
  vapid_public_key text not null,
  vapid_private_key text not null,
  cron_secret text not null,
  updated_at timestamptz not null default now()
);

alter table public.transactions
  add column if not exists payment_method text not null default 'cash'
    check (payment_method in ('cash', 'credit_card')),
  add column if not exists credit_card_id uuid references public.credit_cards(id) on delete set null,
  add column if not exists account_id uuid references public.accounts(id) on delete set null,
  add column if not exists installment_plan_id uuid references public.installment_plans(id) on delete set null;

alter table public.accounts
  add column if not exists balance_date date;

update public.accounts
set balance_date = created_at::date
where balance_date is null;

alter table public.accounts
  alter column balance_date set default current_date,
  alter column balance_date set not null;

do $$
begin
  if exists (
    select 1
    from information_schema.table_constraints
    where constraint_schema = 'public'
      and table_name = 'transactions'
      and constraint_name = 'transactions_kind_check'
  ) then
    alter table public.transactions drop constraint transactions_kind_check;
  end if;
end;
$$;

alter table public.transactions
  add constraint transactions_kind_check
  check (kind in ('expense', 'advance', 'installment', 'opening_card_bill', 'card_fee'));

create index if not exists budget_cycles_user_id_idx on public.budget_cycles(user_id);
create index if not exists budget_cycles_active_idx on public.budget_cycles(user_id, is_closed, start_date desc);
create unique index if not exists budget_cycles_one_active_per_user_idx
on public.budget_cycles(user_id)
where is_closed = false;
create index if not exists transactions_user_cycle_idx on public.transactions(user_id, cycle_id, date desc);
create index if not exists reimbursements_user_cycle_idx on public.reimbursements(user_id, cycle_id, status);
create index if not exists credit_cards_user_idx on public.credit_cards(user_id, is_active, name);
create index if not exists accounts_user_idx on public.accounts(user_id, is_active, name);
create index if not exists account_transfers_user_cycle_idx on public.account_transfers(user_id, cycle_id, date desc);
create index if not exists income_records_user_cycle_idx on public.income_records(user_id, cycle_id, date desc);
create index if not exists monthly_subscriptions_user_idx on public.monthly_subscriptions(user_id, is_active, charge_day);
create index if not exists installment_plans_user_card_idx on public.installment_plans(user_id, card_id, is_active);
create index if not exists credit_card_charges_user_cycle_idx on public.credit_card_charges(user_id, cycle_id, status, due_date);
create index if not exists credit_card_charges_card_idx on public.credit_card_charges(user_id, card_id, due_date);
create index if not exists credit_cards_autopay_account_idx
  on public.credit_cards(autopay_account_id) where autopay_account_id is not null;
create index if not exists credit_card_charges_payment_account_idx
  on public.credit_card_charges(payment_account_id) where payment_account_id is not null;
create index if not exists email_transaction_candidates_user_cycle_idx on public.email_transaction_candidates(user_id, cycle_id, status, occurred_at desc);
create index if not exists email_transaction_candidates_card_idx on public.email_transaction_candidates(user_id, card_id, amount, occurred_at);
create index if not exists gmail_oauth_states_user_idx on public.gmail_oauth_states(user_id, created_at desc);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);
create index if not exists notification_deliveries_user_idx on public.notification_deliveries(user_id, sent_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists set_push_subscriptions_updated_at on public.push_subscriptions;
create trigger set_push_subscriptions_updated_at
before update on public.push_subscriptions
for each row execute function public.set_updated_at();

drop trigger if exists set_push_config_updated_at on public.push_config;
create trigger set_push_config_updated_at
before update on public.push_config
for each row execute function public.set_updated_at();

drop trigger if exists set_user_settings_updated_at on public.user_settings;
create trigger set_user_settings_updated_at
before update on public.user_settings
for each row execute function public.set_updated_at();

drop trigger if exists set_budget_cycles_updated_at on public.budget_cycles;
create trigger set_budget_cycles_updated_at
before update on public.budget_cycles
for each row execute function public.set_updated_at();

drop trigger if exists set_transactions_updated_at on public.transactions;
create trigger set_transactions_updated_at
before update on public.transactions
for each row execute function public.set_updated_at();

drop trigger if exists set_reimbursements_updated_at on public.reimbursements;
create trigger set_reimbursements_updated_at
before update on public.reimbursements
for each row execute function public.set_updated_at();

drop trigger if exists set_credit_cards_updated_at on public.credit_cards;
create trigger set_credit_cards_updated_at
before update on public.credit_cards
for each row execute function public.set_updated_at();

drop trigger if exists set_accounts_updated_at on public.accounts;
create trigger set_accounts_updated_at
before update on public.accounts
for each row execute function public.set_updated_at();

drop trigger if exists set_account_transfers_updated_at on public.account_transfers;
create trigger set_account_transfers_updated_at
before update on public.account_transfers
for each row execute function public.set_updated_at();

drop trigger if exists set_income_records_updated_at on public.income_records;
create trigger set_income_records_updated_at
before update on public.income_records
for each row execute function public.set_updated_at();

drop trigger if exists set_monthly_subscriptions_updated_at on public.monthly_subscriptions;
create trigger set_monthly_subscriptions_updated_at
before update on public.monthly_subscriptions
for each row execute function public.set_updated_at();

drop trigger if exists set_installment_plans_updated_at on public.installment_plans;
create trigger set_installment_plans_updated_at
before update on public.installment_plans
for each row execute function public.set_updated_at();

drop trigger if exists set_credit_card_charges_updated_at on public.credit_card_charges;
create trigger set_credit_card_charges_updated_at
before update on public.credit_card_charges
for each row execute function public.set_updated_at();

drop trigger if exists set_email_transaction_candidates_updated_at on public.email_transaction_candidates;
create trigger set_email_transaction_candidates_updated_at
before update on public.email_transaction_candidates
for each row execute function public.set_updated_at();

drop trigger if exists set_gmail_connections_updated_at on public.gmail_connections;
create trigger set_gmail_connections_updated_at
before update on public.gmail_connections
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.budget_cycles enable row level security;
alter table public.transactions enable row level security;
alter table public.reimbursements enable row level security;
alter table public.credit_cards enable row level security;
alter table public.accounts enable row level security;
alter table public.account_transfers enable row level security;
alter table public.income_records enable row level security;
alter table public.monthly_subscriptions enable row level security;
alter table public.installment_plans enable row level security;
alter table public.credit_card_charges enable row level security;
alter table public.email_transaction_candidates enable row level security;
alter table public.gmail_connections enable row level security;
alter table public.gmail_oauth_states enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_deliveries enable row level security;
alter table public.push_config enable row level security;

drop policy if exists "No client access to push config" on public.push_config;
create policy "No client access to push config"
on public.push_config for all
to anon, authenticated
using (false)
with check (false);

drop policy if exists "Users can read their profile" on public.profiles;
create policy "Users can read their profile"
on public.profiles for select
to authenticated
using ((select auth.uid()) = id);

drop policy if exists "Users can insert their profile" on public.profiles;
create policy "Users can insert their profile"
on public.profiles for insert
to authenticated
with check ((select auth.uid()) = id);

drop policy if exists "Users can update their profile" on public.profiles;
create policy "Users can update their profile"
on public.profiles for update
to authenticated
using ((select auth.uid()) = id)
with check ((select auth.uid()) = id);

drop policy if exists "Users can delete their profile" on public.profiles;
create policy "Users can delete their profile"
on public.profiles for delete
to authenticated
using ((select auth.uid()) = id);

drop policy if exists "Users can read their settings" on public.user_settings;
create policy "Users can read their settings"
on public.user_settings for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their settings" on public.user_settings;
create policy "Users can insert their settings"
on public.user_settings for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their settings" on public.user_settings;
create policy "Users can update their settings"
on public.user_settings for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their settings" on public.user_settings;
create policy "Users can delete their settings"
on public.user_settings for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their cycles" on public.budget_cycles;
create policy "Users can read their cycles"
on public.budget_cycles for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their cycles" on public.budget_cycles;
create policy "Users can insert their cycles"
on public.budget_cycles for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their cycles" on public.budget_cycles;
create policy "Users can update their cycles"
on public.budget_cycles for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their cycles" on public.budget_cycles;
create policy "Users can delete their cycles"
on public.budget_cycles for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their transactions" on public.transactions;
create policy "Users can read their transactions"
on public.transactions for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their transactions" on public.transactions;
create policy "Users can insert their transactions"
on public.transactions for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    credit_card_id is null
    or exists (
      select 1
      from public.credit_cards
      where credit_cards.id = credit_card_id
        and credit_cards.user_id = (select auth.uid())
    )
  )
  and (
    account_id is null
    or exists (
      select 1
      from public.accounts
      where accounts.id = account_id
        and accounts.user_id = (select auth.uid())
    )
  )
  and (
    installment_plan_id is null
    or exists (
      select 1
      from public.installment_plans
      where installment_plans.id = installment_plan_id
        and installment_plans.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can update their transactions" on public.transactions;
create policy "Users can update their transactions"
on public.transactions for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    credit_card_id is null
    or exists (
      select 1
      from public.credit_cards
      where credit_cards.id = credit_card_id
        and credit_cards.user_id = (select auth.uid())
    )
  )
  and (
    account_id is null
    or exists (
      select 1
      from public.accounts
      where accounts.id = account_id
        and accounts.user_id = (select auth.uid())
    )
  )
  and (
    installment_plan_id is null
    or exists (
      select 1
      from public.installment_plans
      where installment_plans.id = installment_plan_id
        and installment_plans.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can delete their transactions" on public.transactions;
create policy "Users can delete their transactions"
on public.transactions for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their reimbursements" on public.reimbursements;
create policy "Users can read their reimbursements"
on public.reimbursements for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their reimbursements" on public.reimbursements;
create policy "Users can insert their reimbursements"
on public.reimbursements for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    transaction_id is null
    or exists (
      select 1
      from public.transactions
      where transactions.id = transaction_id
        and transactions.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can update their reimbursements" on public.reimbursements;
create policy "Users can update their reimbursements"
on public.reimbursements for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    transaction_id is null
    or exists (
      select 1
      from public.transactions
      where transactions.id = transaction_id
        and transactions.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can delete their reimbursements" on public.reimbursements;
create policy "Users can delete their reimbursements"
on public.reimbursements for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their credit cards" on public.credit_cards;
create policy "Users can read their credit cards"
on public.credit_cards for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their credit cards" on public.credit_cards;
create policy "Users can insert their credit cards"
on public.credit_cards for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their credit cards" on public.credit_cards;
create policy "Users can update their credit cards"
on public.credit_cards for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their credit cards" on public.credit_cards;
create policy "Users can delete their credit cards"
on public.credit_cards for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their accounts" on public.accounts;
create policy "Users can read their accounts"
on public.accounts for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their accounts" on public.accounts;
create policy "Users can insert their accounts"
on public.accounts for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their accounts" on public.accounts;
create policy "Users can update their accounts"
on public.accounts for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their accounts" on public.accounts;
create policy "Users can delete their accounts"
on public.accounts for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their account transfers" on public.account_transfers;
create policy "Users can read their account transfers"
on public.account_transfers for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their account transfers" on public.account_transfers;
create policy "Users can insert their account transfers"
on public.account_transfers for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and exists (
    select 1
    from public.accounts
    where accounts.id = from_account_id
      and accounts.user_id = (select auth.uid())
  )
  and exists (
    select 1
    from public.accounts
    where accounts.id = to_account_id
      and accounts.user_id = (select auth.uid())
  )
);

drop policy if exists "Users can update their account transfers" on public.account_transfers;
create policy "Users can update their account transfers"
on public.account_transfers for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and exists (
    select 1
    from public.accounts
    where accounts.id = from_account_id
      and accounts.user_id = (select auth.uid())
  )
  and exists (
    select 1
    from public.accounts
    where accounts.id = to_account_id
      and accounts.user_id = (select auth.uid())
  )
);

drop policy if exists "Users can delete their account transfers" on public.account_transfers;
create policy "Users can delete their account transfers"
on public.account_transfers for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their income records" on public.income_records;
create policy "Users can read their income records"
on public.income_records for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their income records" on public.income_records;
create policy "Users can insert their income records"
on public.income_records for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    account_id is null
    or exists (
      select 1
      from public.accounts
      where accounts.id = account_id
        and accounts.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can update their income records" on public.income_records;
create policy "Users can update their income records"
on public.income_records for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    account_id is null
    or exists (
      select 1
      from public.accounts
      where accounts.id = account_id
        and accounts.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can delete their income records" on public.income_records;
create policy "Users can delete their income records"
on public.income_records for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their monthly subscriptions" on public.monthly_subscriptions;
create policy "Users can read their monthly subscriptions"
on public.monthly_subscriptions for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their monthly subscriptions" on public.monthly_subscriptions;
create policy "Users can insert their monthly subscriptions"
on public.monthly_subscriptions for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and (
    credit_card_id is null
    or exists (
      select 1
      from public.credit_cards
      where credit_cards.id = credit_card_id
        and credit_cards.user_id = (select auth.uid())
    )
  )
  and (
    account_id is null
    or exists (
      select 1
      from public.accounts
      where accounts.id = account_id
        and accounts.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can update their monthly subscriptions" on public.monthly_subscriptions;
create policy "Users can update their monthly subscriptions"
on public.monthly_subscriptions for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and (
    credit_card_id is null
    or exists (
      select 1
      from public.credit_cards
      where credit_cards.id = credit_card_id
        and credit_cards.user_id = (select auth.uid())
    )
  )
  and (
    account_id is null
    or exists (
      select 1
      from public.accounts
      where accounts.id = account_id
        and accounts.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can delete their monthly subscriptions" on public.monthly_subscriptions;
create policy "Users can delete their monthly subscriptions"
on public.monthly_subscriptions for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their installment plans" on public.installment_plans;
create policy "Users can read their installment plans"
on public.installment_plans for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their installment plans" on public.installment_plans;
create policy "Users can insert their installment plans"
on public.installment_plans for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.credit_cards
    where credit_cards.id = card_id
      and credit_cards.user_id = (select auth.uid())
  )
);

drop policy if exists "Users can update their installment plans" on public.installment_plans;
create policy "Users can update their installment plans"
on public.installment_plans for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.credit_cards
    where credit_cards.id = card_id
      and credit_cards.user_id = (select auth.uid())
  )
);

drop policy if exists "Users can delete their installment plans" on public.installment_plans;
create policy "Users can delete their installment plans"
on public.installment_plans for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their credit card charges" on public.credit_card_charges;
create policy "Users can read their credit card charges"
on public.credit_card_charges for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their credit card charges" on public.credit_card_charges;
create policy "Users can insert their credit card charges"
on public.credit_card_charges for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and exists (
    select 1
    from public.credit_cards
    where credit_cards.id = card_id
      and credit_cards.user_id = (select auth.uid())
  )
  and (
    transaction_id is null
    or exists (
      select 1
      from public.transactions
      where transactions.id = transaction_id
        and transactions.user_id = (select auth.uid())
    )
  )
  and (
    installment_plan_id is null
    or exists (
      select 1
      from public.installment_plans
      where installment_plans.id = installment_plan_id
        and installment_plans.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can update their credit card charges" on public.credit_card_charges;
create policy "Users can update their credit card charges"
on public.credit_card_charges for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and exists (
    select 1
    from public.credit_cards
    where credit_cards.id = card_id
      and credit_cards.user_id = (select auth.uid())
  )
  and (
    transaction_id is null
    or exists (
      select 1
      from public.transactions
      where transactions.id = transaction_id
        and transactions.user_id = (select auth.uid())
    )
  )
  and (
    installment_plan_id is null
    or exists (
      select 1
      from public.installment_plans
      where installment_plans.id = installment_plan_id
        and installment_plans.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can delete their credit card charges" on public.credit_card_charges;
create policy "Users can delete their credit card charges"
on public.credit_card_charges for delete
to authenticated
using ((select auth.uid()) = user_id);

-- Existing owner policies determine visibility. These additional checks only
-- constrain new row values on insert and update, including backup restores.
drop policy if exists "Autopay account belongs to card owner" on public.credit_cards;
create policy "Autopay account belongs to card owner"
on public.credit_cards as restrictive for all
to authenticated
using (true)
with check (
  autopay_account_id is null or exists (
    select 1 from public.accounts
    where accounts.id = credit_cards.autopay_account_id
      and accounts.user_id = credit_cards.user_id
  )
);

drop policy if exists "Payment account belongs to charge owner" on public.credit_card_charges;
create policy "Payment account belongs to charge owner"
on public.credit_card_charges as restrictive for all
to authenticated
using (true)
with check (
  payment_account_id is null or exists (
    select 1 from public.accounts
    where accounts.id = credit_card_charges.payment_account_id
      and accounts.user_id = credit_card_charges.user_id
  )
);

drop policy if exists "Users can read their email transaction candidates" on public.email_transaction_candidates;
create policy "Users can read their email transaction candidates"
on public.email_transaction_candidates for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their email transaction candidates" on public.email_transaction_candidates;
create policy "Users can insert their email transaction candidates"
on public.email_transaction_candidates for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    card_id is null
    or exists (
      select 1
      from public.credit_cards
      where credit_cards.id = card_id
        and credit_cards.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can update their email transaction candidates" on public.email_transaction_candidates;
create policy "Users can update their email transaction candidates"
on public.email_transaction_candidates for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1
    from public.budget_cycles
    where budget_cycles.id = cycle_id
      and budget_cycles.user_id = (select auth.uid())
  )
  and (
    card_id is null
    or exists (
      select 1
      from public.credit_cards
      where credit_cards.id = card_id
        and credit_cards.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "Users can delete their email transaction candidates" on public.email_transaction_candidates;
create policy "Users can delete their email transaction candidates"
on public.email_transaction_candidates for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their Gmail connection" on public.gmail_connections;
create policy "Users can read their Gmail connection"
on public.gmail_connections for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their Gmail connection" on public.gmail_connections;
create policy "Users can delete their Gmail connection"
on public.gmail_connections for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their Gmail OAuth states" on public.gmail_oauth_states;
create policy "Users can read their Gmail OAuth states"
on public.gmail_oauth_states for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their push subscriptions" on public.push_subscriptions;
create policy "Users can read their push subscriptions"
on public.push_subscriptions for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their push subscriptions" on public.push_subscriptions;
create policy "Users can insert their push subscriptions"
on public.push_subscriptions for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their push subscriptions" on public.push_subscriptions;
create policy "Users can update their push subscriptions"
on public.push_subscriptions for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their push subscriptions" on public.push_subscriptions;
create policy "Users can delete their push subscriptions"
on public.push_subscriptions for delete
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their notification deliveries" on public.notification_deliveries;
create policy "Users can read their notification deliveries"
on public.notification_deliveries for select
to authenticated
using ((select auth.uid()) = user_id);

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on
  public.profiles,
  public.user_settings,
  public.budget_cycles,
  public.transactions,
  public.reimbursements,
  public.credit_cards,
  public.accounts,
  public.account_transfers,
  public.income_records,
  public.monthly_subscriptions,
  public.installment_plans,
  public.credit_card_charges,
  public.email_transaction_candidates,
  public.push_subscriptions
to authenticated;

grant select on public.notification_deliveries to authenticated;
revoke all on public.push_config from anon, authenticated;
grant all on public.push_subscriptions, public.notification_deliveries, public.push_config to service_role;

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
        net <= round((select sum((i->>'amount')::numeric) from jsonb_array_elements(doc->'items') i)) end), false)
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
