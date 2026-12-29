import { keycloakUrl } from './env';

// Stands in for Google: a second realm that the app's realm offers as "google",
// with the settings infra/keycloak/configure-realm.sh gives the real one.
const realm = 'stand-in-google';
export const googlePassword = 'google-only-password';

async function admin(method: string, path: string, body?: unknown) {
  const login = await fetch(`${keycloakUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: 'test-only-admin' }),
  });
  const { access_token } = await login.json();
  const response = await fetch(`${keycloakUrl}/admin/realms${path}`, {
    method, headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok && !(method === 'DELETE' && response.status === 404)) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
}

export async function removeGoogle() {
  await admin('DELETE', '/soloboard/identity-provider/instances/google');
  await admin('DELETE', `/${realm}`);
}

export async function addGoogle(emails: string[]) {
  await removeGoogle();
  await admin('POST', '', {
    realm, enabled: true,
    clients: [{ clientId: 'soloboard', secret: 'test-only', redirectUris: [`${keycloakUrl}/realms/soloboard/broker/google/endpoint`] }],
    users: emails.map(email => ({ username: email, email, emailVerified: true, enabled: true, firstName: 'Gina', lastName: 'Google', credentials: [{ type: 'password', value: googlePassword }] })),
  });
  const inside = `http://localhost:8080/auth/realms/${realm}/protocol/openid-connect`;
  await admin('POST', '/soloboard/identity-provider/instances', {
    alias: 'google', displayName: 'Google', providerId: 'oidc', enabled: true,
    config: {
      clientId: 'soloboard', clientSecret: 'test-only', clientAuthMethod: 'client_secret_post', defaultScope: 'openid email profile',
      authorizationUrl: `${keycloakUrl}/realms/${realm}/protocol/openid-connect/auth`, tokenUrl: `${inside}/token`, jwksUrl: `${inside}/certs`,
      useJwksUrl: 'true', validateSignature: 'true',
    },
  });
}
