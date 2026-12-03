-- Loyverse stock: for items the till tracks («تعقب المخزون»), the count comes
-- from Loyverse. stock_quantity stays the number the app sells from, which is
-- the till's balance minus what app orders hold and the till doesn't know yet,
-- so place_order, the cancellation restock, the menu and the cart are unchanged.
--
-- Held = counted lines of orders that are still open, plus orders completed in
-- the last few minutes whose receipt isn't confirmed in Loyverse yet (between
-- «مكتمل» and the receipt landing, the till hasn't taken them off).

alter table public.menu_items
  add column stock_source text not null default 'manual'
    constraint menu_items_stock_source check (stock_source in ('manual', 'loyverse')),
  add column loyverse_variant_id text
    constraint menu_items_loyverse_variant_length check (loyverse_variant_id is null or char_length(loyverse_variant_id) <= 64),
  -- The till's own balance (may be negative or fractional), for the admin screen.
  add column loyverse_in_stock numeric,
  add column loyverse_synced_at timestamptz;

alter table public.orders
  add column loyverse_receipt_number text
    constraint orders_loyverse_receipt_length check (loyverse_receipt_number is null or char_length(loyverse_receipt_number) <= 64),
  add column loyverse_sent_at timestamptz;

-- p_levels: [{ "menu_item_id": uuid, "variant_id": text, "in_stock": number|null, "tracked": bool }]
-- tracked = false (or no in_stock) puts a Loyverse item back to manual and uncounted.
create function public.apply_loyverse_stock(p_levels jsonb, p_hold_minutes int default 15)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lvl record;
  v_held int;
  v_updated int := 0;
  v_released int := 0;
begin
  if jsonb_typeof(p_levels) is distinct from 'array' then
    return jsonb_build_object('ok', false, 'code', 'BAD_LEVELS');
  end if;

  for lvl in
    select (e ->> 'menu_item_id')::uuid as menu_item_id,
           left(nullif(btrim(e ->> 'variant_id'), ''), 64) as variant_id,
           (e ->> 'in_stock')::numeric as in_stock,
           coalesce((e ->> 'tracked')::boolean, false) as tracked
      from jsonb_array_elements(p_levels) e
     order by 1                                   -- one lock order, like place_order
  loop
    -- The same row lock place_order takes, so an order can't slip in between.
    perform 1 from public.menu_items where id = lvl.menu_item_id for update;

    if not lvl.tracked or lvl.in_stock is null then
      update public.menu_items
         set stock_source = 'manual', stock_quantity = null, loyverse_variant_id = null,
             loyverse_in_stock = null, loyverse_synced_at = now()
       where id = lvl.menu_item_id and stock_source = 'loyverse';
      if found then v_released := v_released + 1; end if;
      continue;
    end if;

    select coalesce(sum(oi.quantity), 0)::int into v_held
      from public.order_items oi
      join public.orders o on o.id = oi.order_id
     where oi.menu_item_id = lvl.menu_item_id
       and oi.stock_taken
       and (
         o.status in ('new', 'preparing', 'ready', 'out_for_delivery')
         or (o.status = 'completed' and o.loyverse_sent_at is null
             and o.completed_at > now() - make_interval(mins => greatest(p_hold_minutes, 0)))
       );

    update public.menu_items
       set stock_source = 'loyverse',
           loyverse_variant_id = lvl.variant_id,
           loyverse_in_stock = lvl.in_stock,
           loyverse_synced_at = now(),
           stock_quantity = greatest(least(floor(lvl.in_stock) - v_held, 9999), 0)::int
     where id = lvl.menu_item_id and deleted_at is null;
    if found then v_updated := v_updated + 1; end if;
  end loop;

  return jsonb_build_object('ok', true, 'updated', v_updated, 'released', v_released);
end;
$$;

revoke execute on function public.apply_loyverse_stock(jsonb, int) from public, anon, authenticated;
grant execute on function public.apply_loyverse_stock(jsonb, int) to service_role;
