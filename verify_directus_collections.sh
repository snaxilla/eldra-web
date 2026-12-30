#!/usr/bin/env bash
set -euo pipefail

# Connection settings come from the environment; nothing is hard-coded here.
# Example: DIRECTUS_URL=http://localhost:8055 DIRECTUS_TOKEN=<admin token> ./verify_directus_collections.sh
DIRECTUS_URL="${DIRECTUS_URL:?DIRECTUS_URL is not set. Export the Directus base URL, e.g. http://localhost:8055}"
DIRECTUS_TOKEN="${DIRECTUS_TOKEN:?DIRECTUS_TOKEN is not set. Export a Directus admin token for the instance at DIRECTUS_URL}"

for path in \
  "/collections/worlds" \
  "/collections/entities" \
  "/collections/block_instances" \
  "/fields/worlds" \
  "/fields/entities" \
  "/fields/block_instances"
do
  echo
  echo "=== GET ${path} ==="
  curl -sS -o /tmp/directus_check.json -w "HTTP %{http_code}\n" \
    -H "Authorization: Bearer ${DIRECTUS_TOKEN}" \
    "${DIRECTUS_URL}${path}"
  cat /tmp/directus_check.json
  echo
done
