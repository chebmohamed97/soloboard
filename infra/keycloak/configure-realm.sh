#!/bin/sh
# Applies the sign-in settings to the realm each time the stack starts, because
# realm-export.json is only imported once. The e2e stack runs it too.
set -eu

KCADM=/opt/keycloak/bin/kcadm.sh
SERVER=http://keycloak:8080/auth
REALM=soloboard

"$KCADM" config credentials \
  --server "$SERVER" \
  --realm master \
  --user "$KEYCLOAK_ADMIN_USERNAME" \
  --password "$KEYCLOAK_ADMIN_PASSWORD"

# Hardening that a realm import does not apply to an existing realm.
client_id() {
  "$KCADM" get clients -r "$REALM" -q "clientId=$1" --fields id --format csv --noquotes
}
"$KCADM" update "clients/$(client_id soloboard-web)" -r "$REALM" -s 'attributes."pkce.code.challenge.method"=S256'
"$KCADM" update "clients/$(client_id admin-cli)" -r "$REALM" -s directAccessGrantsEnabled=false
echo "Sign-in clients hardened for realm $REALM."

# Only the app's own address may start a sign-in. The e2e stack sets its addresses
# in the realm file instead.
if [ -n "${SOLOBOARD_URL:-}" ]; then
  "$KCADM" update "clients/$(client_id soloboard-web)" -r "$REALM" \
    -s "rootUrl=$SOLOBOARD_URL" \
    -s "redirectUris=[\"$SOLOBOARD_URL/*\"]" \
    -s "webOrigins=[\"$SOLOBOARD_URL\"]"
  echo "Sign-in allowed from $SOLOBOARD_URL."
fi

# The backend signs in as itself to delete the accounts of people who ask for it.
# It may manage users and nothing else, and nobody can sign in through it.
if [ -z "$(client_id soloboard-backend)" ]; then
  "$KCADM" create clients -r "$REALM" -s clientId=soloboard-backend
fi
"$KCADM" update "clients/$(client_id soloboard-backend)" -r "$REALM" \
  -s enabled=true \
  -s publicClient=false \
  -s serviceAccountsEnabled=true \
  -s standardFlowEnabled=false \
  -s implicitFlowEnabled=false \
  -s directAccessGrantsEnabled=false \
  -s "secret=$KEYCLOAK_BACKEND_SECRET"
"$KCADM" add-roles -r "$REALM" --uusername service-account-soloboard-backend --cclientid realm-management --rolename manage-users
# Keycloak's admin API only answers tokens with this built-in scope.
admin_scope=$("$KCADM" get client-scopes -r "$REALM" --fields id,name --format csv --noquotes | grep ',kc-admin-api$' | cut -d, -f1)
[ -n "$admin_scope" ]
"$KCADM" update "clients/$(client_id soloboard-backend)/default-client-scopes/$admin_scope" -r "$REALM" -n -b '{}'
echo "Account deletion configured for realm $REALM."

if [ -n "${GOOGLE_CLIENT_ID:-}" ] && [ -n "${GOOGLE_CLIENT_SECRET:-}" ]; then
  if "$KCADM" get identity-provider/instances/google -r "$REALM" >/dev/null 2>&1; then
    "$KCADM" update identity-provider/instances/google -r "$REALM" \
      -s enabled=true \
      -s "config.clientId=$GOOGLE_CLIENT_ID" \
      -s "config.clientSecret=$GOOGLE_CLIENT_SECRET"
  else
    "$KCADM" create identity-provider/instances -r "$REALM" \
      -s alias=google \
      -s providerId=google \
      -s enabled=true \
      -s "config.clientId=$GOOGLE_CLIENT_ID" \
      -s "config.clientSecret=$GOOGLE_CLIENT_SECRET"
  fi
  echo "Google identity provider configured for realm $REALM."
else
  echo "Google identity provider not configured: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."
fi

# Without email, nobody could verify an address or replace a forgotten password.
if [ -z "${SMTP_HOST:-}" ]; then
  "$KCADM" update "realms/$REALM" -s registrationAllowed=false -s resetPasswordAllowed=false
  echo "Email accounts are off: set SMTP_HOST and the other SMTP settings."
  exit 0
fi

# One rule keeps people out of each other's accounts: nobody gets into an account
# before showing that they can read email sent to its address. Otherwise somebody
# could register another person's address and wait for its owner to turn up.
# - Registering asks for no password. It sends the "choose a password" link and
#   does not sign in the browser that asked.
# - A first Google sign-in cannot change the address Google gives.
# - An account's address never changes (editUsernameAllowed, since the address is
#   the username).
# So verifyEmail stays off: it would only send a second email. The step behind it
# is off as well, because Keycloak adds it when Google is linked to an account,
# right after the person has opened the link in the email about that.
executions() {
  "$KCADM" get "authentication/flows/$1/executions" -r "$REALM" --fields id,providerId --format csv --noquotes
}
# Without a priority, Keycloak would move the step to the front of its flow.
require() { # flow, provider, requirement, priority
  execution=$(executions "$1" | grep ",$2\$" | cut -d, -f1)
  [ -n "$execution" ]
  "$KCADM" update "authentication/flows/$1/executions" -r "$REALM" -n -b "{\"id\":\"$execution\",\"requirement\":\"$3\",\"priority\":$4}"
}
if ! executions email-registration >/dev/null 2>&1; then
  "$KCADM" create authentication/flows/registration/copy -r "$REALM" -s newName=email-registration
fi
if ! executions email-registration | grep -q ',reset-credential-email$'; then
  "$KCADM" create authentication/flows/email-registration/executions/execution -r "$REALM" -s provider=reset-credential-email
fi
require email-registration registration-password-action DISABLED 50
require email-registration reset-credential-email REQUIRED 90
require first%20broker%20login idp-review-profile DISABLED 10
"$KCADM" update authentication/required-actions/VERIFY_EMAIL -r "$REALM" -s enabled=false

# Keycloak sends one of these emails per person every 30 seconds, and drops any
# other without saying so. The email for registering does not count, or somebody
# who then uses "Forgot password" would wait for an email that never comes.
registration_email=$(executions email-registration | grep ',reset-credential-email$' | cut -d, -f1)
if ! "$KCADM" get authentication/flows/email-registration/executions -r "$REALM" --fields providerId,authenticationConfig --format csv --noquotes | grep -q '^reset-credential-email,.'; then
  "$KCADM" create "authentication/executions/$registration_email/config" -r "$REALM" -s alias=registration-email -s "config.emailResendCooldownSeconds=0"
fi

# The same email is sent for a new account and for a forgotten password.
"$KCADM" create localization/en -r "$REALM" -f - <<'JSON'
{
  "emailSentMessage": "Check your email for a link to choose your password. It can take a minute to arrive.",
  "accountUpdatedMessage": "Your password is saved. You can sign in now.",
  "backToApplication": "Open SoloBoard",
  "passwordResetSubject": "Choose your SoloBoard password",
  "passwordResetBody": "Open this link to choose the password for your {2} account:\n\n{0}\n\nThe link works once and expires within {3}.\n\nIf you did not ask for this, ignore this email. Nothing will change.",
  "passwordResetBodyHtml": "<p>Open this link to choose the password for your {2} account:</p><p><a href=\"{0}\">Choose a password</a></p><p>The link works once and expires within {3}.</p><p>If you did not ask for this, ignore this email. Nothing will change.</p>"
}
JSON

# The last name is optional. The first name is not: without one, the other
# members of a shared project would see the email address instead.
"$KCADM" update users/profile -r "$REALM" -f - <<'JSON'
{
  "attributes": [
    { "name": "username", "displayName": "${username}", "permissions": { "view": ["admin", "user"], "edit": ["admin", "user"] },
      "validations": { "length": { "min": 3, "max": 255 }, "username-prohibited-characters": {}, "up-username-not-idn-homograph": {} } },
    { "name": "email", "displayName": "${email}", "required": { "roles": ["user"] }, "permissions": { "view": ["admin", "user"], "edit": ["admin", "user"] },
      "validations": { "email": {}, "length": { "max": 255 } } },
    { "name": "firstName", "displayName": "${firstName}", "required": { "roles": ["user"] }, "permissions": { "view": ["admin", "user"], "edit": ["admin", "user"] },
      "validations": { "length": { "max": 255 }, "person-name-prohibited-characters": {} } },
    { "name": "lastName", "displayName": "${lastName}", "permissions": { "view": ["admin", "user"], "edit": ["admin", "user"] },
      "validations": { "length": { "max": 255 }, "person-name-prohibited-characters": {} } }
  ]
}
JSON

auth=false
[ -z "${SMTP_USER:-}" ] || auth=true
# Links in emails work for an hour instead of five minutes.
"$KCADM" update "realms/$REALM" \
  -s registrationAllowed=true \
  -s registrationFlow=email-registration \
  -s registrationEmailAsUsername=true \
  -s editUsernameAllowed=false \
  -s verifyEmail=false \
  -s resetPasswordAllowed=true \
  -s 'passwordPolicy=length(10) and notEmail(undefined)' \
  -s actionTokenGeneratedByUserLifespan=3600 \
  -s "smtpServer.host=$SMTP_HOST" \
  -s "smtpServer.port=$SMTP_PORT" \
  -s "smtpServer.from=$SMTP_FROM" \
  -s smtpServer.fromDisplayName=SoloBoard \
  -s "smtpServer.starttls=$auth" \
  -s "smtpServer.auth=$auth" \
  -s "smtpServer.user=${SMTP_USER:-}" \
  -s "smtpServer.password=${SMTP_PASSWORD:-}"
echo "Email accounts are on for realm $REALM."
