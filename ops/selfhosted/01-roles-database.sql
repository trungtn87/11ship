
\set ON_ERROR_STOP on

\if :{?migrator_password}
\else
  DO $$ BEGIN RAISE EXCEPTION 'refused: the psql variable migrator_password is not set'; END $$;
\endif
\if :{?app_password}
\else
  DO $$ BEGIN RAISE EXCEPTION 'refused: the psql variable app_password is not set'; END $$;
\endif

SET log_statement = 'none';
SET log_min_error_statement = 'panic';
SET log_min_duration_statement = -1;

SELECT (:'migrator_password' ~ '^[0-9a-f]{32,128}$'
        AND :'app_password' ~ '^[0-9a-f]{32,128}$'
        AND :'migrator_password' <> :'app_password') AS passwords_ok \gset
\if :passwords_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'refused: both passwords must be 32..128 lower-case hex characters (openssl rand -hex 24) and differ from each other'; END $$;
\endif

CREATE ROLE ship11_migrator LOGIN PASSWORD :'migrator_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE ship11_app LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

CREATE DATABASE ship11_staging ENCODING 'UTF8';
REVOKE ALL ON DATABASE ship11_staging FROM PUBLIC;
GRANT CONNECT ON DATABASE ship11_staging TO ship11_migrator, ship11_app;
GRANT CREATE ON DATABASE ship11_staging TO ship11_migrator;

\connect ship11_staging

REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA app AUTHORIZATION ship11_migrator;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO ship11_app;

SELECT current_database() AS database_name,
       (SELECT count(*) FROM pg_roles WHERE rolname IN ('ship11_migrator', 'ship11_app') AND NOT rolsuper) AS non_superuser_roles,
       (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'app') AS schema_app_owner;
