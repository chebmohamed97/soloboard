import type { ReactNode } from 'react';
import type { Column } from '../domain/types';

type Props = { column: Pick<Column, 'name' | 'color'>; title: string; description: string; steps: { title: string; done: boolean }[]; children?: ReactNode };

// Only a picture of a task: inert, so it cannot be focused or clicked.
export default function ExampleCard({ column, title, description, steps, children }: Props) {
  return <div className="about-example" inert>
    <div className={`board-column color-${column.color}`}>
      <div className="column-heading"><i className="status-dot"/><h2>{column.name}</h2><span className="count">1</span></div>
      <div className="task-card">
        <div className="task-card-head"><span className="done-toggle"/><span className="task-title">{title}</span></div>
        <span className="task-description">{description}</span>
        <ul className="card-steps">{steps.map(step => <li key={step.title}><label className={step.done ? 'done' : undefined}><input type="checkbox" checked={step.done} readOnly/><span>{step.title}</span></label></li>)}</ul>
        {children}
      </div>
    </div>
  </div>;
}
