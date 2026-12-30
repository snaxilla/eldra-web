#!/usr/bin/env bash
set -u

# Connection settings come from the environment; nothing is hard-coded here.
# Example: DIRECTUS_URL=http://localhost:8055 DIRECTUS_TOKEN=<admin token> ./directus_debug.sh
DIRECTUS_URL="${DIRECTUS_URL:?DIRECTUS_URL is not set. Export the Directus base URL, e.g. http://localhost:8055}"
DIRECTUS_TOKEN="${DIRECTUS_TOKEN:?DIRECTUS_TOKEN is not set. Export a Directus admin token for the instance at DIRECTUS_URL}"


echo "== /server/info =="
curl -i -sS \
  -H "Authorization: Bearer ${DIRECTUS_TOKEN}" \
  "${DIRECTUS_URL}/server/info"

echo
echo "== /users/me =="
curl -i -sS \
  -H "Authorization: Bearer ${DIRECTUS_TOKEN}" \
  "${DIRECTUS_URL}/users/me?fields=id,email,role.id,role.name,role.admin_access,role.app_access"
