import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideMarkdown } from 'ngx-markdown';
import { routes } from './app.routes';
import { HttpRunStore } from './data/http-run-store';
import { RunStore } from './data/run-store';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes, withComponentInputBinding()),
    provideMarkdown(), // the lifted IDE library renders .md with it
    // Everything the app reads and writes goes through RunStore. This is the one line to change for another backend.
    { provide: RunStore, useClass: HttpRunStore },
  ],
};
