import { inject, Pipe, PipeTransform } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import {
  ExtensionsFileEnum,
  ICON_SVG_CONTENT,
} from './project-explorer-icons.enum';

@Pipe({
  name: 'fileExtension',
  standalone: true,
})
export class FileExtensionPipe implements PipeTransform {
  private sanitizer = inject(DomSanitizer);
  transform(filePath: string): SafeHtml {
    const extension = filePath.split('.').pop();
    return this.sanitizer.bypassSecurityTrustHtml(
      ICON_SVG_CONTENT[extension as ExtensionsFileEnum] ??
        ICON_SVG_CONTENT[ExtensionsFileEnum.UNKNOWN],
    );
  }
}
