import type { Page } from '@playwright/test';
import { createClient } from '@connectrpc/connect';
import { createGrpcWebTransport } from '@connectrpc/connect-web';
import { SoloBoard } from '../../frontend/src/gen/soloboard/v1/soloboard_connect';
import { readSession } from './auth';
import { appUrl } from './env';

/**
 * A typed client whose requests are sent by the page itself, with the session
 * the page has. It takes the same route as the app: Vite, envoy, backend.
 * It does not refresh the access token, which lasts five minutes.
 */
export function api(page: Page, options: { signedIn?: boolean } = {}) {
  return createClient(SoloBoard, createGrpcWebTransport({
    baseUrl: appUrl,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      const token = options.signedIn === false ? undefined : (await readSession(page))?.token;
      if (token) headers.set('Authorization', `Bearer ${token}`);
      const response = await page.evaluate(async ({ url, headers, body }) => {
        const answer = await fetch(url, { method: 'POST', headers, body: Uint8Array.from(atob(body), c => c.charCodeAt(0)) });
        let binary = '';
        for (const byte of new Uint8Array(await answer.arrayBuffer())) binary += String.fromCharCode(byte);
        return { status: answer.status, headers: [...answer.headers], body: btoa(binary) };
      }, { url: String(input), headers: Object.fromEntries(headers), body: Buffer.from(init?.body as Uint8Array).toString('base64') });
      return new Response(Buffer.from(response.body, 'base64'), { status: response.status, headers: response.headers });
    },
  }));
}
