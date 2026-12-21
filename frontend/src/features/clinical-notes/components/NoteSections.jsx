import { useState } from 'react';
import { Button } from '@/components/ui/button';

const systems = [
  'Constitutional', 'Eyes', 'ENT', 'Cardiovascular', 'Respiratory', 'Gastrointestinal',
  'Genitourinary', 'Musculoskeletal', 'Skin', 'Neurological', 'Psychiatric', 'Endocrine',
  'Hematologic/Lymphatic', 'Allergic/Immunologic',
];

function ReviewOfSystems({ append }) {
  const [findings, setFindings] = useState({});
  const reviewed = systems.filter(system => findings[system]);
  const insert = () => {
    const lines = reviewed.map(system => `${system}: ${findings[system]}`);
    append(['Review of systems', ...lines].join('\n'));
    setFindings({});
  };
  return (
    <details>
      <summary className="cursor-pointer py-2 text-sm font-medium">Review of systems</summary>
      <p className="mb-2 text-xs text-muted-foreground">Select only systems reviewed, then insert the findings into your note.</p>
      {systems.map(system => (
        <div key={system} className="flex flex-wrap items-center justify-between gap-1 border-b py-1">
          <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{system}</span>
          <div className="flex gap-1">
            {['Normal', 'Abnormal'].map(value => (
              <Button key={value} type="button" size="sm" variant={findings[system] === value ? 'default' : 'ghost'}
                aria-pressed={findings[system] === value} aria-label={`${system} ${value.toLowerCase()}`}
                onClick={() => setFindings(previous => ({ ...previous, [system]: previous[system] === value ? null : value }))}>
                {value}
              </Button>
            ))}
          </div>
        </div>
      ))}
      <Button type="button" size="sm" variant="outline" className="mt-2" disabled={!reviewed.length} onClick={insert}>
        Insert findings
      </Button>
    </details>
  );
}

export function NoteSections({ body, onChange }) {
  const append = text => {
    const separator = !body || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
    onChange(body + separator + text + '\n');
  };
  return (
    <details>
      <summary className="cursor-pointer py-1 text-sm font-medium">Add section</summary>
      <div className="mt-1 flex flex-wrap gap-1">
        {['History of present illness', 'Assessment and plan'].map(heading => (
          <Button key={heading} type="button" size="sm" variant="outline" onClick={() => append(heading)}>
            {heading}
          </Button>
        ))}
      </div>
      <ReviewOfSystems append={append} />
    </details>
  );
}
