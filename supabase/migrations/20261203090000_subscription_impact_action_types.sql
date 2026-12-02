-- Subscription redesign (owner decisions D1, D6): audit action types for correcting the latest change and for changing
-- the billing day. Enum values live in their own migration (as in 20260924145000), before any function uses them.
alter type public.subscription_impact_action_type add value if not exists 'correct_last';
alter type public.subscription_impact_action_type add value if not exists 'billing_day';
