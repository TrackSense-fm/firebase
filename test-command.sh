#!/bin/bash
# Send a transport command to a device via the universal command channel.
#
# Usage:
#   ./test-command.sh <uid> <action> [index]
#
# Actions (no index):  play  pause  skipNext  skipPrevious  toggleShuffle  cycleRepeat
# Actions (with index): skipTo <n>   requeue <n>
#
# Examples:
#   ./test-command.sh abc123uid pause
#   ./test-command.sh abc123uid skipTo 3
#   ./test-command.sh abc123uid requeue 5
#
# Your UID is visible in Firebase console → Authentication → Users.

FB_UID=$1
ACTION=$2
INDEX=$3

if [ -z "$FB_UID" ] || [ -z "$ACTION" ]; then
  echo "Usage: $0 <uid> <action> [index]"
  exit 1
fi

ISSUED_AT=$(node -e "console.log(Date.now())")
DB_PATH="/users/$FB_UID/command"

if [ -n "$INDEX" ]; then
  PAYLOAD="{\"action\":\"$ACTION\",\"index\":$INDEX,\"issuedAt\":$ISSUED_AT,\"issuerID\":\"test-script\"}"
else
  PAYLOAD="{\"action\":\"$ACTION\",\"issuedAt\":$ISSUED_AT,\"issuerID\":\"test-script\"}"
fi

echo "→ $DB_PATH  $PAYLOAD"
echo "$PAYLOAD" | npx -y firebase-tools@latest database:set \
  --project resonate-ra \
  -f \
  "$DB_PATH"
