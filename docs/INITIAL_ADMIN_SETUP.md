# Initial administrator setup

This is a one-time setup for a fresh development database. Do not use real patient data during this process.

## Before starting

1. Confirm the API is deployed and the database readiness endpoint returns HTTP 200.
2. In the Render dashboard, confirm `BOOTSTRAP_ADMIN_TOKEN` is configured as a secret environment variable for the API service.
3. Generate a strong administrator password (at least 12 characters; use a password manager).
4. Never paste the bootstrap token or administrator password into GitHub, source files, issue trackers, screenshots, or chat messages.

## Create the first administrator

Run this from a trusted terminal. Enter the bootstrap token when prompted so it is not stored in shell history:

```bash
read -s -p "Bootstrap token: " BOOTSTRAP_ADMIN_TOKEN
echo
read -s -p "New admin password: " ADMIN_PASSWORD
echo
curl --fail-with-body -X POST "https://hospital-hmis-api-iwq1.onrender.com/api/auth/bootstrap-admin" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg token "$BOOTSTRAP_ADMIN_TOKEN" --arg username "hospital.admin" --arg password "$ADMIN_PASSWORD" --arg displayName "Hospital Administrator" '{bootstrapToken:$token,username:$username,password:$password,displayName:$displayName}')"
unset BOOTSTRAP_ADMIN_TOKEN ADMIN_PASSWORD
```

Use a unique username and the administrator's approved display name. A successful response is HTTP 201 and returns the new account ID and username, but not the password.

## Immediately after success

- Remove `BOOTSTRAP_ADMIN_TOKEN` from the Render API service environment and allow the service to restart.
- Sign in through the hospital web app.
- Create separate named staff accounts with least-privilege roles; do not share the system administrator account.
- Create cashier accounts before registering and assigning paper receipt books.
- Keep the repository private before adding any non-synthetic operational data.

The endpoint is rate-limited and refuses to create another initial administrator once the users table is non-empty. If the bootstrap endpoint returns 409, an administrator already exists; sign in with the existing administrator account rather than attempting to reset the database.
