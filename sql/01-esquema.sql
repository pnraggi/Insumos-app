-- =====================================================================
-- Insumos · esquema de la base de datos (Supabase / PostgreSQL)
-- Se pega UNA vez en Supabase → SQL Editor → Run.
-- Se puede volver a correr: no borra datos.
-- =====================================================================

-- ---------- Tablas ----------
create table if not exists public.edificios (
  codigo    text primary key,                  -- 3 dígitos como texto: '079'
  direccion text not null,
  telefono  text not null default '',
  tipo      text not null default 'edificio' check (tipo in ('edificio', 'oficina')),
  activo    boolean not null default true
);

create table if not exists public.personas (
  id        text primary key,                  -- 'U001'
  dni       text not null unique check (dni ~ '^\d{7,9}$'),
  apellido  text not null,
  nombre    text not null default '',
  edificio  text not null references public.edificios (codigo),
  telefono  text not null default '',
  rol       text not null default 'encargado' check (rol in ('encargado', 'admin')),
  activo    boolean not null default true,
  user_id   uuid unique                        -- usuario de ingreso (auth.users)
);

create table if not exists public.articulos (
  codigo       text primary key,               -- 'E001'
  articulo     text not null,
  marca        text not null default '',
  nombre       text not null,
  categoria    text not null,
  unidad       text not null,
  variante     text not null default '',
  presentacion text not null default '',
  activo       boolean not null default true,
  observacion  text not null default ''
);

create table if not exists public.periodos (
  id       bigint generated always as identity primary key,
  nombre   text not null,
  apertura date not null,
  cierre   date not null,
  estado   text not null default 'en_edicion' check (estado in ('en_edicion', 'cerrado', 'reabierto')),
  check (cierre >= apertura)
);

create table if not exists public.pedidos (
  periodo_id      bigint not null references public.periodos (id),
  edificio        text not null references public.edificios (codigo),
  estado          text not null default 'sin_iniciar' check (estado in ('sin_iniciar', 'en_edicion', 'confirmado', 'revisado', 'sin_pedido')),
  cant            jsonb not null default '{}'::jsonb,  -- { "E003|5 L": 2, "E001": 10 }
  obs             text not null default '',
  especiales      jsonb not null default '[]'::jsonb,  -- [{ nombre, cantidad, motivo }]
  confirmado_at   timestamptz,
  confirmado_por  text,
  motivo_adm      text,                                -- último motivo de un cambio de la Administración
  actualizado_at  timestamptz not null default now(),
  actualizado_por text,
  primary key (periodo_id, edificio)
);

-- Registro de cambios (log): quién hizo qué y cuándo.
create table if not exists public.registro (
  id       bigint generated always as identity primary key,
  cuando   timestamptz not null default now(),
  usuario  uuid,
  quien    text,
  accion   text not null,
  tabla    text,
  clave    text,
  motivo   text,
  detalle  jsonb
);
create index if not exists registro_cuando on public.registro (cuando desc);

-- ---------- Funciones de ayuda (quién es el usuario) ----------
create or replace function public.mi_persona() returns public.personas
language sql stable security definer set search_path = public as $$
  select * from public.personas where user_id = auth.uid() and activo limit 1
$$;

create or replace function public.es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select rol = 'admin' from public.personas where user_id = auth.uid() and activo limit 1), false)
$$;

create or replace function public.mi_edificio() returns text
language sql stable security definer set search_path = public as $$
  select edificio from public.personas where user_id = auth.uid() and activo limit 1
$$;

create or replace function public.quien_soy() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select apellido || case when nombre <> '' then ', ' || nombre else '' end
                   from public.personas where user_id = auth.uid() limit 1), 'Sistema')
$$;

create or replace function public.periodo_abierto(p bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.periodos
                 where id = p and estado <> 'cerrado'
                   and (now() at time zone 'America/Argentina/Buenos_Aires')::date between apertura and cierre)
$$;

-- ---------- Registro automático ----------
create or replace function public.log_cambio() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  antes jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) - 'precios' - 'datos' - 'meta' end;
  despues jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) - 'precios' - 'datos' - 'meta' end;
  k text;
  dif jsonb := '{}'::jsonb;
  clave text;
begin
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(despues) loop
      if k not in ('actualizado_at', 'actualizado_por', 'decidido_at', 'decidido_por', 'efectuado_at', 'efectuado_por') and antes -> k is distinct from despues -> k then
        dif := dif || jsonb_build_object(k, jsonb_build_object('antes', antes -> k, 'despues', despues -> k));
      end if;
    end loop;
    if dif = '{}'::jsonb then return new; end if;
  end if;
  clave := coalesce(despues, antes) ->> (case tg_table_name
             when 'personas' then 'id' when 'periodos' then 'id'
             when 'especiales_dec' then 'id' when 'efectuados' then 'periodo_id'
             else 'codigo' end);
  insert into public.registro (usuario, quien, accion, tabla, clave, detalle)
  values (auth.uid(), public.quien_soy(), lower(tg_op), tg_table_name, clave,
          case tg_op when 'UPDATE' then dif when 'INSERT' then despues else antes end);
  return coalesce(new, old);
end $$;

drop trigger if exists log_edificios on public.edificios;
create trigger log_edificios after insert or update or delete on public.edificios for each row execute function public.log_cambio();
drop trigger if exists log_articulos on public.articulos;
create trigger log_articulos after insert or update or delete on public.articulos for each row execute function public.log_cambio();
drop trigger if exists log_periodos on public.periodos;
create trigger log_periodos after insert or update or delete on public.periodos for each row execute function public.log_cambio();
drop trigger if exists log_personas on public.personas;
create trigger log_personas after insert or update or delete on public.personas for each row execute function public.log_cambio();

-- Pedidos: completa quién y cuándo; registra cambios de estado y lo que hace la Administración en pedidos ajenos.
create or replace function public.pedido_antes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.actualizado_at := now();
  new.actualizado_por := public.quien_soy();
  if new.estado = 'confirmado' and (tg_op = 'INSERT' or old.estado is distinct from 'confirmado') then
    new.confirmado_at := now();
    new.confirmado_por := public.quien_soy();
  end if;
  return new;
end $$;
drop trigger if exists pedido_antes on public.pedidos;
create trigger pedido_antes before insert or update on public.pedidos for each row execute function public.pedido_antes();

create or replace function public.pedido_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare ajeno boolean := public.es_admin() and new.edificio is distinct from public.mi_edificio();
begin
  if tg_op = 'UPDATE' and old.estado is not distinct from new.estado and not (ajeno and (old.cant, old.especiales, old.obs) is distinct from (new.cant, new.especiales, new.obs)) then
    return new;
  end if;
  if tg_op = 'INSERT' and new.estado = 'sin_iniciar' and not ajeno then return new; end if;
  insert into public.registro (usuario, quien, accion, tabla, clave, motivo, detalle)
  values (auth.uid(), public.quien_soy(),
          case when ajeno then 'pedido_administracion' else 'pedido_estado' end,
          'pedidos', new.edificio, case when ajeno then new.motivo_adm end,
          jsonb_build_object('periodo', new.periodo_id,
                             'estado_antes', case when tg_op = 'UPDATE' then old.estado end,
                             'estado', new.estado,
                             'renglones', (select count(*) from jsonb_object_keys(new.cant))));
  return new;
end $$;
drop trigger if exists pedido_log on public.pedidos;
create trigger pedido_log after insert or update on public.pedidos for each row execute function public.pedido_log();

-- ---------- Reglas de acceso (RLS) ----------
alter table public.edificios enable row level security;
alter table public.personas  enable row level security;
alter table public.articulos enable row level security;
alter table public.periodos  enable row level security;
alter table public.pedidos   enable row level security;
alter table public.registro  enable row level security;

drop policy if exists leer on public.edificios;
create policy leer on public.edificios for select to authenticated using (true);
drop policy if exists admin on public.edificios;
create policy admin on public.edificios for all to authenticated using (public.es_admin()) with check (public.es_admin());

drop policy if exists leer on public.articulos;
create policy leer on public.articulos for select to authenticated using (true);
drop policy if exists admin on public.articulos;
create policy admin on public.articulos for all to authenticated using (public.es_admin()) with check (public.es_admin());

drop policy if exists leer on public.periodos;
create policy leer on public.periodos for select to authenticated using (true);
drop policy if exists admin on public.periodos;
create policy admin on public.periodos for all to authenticated using (public.es_admin()) with check (public.es_admin());

-- Personas (DNI, teléfono): cada uno ve su ficha; la Administración ve todas. Se modifican solo con las funciones de abajo.
drop policy if exists leer on public.personas;
create policy leer on public.personas for select to authenticated using (user_id = auth.uid() or public.es_admin());

-- Pedidos: el encargado ve y edita el de su edificio mientras el período está abierto y el pedido no está confirmado.
drop policy if exists leer on public.pedidos;
create policy leer on public.pedidos for select to authenticated using (public.es_admin() or edificio = public.mi_edificio());
drop policy if exists alta on public.pedidos;
create policy alta on public.pedidos for insert to authenticated with check (
  public.es_admin() or (edificio = public.mi_edificio() and public.periodo_abierto(periodo_id) and estado in ('sin_iniciar', 'en_edicion', 'confirmado')));
drop policy if exists cambio on public.pedidos;
create policy cambio on public.pedidos for update to authenticated
  using (public.es_admin() or (edificio = public.mi_edificio() and public.periodo_abierto(periodo_id) and estado in ('sin_iniciar', 'en_edicion')))
  with check (public.es_admin() or (edificio = public.mi_edificio() and estado in ('sin_iniciar', 'en_edicion', 'confirmado')));

drop policy if exists leer on public.registro;
create policy leer on public.registro for select to authenticated using (public.es_admin());

-- ---------- Usuarios: alta, baja y claves (solo la Administración) ----------
-- El encargado entra con DNI y una clave de números. Por dentro, el correo es <dni>@insumos.local
-- y la contraseña es 'ins-' + clave (Supabase pide 6 caracteres como mínimo).
create or replace function public._fijar_usuario(p_persona text, p_clave text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.personas;
  uid uuid;
  correo text;
begin
  select * into p from public.personas where id = p_persona;
  if not found then raise exception 'No existe la persona %', p_persona; end if;
  correo := p.dni || '@insumos.local';
  if p.user_id is null then
    uid := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                            confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', correo,
            crypt('ins-' || coalesce(p_clave, right(p.dni, 4)), gen_salt('bf')), now(),
            '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), uid, uid::text, jsonb_build_object('sub', uid::text, 'email', correo, 'email_verified', true),
            'email', now(), now(), now());
    update public.personas set user_id = uid where id = p.id;
  else
    uid := p.user_id;
    update auth.users set email = correo, updated_at = now() where id = uid and email is distinct from correo;
    update auth.identities set identity_data = identity_data || jsonb_build_object('email', correo) where user_id = uid and provider = 'email';
    if p_clave is not null then
      update auth.users set encrypted_password = crypt('ins-' || p_clave, gen_salt('bf')), updated_at = now() where id = uid;
    end if;
  end if;
  -- Inactivo = no puede entrar.
  update auth.users set banned_until = case when p.activo then null else 'infinity'::timestamptz end where id = uid;
end $$;

-- Recibe la lista de personas de la planilla (alta o cambio por ID o DNI). Crea los usuarios que falten
-- con clave inicial = últimos 4 números del DNI.
create or replace function public.admin_guardar_personas(lista jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  x jsonb; pid text; n_alta int := 0; n_cambio int := 0;
begin
  if auth.uid() is not null and not public.es_admin() then raise exception 'Solo la Administración puede hacer esto'; end if;
  for x in select * from jsonb_array_elements(lista) loop
    pid := coalesce(nullif(x ->> 'id', ''), (select id from public.personas where dni = x ->> 'dni'));
    if pid is null or not exists (select 1 from public.personas where id = pid) then
      pid := coalesce(pid, 'U' || lpad((coalesce((select max(substring(id from '\d+')::int) from public.personas), 0) + 1)::text, 3, '0'));
      insert into public.personas (id, dni, apellido, nombre, edificio, telefono, rol, activo)
      values (pid, x ->> 'dni', x ->> 'apellido', coalesce(x ->> 'nombre', ''), x ->> 'edificio', coalesce(x ->> 'telefono', ''),
              case when lower(coalesce(x ->> 'rol', '')) like 'admin%' then 'admin' else 'encargado' end,
              coalesce((x ->> 'activo')::boolean, true));
      n_alta := n_alta + 1;
    else
      update public.personas set
        dni = coalesce(nullif(x ->> 'dni', ''), dni), apellido = x ->> 'apellido', nombre = coalesce(x ->> 'nombre', ''),
        edificio = x ->> 'edificio', telefono = coalesce(x ->> 'telefono', ''),
        rol = case when lower(coalesce(x ->> 'rol', '')) like 'admin%' then 'admin' else 'encargado' end,
        activo = coalesce((x ->> 'activo')::boolean, true)
      where id = pid;
      n_cambio := n_cambio + 1;
    end if;
    perform public._fijar_usuario(pid);
  end loop;
  return jsonb_build_object('altas', n_alta, 'cambios', n_cambio);
end $$;

create or replace function public.admin_restablecer_clave(p_persona text)
returns void language plpgsql security definer set search_path = public as $$
declare d text;
begin
  if auth.uid() is not null and not public.es_admin() then raise exception 'Solo la Administración puede hacer esto'; end if;
  select dni into d from public.personas where id = p_persona;
  if d is null then raise exception 'No existe la persona %', p_persona; end if;
  perform public._fijar_usuario(p_persona, right(d, 4));
  insert into public.registro (usuario, quien, accion, tabla, clave, detalle)
  values (auth.uid(), public.quien_soy(), 'clave_restablecida', 'personas', p_persona, null);
end $$;

-- Registro manual desde la app (por ejemplo, "se subió la planilla de catálogo").
create or replace function public.registrar(p_accion text, p_clave text default null, p_motivo text default null, p_detalle jsonb default null)
returns void language sql security definer set search_path = public as $$
  insert into public.registro (usuario, quien, accion, tabla, clave, motivo, detalle)
  values (auth.uid(), public.quien_soy(), p_accion, null, p_clave, p_motivo, p_detalle)
$$;

-- Las funciones solo las puede llamar un usuario que ingresó (nunca alguien anónimo).
revoke all on function public._fijar_usuario(text, text) from public, anon, authenticated;
revoke all on function public.admin_guardar_personas(jsonb) from public, anon;
revoke all on function public.admin_restablecer_clave(text) from public, anon;
revoke all on function public.registrar(text, text, text, jsonb) from public, anon;
grant execute on function public.admin_guardar_personas(jsonb) to authenticated;
grant execute on function public.admin_restablecer_clave(text) to authenticated;
grant execute on function public.registrar(text, text, text, jsonb) to authenticated;
