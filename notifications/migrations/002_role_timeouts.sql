-- RFC §16: statement_timeout 10 s and idle_in_transaction_session_timeout 30 s
-- everywhere. Pooled connections go through PgBouncer, which does not pass
-- these as startup parameters, so they are defaults of the role that runs the
-- service, scoped to THIS database (an unscoped ALTER ROLE would change the
-- role's sessions in every database on the cluster). The migration role sets
-- them for itself; if api/worker run as a different role, run the same two
-- statements for that role (ops task), or the processes log an error at
-- startup ("role timeouts not set").
DO $$
BEGIN
    EXECUTE format(
        'ALTER ROLE CURRENT_USER IN DATABASE %I SET statement_timeout = ''10s''',
        current_database()
    );
    EXECUTE format(
        'ALTER ROLE CURRENT_USER IN DATABASE %I SET idle_in_transaction_session_timeout = ''30s''',
        current_database()
    );
END
$$;
