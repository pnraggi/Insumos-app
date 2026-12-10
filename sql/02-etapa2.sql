-- =====================================================================
-- Insumos · Etapa 2
-- Pasa a la base lo que la Administración guardaba solo en su computadora:
--   · decisiones sobre los pedidos especiales (Sí / No, permanente o solo esta vez)
--   · cotizaciones de proveedores
--   · "Pedido EFECTUADO" (las cantidades que alimentan el Histórico)
-- y deja que la Administración cierre, reabra y cree períodos desde la app.
-- Se pega entero en Supabase → SQL Editor → Run. Se puede correr más de una vez.
-- Requiere haber corrido antes 01-esquema.sql.
-- =====================================================================

-- ---------- Tablas ----------
create table if not exists public.especiales_dec (
  periodo_id   bigint not null references public.periodos (id),
  id           text   not null,               -- "<edificio>|<nombre del pedido especial>"
  res          text   not null check (res in ('si', 'no')),
  perm         boolean not null default false, -- true = se incorporó al catálogo
  codigo       text,                           -- código del artículo creado (si perm)
  decidido_at  timestamptz not null default now(),
  decidido_por text,
  primary key (periodo_id, id)
);

create table if not exists public.cotizaciones (
  periodo_id  bigint not null references public.periodos (id),
  codigo      text   not null,                 -- P01, P02…
  proveedor   text   not null,
  archivo     text   not null default '',
  precios     jsonb  not null default '{}'::jsonb,
  oculta      boolean not null default false,
  cargada_at  timestamptz not null default now(),
  cargada_por text,
  primary key (periodo_id, codigo)
);

create table if not exists public.efectuados (
  periodo_id    bigint primary key references public.periodos (id),
  meses         numeric not null,
  datos         jsonb   not null,              -- { edificio: { renglón: cantidad } }
  meta          jsonb   not null,              -- { renglón: { nombre, marca, categoria, codigo, unidad } }
  edificios     int     not null default 0,
  renglones     int     not null default 0,
  efectuado_at  timestamptz not null default now(),
  efectuado_por text
);

-- Quién lo hizo (nombre de la persona), sin depender de lo que mande la app.
create or replace function public.fijar_quien() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'especiales_dec' then new.decidido_por := public.quien_soy(); new.decidido_at := now();
  elsif tg_table_name = 'cotizaciones' and tg_op = 'INSERT' then new.cargada_por := public.quien_soy(); new.cargada_at := now();
  elsif tg_table_name = 'efectuados' then new.efectuado_por := public.quien_soy(); new.efectuado_at := now();
  end if;
  return new;
end $$;

drop trigger if exists quien on public.especiales_dec;
create trigger quien before insert or update on public.especiales_dec for each row execute function public.fijar_quien();
drop trigger if exists quien on public.cotizaciones;
create trigger quien before insert on public.cotizaciones for each row execute function public.fijar_quien();
drop trigger if exists quien on public.efectuados;
create trigger quien before insert or update on public.efectuados for each row execute function public.fijar_quien();

-- ---------- Registro automático (se amplía a las tablas nuevas) ----------
-- Los campos grandes (precios, cantidades) no se copian al registro.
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

drop trigger if exists log_especiales on public.especiales_dec;
create trigger log_especiales after insert or update or delete on public.especiales_dec for each row execute function public.log_cambio();
drop trigger if exists log_cotizaciones on public.cotizaciones;
create trigger log_cotizaciones after insert or update or delete on public.cotizaciones for each row execute function public.log_cambio();
drop trigger if exists log_efectuados on public.efectuados;
create trigger log_efectuados after insert or update or delete on public.efectuados for each row execute function public.log_cambio();

-- ---------- Seguridad: todo esto es solo de la Administración ----------
alter table public.especiales_dec enable row level security;
alter table public.cotizaciones   enable row level security;
alter table public.efectuados     enable row level security;

drop policy if exists admin on public.especiales_dec;
create policy admin on public.especiales_dec for all to authenticated using (public.es_admin()) with check (public.es_admin());
drop policy if exists admin on public.cotizaciones;
create policy admin on public.cotizaciones for all to authenticated using (public.es_admin()) with check (public.es_admin());
drop policy if exists admin on public.efectuados;
create policy admin on public.efectuados for all to authenticated using (public.es_admin()) with check (public.es_admin());

revoke all on public.especiales_dec, public.cotizaciones, public.efectuados from anon;
grant select, insert, update, delete on public.especiales_dec, public.cotizaciones, public.efectuados to authenticated;
