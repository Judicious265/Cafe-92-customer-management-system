#!/usr/bin/env bash
# End-to-end test of the customer auth flows in a real browser.
# Uses an in-memory stand-in for Supabase's REST API and for the SMS gateway, so no
# accounts, keys or network are needed. Requires: npm i -D playwright && npx playwright install chromium
set -euo pipefail
cd "$(dirname "$0")/../.."

export NEXT_PUBLIC_SUPABASE_URL=http://localhost:54398
export NEXT_PUBLIC_SUPABASE_ANON_KEY=anon
export SUPABASE_SERVICE_ROLE_KEY=svc
export CUSTOMER_SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(36).toString('base64'))")"
export AT_USERNAME=e2e AT_API_KEY=e2e-key AT_BASE_URL=http://localhost:54398/sms

node tests/e2e/mock-backend.mjs & MOCK=$!
APP=""
trap 'kill $MOCK $APP 2>/dev/null || true' EXIT

npm run build
npm run start -- -p 3130 & APP=$!
for _ in $(seq 1 30); do curl -fs http://localhost:3130/login >/dev/null && break; sleep 1; done
node tests/e2e/e2e.mjs
