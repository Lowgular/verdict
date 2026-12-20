import { Directive, effect, inject, input } from '@angular/core';
import { EditorComponent } from './editor.component';
import { EditorType, EditorUiService } from './editor.ui-service';
import { Comment } from './model';

@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector
  selector: 'lg-editor[comments]',
  standalone: true,
})
export class EditorCommentsDirective {
  private readonly editorUiService = inject(EditorUiService);
  private readonly editor = inject(EditorComponent);

  comments = input<Record<string, Comment[]>>({});

  constructor() {
    effect(() => {
      this.hideComments();
      const path = this.editor.currentPath();
      const comments = path ? this.comments()[path] || [] : [];
      this.addComments(comments, 'modified');
    });
  }

  addComments(comments: Comment[], editor: EditorType) {
    comments.forEach((comment) => {
      const widget = {
        editor: 'default' as EditorType, // fixme
        content: comment.messages.map((m) => m.text).join('\n---\n'),
        range: comment.range,
        button: {
          text: 'show comment',
          colors: comment.messages.map((m) => m.color),
        },
      };
      this.editorUiService.registerContentWidget(widget);
    });

    this.editorUiService.createHighlightRanges(
      comments.map((comment) => ({
        editor: editor,
        range: comment.range,
        color: 'info',
        opacity: 10,
      })),
    );

    // if (comments.length > 0) {
    //   const commentToScroll = comments[0];

    //   this.editorUiService.revealLineInCenter(
    //     commentToScroll.editor,
    //     commentToScroll.range.endLineNumber,
    //   );
    // }
  }

  hideComments() {
    this.editorUiService.hideCommentCodeLenses();
    this.editorUiService.resetHighlight();
    this.editorUiService.removeWidgets();
    this.editorUiService.removeAllViewZones();
  }
}
