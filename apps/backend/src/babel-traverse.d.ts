declare module '@babel/traverse' {
  import type { Node } from '@babel/types';

  export interface Binding {
    identifier: Node;
    path: NodePath;
    scope: Scope;
    kind: string;
    referencePaths: NodePath[];
    constantViolations: NodePath[];
  }

  export interface Scope {
    path: NodePath;
    parent: Scope | null | undefined;
    getOwnBinding(name: string): Binding | undefined;
    getBinding(name: string): Binding | undefined;
  }

  export type VisitorCallback = (path: NodePath, state?: unknown) => void;
  export type Visitor = VisitorCallback | { enter?: VisitorCallback; exit?: VisitorCallback };
  export interface Visitors {
    [name: string]: Visitor | Visitors | undefined;
  }

  export interface NodePath<T extends Node | null | undefined = Node | null | undefined> {
    node: T;
    parent: Node | null;
    parentPath: NodePath | null;
    scope: Scope;
    traverse(visitor: Visitors, state?: unknown): void;
    stop(): void;
  }

  export default function traverse(parent: Node, opts?: Visitors, scope?: Scope, state?: unknown,
    parentPath?: NodePath, visitSelf?: boolean): void;
}
