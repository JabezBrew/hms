import { useId } from 'react';
import X from 'lucide-react/dist/esm/icons/x.js';
import Droplets from 'lucide-react/dist/esm/icons/droplets.js';
import ArrowDownCircle from 'lucide-react/dist/esm/icons/circle-arrow-down.js';
import ArrowUpCircle from 'lucide-react/dist/esm/icons/circle-arrow-up.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import Trash2 from 'lucide-react/dist/esm/icons/trash-2.js';
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import CalendarIcon from 'lucide-react/dist/esm/icons/calendar.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import format from 'date-fns/format';
import startOfDay from 'date-fns/startOfDay';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

const QUICK_AMOUNTS = [50, 100, 150, 200, 250, 500];

const CATEGORY_LABELS = {
  oral: 'Oral',
  iv: 'IV',
  enteral: 'Enteral',
  blood: 'Blood',
  urine: 'Urine',
  vomit: 'Vomit',
  stool: 'Stool',
  drain: 'Drain',
  ng_suction: 'N.G. Suction',
  other: 'Other',
};

const getCategoryLabel = (category) => CATEGORY_LABELS[category] || category;

function BalanceSummary({ intake, output, balance, label }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-muted/30 rounded-lg">
      <span className="text-sm font-medium">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-1.5">
          <ArrowDownCircle className="size-3.5 text-[var(--chronicle-sky-foreground)]" />
          <span className="font-mono text-sm text-[var(--chronicle-sky-foreground)]"><span className="sr-only">Intake </span>{intake} mL</span>
        </div>
        <div className="flex items-center gap-1.5">
          <ArrowUpCircle className="size-3.5 text-[var(--chronicle-amber-foreground)]" />
          <span className="font-mono text-sm text-[var(--chronicle-amber-foreground)]"><span className="sr-only">Output </span>{output} mL</span>
        </div>
        <div
          className={cn(
            'font-mono text-sm font-medium px-2 py-0.5 rounded',
            balance > 0 && 'badge-chronicle-emerald',
            balance < 0 && 'badge-chronicle-rose',
            balance === 0 && 'bg-muted text-muted-foreground',
          )}
        >
          {balance > 0 ? '+' : ''}{balance} mL
        </div>
      </div>
    </div>
  );
}

function FluidEntryRow({
  record,
  utc = false,
  allowDelete = true,
  deletionAvailable,
  deletePending,
  onDelete,
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border py-3 last:border-0 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-3">
        {record.entry_type === 'intake' ? (
          <ArrowDownCircle className="size-4 text-[var(--chronicle-sky-foreground)] flex-shrink-0" />
        ) : (
          <ArrowUpCircle className="size-4 text-[var(--chronicle-amber-foreground)] flex-shrink-0" />
        )}
        <div>
          <div className="font-mono text-sm">
            <span className={record.entry_type === 'intake' ? 'text-[var(--chronicle-sky-foreground)]' : 'text-[var(--chronicle-amber-foreground)]'}>
              {record.entry_type === 'intake' ? 'Intake' : 'Output'} {record.volume_ml} mL
            </span>
            <span className="text-muted-foreground ml-2">
              {getCategoryLabel(record.category)}
              {record.subcategory && ` - ${record.subcategory}`}
            </span>
            {record.entry_type === 'output' && record.colour && (
              <span className="text-muted-foreground ml-2 italic">
                ({record.colour})
              </span>
            )}
          </div>
          <div className="font-mono text-xs text-muted-foreground">
            {utc ? `${new Date(record.recorded_at).toISOString().slice(11, 16)} UTC` : format(new Date(record.recorded_at), 'h:mm a')}
            {record.notes && <span className="ml-2">• {record.notes}</span>}
          </div>
        </div>
      </div>
      {allowDelete && deletionAvailable && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Delete fluid balance entry"
          className="size-9 pointer-coarse:size-10 text-muted-foreground hover:text-destructive flex-shrink-0"
          onClick={() => onDelete(record.id)}
          disabled={deletePending}
        >
          <Trash2 className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function FluidBalanceHeader({ patientName, scopeLabel, onClose }) {
  return (
    <header className="flex items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-border bg-card">
      <div className="flex min-w-0 items-center gap-3 [overflow-wrap:anywhere]">
        <div className="hidden shrink-0 rounded-lg bg-primary/10 p-2 sm:block">
          <Droplets className="size-5 text-primary" />
        </div>
        <div>
          <h2 className="font-display text-xl text-foreground">
            Fluid Balance
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            {patientName}{scopeLabel ? ` · ${scopeLabel}` : ''}
          </p>
        </div>
      </div>

      <Button
        variant="outline"
        size="sm"
        onClick={onClose}
        className="pointer-coarse:min-h-10"
      >
        <X className="size-4 mr-1.5" />
        Close
      </Button>
    </header>
  );
}

export function FluidBalanceTabs({ allowEntry, activeTab, onTabChange }) {
  return (
    <div className="flex border-b border-border bg-card">
      {allowEntry && (
        <button
          type="button"
          aria-pressed={activeTab === 'entry'}
          onClick={() => onTabChange('entry')}
          className={cn(
            'flex-1 flex items-center justify-center gap-2 px-4 py-3 font-mono text-sm transition-colors',
            'border-b-2',
            activeTab === 'entry'
              ? 'border-primary bg-secondary text-secondary-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/50',
          )}
        >
          <Plus className="size-4" />
          Record Entry
        </button>
      )}
      <button
        type="button"
        aria-pressed={activeTab === 'history'}
        onClick={() => onTabChange('history')}
        className={cn(
          'flex items-center justify-center gap-2 px-4 py-3 font-mono text-sm transition-colors',
          'border-b-2',
          allowEntry ? 'flex-1' : 'w-full',
          activeTab === 'history'
            ? 'border-primary bg-secondary text-secondary-foreground'
            : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/50',
        )}
      >
        <History className="size-4" />
        History
      </button>
    </div>
  );
}

function RustV2DeletionNotice({ visible }) {
  if (!visible) {
    return null;
  }

  return (
    <div className="mt-4 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
      Saved entries are kept in the clinical history. Corrections are not available yet.
    </div>
  );
}

function EntryTypeToggle({ value, onTypeChange }) {
  return (
    <div className="space-y-2">
      <Label className="text-sm font-medium">
        Entry Type
      </Label>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
        <button
          type="button"
          aria-pressed={value === 'intake'}
          onClick={() => onTypeChange('intake')}
          className={cn(
            'flex items-center justify-center gap-2 p-3 rounded-lg border-2 transition-all',
            'font-mono text-sm',
            value === 'intake'
              ? 'border-primary bg-secondary text-secondary-foreground'
              : 'border-input hover:border-primary text-muted-foreground',
          )}
        >
          <ArrowDownCircle className="size-4" />
          Intake (IN)
        </button>
        <button
          type="button"
          aria-pressed={value === 'output'}
          onClick={() => onTypeChange('output')}
          className={cn(
            'flex items-center justify-center gap-2 p-3 rounded-lg border-2 transition-all',
            'font-mono text-sm',
            value === 'output'
              ? 'border-primary bg-secondary text-secondary-foreground'
              : 'border-input hover:border-primary text-muted-foreground',
          )}
        >
          <ArrowUpCircle className="size-4" />
          Output (OUT)
        </button>
      </div>
    </div>
  );
}

function CategoryFields({
  formData,
  categoryOptions,
  subcategoryOptions,
  onCategoryChange,
  onSubcategoryChange,
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-4">
      <div className="space-y-2">
        <Label className="text-sm font-medium">
          Category *
        </Label>
        <Select value={formData.category} onValueChange={onCategoryChange}>
          <SelectTrigger className="font-mono">
            <SelectValue placeholder="Select..." />
          </SelectTrigger>
          <SelectContent>
            {categoryOptions.map((option) => (
              <SelectItem key={option.value} value={option.value} className="font-mono">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-sm font-medium">
          Subcategory
        </Label>
        <Select
          value={formData.subcategory}
          onValueChange={onSubcategoryChange}
          disabled={!formData.category || subcategoryOptions.length === 0}
        >
          <SelectTrigger className="font-mono">
            <SelectValue placeholder="Optional..." />
          </SelectTrigger>
          <SelectContent>
            {subcategoryOptions.map((option) => (
              <SelectItem key={option.value} value={option.value} className="font-mono">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function AmountField({ value, onAmountChange }) {
  const amountId = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={amountId} className="text-sm font-medium">
        Amount (ml)
      </Label>
      <div className="relative">
        <Input
          id={amountId}
          type="number"
          inputMode="numeric"
          step="1"
          required
          placeholder="Enter amount"
          value={value}
          onChange={(event) => onAmountChange(event.target.value)}
          className="font-mono pr-12 text-lg"
          min="1"
          max="10000"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground font-mono">
          ml
        </span>
      </div>
      <div className="flex flex-wrap gap-2 mt-2">
        {QUICK_AMOUNTS.map((amount) => (
          <button
            key={amount}
            type="button"
            onClick={() => onAmountChange(amount.toString())}
            className={cn(
              'min-h-8 pointer-coarse:min-h-10 px-3 py-1.5 rounded font-mono text-xs transition-colors',
              value === amount.toString()
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted hover:bg-muted/80 text-muted-foreground',
            )}
          >
            {amount} mL
          </button>
        ))}
      </div>
    </div>
  );
}

function FluidEntryForm({
  formData,
  rustV2Mode,
  categoryOptions,
  subcategoryOptions,
  onTypeChange,
  onCategoryChange,
  onSubcategoryChange,
  onFieldChange,
}) {
  return (
    <div className="mt-6 space-y-5">
      <EntryTypeToggle value={formData.type} onTypeChange={onTypeChange} />
      {!rustV2Mode && <CategoryFields
        formData={formData}
        categoryOptions={categoryOptions}
        subcategoryOptions={subcategoryOptions}
        onCategoryChange={onCategoryChange}
        onSubcategoryChange={onSubcategoryChange}
      />}
      <AmountField value={formData.amount} onAmountChange={(value) => onFieldChange('amount', value)} />

      {!rustV2Mode && formData.type === 'output' && (
        <div className="space-y-2">
          <Label className="text-sm font-medium">
            Colour
          </Label>
          <Input
            type="text"
            placeholder="e.g., clear, dark amber, cloudy, bloody..."
            value={formData.colour}
            onChange={(event) => onFieldChange('colour', event.target.value)}
            className="font-mono text-sm"
          />
        </div>
      )}

      {!rustV2Mode && <div className="space-y-2">
        <Label className="text-sm font-medium">
          Notes
        </Label>
        <Textarea
          placeholder="Any additional observations..."
          value={formData.notes}
          onChange={(event) => onFieldChange('notes', event.target.value)}
          className="font-mono text-sm resize-none"
          rows={2}
        />
      </div>}
      {rustV2Mode && <p className="text-sm text-muted-foreground">Records fluid volume and the current time.</p>}
    </div>
  );
}

function RecentFluidEntries({
  records,
  loading,
  rustV2Mode,
  deletionAvailable,
  deletePending,
  onDelete,
}) {
  if (records.length === 0) {
    return null;
  }

  return (
    <>
      <div className="my-6 border-t border-border" />
      <div>
        <h3 className="text-sm font-medium mb-3">
          Latest entries (up to 10{rustV2Mode ? ', UTC' : ''})
        </h3>
        {loading ? (
          <div className="flex items-center justify-center py-4">
            <LoadingSpinner className="size-5 text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-2">
            {records.map((record) => (
              <FluidEntryRow
                key={record.id}
                record={record}
                utc={rustV2Mode}
                allowDelete
                deletionAvailable={deletionAvailable}
                deletePending={deletePending}
                onDelete={onDelete}
              />
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function FluidEntryFooter({
  formData,
  rustV2Mode,
  isPending,
  writeUnconfirmed,
  onCancel,
  onSubmit,
}) {
  return (
    <footer className="px-4 py-3 sm:px-5 border-t border-border bg-card">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onCancel}
          className="pointer-coarse:min-h-10"
        >
          Cancel
        </Button>
        <Button
          onClick={onSubmit}
          disabled={isPending || writeUnconfirmed || (!rustV2Mode && !formData.category) || !formData.amount}
        >
          {isPending ? (
            <>
              <LoadingSpinner className="size-3.5 mr-1.5" />
              Recording…
            </>
          ) : (
            <>
              <Check className="size-3.5 mr-1.5" />
              Record {formData.type === 'intake' ? 'Intake' : 'Output'}
            </>
          )}
        </Button>
      </div>
    </footer>
  );
}

export function FluidEntryTab({
  formData,
  categoryOptions,
  subcategoryOptions,
  summary,
  records,
  loading,
  error,
  onRetry,
  rustV2Mode,
  deletionAvailable,
  deletePending,
  createPending,
  writeUnconfirmed,
  onTypeChange,
  onCategoryChange,
  onSubcategoryChange,
  onFieldChange,
  onDelete,
  onCancel,
  onSubmit,
}) {
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 chronicle-scrollbar [overflow-wrap:anywhere]">
        {error ? <FluidReadError onRetry={onRetry} /> : loading ? <LoadingSpinner className="size-5 text-muted-foreground" /> : <BalanceSummary
          intake={summary.intake}
          output={summary.output}
          balance={summary.balance}
          label={rustV2Mode ? "Today's Balance (UTC)" : "Today's Balance"}
        />}
        {writeUnconfirmed && <p role="alert" className="mt-4 text-sm text-destructive">The fluid entry may have been saved. Review the refreshed entries before recording it again. Close this panel before starting another entry.</p>}
        <RustV2DeletionNotice visible={rustV2Mode} />
        <FluidEntryForm
          formData={formData}
          rustV2Mode={rustV2Mode}
          categoryOptions={categoryOptions}
          subcategoryOptions={subcategoryOptions}
          onTypeChange={onTypeChange}
          onCategoryChange={onCategoryChange}
          onSubcategoryChange={onSubcategoryChange}
          onFieldChange={onFieldChange}
        />
        {!error && <RecentFluidEntries
          records={records}
          loading={loading}
          rustV2Mode={rustV2Mode}
          deletionAvailable={deletionAvailable}
          deletePending={deletePending}
          onDelete={onDelete}
        />}
      </div>
      <FluidEntryFooter
        formData={formData}
        rustV2Mode={rustV2Mode}
        isPending={createPending}
        writeUnconfirmed={writeUnconfirmed}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />
    </>
  );
}

function FluidReadError({ onRetry }) {
  return <div role="alert" className="space-y-3 rounded-lg border border-border p-4">
    <p className="text-sm text-destructive">Fluid balance could not be fully loaded. Totals and records are unavailable.</p>
    <Button type="button" variant="outline" onClick={onRetry}>Retry</Button>
  </div>;
}

function FluidHistoryDateNav({
  historyDate,
  calendarOpen,
  isHistoryToday,
  maxHistoryDate,
  onCalendarOpenChange,
  onDateSelect,
  onPreviousDay,
  onNextDay,
  onToday,
}) {
  return (
    <div className="px-3 py-3 bg-muted/50 border-b border-border">
      <div className="flex items-center justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            className="size-8 pointer-coarse:size-10"
            aria-label="Previous day"
            onClick={onPreviousDay}
          >
            <ChevronLeft className="size-4" />
          </Button>

          <Popover open={calendarOpen} onOpenChange={onCalendarOpenChange}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className="min-w-[180px] justify-start text-left font-mono text-sm"
              >
                <CalendarIcon className="mr-2 size-4" />
                {format(historyDate, 'EEE, MMM d, yyyy')}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="single"
                selected={historyDate}
                onSelect={onDateSelect}
                disabled={(date) => startOfDay(date) > maxHistoryDate}
                initialFocus
              />
            </PopoverContent>
          </Popover>

          <Button
            variant="ghost"
            size="icon"
            className="size-8 pointer-coarse:size-10"
            aria-label="Next day"
            onClick={onNextDay}
            disabled={isHistoryToday}
          >
            <ChevronRight className="size-4" />
          </Button>

          {!isHistoryToday && (
            <Button
              variant="outline"
              size="sm"
              onClick={onToday}
              className="font-mono text-xs ml-2"
            >
              Today
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function FluidHistoryContent({
  historyDate,
  isHistoryToday,
  summary,
  records,
  loading,
  error,
  onRetry,
  rustV2Mode,
  deletionAvailable,
  deletePending,
  onDelete,
}) {
  if (error) return <div className="flex-1 p-6"><FluidReadError onRetry={onRetry} /></div>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 chronicle-scrollbar [overflow-wrap:anywhere]">
      {!loading && <BalanceSummary
        intake={summary.intake}
        output={summary.output}
        balance={summary.balance}
        label={`${isHistoryToday ? "Today's Balance" : `${format(historyDate, 'MMM d')} Balance`}${rustV2Mode ? ' (UTC)' : ''}`}
      />}
      <RustV2DeletionNotice visible={rustV2Mode} />

      <div className="mt-6">
        <h3 className="text-sm font-medium mb-3">
          {isHistoryToday ? "Today's Entries" : `Entries for ${format(historyDate, 'MMMM d, yyyy')}`}
          {rustV2Mode ? ' (UTC)' : ''}
        </h3>

        {loading ? (
          <div className="flex items-center justify-center py-8">
            <LoadingSpinner className="size-5 text-muted-foreground" />
          </div>
        ) : records.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            <Droplets className="size-8 mx-auto mb-2 opacity-50" />
            <p className="font-mono text-sm">No entries recorded for this date</p>
          </div>
        ) : (
          <ScrollArea className="h-[400px]">
            <div className="space-y-2 pr-4">
              {records.map((record) => (
                <FluidEntryRow
                  key={record.id}
                  record={record}
                  utc={rustV2Mode}
                  allowDelete={isHistoryToday}
                  deletionAvailable={deletionAvailable}
                  deletePending={deletePending}
                  onDelete={onDelete}
                />
              ))}
            </div>
          </ScrollArea>
        )}
      </div>
    </div>
  );
}

function FluidHistoryFooter({ count, onClose }) {
  return (
    <footer className="px-4 py-3 sm:px-5 border-t border-border bg-card">
      <div className="flex items-center justify-between">
        <p className="font-mono text-xs text-muted-foreground">
          {count} {count === 1 ? 'entry' : 'entries'}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={onClose}
          className="pointer-coarse:min-h-10"
        >
          Close
        </Button>
      </div>
    </footer>
  );
}

export function FluidHistoryTab({
  historyDate,
  calendarOpen,
  isHistoryToday,
  maxHistoryDate,
  summary,
  records,
  loading,
  error,
  onRetry,
  rustV2Mode,
  deletionAvailable,
  deletePending,
  onCalendarOpenChange,
  onDateSelect,
  onPreviousDay,
  onNextDay,
  onToday,
  onDelete,
  onClose,
}) {
  return (
    <>
      <FluidHistoryDateNav
        historyDate={historyDate}
        calendarOpen={calendarOpen}
        isHistoryToday={isHistoryToday}
        maxHistoryDate={maxHistoryDate}
        onCalendarOpenChange={onCalendarOpenChange}
        onDateSelect={onDateSelect}
        onPreviousDay={onPreviousDay}
        onNextDay={onNextDay}
        onToday={onToday}
      />
      <FluidHistoryContent
        historyDate={historyDate}
        isHistoryToday={isHistoryToday}
        summary={summary}
        records={records}
        loading={loading}
        error={error}
        onRetry={onRetry}
        rustV2Mode={rustV2Mode}
        deletionAvailable={deletionAvailable}
        deletePending={deletePending}
        onDelete={onDelete}
      />
      <FluidHistoryFooter count={error || loading ? '—' : records.length} onClose={onClose} />
    </>
  );
}
