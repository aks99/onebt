-- Stripe can create subscriptions before their first payment succeeds and can later mark them unpaid.
alter type public.subscription_status add value if not exists 'incomplete';
alter type public.subscription_status add value if not exists 'incomplete_expired';
alter type public.subscription_status add value if not exists 'unpaid';
