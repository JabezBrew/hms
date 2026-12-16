import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import EditNoteSlideOver from '@/components/chronicle/EditNoteSlideOver';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PortalVisibility } from '../PortalVisibility';

const save = vi.fn();
vi.mock('@/features/clinical-notes/hooks', () => ({ useUpdateNoteEntry: () => ({ mutateAsync: save }) }));
afterEach(cleanup);

const retained = (visible, children) => <PortalVisibility.Provider value={visible}>{children}</PortalVisibility.Provider>;

it.each([
  ['alert', <AlertDialog open><AlertDialogContent><AlertDialogTitle>Review</AlertDialogTitle><AlertDialogDescription>Synthetic detail</AlertDialogDescription></AlertDialogContent></AlertDialog>],
  ['sheet', <Sheet open><SheetContent><SheetTitle>Review</SheetTitle><SheetDescription>Synthetic detail</SheetDescription></SheetContent></Sheet>],
  ['menu', <DropdownMenu open><DropdownMenuTrigger>Menu</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>Synthetic detail</DropdownMenuItem></DropdownMenuContent></DropdownMenu>],
  ['popover', <Popover open><PopoverTrigger>Open</PopoverTrigger><PopoverContent>Synthetic detail</PopoverContent></Popover>],
  ['select', <Select open><SelectTrigger>Choose</SelectTrigger><SelectContent><SelectItem value="test">Synthetic detail</SelectItem></SelectContent></Select>],
  ['tooltip', <Tooltip open><TooltipTrigger>Hint</TooltipTrigger><TooltipContent>Synthetic detail</TooltipContent></Tooltip>],
])('releases the %s portal when the enclosing workspace is hidden', async (_, overlay) => {
  const { rerender } = render(retained(true, overlay));
  await screen.findAllByText('Synthetic detail');
  rerender(retained(false, overlay));
  expect(screen.queryAllByText('Synthetic detail')).toHaveLength(0);
  expect(document.body.style.pointerEvents).not.toBe('none');
  rerender(retained(true, overlay));
  await screen.findAllByText('Synthetic detail');
});

it('keeps an unsent edit in the controller while removing its direct portal', async () => {
  const editor = <EditNoteSlideOver open entry={{ data: {} }} />;
  const { rerender } = render(retained(true, editor));
  fireEvent.change(await screen.findByLabelText('Reason for Edit (optional)'), { target: { value: 'Unsent test' } });
  rerender(retained(false, editor));
  expect(screen.queryByLabelText('Reason for Edit (optional)')).toBeNull();
  expect(screen.queryByText('Save Changes')).toBeNull();
  rerender(retained(true, editor));
  expect(screen.getByLabelText('Reason for Edit (optional)')).toHaveValue('Unsent test');
  expect(save).not.toHaveBeenCalled();
});
