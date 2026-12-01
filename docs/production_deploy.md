# Production deploy (single host)

Stack in `infra/prod/`: Caddy (auto Let's Encrypt, SPA + `/api/*` proxy incl. WebSocket), FastAPI backend, MongoDB, Mosquitto with mutual TLS on 8883 (reuses `infra/mqtt/` config and ACLs).

## Prerequisites
- Production domain: `mycoiltubingpocketsupports.tech`; `www` and `mqtt` subdomains must point at the host. Configure `PUBLIC_DOMAIN`, `PUBLIC_APP_URL`, `PUBLIC_API_URL`, and `MQTT_DOMAIN` in `.env.prod`.
- Ports 80, 443, and 8883 must be open.
- Docker with the compose plugin, Node + yarn (frontend build).

## Deploy
```bash
cd infra/prod
cp .env.prod.example .env.prod && chmod 600 .env.prod   # fill in secrets; keep HITL_ENFORCE_OUTBOUND=true
./deploy.sh
```
`deploy.sh` is re-runnable: it refuses to run unless `APP_ENV=production`, `HITL_ENFORCE_OUTBOUND=true`, all production URLs/hostnames are configured, and `BETA_TEST_MODE` is off. It then provisions PKI, builds `frontend/build`, runs `docker compose up -d --build`, and waits for mongo/backend/mosquitto health and the configured app URL. Use `SKIP_FRONTEND_BUILD=1` to reuse an existing build.

- `www.mycoiltubingpocketsupports.tech` → 308 redirect to the configured apex. The apex serves the SPA (`try_files /index.html`) with HSTS, nosniff, `X-Frame-Options: DENY`, Referrer-Policy and CSP.
- `provision_domain_certs.sh` creates the CA, a server cert for `MQTT_DOMAIN`, and the `cloud-consumer` client cert in `infra/prod/pki/` (kept if still valid). Issue rig certs with `PKI_DIR=infra/prod/pki infra/mqtt/provision_rig_cert.sh rig <org> <rig>`, then `docker kill -s HUP` the mosquitto container to reload ACLs.

## Verify
```bash
STAGING_BASE_URL="$PUBLIC_APP_URL" \
MQTT_HOST="$MQTT_DOMAIN" MQTT_TLS_CA=infra/prod/pki/ca.crt \
MQTT_CLIENT_CERT=infra/prod/pki/cloud-consumer.crt MQTT_CLIENT_KEY=infra/prod/pki/cloud-consumer.key \
HITL_ENFORCE_OUTBOUND=true python backend/scripts/staging_connectivity_check.py --strict
```
Checks HTTPS TLS (chain, hostname, expiry), `/api/health`, the `/api/liveops/ws` WebSocket upgrade (101, or 401/403 meaning the app refused an unauthenticated socket), mTLS on :8883 (client cert accepted, cert-less client rejected) and `HITL_ENFORCE_OUTBOUND=true`, plus the existing env/route/tenant/audit checks. `--strict` exits 1 on any warning.

## Notes
- The backend container healthcheck uses `/api/`.
- `infra/prod/.gitignore` excludes `.env.prod` and `pki/`; never commit them.
