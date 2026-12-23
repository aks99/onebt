-- Server-side (service_role) access to the tables and views created after 0007.
--
-- 0007 granted service_role everything that existed at the time. Later migrations granted the
-- signed-in role table by table but never repeated the service_role grant, so the server only
-- reaches the newer tables where the platform's default privileges happen to add the grant.
-- Where they do not (a plain Postgres, or migrations applied by another role), server code fails
-- with "permission denied": a catalogue import stores its events but loses the change list for
-- the Diff tab, and the Verify queue reads as empty. This makes the grant explicit, as 0007 did.
--
-- service_role is used only by the server and already bypasses row-level security. Nothing changes
-- for anon or authenticated: their grants and every RLS policy stay exactly as they were.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
