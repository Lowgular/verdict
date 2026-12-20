import { Directive, effect, inject, input } from '@angular/core';
import { DiffEditorComponent } from './diff-editor.component';
import { EditorType, EditorUiService } from './editor.ui-service';
import { Comment } from './model';

@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector
  selector: 'lg-diff-editor[originalComments],lg-diff-editor[modifiedComments]',
  standalone: true,
})
export class DiffEditorCommentsDirective {
  private readonly editorUiService = inject(EditorUiService);
  private readonly diffEditor = inject(DiffEditorComponent);

  originalComments = input<Record<string, Comment[]>>({});
  modifiedComments = input<Record<string, Comment[]>>({});
  /** Added for this tool: what the widget above a commented range says. */
  buttonText = input('show comment');

  constructor() {
    effect(() => {
      this.hideComments();
      const path = this.diffEditor.currentPath();
      // Adapted for this tool: nothing to draw on until Monaco is there; drawn again when it is.
      if (!this.diffEditor.ready()) return;
      const originalComments = path ? this.originalComments()[path] || [] : [];
      const modifiedComments = path ? this.modifiedComments()[path] || [] : [];
      this.addComments(originalComments, 'original');
      this.addComments(modifiedComments, 'modified');
    });
  }

  addComments(comments: Comment[], editor: EditorType) {
    comments.forEach((comment) => {
      const widget = {
        editor,
        content: comment.messages.map((m) => m.text).join('\n---\n'),
        range: comment.range,
        button: {
          text: this.buttonText(),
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

  // showComment(commentIdx: number) {
  //   const comment = Object.values(this.comments()).flat()[commentIdx];
  //   if (!comment) return;
  //   this.editorUiService.invokeShowCommentCommand({
  //     editor: comment.editor,
  //     content: comment.messages.map((m) => m.text).join('\n---\n'),
  //     range: comment.range,
  //     // color: pointer.color, we want to keep info border
  //   });
  // }

  hideComments() {
    this.editorUiService.hideCommentCodeLenses();
    // Adapted for this tool: was resetHighlight(), which dims the highlights and leaves them there.
    this.editorUiService.clearHighlights();
    this.editorUiService.removeWidgets();
    this.editorUiService.removeAllViewZones();
  }
}
