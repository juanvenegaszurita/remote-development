import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';

export function EmptyState(props: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="rounded-2xl bg-zinc-900 p-3 text-zinc-500 ring-1 ring-zinc-800">
        <Icon name={props.icon} className="size-6" />
      </div>
      <p className="font-medium text-zinc-200">{props.title}</p>
      {props.children && <div className="max-w-xs text-sm text-zinc-500">{props.children}</div>}
    </div>
  );
}
