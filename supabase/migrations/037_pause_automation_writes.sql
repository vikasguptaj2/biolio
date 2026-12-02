-- The portfolio pilot pauses automation, including direct Data API writes.
REVOKE INSERT, UPDATE, DELETE ON public.automation_rules, public.automation_message_templates FROM PUBLIC, anon, authenticated;
