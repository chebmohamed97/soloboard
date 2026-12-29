import { Inbox } from 'lucide-react';
import { workspaceId } from '../store';
import type { Project } from '../domain/types';

// The Workspace is not a project to the person, so it has an icon where projects have their colour.
export default function ProjectMark({ project }: { project?: Project }) {
  return project?.id === workspaceId ? <Inbox className="workspace-mark" size={15} aria-hidden="true"/> : <i className="project-dot" style={{ background: project?.color }}/>;
}
