import { Button } from '@/components/ui/button';

export function InventoryCommandCredential({ credential, pendingResult }) {
  if (credential.ready) return null;
  if (credential.checking) return <span role="status" className="text-sm">Checking current sign-in…</span>;
  if (credential.unavailable) {
    return (
      <div className="flex w-full flex-wrap items-center gap-2 text-sm">
        <span role="alert">Current sign-in could not be verified.</span>
        <Button type="button" size="sm" variant="outline" onClick={() => credential.retry()}>Retry sign-in check</Button>
      </div>
    );
  }
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-sm" role="status">
        {pendingResult ? 'Confirm your password to check the original result.' : 'Confirm your password before saving.'}
      </span>
      {credential.confirm && <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={credential.confirm}>Confirm current password</Button>}
    </div>
  );
}
