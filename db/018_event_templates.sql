-- Reusable organization calendar templates; publication is a separate explicit action.
BEGIN;
create table brief.event_templates(
 org_id uuid not null references brief.organizations,
 id uuid not null,
 title text not null check(length(btrim(title)) between 2 and 150),
 kind text not null check(kind in ('event','consultation')),
 description text not null check(length(description)<=1000),
 location text not null check(length(location)<=150),
 capacity integer check(capacity>0),
 duration_minutes integer not null check(duration_minutes between 1 and 1440),
 archived_at timestamptz,
 primary key(org_id,id)
);
alter table brief.event_templates enable row level security;
revoke all on brief.event_templates from public,authenticated;
create index active_event_templates on brief.event_templates(org_id,id) where archived_at is null;

create function brief.save_event_template(o uuid,t uuid,k text,n text,descr text,place text,places integer,minutes integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare existing brief.event_templates%rowtype;
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if t is null or k is null or k not in ('event','consultation') or n is null
   or length(btrim(n)) not between 2 and 150 or descr is null or length(descr)>1000
   or place is null or length(place)>150 or (places is not null and places<=0)
   or minutes is null or minutes not between 1 and 1440 then raise exception 'invalid template'; end if;
 insert into brief.event_templates(org_id,id,title,kind,description,location,capacity,duration_minutes)
   values(o,t,btrim(n),k,btrim(descr),btrim(place),places,minutes)
   on conflict(org_id,id) do nothing;
 if found then
   insert into brief.audit_events(org_id,actor_id,action,object_id)
     values(o,auth.uid(),'event.template.save',t);
 else
   select * into existing from brief.event_templates v where v.org_id=o and v.id=t;
   if existing.archived_at is not null or
      (existing.title,existing.kind,existing.description,existing.location,existing.capacity,existing.duration_minutes)
      is distinct from (btrim(n),k,btrim(descr),btrim(place),places,minutes) then
     raise exception 'template conflict' using errcode='40001';
   end if;
 end if;
 return t;
end$$;

create function brief.event_template_page(o uuid,after_id uuid default null,page_size int default 20)
returns table(id uuid,title text,kind text,description text,location text,capacity integer,duration_minutes integer)
language plpgsql stable security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if after_id is not null and not exists(select 1 from brief.event_templates v where v.org_id=o and v.id=after_id) then
   raise exception 'invalid cursor';
 end if;
 return query select v.id,v.title,v.kind,v.description,v.location,v.capacity,v.duration_minutes
   from brief.event_templates v where v.org_id=o and v.archived_at is null
   and (after_id is null or v.id>after_id)
   order by v.id limit least(20,greatest(1,coalesce(page_size,20)));
end$$;

create function brief.archive_event_template(o uuid,t uuid)
returns uuid language plpgsql security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 update brief.event_templates v set archived_at=clock_timestamp()
   where v.org_id=o and v.id=t and v.archived_at is null;
 if found then
   insert into brief.audit_events(org_id,actor_id,action,object_id)
     values(o,auth.uid(),'event.template.archive',t);
 elsif not exists(select 1 from brief.event_templates v where v.org_id=o and v.id=t) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 return t;
end$$;
revoke all on function brief.save_event_template(uuid,uuid,text,text,text,text,int,int),
 brief.event_template_page(uuid,uuid,int),brief.archive_event_template(uuid,uuid) from public;
grant execute on function brief.save_event_template(uuid,uuid,text,text,text,text,int,int),
 brief.event_template_page(uuid,uuid,int),brief.archive_event_template(uuid,uuid) to authenticated;
COMMIT;
