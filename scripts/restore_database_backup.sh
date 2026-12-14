#!/usr/bin/env bash
# Restore an encrypted nightly EkiMove database copy.
#
# 1. Download the copy: GitHub > Actions > "Nightly database backup" > the
#    night you want > Artifacts > ekimove-database-YYYY-MM-DD, and unzip it.
#    (Or: gh run download <run id> -R smartexploit/ekimove)
# 2. Make an EMPTY database to restore into. Safest: a new branch in Neon,
#    so the live database is untouched until you have checked the copy.
# 3. Run:  scripts/restore_database_backup.sh ekimove-YYYY-MM-DD.dump.gpg "<empty database address>"
#    You'll be asked to type RESTORE to confirm, then for BACKUP_PASSPHRASE
#    (or set it first: BACKUP_PASSPHRASE='...' scripts/restore_database_backup.sh ...).
# 4. Check the app against that database, then point Render's DATABASE_URL at it.
#
# Needs gpg and the Postgres tools (pg_restore, psql) of the same or a newer
# version than the database.
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "Usage: $0 <copy.dump.gpg> <empty target database address>" >&2
  exit 2
fi
copy="$1"
target="${2/postgresql+psycopg:\/\//postgresql://}"
[ -f "$copy" ] || { echo "No such file: $copy" >&2; exit 2; }
for tool in gpg pg_restore psql; do
  command -v "$tool" > /dev/null || { echo "Please install $tool first." >&2; exit 2; }
done

tables=$(psql "$target" -tAc "select count(*) from information_schema.tables where table_schema = 'public'")
if [ "$tables" != "0" ]; then
  echo "That database already has $tables tables. Restore into an EMPTY database (for example a new Neon branch)." >&2
  exit 1
fi

read -r -p "Type RESTORE to restore $copy into the database above: " answer
[ "$answer" = "RESTORE" ] || { echo "Stopped. Nothing was changed."; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
chmod 700 "$work"
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  printf '%s' "$BACKUP_PASSPHRASE" > "$work/passphrase"
  gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$work/passphrase" \
    --decrypt --output "$work/ekimove.dump" "$copy"
else
  gpg --pinentry-mode loopback --decrypt --output "$work/ekimove.dump" "$copy"
fi
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction -d "$target" "$work/ekimove.dump"

echo
echo "Restored. What came back:"
for table in users ride_requests rides payments earning_entries; do
  printf '  %-16s %s rows\n' "$table" "$(psql "$target" -tAc "select count(*) from $table")"
done
echo "  database version $(psql "$target" -tAc "select version_num from alembic_version")"
echo
echo "Check the app against this database before pointing Render's DATABASE_URL at it."
