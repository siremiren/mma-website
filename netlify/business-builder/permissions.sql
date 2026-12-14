-- Run as the migration owner after creating a dedicated LOGIN role named bb_app.
-- Set its password or managed token outside this file.
GRANT USAGE ON SCHEMA public TO bb_app;
GRANT SELECT, INSERT, UPDATE ON bb_enrolments, bb_confirmation_queue TO bb_app;
GRANT SELECT, INSERT ON bb_acceptances, bb_agreements, bb_payment_exceptions TO bb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON bb_rate_limits TO bb_app;

-- Sandbox only, if using BB_MAIL_MODE=sandbox-capture:
-- GRANT SELECT, INSERT ON bb_sandbox_mail TO bb_app;
