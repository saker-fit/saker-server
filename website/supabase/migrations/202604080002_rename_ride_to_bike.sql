begin;

drop trigger if exists template_versions_no_mutation on public.template_versions;

update public.template_versions
set
  template_type = 'bike',
  session_type_key = 'bike.endurance',
  name = case when name = 'Ride' then 'Bike' else name end
where template_type = 'ride'
   or session_type_key = 'ride.endurance'
   or name = 'Ride';

create trigger template_versions_no_mutation
before update or delete on public.template_versions
for each row execute function public.prevent_template_version_mutation();

commit;
