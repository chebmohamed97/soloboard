import { expect, test } from 'bun:test';
import { groups, isPartly, permissions, usualAppPermissions, usualPermissions } from './permissions';

test('the simple switches cover every permission once', () => {
  expect(groups.flatMap(g => g.permissions).sort()).toEqual([...permissions].sort());
});

test('at first, agents work on notes but cannot delete them', () => {
  expect(usualAppPermissions).toEqual(['work_on_notes']);
});

test('at first, no simple switch is only partly on', () => {
  expect(groups.some(g => isPartly(g.permissions, usualPermissions))).toBe(false);
  expect(isPartly(groups[0].permissions, ['edit_tasks'])).toBe(true);
});
