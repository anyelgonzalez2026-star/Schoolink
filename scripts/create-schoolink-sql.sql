-- HTTPS SQL bridge used only by the Cloudflare Workers deployment.
-- Supabase's pooler uses a private CA, and Workers cannot disable certificate
-- verification, so the Worker calls this service-role-only RPC over HTTPS.
create or replace function public.schoolink_sql(q text, p jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  stmt text := btrim(q);
  args jsonb := coalesce(p, '[]'::jsonb);
  i int;
  result jsonb;
  n int;
  cmd text;
begin
  if stmt = '' then
    raise exception 'empty query';
  end if;
  for i in reverse (jsonb_array_length(args))..1 loop
    stmt := replace(stmt, '$' || i, quote_nullable(args->>(i-1)));
  end loop;
  cmd := upper((regexp_match(stmt, '^[[:space:]]*([a-zA-Z]+)'))[1]);
  if cmd in ('SELECT', 'WITH', 'VALUES', 'TABLE') then
    execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (' || stmt || ') t' into result;
    return jsonb_build_object('rows', result, 'rowCount', jsonb_array_length(result));
  else
    execute stmt;
    get diagnostics n = row_count;
    return jsonb_build_object('rows', '[]'::jsonb, 'rowCount', n);
  end if;
end;
$$;

revoke all on function public.schoolink_sql(text, jsonb) from public;
revoke all on function public.schoolink_sql(text, jsonb) from anon;
revoke all on function public.schoolink_sql(text, jsonb) from authenticated;
grant execute on function public.schoolink_sql(text, jsonb) to service_role;

create or replace function public.schoolink_batch(queries jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  item jsonb;
  stmt text;
  args jsonb;
  result jsonb := '[]'::jsonb;
  rows jsonb;
  n int;
  i int;
  cmd text;
begin
  if jsonb_typeof(queries) <> 'array' then
    raise exception 'queries must be a JSON array';
  end if;
  for item in select * from jsonb_array_elements(queries) loop
    stmt := btrim(item->>'q');
    args := coalesce(item->'p', '[]'::jsonb);
    if stmt = '' then
      raise exception 'empty query';
    end if;
    for i in reverse (jsonb_array_length(args))..1 loop
      stmt := replace(stmt, '$' || i, quote_nullable(args->>(i-1)));
    end loop;
    cmd := upper((regexp_match(stmt, '^[[:space:]]*([a-zA-Z]+)'))[1]);
    if cmd in ('SELECT', 'WITH', 'VALUES', 'TABLE') then
      execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (' || stmt || ') t' into rows;
      result := result || jsonb_build_object('rows', rows, 'rowCount', jsonb_array_length(rows));
    else
      execute stmt;
      get diagnostics n = row_count;
      result := result || jsonb_build_object('rows', '[]'::jsonb, 'rowCount', n);
    end if;
  end loop;
  return result;
end;
$$;

revoke all on function public.schoolink_batch(jsonb) from public;
revoke all on function public.schoolink_batch(jsonb) from anon;
revoke all on function public.schoolink_batch(jsonb) from authenticated;
grant execute on function public.schoolink_batch(jsonb) to service_role;

notify pgrst, 'reload schema';
