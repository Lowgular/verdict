import { Routes } from '@angular/router';

// One page, on the folder the viewer was started in. The address says where it is:
//   /<screenshot id>/<state>   that state's pictures (?note=<id> picks a note on it)
//   /<screenshot id>           goes to its first state;  /  goes to the first screenshot that has pictures
//   /-/notes                   every note of the folder, in a table ("-" is no screenshot's name)
export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./ui/ui.page').then((m) => m.UiPage),
    children: [
      { path: '-/notes', loadComponent: () => import('./ui/notes.view').then((m) => m.NotesView) },
      { path: ':screen/:state', loadComponent: () => import('./ui/screens.view').then((m) => m.ScreensView) },
      { path: ':screen', loadComponent: () => import('./ui/screens.view').then((m) => m.ScreensView) },
      { path: '', pathMatch: 'full', loadComponent: () => import('./ui/screens.view').then((m) => m.ScreensView) },
    ],
  },
  { path: '**', redirectTo: '' },
];
