import Clock from 'lucide-react/dist/esm/icons/clock.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import TimelineEntry from '@/components/chronicle/TimelineEntry';
import { formatEncounterDate, getEncounterChroniclePath, getEncounterPatientId } from './encounterDetailUtils';

function EncounterDetailsSection({ encounter }) {
  const end = formatEncounterDate(encounter.end_time);
  const fields = [
    ['Start Time', formatEncounterDate(encounter.start_time) || 'Unavailable'],
    ['End Time', end || (encounter.status === 'in-progress' && !encounter.end_time ? 'Ongoing' : 'Unavailable')],
    ['Practitioner', encounter.practitioner_name],
    ['Location', encounter.location],
    ['Service Type', encounter.service_type],
    ['Reason', encounter.reason],
    ['Diagnosis', encounter.diagnosis],
  ];

  return (
    <section className="space-y-3">
      <h2 className="font-display text-xl">Details</h2>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4 rounded-xl border bg-card p-4">
        {fields.map(([label, value]) => value ? (
          <div key={label}>
            <dt className="mb-1 text-sm text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-wrap font-medium [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ) : null)}
      </dl>
    </section>
  );
}

function EncounterTimelineSection({ isLoadingNotes, timelineEntries }) {
  return (
    <section>
      <h2 className="font-display text-lg sm:text-xl text-foreground mb-4 flex items-center gap-2">
        <Clock className="size-5 text-muted-foreground" />
        Clinical Notes
        {timelineEntries.length > 0 && (
          <span className="font-mono text-xs text-muted-foreground bg-muted px-2 py-1 rounded ml-2">
            {timelineEntries.length}
          </span>
        )}
      </h2>

      {isLoadingNotes ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      ) : timelineEntries.length === 0 ? (
        <div className="p-8 rounded-xl sm:rounded-2xl bg-card/50 border border-dashed border-border text-center">
          <FileText className="size-10 text-muted-foreground mx-auto mb-3" />
          <p className="text-muted-foreground text-sm">No clinical notes for this encounter</p>
        </div>
      ) : (
        <div className="space-y-3">
          {timelineEntries.map((entry, index) => (
            <TimelineEntry
              key={entry.id}
              entry={entry}
              index={index}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function EncounterDetailContent({ rustV2Mode, encounter, isLoadingNotes, onNavigate, timelineEntries }) {
  const chronicle = getEncounterChroniclePath(encounter);
  const patientId = getEncounterPatientId(encounter);

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
      <EncounterDetailsSection encounter={encounter} />
      {rustV2Mode ? (
        <h2 className="font-display text-xl">Clinical Notes</h2>
      ) : (
        <EncounterTimelineSection isLoadingNotes={isLoadingNotes} timelineEntries={timelineEntries} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {rustV2Mode && (chronicle ? (
          <Button asChild size="sm">
            <Link to={chronicle}>
              <FileText className="size-4" />
              Review in Patient Chronicle
            </Link>
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Patient Chronicle is unavailable for this encounter.</p>
        ))}
        {patientId && (
          <Button variant="outline" size="sm" onClick={() => onNavigate(`/patients/${patientId}`)}>
            <User className="size-4" />
            View Patient Record
          </Button>
        )}
      </div>
    </div>
  );
}
