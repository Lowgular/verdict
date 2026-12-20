import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', loadComponent: () => import('./runs/runs.page').then((m) => m.RunsPage), title: 'Runs' },
  {
    path: 'runs/:run',
    loadComponent: () => import('./run/run.page').then((m) => m.RunPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'screens' },
      { path: 'screens', loadComponent: () => import('./run/screens.tab').then((m) => m.ScreensTab) },
      { path: 'scenarios', loadComponent: () => import('./run/scenarios.tab').then((m) => m.ScenariosTab) },
      { path: 'code', loadComponent: () => import('./run/code.tab').then((m) => m.CodeTab) },
      { path: 'notes', loadComponent: () => import('./run/notes.tab').then((m) => m.NotesTab) },
    ],
  },
  { path: '**', redirectTo: '' },
];
