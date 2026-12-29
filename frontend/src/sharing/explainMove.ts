import { isStoreFull, MoveError, type MoveProblem } from './shareLocal';

// What a person, or their agent, is told when a project could not be moved.

const problems: Record<MoveProblem, string> = {
  offline: 'You are offline. Connect to the internet and try again.',
  'signed-out': 'Your sign-in has ended. Sign in again to continue.',
  unreachable: 'The server did not answer. Try again.',
  busy: 'There were too many requests. Try again in a minute.',
  'too-large': 'This project is too large to share. Delete tasks you no longer need, or shorten long descriptions.',
  full: 'Your account has reached the limit for online projects or tasks. Delete online projects you no longer need.',
  invalid: 'The server did not accept something in this project.',
  unknown: 'The server could not do this. Try again later.',
  sync: 'Your latest changes could not be synced first, so the project was not moved. Check sync on the Data page, then try again.',
  gone: 'This project is no longer available.',
  'taken-back': 'This project was already online, and has since been deleted there or taken back. The version in this browser was kept. You can share it again.',
  both: 'This project is online now, but it was changed both there and here in the meantime. Nothing was lost: the version in this browser was kept as a personal project. Delete the one you do not need.',
  editing: 'The project kept changing while it was being moved. Stop editing it in other tabs, then try again.',
  'other-account': 'This project is already being moved with another account. Sign in with that account to finish.',
  'not-yours': 'The tasks in this browser belong to another account, so the project cannot come back here. It is still online. Sign in with the other account, or use another browser.',
  locked: 'This browser does not have the key of this project, so the move was stopped. A version that is in this browser stays here. One that is online opens again with your encryption key.',
  'no-room': 'There is not enough room in this browser for the project, so it is still shared. Export a backup, or delete finished tasks to make room.',
  'no-storage': 'This browser does not let SoloBoard store anything, so the project cannot come back here. Use another browser.',
  'not-stored': 'This browser could not save what is needed to do this safely, so nothing was changed. Its storage may be full.',
  'key-needed': 'Sharing needs your current encryption key, and this browser does not have it. Share the project again to enter it.',
  'not-saved': 'This browser refused to save the change. Nothing is lost. Try again.',
};
export const isMoveError = (error: unknown): error is MoveError => error instanceof MoveError;
export const explainMove = (error: unknown) => !isMoveError(error) ? problems.unknown
  : isStoreFull(error) ? 'This browser’s storage is full. Nothing is lost: make room, then try again.'
  : `${problems[error.code]}${error.unfinished && error.code !== 'editing' && error.code !== 'not-saved' && error.code !== 'not-yours' ? ' SoloBoard also tries again by itself once it is connected.' : ''}`;
