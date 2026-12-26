-- Правка суммы аванса одним действием: зарплата и расход инкассации меняются вместе.
-- Дата, месяц и сотрудник не меняются. Требует salary-ops-atomic-2026-11-25.sql. Идемпотентна.
begin;

-- p: {op_id, advance_id, expected, amount, tag, prefix}; expected — сумма, которую видел менеджер.
create or replace function public.update_advance(p_restaurant_id uuid, p jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  v_adv salary_advances%rowtype;
  v_ink inkassations%rowtype;
  v_amount numeric := round((p->>'amount')::numeric, 2);
  v_tag text := p->>'tag';
  v_prefix text := coalesce(p->>'prefix', '');
  v_delta numeric;
  v_parts text[];
  v_at int[];
  v_expense numeric;
begin
  if money_begin(p_restaurant_id, (p->>'op_id')::uuid, 'update_advance') then
    select * into v_adv from salary_advances
    where id = (p->>'advance_id')::uuid and restaurant_id = p_restaurant_id for update;
    if not found or round(v_adv.amount, 2) is distinct from round((p->>'expected')::numeric, 2) then
      raise exception using errcode = 'MS010', message = 'advance_changed';
    end if;
    if v_amount is null or v_amount <= 0 or v_tag is null or strpos(v_tag, ', ') > 0
       or lower(v_tag) not like '%·' || left(v_adv.id::text, 8) then
      raise exception 'invalid advance';
    end if;
    v_delta := v_amount - v_adv.amount;
    if v_delta > 0 then
      if v_delta > salary_remaining(p_restaurant_id, v_adv.employee_id, v_adv.period) then
        raise exception using errcode = 'MS003', message = 'exceeds_remaining';
      end if;
      if v_delta > money_pool(p_restaurant_id) then
        raise exception using errcode = 'MS004', message = 'insufficient_pool';
      end if;
    end if;

    select i.* into v_ink from inkassations i join shifts s on s.id = i.shift_id
    where s.restaurant_id = p_restaurant_id and s.date = v_adv.date for update of i;
    v_parts := string_to_array(coalesce(v_ink.reason, ''), ', ');
    v_at := array(select n from unnest(v_parts) with ordinality u(x, n)
                  where lower(x) like '%·' || left(v_adv.id::text, 8));
    if cardinality(v_at) = 0 and v_prefix <> '' then -- авансы без метки с id
      v_at := array(select n from unnest(v_parts) with ordinality u(x, n)
                    where starts_with(x, v_prefix) and x !~* '·[0-9a-f]{6,}$');
    end if;
    v_expense := coalesce(v_ink.expense, 0) + v_delta;
    -- Аванс в инкассации не найден однозначно: не угадываем, чей расход менять.
    if cardinality(v_at) <> 1 or v_expense < v_amount then
      raise exception using errcode = 'MS010', message = 'advance_changed';
    end if;
    v_parts[v_at[1]] := v_tag;

    update salary_advances set amount = v_amount where id = v_adv.id;
    update inkassations set expense = v_expense, reason = array_to_string(v_parts, ', '),
      total = coalesce(amount, 0) - v_expense - coalesce(salary, 0)
    where id = v_ink.id;
  end if;
  return (select to_jsonb(a) from salary_advances a
          where a.id = (p->>'advance_id')::uuid and a.restaurant_id = p_restaurant_id);
end $function$;
revoke all on function public.update_advance(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.update_advance(uuid, jsonb) to service_role;

commit;
