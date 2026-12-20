import { Component, output, signal } from '@angular/core';
import { FileExtensionPipe } from './file-extension.pipe';
import { FileNamePipe } from './file-name.pipe';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'lg-file-tab',
  templateUrl: './file-tab.component.html',
  standalone: true,
  styleUrls: ['./file-tab.component.scss'],
  imports: [FileExtensionPipe, FileNamePipe],
})
// eslint-disable-next-line @angular-eslint/component-class-suffix
export class FileTabComponent {
  tabs = signal<string[]>([]);

  activeTab = signal<string | undefined>(undefined);

  selected = output<string | undefined>();

  activate(path: string) {
    const tabs = this.tabs();
    if (!tabs.includes(path)) {
      this.tabs.set([...tabs, path]);
    }
    this.activeTab.set(path);
  }

  deactivate() {
    this.activeTab.set(undefined);
  }

  protected onCloseTabClicked($event: MouseEvent, path: string) {
    $event.stopPropagation();
    const tabs = this.tabs();
    const newTabs = tabs.filter((tab) => tab !== path);
    this.tabs.set(newTabs);
    if (path === this.activeTab()) {
      const newTab = newTabs.length > 0 ? newTabs[0] : undefined;

      this.activeTab.set(newTab);
      this.selected.emit(newTab);
    }
  }

  onTabClicked(path: string) {
    this.activeTab.set(path);
    this.selected.emit(path);
  }
}
