-- NULL means manual payment. Changing the default never rewrites paid bills.
alter table public.credit_cards
  add column if not exists autopay_account_id uuid references public.accounts(id) on delete set null;

alter table public.credit_card_charges
  add column if not exists payment_account_id uuid references public.accounts(id) on delete set null;

create index if not exists credit_cards_autopay_account_idx
  on public.credit_cards(autopay_account_id) where autopay_account_id is not null;
create index if not exists credit_card_charges_payment_account_idx
  on public.credit_card_charges(payment_account_id) where payment_account_id is not null;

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
