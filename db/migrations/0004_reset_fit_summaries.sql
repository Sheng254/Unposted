-- Fit summaries written before 2026-12-05 could credit the candidate with past work at the company
-- ("you already set up Wise's Singapore office"). Clear them so they are written again with the new check.
update public.matches set fit_summary = null, fit_summary_at = null where fit_summary is not null;
