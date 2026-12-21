import { PageHeader } from '@/shared/components/page/PageHeader';

export function VisitQueueHeader({ standalone, title, description, actions }) {
  if (standalone) return <PageHeader title={title} description={description} actions={actions} />;
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6">
      <h2 className="min-w-0 font-heading text-lg font-semibold [overflow-wrap:anywhere]">{title}</h2>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
