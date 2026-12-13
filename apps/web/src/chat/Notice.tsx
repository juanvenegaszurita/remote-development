import type { MessageContent } from '@devpod/shared';

type NoticeContent = Extract<MessageContent, { kind: 'notice' }>;

const styles: Record<NoticeContent['level'], string> = {
  info: 'bg-sky-500/10 text-sky-200 ring-sky-500/30',
  warning: 'bg-amber-500/10 text-amber-200 ring-amber-500/30',
  error: 'bg-red-500/10 text-red-200 ring-red-500/30',
};

export function Notice({ notice }: { notice: NoticeContent }) {
  return (
    <p
      role={notice.level === 'error' ? 'alert' : undefined}
      className={`rounded-xl px-3 py-2 text-sm ring-1 ${styles[notice.level]}`}
    >
      {notice.message}
    </p>
  );
}
