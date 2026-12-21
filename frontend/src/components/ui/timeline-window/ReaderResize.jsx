import { useReaderGesture } from './useReaderGesture';

const edges = ['n', 's', 'e', 'w', 'ne', 'nw', 'sw'];
const instructions = 'Drag or use arrow keys to resize. Click to restore the default size.';

export default function ReaderResize() {
  const { onClick, onKeyDown, ...pointer } = useReaderGesture();
  return <>
    {edges.map(edge => <span key={edge} aria-hidden="true" data-resize={edge} {...pointer} />)}
    <button type="button" data-resize="se" title={instructions} aria-description={instructions}
      aria-label="Resize window" className="text-muted-foreground hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
      {...pointer} onClick={onClick} onKeyDown={onKeyDown}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 13 13 3M8 13 13 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  </>;
}
