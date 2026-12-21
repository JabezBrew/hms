import { useReaderGesture } from './useReaderGesture';
import GripVertical from 'lucide-react/dist/esm/icons/grip-vertical.js';

const instructions = 'Drag or use arrow keys to move. Click to reset position.';

export default function ReaderTitle({ title, children, className }) {
  const gesture = useReaderGesture();
  return <h2 aria-label={title} className={className}>
    <button type="button" title={instructions} aria-label="Move window" aria-description={instructions}
      className="flex min-h-9 w-full cursor-grab touch-none items-center gap-1 rounded-md text-left select-none focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing"
      {...gesture}>
      <GripVertical aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      {children}
      <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
    </button>
  </h2>;
}
