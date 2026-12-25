import { lazy } from 'react';

const DesignView = lazy(() => import('../pages/DesignView.jsx'));
const TasksView = lazy(() => import('../pages/TasksView.jsx'));
const OverviewView = lazy(() => import('../pages/OverviewView.jsx'));
const FilesView = lazy(() => import('../pages/FilesView.jsx'));

/**
 * View registry — single source of truth for top-level dashboard views.
 * Every view is a React component rendered by ViewShell into #content
 * (the legacy owner split ended with the canvas migration, T-340).
 */
export const VIEWS = [
  { id: 'overview', label: 'Overview', component: OverviewView },
  // Topics and ideas (T-543-10). The id is older than the name: links, widgets
  // and saved state use it.
  { id: 'ideas', label: 'Design', component: DesignView },
  { id: 'tasks', label: 'Tasks', component: TasksView },
  { id: 'files', label: 'Files', component: FilesView },
];

export function getView(id) {
  return VIEWS.find(v => v.id === id);
}
