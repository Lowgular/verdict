import { CdkTreeModule, NestedTreeControl } from '@angular/cdk/tree';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { FileExtensionPipe } from './file-extension.pipe';
import { OTHER_ICONS } from './project-explorer-icons.enum';
import { FlatFileSystem } from './utils';

export interface TreeNode {
  readonly name: string;
  readonly path: string;
  readonly level: number;
  readonly isDirectory: boolean;
  readonly children: TreeNode[];
  readonly metadata?: string[];
}

// @deprecated
export interface PathBadge {
  color: string;
  text: string;
}

type FileModification = 'modified' | 'added' | 'deleted';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'lg-project-explorer-readonly',
  templateUrl: './readonly-project-explorer.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkTreeModule, FileExtensionPipe],
  styleUrls: ['./readonly-project-explorer.component.scss'],
})
// eslint-disable-next-line @angular-eslint/component-class-suffix
export class ReadonlyProjectExplorerComponent {
  private sanitizer = inject(DomSanitizer);

  originalFilesSystem = input.required<FlatFileSystem>();
  modifiedFilesSystem = input.required<FlatFileSystem>();

  protected allFiles = computed(() => {
    return [
      ...new Set<string>([
        ...Object.keys(this.originalFilesSystem()),
        ...Object.keys(this.modifiedFilesSystem()),
      ]),
    ];
  });

  protected activeFile = signal<string | undefined>(undefined);

  modifiedComments = signal<Record<string, { count: number; color: string }[]>>(
    {},
  );
  originalComments = signal<Record<string, { count: number; color: string }[]>>(
    {},
  );

  clickedFile = output<string>();

  protected projectExplorerFiles = computed(() => {
    return this.buildTreeFromFlat(this.allFiles(), '', 0);
  });

  protected filesModified = computed(() => {
    const originalFiles = this.originalFilesSystem();
    const modifiedFiles = this.modifiedFilesSystem();
    return this.allFiles().reduce(
      (acc, key) => {
        const originalFile = originalFiles[key];
        const modifiedFile = modifiedFiles[key];
        if (originalFile === undefined && modifiedFile !== undefined) {
          acc[key] = 'added';
        } else if (originalFile !== undefined && modifiedFile === undefined) {
          acc[key] = 'deleted';
        } else if (originalFile !== modifiedFile) {
          acc[key] = 'modified';
        }
        return acc;
      },
      {} as Record<string, FileModification>,
    );
  });

  readonly treeControl = new NestedTreeControl<TreeNode>(
    (node) => node.children,
  );

  isDirectory(_: number, node: TreeNode): boolean {
    return node.isDirectory;
  }

  // Added for this tool: folders open and close. They start closed; opening a file (the first that changed,
  // a note's file) opens the folders on the way to it.
  protected readonly opened = signal<ReadonlySet<string>>(new Set());

  isOpen(path: string): boolean {
    return this.opened().has(path);
  }

  toggleFolder(path: string): void {
    const next = new Set(this.opened());
    if (!next.delete(path)) next.add(path);
    this.opened.set(next);
  }

  /** Opens every folder on the way to a file. */
  reveal(path: string): void {
    const next = new Set(this.opened());
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/'));
    if (next.size !== this.opened().size) this.opened.set(next);
  }

  /** How many files a folder holds, all the way down. */
  countFiles(node: TreeNode): number {
    return node.isDirectory ? node.children.reduce((n, c) => n + this.countFiles(c), 0) : 1;
  }

  /** Added for this tool: the letter a file's status is shown as. */
  statusLetter(modification: FileModification): string {
    return modification === 'added' ? 'A' : modification === 'deleted' ? 'D' : 'M';
  }

  activate(path: string): void {
    this.reveal(path);
    const activeFile = this.activeFile();
    if (activeFile !== path) {
      this.activeFile.set(path);
      this.clickedFile.emit(path);
    }
  }
  deactivate(): void {
    this.activeFile.set(undefined);
  }
  private buildTreeFromFlat(
    allFiles: string[],
    path = '',
    level = 0,
  ): TreeNode[] {
    const nodes: TreeNode[] = [];

    // Adapted for this tool: was startsWith(path), which also took the siblings whose name begins with this
    // folder's name ("todo_list.go" beside "todo/") and listed them, cut short, inside the folder.
    const relevantFiles = allFiles.filter((filePath) =>
      path ? filePath.startsWith(path + '/') : true,
    );

    const children = new Set<string>();
    relevantFiles.forEach((filePath) => {
      const relativePath = filePath.substring(path.length + (path ? 1 : 0));
      const nextSegment = relativePath.split('/')[0];
      children.add(nextSegment);
    });

    children.forEach((childName) => {
      const childPath = path ? `${path}/${childName}` : childName;
      const isDirectory = relevantFiles.some((filePath) =>
        filePath.startsWith(childPath + '/'),
      );

      const node: TreeNode = {
        name: childName,
        path: childPath,
        level: level,
        isDirectory: isDirectory,
        children: isDirectory
          ? this.buildTreeFromFlat(allFiles, childPath, level + 1)
          : [],
      };
      nodes.push(node);
    });
    return this._sortTree(nodes);
  }

  private _sortTree(nodes: TreeNode[]): TreeNode[] {
    return nodes
      .sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) {
          return -1;
        } else if (!a.isDirectory && b.isDirectory) {
          return 1;
        } else {
          return a.name.localeCompare(b.name);
        }
      })
      .map((node) => {
        return {
          ...node,
          children: this._sortTree(node.children),
        };
      });
  }

  resolveOtherSvg(icon: keyof typeof OTHER_ICONS) {
    return this.sanitizer.bypassSecurityTrustHtml(
      OTHER_ICONS[icon as keyof typeof OTHER_ICONS],
    );
  }

  resolveFlavorFromModification(modification: FileModification) {
    switch (modification) {
      case 'modified':
        return 'info';
      case 'added':
        return 'success';
      case 'deleted':
        return 'danger';
    }
  }

  onFileClick(path: string): void {
    this.activate(path);
  }
}
