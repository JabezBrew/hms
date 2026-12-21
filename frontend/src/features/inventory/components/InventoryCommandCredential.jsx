import { Button } from '@/components/ui/button';

export function InventoryCommandCredential({ credential, pendingResult }) {
  if (credential.ready) return null;
  if (credential.checking) return <span role="status" className="text-sm">Checking current sign-in…</span>;
  if (credential.unavailable) {
    return <Button type="button" variant="outline" onClick={() => credential.retry()}>Retry sign-in check</Button>;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm" role="status">
        {pendingResult ? 'Confirm your password to check the original result.' : 'Confirm your password before saving.'}
      </span>
      {credential.confirm && <Button type="button" variant="outline" onClick={credential.confirm}>Confirm current password</Button>}
    </div>
  );
}
