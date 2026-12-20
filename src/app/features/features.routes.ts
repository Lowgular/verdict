import { Routes } from '@angular/router';

// The features view: the address is a feature (/<feature>) or a scenario (/<feature>/<scenario>).
export const featuresRoutes: Routes = [
  { path: '**', loadComponent: () => import('./features.page').then((m) => m.FeaturesPage) },
];
