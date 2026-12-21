import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import Minus from 'lucide-react/dist/esm/icons/minus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import { useState, useMemo } from "react";
import { diffWords } from "diff";
import { cn } from "@/lib/utils";

// Hoist RegExp patterns to module scope for performance
const UNDERSCORE_REGEX = /_/g;
const CAMEL_CASE_REGEX = /([a-z])([A-Z])/g;
const WORD_START_REGEX = /\b\w/g;

/**
 * Format a field key into a readable label.
 * Hoisted regex patterns avoid re-creation on every render.
 */
const formatLabel = (str) => {
  return str
    .replace(UNDERSCORE_REGEX, " ")
    .replace(CAMEL_CASE_REGEX, "$1 $2")
    .replace(WORD_START_REGEX, (c) => c.toUpperCase());
};

const getDisplayValue = (item) => (typeof item === "object" ? JSON.stringify(item) : String(item));

const withOccurrenceKeys = (items) => {
  const seen = new Map();

  return items.map((item) => {
    const display = getDisplayValue(item);
    const occurrence = seen.get(display) || 0;
    seen.set(display, occurrence + 1);

    return {
      item,
      key: occurrence === 0 ? display : `${display}#${occurrence}`,
      display,
    };
  });
};

/**
 * DiffRenderer - Renders a field-by-field diff between two note versions
 *
 * Shows changes with color highlighting:
 * - Additions: Green background
 * - Deletions: Red background with strikethrough
 * - Unchanged: Normal text (collapsible)
 */
const DiffRenderer = ({ oldData, newData }) => {
  // Get all unique keys from both objects
  const allKeys = new Set([
    ...Object.keys(oldData || {}),
    ...Object.keys(newData || {}),
  ]);

  // Categorize fields
  const fields = [];
  let changedCount = 0;

  for (const key of allKeys) {
    const oldValue = oldData?.[key];
    const newValue = newData?.[key];
    const hasOld = oldData && key in oldData;
    const hasNew = newData && key in newData;

    let status;
    if (!hasOld && hasNew) {
      status = "added";
      changedCount++;
    } else if (hasOld && !hasNew) {
      status = "removed";
      changedCount++;
    } else if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
      status = "changed";
      changedCount++;
    } else {
      status = "unchanged";
    }

    fields.push({ key, oldValue, newValue, status });
  }

  // Sort: changed fields first, then unchanged
  fields.sort((a, b) => {
    if (a.status === "unchanged" && b.status !== "unchanged") return 1;
    if (a.status !== "unchanged" && b.status === "unchanged") return -1;
    return 0;
  });

  return (
    <div className="space-y-1">
      {/* Summary */}
      <div className="text-xs text-muted-foreground mb-3 flex items-center gap-2">
        <RefreshCw className="size-3" />
        <span>
          {changedCount} field{changedCount !== 1 ? "s" : ""} changed
        </span>
      </div>

      {/* Fields */}
      <div className="space-y-3">
        {fields.map(({ key, oldValue, newValue, status }) => (
          <FieldDiff
            key={key}
            fieldName={key}
            oldValue={oldValue}
            newValue={newValue}
            status={status}
          />
        ))}
      </div>
    </div>
  );
};

/**
 * FieldDiff - Renders diff for a single field
 */
const FieldDiff = ({ fieldName, oldValue, newValue, status }) => {
  const [isExpanded, setIsExpanded] = useState(status !== "unchanged");

  const statusConfig = {
    added: {
      badge: "Added",
      badgeClass: "badge-chronicle-emerald",
      borderClass: "border-l-chronicle-emerald",
    },
    removed: {
      badge: "Removed",
      badgeClass: "badge-chronicle-rose",
      borderClass: "border-l-chronicle-rose",
    },
    changed: {
      badge: "Changed",
      badgeClass: "badge-chronicle-amber",
      borderClass: "border-l-chronicle-amber",
    },
    unchanged: {
      badge: null,
      badgeClass: "",
      borderClass: "border-l-border",
    },
  };

  const config = statusConfig[status];

  // Skip empty values
  if (
    (oldValue === null || oldValue === undefined || oldValue === "") &&
    (newValue === null || newValue === undefined || newValue === "")
  ) {
    return null;
  }

  return (
    <div
      className={cn(
        "border-l-2 pl-3 py-1",
        config.borderClass
      )}
    >
      {/* Field Header */}
      <button
        type="button"
        onClick={() => setIsExpanded(!isExpanded)}
        aria-expanded={isExpanded}
        className="flex min-h-8 pointer-coarse:min-h-10 items-center gap-2 w-full text-left group"
      >
        {isExpanded ? (
          <ChevronDown className="size-3 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 text-muted-foreground" />
        )}
        <span className="font-mono text-xs uppercase text-muted-foreground group-hover:text-foreground transition-colors">
          {formatLabel(fieldName)}
        </span>
        {config.badge && (
          <span className={config.badgeClass}>
            {config.badge}
          </span>
        )}
      </button>

      {/* Field Content */}
      {isExpanded && (
        <div className="mt-1.5 text-sm">
          <ValueDiff
            oldValue={oldValue}
            newValue={newValue}
            status={status}
          />
        </div>
      )}
    </div>
  );
};

/**
 * ValueDiff - Renders the diff for a value (handles different types)
 */
const ValueDiff = ({ oldValue, newValue, status }) => {
  // Handle added field
  if (status === "added") {
    return <AddedValue value={newValue} />;
  }

  // Handle removed field
  if (status === "removed") {
    return <RemovedValue value={oldValue} />;
  }

  // Handle unchanged
  if (status === "unchanged") {
    return <UnchangedValue value={newValue} />;
  }

  // Handle changed - need to diff
  const oldType = getValueType(oldValue);
  const newType = getValueType(newValue);

  // If types differ, show old removed and new added
  if (oldType !== newType) {
    return (
      <div className="space-y-1">
        <RemovedValue value={oldValue} />
        <AddedValue value={newValue} />
      </div>
    );
  }

  // Same type - diff based on type
  switch (oldType) {
    case "string":
      return <TextDiff oldText={oldValue} newText={newValue} />;
    case "array":
      return <ArrayDiff oldArray={oldValue} newArray={newValue} />;
    case "object":
      return <ObjectDiff oldObj={oldValue} newObj={newValue} />;
    default:
      return (
        <div className="space-y-1">
          <RemovedValue value={oldValue} />
          <AddedValue value={newValue} />
        </div>
      );
  }
};

/**
 * TextDiff - Word-level diff for text strings
 */
const TextDiff = ({ oldText, newText }) => {
  const diff = diffWords(String(oldText || ""), String(newText || ""));
  let oldOffset = 0;
  let newOffset = 0;

  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {diff.map((part) => {
        const oldStart = oldOffset;
        const newStart = newOffset;
        if (!part.added) {
          oldOffset += part.value.length;
        }
        if (!part.removed) {
          newOffset += part.value.length;
        }
        const key = `${part.added ? "add" : part.removed ? "remove" : "same"}-${oldStart}-${newStart}-${part.value}`;

        if (part.added) {
          return (
            <span
              key={key}
              className="bg-[var(--chronicle-emerald-bg)] text-[var(--chronicle-emerald-foreground)] px-0.5 rounded"
            >
              {part.value}
            </span>
          );
        }
        if (part.removed) {
          return (
            <span
              key={key}
              className="bg-[var(--chronicle-rose-bg)] text-[var(--chronicle-rose-foreground)] line-through px-0.5 rounded"
            >
              {part.value}
            </span>
          );
        }
        return <span key={key}>{part.value}</span>;
      })}
    </p>
  );
};

/**
 * ArrayDiff - Show added/removed array items
 * Optimized: Pre-serialize items once and use Set for O(1) lookups
 */
const ArrayDiff = ({ oldArray, newArray }) => {
  // Memoize the diff computation to avoid redundant JSON.stringify calls
  const { added, removed, unchanged } = useMemo(() => {
    // Pre-serialize items once - each item gets its key computed only once
    const oldItems = withOccurrenceKeys(oldArray);
    const newItems = withOccurrenceKeys(newArray);

    // Build Sets for O(1) lookups
    const oldKeySet = new Set(oldItems.map((i) => i.key));
    const newKeySet = new Set(newItems.map((i) => i.key));

    return {
      added: newItems.filter((i) => !oldKeySet.has(i.key)),
      removed: oldItems.filter((i) => !newKeySet.has(i.key)),
      unchanged: newItems.filter((i) => oldKeySet.has(i.key)),
    };
  }, [oldArray, newArray]);

  return (
    <ul className="space-y-1">
      {removed.map((i) => (
        <li
          key={`removed-${i.key}`}
          className="flex items-start gap-2 bg-[var(--chronicle-rose-bg)] text-[var(--chronicle-rose-foreground)] px-2 py-1 rounded line-through"
        >
          <Minus className="size-3 mt-1 flex-shrink-0" />
          <span>{i.display}</span>
        </li>
      ))}
      {added.map((i) => (
        <li
          key={`added-${i.key}`}
          className="flex items-start gap-2 bg-[var(--chronicle-emerald-bg)] text-[var(--chronicle-emerald-foreground)] px-2 py-1 rounded"
        >
          <Plus className="size-3 mt-1 flex-shrink-0" />
          <span>{i.display}</span>
        </li>
      ))}
      {unchanged.map((i) => (
        <li key={`unchanged-${i.key}`} className="flex items-start gap-2 text-muted-foreground px-2 py-1">
          <span className="w-3" />
          <span>{i.display}</span>
        </li>
      ))}
    </ul>
  );
};

/**
 * ObjectDiff - Recursive diff for nested objects
 */
const ObjectDiff = ({ oldObj, newObj }) => {
  return (
    <div className="pl-3 border-l border-border/50">
      <DiffRenderer oldData={oldObj} newData={newObj} />
    </div>
  );
};

/**
 * AddedValue - Display a newly added value
 */
const AddedValue = ({ value }) => {
  const type = getValueType(value);

  if (type === "string") {
    return (
      <p className="whitespace-pre-wrap bg-[var(--chronicle-emerald-bg)] text-[var(--chronicle-emerald-foreground)] px-2 py-1 rounded">
        {value}
      </p>
    );
  }

  if (type === "array") {
    return (
      <ul className="space-y-1">
        {withOccurrenceKeys(value).map((item) => (
          <li
            key={item.key}
            className="flex items-start gap-2 bg-[var(--chronicle-emerald-bg)] text-[var(--chronicle-emerald-foreground)] px-2 py-1 rounded"
          >
            <Plus className="size-3 mt-1 flex-shrink-0" />
            <span>{item.display}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (type === "object") {
    return (
      <div className="bg-[var(--chronicle-emerald-bg)] px-2 py-1 rounded">
        <pre className="text-xs text-[var(--chronicle-emerald-foreground)] whitespace-pre-wrap">
          {JSON.stringify(value, null, 2)}
        </pre>
      </div>
    );
  }

  return (
    <span className="bg-[var(--chronicle-emerald-bg)] text-[var(--chronicle-emerald-foreground)] px-1 rounded">
      {String(value)}
    </span>
  );
};

/**
 * RemovedValue - Display a removed value
 */
const RemovedValue = ({ value }) => {
  const type = getValueType(value);

  if (type === "string") {
    return (
      <p className="whitespace-pre-wrap bg-[var(--chronicle-rose-bg)] text-[var(--chronicle-rose-foreground)] line-through px-2 py-1 rounded">
        {value}
      </p>
    );
  }

  if (type === "array") {
    return (
      <ul className="space-y-1">
        {withOccurrenceKeys(value).map((item) => (
          <li
            key={item.key}
            className="flex items-start gap-2 bg-[var(--chronicle-rose-bg)] text-[var(--chronicle-rose-foreground)] line-through px-2 py-1 rounded"
          >
            <Minus className="size-3 mt-1 flex-shrink-0" />
            <span>{item.display}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (type === "object") {
    return (
      <div className="bg-[var(--chronicle-rose-bg)] px-2 py-1 rounded">
        <pre className="text-xs text-[var(--chronicle-rose-foreground)] line-through whitespace-pre-wrap">
          {JSON.stringify(value, null, 2)}
        </pre>
      </div>
    );
  }

  return (
    <span className="bg-[var(--chronicle-rose-bg)] text-[var(--chronicle-rose-foreground)] line-through px-1 rounded">
      {String(value)}
    </span>
  );
};

/**
 * UnchangedValue - Display an unchanged value
 */
const UnchangedValue = ({ value }) => {
  const type = getValueType(value);

  if (type === "string") {
    return <p className="whitespace-pre-wrap text-muted-foreground">{value}</p>;
  }

  if (type === "array") {
    return (
      <ul className="list-disc list-inside text-muted-foreground">
        {withOccurrenceKeys(value).map((item) => (
          <li key={item.key}>
            {item.display}
          </li>
        ))}
      </ul>
    );
  }

  if (type === "object") {
    return (
      <div className="pl-3 border-l border-border/50">
        <DiffRenderer oldData={value} newData={value} />
      </div>
    );
  }

  return <span className="text-muted-foreground">{String(value)}</span>;
};

/**
 * Helper to determine value type
 */
const getValueType = (value) => {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  if (typeof value === "string") return "string";
  return "primitive";
};

export default DiffRenderer;
