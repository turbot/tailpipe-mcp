-- How this folder was made. Run it from this folder with a DuckDB 1.4 CLI (or @duckdb/node-api 1.4.x),
-- after deleting catalog.sqlite and data/:
--
--   cd test/fixtures/ducklake-1.4 && rm -rf catalog.sqlite data && duckdb < make-fixture.sql
--
-- It writes a DuckLake catalog in version 0.3, the version the Tailpipe CLI writes
-- (DuckDB 1.4). DuckDB 2.0 cannot read it. The data path is relative, so a reader attaches it with its own
-- DATA_PATH and OVERRIDE_DATA_PATH true, and the folder can be copied anywhere.
INSTALL ducklake;
LOAD ducklake;
INSTALL sqlite;
LOAD sqlite;
ATTACH 'ducklake:sqlite:catalog.sqlite' AS tailpipe_ducklake (DATA_PATH 'data/');
USE tailpipe_ducklake;
CREATE TABLE aws_cloudtrail_log (event_name VARCHAR, event_count BIGINT, tp_timestamp TIMESTAMP);
INSERT INTO aws_cloudtrail_log VALUES
  ('CreateBucket', 3, TIMESTAMP '2025-01-02 03:04:05'),
  ('DeleteBucket', 9007199254740993, TIMESTAMP '2025-01-03 03:04:05');
