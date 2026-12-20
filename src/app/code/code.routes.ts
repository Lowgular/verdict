import { Routes } from '@angular/router';

// The code view: the address is the file, /<path of the file>?note=<id> — always a file of the run's code.
export const codeRoutes: Routes = [
  { path: '**', loadComponent: () => import('./code.page').then((m) => m.CodePage) },
];
