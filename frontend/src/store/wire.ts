import type { Column as WireColumn } from '../gen/soloboard/v1/soloboard_pb';
import { columnColors } from '../domain/columns';
import type { Column } from '../domain/types';

// The server does not know the names, which are encrypted. Until they are read, the columns have numbers.
export const columnsFromWire = (columns: WireColumn[]) => columns.map(({ id, color, done }, index): Column => ({ id, name: `Column ${index + 1}`, color: columnColors.find(c => c === color) ?? 'gray', done }));
