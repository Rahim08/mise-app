-- Аванс нельзя стереть из инкассации сохранением смены (случай SO, 11.12.2026: форма
-- заменила «Юра аванс €150» на «Коля», аванс остался в зарплате, но пропал из расхода).
-- Работает с любой версией save_shift и со старыми сборками iOS. Идемпотентна.
begin;

-- Аванс узнаётся по метке «·» + первые 8 знаков его id в inkassations.reason.
create or replace function public.guard_advance_expense() returns trigger
 language plpgsql security definer set search_path to 'public' as $function$
declare
  v_new text := '';
  v_expense numeric := 0;
begin
  if tg_op = 'UPDATE' then
    v_new := lower(coalesce(new.reason, ''));
    v_expense := coalesce(new.expense, 0);
  elsif not exists (select 1 from shifts where id = old.shift_id) then
    return null; -- удаляют саму смену или ресторан
  end if;
  if exists (
    select 1 from salary_advances a
    where a.restaurant_id = old.restaurant_id
      and strpos(lower(coalesce(old.reason, '')), '·' || left(a.id::text, 8)) > 0
      and strpos(v_new, '·' || left(a.id::text, 8)) = 0
  ) or (v_expense < coalesce(old.expense, 0) and v_expense < (
    select coalesce(sum(a.amount), 0) from salary_advances a
    where a.restaurant_id = old.restaurant_id
      and strpos(lower(coalesce(old.reason, '')), '·' || left(a.id::text, 8)) > 0
  )) then
    raise exception using errcode = 'MS001', message = 'shift_changed';
  end if;
  return null;
end $function$;
revoke all on function public.guard_advance_expense() from public, anon, authenticated;

drop trigger if exists guard_advance_expense on public.inkassations;
create trigger guard_advance_expense after update or delete on public.inkassations
  for each row when (strpos(old.reason, '·') > 0)
  execute function public.guard_advance_expense();

-- p: {op_id, advance_id, tag, prefix}. Удалённый ранее аванс — не ошибка.
-- Отличия от 2026-11-25: аванс удаляется до правки инкассации (иначе сработает защита);
-- расход уменьшается, только если аванс в нём найден; по префиксу не трогаем чужие метки.
create or replace function public.delete_advance(p_restaurant_id uuid, p jsonb)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare
  v_adv salary_advances%rowtype;
  v_ink inkassations%rowtype;
  v_parts text[];
  v_rest text[];
  v_tag text := p->>'tag';
  v_prefix text := coalesce(p->>'prefix', '');
  v_expense numeric;
begin
  if not money_begin(p_restaurant_id, (p->>'op_id')::uuid, 'delete_advance') then return; end if;
  select * into v_adv from salary_advances
  where id = (p->>'advance_id')::uuid and restaurant_id = p_restaurant_id for update;
  if not found then return; end if;
  delete from salary_advances where id = v_adv.id;
  select i.* into v_ink from inkassations i join shifts s on s.id = i.shift_id
  where s.restaurant_id = p_restaurant_id and s.date = v_adv.date for update of i;
  if not found then return; end if;
  v_parts := string_to_array(coalesce(v_ink.reason, ''), ', ');
  v_rest := array(select x from unnest(v_parts) with ordinality u(x, n)
                  where x is distinct from v_tag
                    and not lower(x) like '%·' || left(v_adv.id::text, 8) order by n);
  if v_rest = v_parts and v_prefix <> '' then -- авансы до меток с id
    v_rest := array(select x from unnest(v_parts) with ordinality u(x, n)
                    where not (starts_with(x, v_prefix) and x !~* '·[0-9a-f]{6,}$') order by n);
  end if;
  if v_rest = v_parts then return; end if;
  v_expense := greatest(0, coalesce(v_ink.expense, 0) - v_adv.amount);
  update inkassations set expense = v_expense, reason = array_to_string(v_rest, ', '),
    total = coalesce(amount, 0) - v_expense - coalesce(salary, 0)
  where id = v_ink.id;
end $function$;

commit;
