#!/usr/bin/env bash
# Put the DEMO back to the clean state saved by demo-snapshot.sh (DB + uploads).
# Everything prospects changed since the snapshot is discarded. Production is not touched.
set -euo pipefail
DEMO_BACKEND="$HOME/MediTap-demo/backend"
GOLDEN="$HOME/meditap-demo-golden"

[[ -f "$GOLDEN/db.sqlite3" && -f "$GOLDEN/media.tgz" ]] || {
  echo "No clean snapshot in $GOLDEN — run scripts/demo-snapshot.sh first."
  exit 1
}

sudo systemctl stop gunicorn-demo
trap 'sudo systemctl start gunicorn-demo' EXIT

cp -a "$GOLDEN/db.sqlite3" "$DEMO_BACKEND/db.sqlite3"
rm -rf "$DEMO_BACKEND/media" "$DEMO_BACKEND/demo_sessions"
tar -xzf "$GOLDEN/media.tgz" -C "$DEMO_BACKEND"

echo "Demo reset to the clean snapshot from $(date -r "$GOLDEN/db.sqlite3")."
