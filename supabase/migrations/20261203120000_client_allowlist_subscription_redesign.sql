-- Client error-reporting allowlist: the reviewed technical outcomes apply_subscription_change can relay (the end/delete
-- resolver invariant, and an unknown change kind). Keeps the server-side allowlist matching mobile's registry.ts,
-- following the seeding pattern of 20261015100000 and 20261104104000.

insert into public.system_issue_rules
  (priority, match_source, match_operation, match_error_class, match_error_code, action, set_subsystem, set_title,
   severity_cap, authorizes_client, note)
select 100, 'client', v.op, v.cls, v.code, 'classify', v.subsys, v.title, 'warning', true,
       'Subscription redesign (20261203120000): reviewed technical failure approved for client reporting'
from (values
  ('rpc/apply_subscription_change', 'RpcOutcome', 'future_registrations_not_resolved', 'rpc', 'RPC technical outcome: apply_subscription_change|future_registrations_not_resolved'),
  ('rpc/apply_subscription_change', 'RpcOutcome', 'unsupported_change', 'rpc', 'RPC technical outcome: apply_subscription_change|unsupported_change')
) as v(op, cls, code, subsys, title)
on conflict (match_operation, match_error_class, match_error_code) where authorizes_client do nothing;

do $$
begin
  if (select count(*) from public.system_issue_rules
      where authorizes_client and enabled and match_error_class = 'RpcOutcome'
        and match_operation = 'rpc/apply_subscription_change') <> 2 then
    raise exception 'self-check: apply_subscription_change allowlist seeds missing';
  end if;
end $$;
