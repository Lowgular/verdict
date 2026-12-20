import { Pipe, PipeTransform } from '@angular/core';
import { getFileNameFromPath } from './utils';

@Pipe({
  name: 'fileName',
  standalone: true,
})
export class FileNamePipe implements PipeTransform {
  transform(filePath: string): string {
    return getFileNameFromPath(filePath);
  }
}
