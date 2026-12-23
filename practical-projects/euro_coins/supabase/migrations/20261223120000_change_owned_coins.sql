-- Saves changes to a collection one coin at a time instead of replacing the whole list.
--
-- The app used to write the full array on every change, so a device with an old copy of the list
-- wiped out coins added on another device. These functions add and remove only the given ids. The
-- row is locked while it changes, so two devices saving at the same time both keep their changes.
--
-- They run with the caller's rights (security invoker): the tables' row level security still decides
-- who may write, so passing another user's id fails. Both return the stored list after the change.
--
-- Run this before deploying the app version that uses it.

create or replace function public.change_owned_coins(p_user_id uuid, p_add text[], p_remove text[])
returns text[]
language sql
security invoker
set search_path = ''
as $$
  insert into public.owned_coins as stored (user_id, owned_coins, last_updated)
  values (p_user_id, coalesce(p_add, '{}'), now())
  on conflict (user_id) do update
    set owned_coins = array(
          select distinct id
          from unnest(stored.owned_coins || coalesce(p_add, '{}')) as id
          where id <> all (coalesce(p_remove, '{}'))
          order by id
        ),
        last_updated = now()
  returning owned_coins;
$$;

create or replace function public.change_owned_commemoratives(p_user_id uuid, p_add text[], p_remove text[])
returns text[]
language sql
security invoker
set search_path = ''
as $$
  insert into public.owned_commemoratives as stored (user_id, coin_ids, last_updated)
  values (p_user_id, coalesce(p_add, '{}'), now())
  on conflict (user_id) do update
    set coin_ids = array(
          select distinct id
          from unnest(stored.coin_ids || coalesce(p_add, '{}')) as id
          where id <> all (coalesce(p_remove, '{}'))
          order by id
        ),
        last_updated = now()
  returning coin_ids;
$$;

revoke execute on function public.change_owned_coins(uuid, text[], text[]) from public, anon;
revoke execute on function public.change_owned_commemoratives(uuid, text[], text[]) from public, anon;
grant execute on function public.change_owned_coins(uuid, text[], text[]) to authenticated;
grant execute on function public.change_owned_commemoratives(uuid, text[], text[]) to authenticated;
