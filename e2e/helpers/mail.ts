import { expect } from '@playwright/test';
import { mailUrl } from './env';

type Summary = { ID: string; Subject: string };

/** Waits for an email to this address and returns the link in it. The email is deleted, so the next call waits for a new one. */
export async function linkFromEmail(address: string, subject: RegExp): Promise<string> {
  let found: Summary | undefined;
  await expect.poll(async () => {
    const response = await fetch(`${mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    found = ((await response.json()).messages as Summary[]).find(message => subject.test(message.Subject));
    return Boolean(found);
  }, { message: `${address} should get an email like ${subject}` }).toBe(true);
  const { Text } = await (await fetch(`${mailUrl}/api/v1/message/${found!.ID}`)).json();
  await fetch(`${mailUrl}/api/v1/messages`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: [found!.ID] }) });
  const link = (Text as string).match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error(`No link in the email:\n${Text}`);
  return link;
}
