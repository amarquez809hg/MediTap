#!/usr/bin/env bash
# Update the DEMO backend (https://meditap.ai/demo-api/) on the VM. Never touches ~/MediTap (production).
# Resets demo code to origin/$BRANCH but keeps the demo SQLite DB and uploads (both gitignored).
# The demo UI is the regular production frontend (Demo button on the home page), so no build here.
#   bash ~/MediTap-demo/scripts/demo-deploy.sh            # branch feature/portal-split
#   BRANCH=main bash ~/MediTap-demo/scripts/demo-deploy.sh
set -euo pipefail
BRANCH="${BRANCH:-feature/portal-split}"
DEMO="$HOME/MediTap-demo"
ENV_FILE=/etc/meditap-demo.env

[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE (see deploy/demo/meditap-demo.env.example)"; exit 1; }
grep -q '^MEDITAP_DEMO_MODE=1$' "$ENV_FILE" || { echo "Refusing: MEDITAP_DEMO_MODE=1 not set in $ENV_FILE"; exit 1; }
cd "$DEMO"

DB=backend/db.sqlite3
DB_BAK=/tmp/meditap-demo-db-pre-deploy.sqlite3
[[ -f "$DB" ]] && cp -a "$DB" "$DB_BAK"
git fetch origin "$BRANCH"
git reset --hard "origin/$BRANCH"
[[ -f "$DB_BAK" ]] && mv "$DB_BAK" "$DB"

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

[[ -d venv ]] || python3 -m venv venv
venv/bin/pip install -q -r backend/requirements.txt gunicorn
(cd backend && ../venv/bin/python manage.py migrate --noinput && ../venv/bin/python manage.py seed_demo_accounts)

sudo systemctl restart gunicorn-demo
echo ""
git log -1 --oneline
echo "Demo backend updated. Check: curl -s -o /dev/null -w '%{http_code}\n' -X POST https://meditap.ai/demo-api/api/demo/login/  (expect 401)"
