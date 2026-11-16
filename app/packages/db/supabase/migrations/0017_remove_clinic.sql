-- One Big Talk: migration 17
-- The clinic is not part of the product (owner decision 16 Nov 2026; blueprint v1.18, Appendix C).
-- It had been deferred behind a flag with its tables kept. Deleted features have no tables (Appendix C, v1.6),
-- so the three clinic tables and the flag go. Nothing in the app read or wrote them.
drop table if exists public.clinic_questions;
drop table if exists public.clinic_attendance;
drop table if exists public.clinics;
delete from public.feature_flags where key = 'clinic';
