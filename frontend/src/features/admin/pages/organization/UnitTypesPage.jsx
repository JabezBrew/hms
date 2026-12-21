import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from '@/shared/components/boardui/Table';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Label } from '@/components/ui/label';
import { useUnitTypes } from '@/features/admin/hooks';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageState } from '@/shared/components/page/PageState';
import { PageShell } from '@/shared/components/page/PageShell';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

import { Link } from 'react-router-dom';

const UNIT_TYPE_CAPABILITIES = [
  ['can_be_root', 'Can be root unit'],
  ['can_admit_patients', 'Can admit patients'],
  ['can_consult', 'Can receive consults'],
  ['can_have_budget', 'Can have own budget'],
  ['can_have_staff', 'Can have staff assignments'],
  ['can_have_leadership', 'Can have leadership'],
  ['can_own_wards', 'Can own wards'],
];

function CapabilityBadge({ enabled, label }) {
  return (
    <div className="flex items-center gap-1.5">
      {enabled ? (
        <Check className="size-3.5 text-primary" aria-hidden="true" />
      ) : (
        <X className="size-3.5 text-muted-foreground" aria-hidden="true" />
      )}
      <span className={cn(
        'text-sm',
        enabled ? 'text-foreground' : 'text-muted-foreground'
      )}>
        {label}
        <span className="sr-only"> {enabled ? 'Enabled' : 'Disabled'}</span>
      </span>
    </div>
  );
}

/**
 * UnitTypesPage - Configuration page for unit types
 */
export default function UnitTypesPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState(null);
  const searchRef = useRef(null);
  const detailOriginRef = useRef(null);

  const { data: typesData, isLoading, isError, refetch } = useUnitTypes();
  const types = Array.isArray(typesData) ? typesData : typesData?.data?.results || typesData?.results || [];
  const hasLevels = types.some(type => type.level != null);
  const hasMoreCapabilities = types.some(type =>
    UNIT_TYPE_CAPABILITIES.slice(1).some(([field]) => typeof type[field] === 'boolean'));
  const knownCapabilities = selectedType
    ? UNIT_TYPE_CAPABILITIES.filter(([field]) => typeof selectedType[field] === 'boolean')
    : [];

  // Filter types based on search
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredTypes = types.filter((type) =>
    type.name.toLowerCase().includes(normalizedSearch) ||
    type.code.toLowerCase().includes(normalizedSearch)
  );

  function openDetail(type) {
    detailOriginRef.current = document.activeElement;
    setSelectedType(type);
  }

  function restoreDetailFocus(event) {
    event.preventDefault();
    const origin = detailOriginRef.current;
    detailOriginRef.current = null;
    const target = origin instanceof HTMLElement && origin.isConnected && origin !== document.body
      ? origin
      : searchRef.current;
    target?.focus();
  }

  const pageMeta = usePageMeta({
    title: 'Unit Types | HMS Admin',
    breadcrumbs: [
      { label: 'Admin', href: '/admin' },
      { label: 'Organization', href: '/admin/organization' },
      { label: 'Unit Types' },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title="Unit Types"
        actions={(
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/organization" aria-label="Back to organization">
              <ChevronLeft className="size-4" aria-hidden="true" /> Organization
            </Link>
          </Button>
        )}
      />

      <div className="min-w-0 p-4 sm:p-5">

        {/* Search */}
        <div className="relative mb-4">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            ref={searchRef}
            aria-label="Search unit types"
            placeholder="Search by name or code"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9 max-w-sm"
          />
        </div>

        {/* Table */}
        {isError ? <PageState variant="error" fullHeight={false} title="Could not load unit types" action={() => refetch()} /> : (
          <Table aria-label="Unit types" aria-busy={isLoading} selectionMode="none" stickyColumn={1} className="min-w-0!">
            <TableHeader>
              <TableColumn id="name" isRowHeader>Name</TableColumn>
              <TableColumn id="code">Code</TableColumn>
              <TableColumn id="capabilities">{hasMoreCapabilities ? 'Capabilities' : 'Root unit'}</TableColumn>
              {hasLevels && <TableColumn id="level">Level</TableColumn>}
            </TableHeader>
            <TableBody renderEmptyState={() => (
              <div className="py-12 text-center text-muted-foreground">
                {searchQuery ? 'No unit types match your search' : 'No unit types configured'}
              </div>
            )}>
              {isLoading ? (
                [...Array(5)].map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton className="h-5 w-32" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                    {hasLevels && <TableCell><Skeleton className="h-5 w-8" /></TableCell>}
                  </TableRow>
                ))
              ) : (
                filteredTypes.map((type) => (
                  <TableRow
                    key={type.id}
                    id={type.id}
                    textValue={type.name}
                    className="cursor-pointer hover:bg-muted/50"
                    onAction={() => openDetail(type)}
                  >
                    <TableCell className="min-w-32 max-w-80 [overflow-wrap:anywhere]">
                      <div className="flex items-center gap-1 font-medium">
                        {type.name}
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </div>
                      {type.description && <p className="text-sm text-muted-foreground">{type.description}</p>}
                    </TableCell>
                    <TableCell><code className="font-mono text-xs">{type.code}</code></TableCell>
                    <TableCell>
                      {hasMoreCapabilities
                        ? UNIT_TYPE_CAPABILITIES.filter(([field]) => type[field] === true).map(([, label]) => label).join(', ') || '—'
                        : typeof type.can_be_root === 'boolean' ? (type.can_be_root ? 'Yes' : 'No') : '—'}
                    </TableCell>
                    {hasLevels && <TableCell className="font-mono text-sm">{type.level ?? '—'}</TableCell>}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Detail Sheet */}
      <Sheet open={!!selectedType} onOpenChange={() => setSelectedType(null)}>
        <SheetContent widthKey="unitType" className="overflow-y-auto sm:max-w-lg" aria-describedby={undefined} onCloseAutoFocus={restoreDetailFocus}>
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <Building2 className="size-5" />
              {selectedType?.name}
            </SheetTitle>
          </SheetHeader>

          {selectedType && (
            <div className="space-y-5">
              {/* Basic Info */}
              <div className="space-y-4">
                <div>
                  <Label className="text-muted-foreground">Code</Label>
                  <div className="font-mono mt-1">{selectedType.code}</div>
                </div>
                {selectedType.level != null && (
                  <div>
                    <Label className="text-muted-foreground">Level</Label>
                    <div className="mt-1">{selectedType.level}</div>
                  </div>
                )}
                {selectedType.description && (
                  <div>
                    <Label className="text-muted-foreground">Description</Label>
                    <div className="mt-1 text-sm">{selectedType.description}</div>
                  </div>
                )}
              </div>

              {/* Capabilities */}
              {knownCapabilities.length > 0 && (
                <div>
                  <Label className="text-muted-foreground mb-3 block">Capabilities</Label>
                  <div className="space-y-3 bg-muted/50 rounded-lg p-4">
                    {knownCapabilities.map(([field, label]) => (
                      <CapabilityBadge key={field} enabled={selectedType[field]} label={label} />
                    ))}
                  </div>
                </div>
              )}

              {/* Read-only Notice */}
              <p className="text-sm text-muted-foreground">Unit type configurations are read-only.</p>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </PageShell>
  );
}
