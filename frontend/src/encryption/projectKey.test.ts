import { describe, expect, test } from 'bun:test';
import { DamagedError } from '../backup/gzip';
import { createProjectKey, openContent, openCopy, projectKeyId, readProjectKey, sealContent, sealCopy } from './projectKey';
import { createEncryptionKey } from './encryptionKey';

describe('the key of a project', () => {
  test('is random, and its ID does not change', async () => {
    const key = createProjectKey();
    expect(readProjectKey(key)).toBe(key);
    expect(createProjectKey()).not.toBe(key);
    expect(await projectKeyId(key)).toMatch(/^[0-9a-f]{16}$/);
    expect(await projectKeyId(key)).toBe(await projectKeyId(key));
    for (const wrong of ['', key.slice(1), `${key}A`, `${key.slice(0, 42)}!`]) expect(readProjectKey(wrong)).toBe('');
  });

  test('opens only what it sealed, as the same kind', async () => {
    const key = createProjectKey(), sealed = await sealContent('Buy fünf 🍏', key, 'task');
    expect(new TextDecoder().decode(sealed)).not.toContain('Buy');
    expect(new TextDecoder().decode(sealed.slice(0, 4))).toBe('SBE1');
    expect(await openContent(sealed, key, 'task')).toBe('Buy fünf 🍏');
    const changed = sealed.slice();
    changed[changed.length - 1] ^= 1;
    for (const wrong of [() => openContent(sealed, key, 'project'), () => openContent(sealed, createProjectKey(), 'task'), () => openContent(changed, key, 'task'), () => openContent(new Uint8Array(), key, 'task')])
      expect(await wrong().catch(error => error)).toBeInstanceOf(DamagedError);
  });
});

test('the copy for other devices opens only with the encryption key, and only as the key of its project', async () => {
  const key = createProjectKey(), id = await projectKeyId(key), recovery = createEncryptionKey(), copy = await sealCopy(key, recovery);
  expect(copy.length).toBe(64);
  expect(await openCopy(copy, id, recovery)).toBe(key);
  expect(await openCopy(copy, id, createEncryptionKey())).toBeNull();
  expect(await openCopy(copy, await projectKeyId(createProjectKey()), recovery)).toBeNull();
  expect(await openCopy(new Uint8Array(), id, recovery)).toBeNull();
});
