#!/bin/bash
# Script to disable SSL requirement for Keycloak master realm
# This is needed for local development

set -e

echo "Waiting for Keycloak to be ready..."
sleep 10

echo "Configuring Keycloak master realm to disable SSL requirement..."

# Wait for Keycloak to be fully started
until docker compose exec -T keycloak /opt/keycloak/bin/kcadm.sh config credentials \
  --server http://localhost:8080 \
  --realm master \
  --user admin \
  --password admin 2>/dev/null; do
  echo "Waiting for Keycloak admin API..."
  sleep 5
done

# Disable SSL requirement for master realm
docker compose exec -T keycloak /opt/keycloak/bin/kcadm.sh update realms/master -s sslRequired=none

echo "✅ Master realm SSL requirement disabled!"
echo "You can now access Keycloak Admin Console at: http://localhost:8080/admin"
