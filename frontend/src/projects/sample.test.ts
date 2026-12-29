import { expect, test } from 'bun:test';
import { daysUntil } from '../domain/dates';
import type { StoreError } from '../store/local';
import { at, openTabs, project, task } from '../store/testing';
import { addSample } from './sample';

test('the sample is added next to what is there, and can be stored and read again', async () => {
  const { tabs: [tab, other] } = openTabs(2);
  await tab.createTask({ projectId: 'workspace', title: 'Mine', description: '', status: 'todo', subtasks: [] });
  const sample = await tab.change(addSample);
  other.refresh();
  const { projects, tasks } = other.snapshot().data;
  expect(projects.map(p => p.id)).toEqual(['workspace', sample.id]);
  expect(tasks.filter(t => t.projectId === 'workspace').map(t => t.title)).toEqual(['Mine']);
  expect(tasks.filter(t => t.projectId === sample.id)).toHaveLength(7);
});

test('a browser that is full gets none of the sample', async () => {
  const { tabs: [tab], storage } = openTabs(1);
  storage.limit = 1500;
  expect(await tab.change(addSample).then(() => '', error => (error as StoreError).code)).toBe('full');
  expect(tab.snapshot().data.projects).toHaveLength(1);
  expect(tab.snapshot().data.tasks).toEqual([]);
});

test('its dates are in the coming week, and every id is used once', () => {
  const { board } = addSample({ projects: [project('workspace')], tasks: [task('a')], notes: [] }, at(1));
  const due = board.tasks.flatMap(t => t.due ? [daysUntil(t.due)] : []);
  expect(due).toEqual([2, 4, 6]);
  const ids = [...board.tasks, ...board.tasks.flatMap(t => t.subtasks)].map(item => item.id);
  expect(new Set(ids).size).toBe(ids.length);
});
