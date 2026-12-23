-- Keeps a coin's first series owned when a second one is added.
--
-- A coin with one series is stored as just "BG-1e"; with several, each owned series has its own
-- entry ("BG-1e@1"). When an administrator added a second series, the owners had no entry for the
-- first one: it showed as missing, and marking and unmarking the second removed the whole coin.
--
-- While a coin has one series, owning it can only mean owning series 1. So at the moment series 2
-- is added, "@1" is written for everyone who owns the coin.

-- Owners' rows belong to other users, so this runs with the table owner's rights. It is only
-- reachable through the trigger, and only administrators can insert into coin_series.
create or replace function public.keep_first_series_owned()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  coin_id text := new.country_code || '-' || new.denomination;
begin
  update public.owned_coins
  set owned_coins = owned_coins || (coin_id || '@1')
  where coin_id = any (owned_coins)
    and not exists (
      select 1 from unnest(owned_coins) as id where starts_with(id, coin_id || '@')
    );
  return null;
end;
$$;

revoke execute on function public.keep_first_series_owned() from public, anon, authenticated;

drop trigger if exists keep_first_series_owned on public.coin_series;
create trigger keep_first_series_owned
  after insert on public.coin_series
  for each row when (new.series_no = 2)
  execute function public.keep_first_series_owned();

-- Repairs coins whose second series was already added from the admin form (its images are in
-- Storage, so they have absolute URLs). Coins that always had several series are left alone: they
-- may have been marked before series were tracked, and nobody knows which series that meant.
update public.owned_coins as o
set owned_coins = o.owned_coins || array(
  select s.country_code || '-' || s.denomination || '@1'
  from public.coin_series as s
  where s.series_no = 2
    and s.image_path ~* '^https?://'
    and s.country_code || '-' || s.denomination = any (o.owned_coins)
    and not exists (
      select 1 from unnest(o.owned_coins) as id
      where starts_with(id, s.country_code || '-' || s.denomination || '@')
    )
)
where exists (
  select 1
  from public.coin_series as s
  where s.series_no = 2
    and s.image_path ~* '^https?://'
    and s.country_code || '-' || s.denomination = any (o.owned_coins)
    and not exists (
      select 1 from unnest(o.owned_coins) as id
      where starts_with(id, s.country_code || '-' || s.denomination || '@')
    )
);
