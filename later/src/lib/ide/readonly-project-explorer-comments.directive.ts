import { Directive, effect, inject, input } from '@angular/core';
import { Comment } from './model';
import { ReadonlyProjectExplorerComponent } from './readonly-project-explorer.component';

@Directive({
  selector:
    // eslint-disable-next-line @angular-eslint/directive-selector
    'lg-project-explorer-readonly[modifiedComments],lg-project-explorer-readonly[originalComments]',
  standalone: true,
})
export class ReadonlyProjectExplorerCommentsDirective {
  private readonly readonlyProjectExplorer = inject(
    ReadonlyProjectExplorerComponent,
  );

  modifiedComments = input.required<Record<string, Comment[]>>();
  originalComments = input.required<Record<string, Comment[]>>();

  constructor() {
    effect(() => {
      this.readonlyProjectExplorer.modifiedComments.set(
        this.buildFilesWithComments(this.modifiedComments()),
      );
      this.readonlyProjectExplorer.originalComments.set(
        this.buildFilesWithComments(this.originalComments()),
      );
    });
  }

  private buildFilesWithComments(pathComments: Record<string, Comment[]>) {
    return Object.keys(pathComments).reduce(
      (acc, path) => {
        const comments = pathComments[path];
        const badges = comments.reduce(
          (acc, comment) => {
            comment.messages.forEach((message) => {
              acc[message.color] = (acc[message.color] || 0) + 1;
            });
            return acc;
          },
          {} as Record<string, number>,
        );
        return {
          ...acc,
          [path]: Object.entries(badges).map(([color, count]) => ({
            color,
            count,
          })),
        };
      },
      {} as Record<string, { count: number; color: string }[]>,
    );
  }
}
