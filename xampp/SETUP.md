# Legacy XAMPP files and data export

The current React/Vite application does not use this XAMPP PHP API. Production uses a Render Static Site and Supabase; Apache, PHP, and MySQL are not required to build or run the current frontend. The files in this directory are retained as a reference and, if applicable, as the source for exporting an existing MySQL database.

## Preserve an existing database

Before migration, make a complete backup of the MySQL database and keep the original unchanged. If XAMPP is still the source system, use phpMyAdmin's **Export → Custom** mode to export every table as CSV with column names, or use `mysqldump` to preserve a full archival SQL backup. Do not treat `database.sql` as a data backup; it defines the schema and has no operational records.

The target PostgreSQL schema and non-destructive import guidance are in the root [deployment and migration guide](../README.md#3-optional-non-destructive-mysql-data-import). Password hashes must not be copied; Supabase Auth accounts use new credentials. Do not drop or rename the original MySQL tables during migration.

## Legacy local API

`api/`, `cli/`, and the `migrate-*.sql` files are legacy-only. They can support a separate archival or recovery environment, but the current frontend is no longer compatible with the PHP API and must be configured with Supabase for local development. Do not deploy the legacy PHP API as the production application.
