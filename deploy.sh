#!/usr/bin/env bash
# One-command production deploy for TREAT.   Run from anywhere:   ./deploy.sh
#
#   ./deploy.sh            deploy for real
#   DRY_RUN=1 ./deploy.sh  print what it would do, change nothing
#
# What it does, in order:
#   1. Checks the code builds (backend typecheck, then the employee web app with a clean cache).
#   2. If this computer's IP can't reach the server's SSH port, opens port 22 for THIS IP only
#      (one /32 rule on the security group) and closes it again when the script ends, success or not.
#      So the IP allow-list never needs editing by hand, whatever the internet provider does.
#   3. Copies package.json + package-lock.json and runs `npm install` on the server (new libraries),
#      then copies prisma/ and runs `prisma migrate deploy` + `prisma generate`.
#   4. Copies backend/src, the admin and cashier pages and the employee web app, restarts the service.
#   5. Checks the service is healthy and that the live files match what was just sent.
#
# Needs: the AWS CLI logged in as a user allowed to authorize/revoke ingress on the security group
# (only used when SSH is blocked), and the SSH key below.
set -euo pipefail

KEY="$HOME/.ssh/toit-benefits-recovery"
HOST="ubuntu@15.252.60.46"
SG="sg-05a49c863eb54cd95"
REGION="ap-south-1"
APP="/home/ubuntu/app/backend"
SITE="https://treat.ph4.in" # the server screen and admin portal have their own addresses; curl -L follows $SITE/cashier and $SITE/admin there
ROOT="$(cd "$(dirname "$0")" && pwd)"
SSH_OPTS=(-i "$KEY" -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15)
RSYNC_SSH="ssh -i $KEY -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new"
DRY="${DRY_RUN:-}"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
run() { if [ -n "$DRY" ]; then printf '   [dry run] %s\n' "$*"; else "$@"; fi; }
remote() { run ssh "${SSH_OPTS[@]}" "$HOST" "$@"; }

OPENED_CIDR=""
close_ssh() {
  if [ -n "$OPENED_CIDR" ]; then
    step "Closing SSH for $OPENED_CIDR again"
    aws ec2 revoke-security-group-ingress --region "$REGION" --group-id "$SG" --protocol tcp --port 22 --cidr "$OPENED_CIDR" >/dev/null \
      && echo "   closed" || echo "   COULD NOT CLOSE IT - remove the SSH rule for $OPENED_CIDR on $SG by hand"
  fi
}
trap close_ssh EXIT

# ---------- 1. build checks ----------
step "Checking the backend compiles"
if [ -n "$DRY" ]; then echo "   [dry run] tsc --noEmit"; else (cd "$ROOT/backend" && npx tsc --noEmit); fi

step "Building the employee web app (clean cache, same-origin API)"
if [ -n "$DRY" ]; then
  echo "   [dry run] EXPO_PUBLIC_API_URL='' expo export -p web --clear"
else
  (cd "$ROOT/mobile" && EXPO_PUBLIC_API_URL="" npx expo export -p web --clear >/dev/null)
  # A stale cache once baked a test address into the bundle: never ship that.
  if grep -rlE "127\.0\.0\.1|localhost:[0-9]+" "$ROOT/mobile/dist/_expo/static/js/web/" >/dev/null 2>&1; then
    echo "   STOP: the web build contains a localhost address. Not deploying."
    exit 1
  fi
  echo "   build is clean"
fi

# ---------- 2. reach the server ----------
step "Reaching the server"
if [ -n "$DRY" ]; then
  echo "   [dry run] would test SSH, and open port 22 for this computer's IP only if it is blocked"
elif ssh "${SSH_OPTS[@]}" -o ConnectTimeout=6 "$HOST" true 2>/dev/null; then
  echo "   SSH already works from this IP"
else
  MYIP="$(curl -fsS -m 8 https://checkip.amazonaws.com | tr -d '[:space:]')"
  [ -n "$MYIP" ] || { echo "   could not find this computer's public IP"; exit 1; }
  echo "   SSH is blocked for $MYIP: opening port 22 for $MYIP/32 only, until the script ends"
  if out="$(aws ec2 authorize-security-group-ingress --region "$REGION" --group-id "$SG" --protocol tcp --port 22 --cidr "$MYIP/32" 2>&1)"; then
    OPENED_CIDR="$MYIP/32"
  elif echo "$out" | grep -q "InvalidPermission.Duplicate"; then
    echo "   (that rule already exists, leaving it as it is)"
  else
    echo "$out"
    echo "   Could not open SSH. Add an SSH rule for $MYIP/32 on security group $SG in the AWS console, then run this again."
    exit 1
  fi
  for _ in 1 2 3 4 5 6; do
    ssh "${SSH_OPTS[@]}" -o ConnectTimeout=6 "$HOST" true 2>/dev/null && break
    sleep 3
  done
  ssh "${SSH_OPTS[@]}" -o ConnectTimeout=10 "$HOST" true || { echo "   still can't reach the server over SSH"; exit 1; }
fi

# ---------- 3. libraries, database ----------
step "Installing new backend libraries on the server"
remote "node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)' || { echo '   STOP: the server runs Node.js older than 20; nodemailer needs 20+'; exit 1; }"
run rsync -az -e "$RSYNC_SSH" "$ROOT/backend/package.json" "$ROOT/backend/package-lock.json" "$HOST:$APP/"
remote "cd $APP && npm install --no-audit --no-fund"
step "Copying the database schema and migrations"
run rsync -az -e "$RSYNC_SSH" --exclude .DS_Store "$ROOT/backend/prisma/" "$HOST:$APP/prisma/"
step "Applying migrations on the server"
remote "cd $APP && npx prisma migrate deploy && npx prisma generate >/dev/null && npx prisma migrate status | tail -2"

# ---------- 4. code ----------
step "Copying backend source, admin page, cashier page"
run rsync -az -e "$RSYNC_SSH" --exclude .DS_Store "$ROOT/backend/src/" "$HOST:$APP/src/"
run rsync -az -e "$RSYNC_SSH" --exclude .DS_Store "$ROOT/backend/public/admin/" "$HOST:$APP/public/admin/"
run rsync -az -e "$RSYNC_SSH" --exclude .DS_Store "$ROOT/backend/public/cashier/" "$HOST:$APP/public/cashier/"
step "Copying the employee web app"
run rsync -az --delete -e "$RSYNC_SSH" --exclude .DS_Store "$ROOT/mobile/dist/" "$HOST:$APP/public/app/"

step "Restarting the service"
# Only builds if the service runs compiled code (dist/); today it runs the source directly.
remote "cd $APP && if systemctl cat toit-backend | grep -q 'dist/'; then npm run build; fi; sudo systemctl restart toit-backend; sleep 4; systemctl is-active toit-backend; curl -fsS localhost:4000/health; echo; journalctl -u toit-backend -n 6 --no-pager | cut -c1-160"

# ---------- 5. verify ----------
step "Checking the live site serves what was just sent"
if [ -n "$DRY" ]; then
  echo "   [dry run] compare live cashier/app.js and the web app's bundle with the local copies"
else
  LOCAL_C="$(md5 -q "$ROOT/backend/public/cashier/app.js" 2>/dev/null || md5sum "$ROOT/backend/public/cashier/app.js" | cut -d' ' -f1)"
  LIVE_C="$(curl -fsSL -m 20 "$SITE/cashier/app.js" | md5 -q 2>/dev/null || curl -fsSL -m 20 "$SITE/cashier/app.js" | md5sum | cut -d' ' -f1)"
  [ "$LOCAL_C" = "$LIVE_C" ] && echo "   cashier screen: live matches" || { echo "   cashier screen: LIVE DIFFERS from local"; exit 1; }
  LOCAL_B="$(grep -o 'entry-[a-f0-9]*\.js' "$ROOT/mobile/dist/index.html" | head -1)"
  curl -fsSL -m 20 "$SITE/" | grep -q "$LOCAL_B" && echo "   employee app: live serves $LOCAL_B" || { echo "   employee app: LIVE DIFFERS from local"; exit 1; }
  curl -fsS -m 10 "$SITE/health" >/dev/null && echo "   site health: ok"
fi

step "Deployed."
