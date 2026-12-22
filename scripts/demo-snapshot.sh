#!/usr/bin/env bash
# Save the current DEMO data (DB + uploads) as the "clean" state that demo-reset.sh restores.
# Run once after preparing the demo patients, and again whenever the clean demo should change.
set -euo pipefail
DEMO_BACKEND="$HOME/MediTap-demo/backend"
GOLDEN="$HOME/meditap-demo-golden"

[[ -f "$DEMO_BACKEND/db.sqlite3" ]] || { echo "No demo DB at $DEMO_BACKEND/db.sqlite3"; exit 1; }
mkdir -p "$GOLDEN"

sudo systemctl stop gunicorn-demo
trap 'sudo systemctl start gunicorn-demo' EXIT

if [[ -f "$GOLDEN/db.sqlite3" ]]; then
  stamp=$(date +%F-%H%M%S)
  mv "$GOLDEN/db.sqlite3" "$GOLDEN/db.sqlite3.prev-$stamp"
  [[ -f "$GOLDEN/media.tgz" ]] && mv "$GOLDEN/media.tgz" "$GOLDEN/media.tgz.prev-$stamp"
fi
cp -a "$DEMO_BACKEND/db.sqlite3" "$GOLDEN/db.sqlite3"
mkdir -p "$DEMO_BACKEND/media"
tar -czf "$GOLDEN/media.tgz" -C "$DEMO_BACKEND" media

echo "Clean demo state saved in $GOLDEN ($(date))."
