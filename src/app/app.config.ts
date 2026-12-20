import { ApplicationConfig, inject, provideAppInitializer, provideZoneChangeDetection } from '@angular/core';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { routes } from './app.routes';
import { codeRoutes } from './code/code.routes';
import { featuresRoutes } from './features/features.routes';
import { Views } from './data/views';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes, withComponentInputBinding()),
    // the server says what it shows: the pictures of a folder (view ui), the code of a run (view code), or its features
    provideAppInitializer(async () => {
      const router = inject(Router);
      const views = inject(Views);
      try {
        const config = await (await fetch('/api/config', { cache: 'no-store' })).json();
        if (config?.views) views.has.set(config.views);
        if (config?.view === 'code') router.resetConfig(codeRoutes);
        if (config?.view === 'features') router.resetConfig(featuresRoutes);
        if (config?.view === 'all') {
          // one window: each view under its own start; / goes to the first one there is
          views.all.set(true);
          const has = config.views ?? {};
          const first = ['code', 'features', 'ui'].find((k) => has[k]) ?? 'ui';
          router.resetConfig([
            ...(has.code ? [{ path: 'code', children: codeRoutes }] : []),
            ...(has.features ? [{ path: 'features', children: featuresRoutes }] : []),
            ...(has.ui ? [{ path: 'ui', children: routes }] : []),
            { path: '**', redirectTo: first },
          ]);
        }
      } catch { /* the ui view says what is wrong */ }
    }),
  ],
};
