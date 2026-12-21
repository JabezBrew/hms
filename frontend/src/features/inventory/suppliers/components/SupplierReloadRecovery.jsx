import { InventoryCommandCredential } from '../../components/InventoryCommandCredential';
import { useInventoryCommandCredential } from '../../hooks/useInventoryCommandCredential';
import { useLayoutEffect, useRef, useState } from 'react';
import { inventorySupplierCommandRecoveryCandidate, assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { inventorySupplierApi } from '../api';
import { SupplierReceipt } from './SupplierResult';
export function SupplierReloadRecovery({ access, onDenied }) {
 const [state, setState] = useState({ busy: false, receipt: null, error: null }), operation = useRef(null), mounted = useRef(false), capture = useScopedNotifications(access.scope);
 useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); operation.current = null; }; }, []);
 const credential = useInventoryCommandCredential(access, true);
 const find = async () => {
  if (operation.current || !access.canRecover || !credential.current()) return;
  const lease = capture(), controller = new AbortController(); operation.current = controller; setState({ busy: true, receipt: null, error: null });
  try {
   const id = await inventorySupplierCommandRecoveryCandidate();
   if (!id) throw new Error('One original supplier request could not be identified. Keep the recovery notice unresolved.');
   if (controller.signal.aborted || !lease.isCurrent()) return;
   const result = await inventorySupplierApi.original(id, access.user.id, { signal: controller.signal });
   if (!controller.signal.aborted && mounted.current && operation.current === controller && lease.isCurrent()) { assertWriteRecoveryReadCurrent(result.response); setState({ busy: false, receipt: result.receipt, lease, error: null }); }
  } catch (error) {
   if (!controller.signal.aborted && mounted.current && operation.current === controller && isCurrentReadDenial(error)) onDenied();
   else if (!controller.signal.aborted && mounted.current && operation.current === controller && lease.isCurrent()) setState({ busy: false, receipt: null, error: 'The original result could not be confirmed. A missing receipt, current supplier or general history does not authorize a new change. Notices without one identifiable original request remain unresolved.' });
  } finally { if (operation.current === controller) { operation.current = null; if (mounted.current) setState(old => ({ ...old, busy: false })); } }
 };
 return <Alert><AlertTitle>Find an original supplier result</AlertTitle><AlertDescription><div className="grid gap-3"><p>After reload, the original submitted values are unavailable and cannot be retried here. One retained request reference can locate the original result recorded for your account.</p>{state.receipt && state.lease?.isCurrent() && <><SupplierReceipt receipt={state.receipt} /><p>Review this original result, then separately acknowledge the recovery notice. Finding it does not submit another change.</p></>}{state.error && <p role="alert">{state.error}</p>}{access.canRecover && !state.busy && <InventoryCommandCredential credential={credential} pendingResult />}<Button type="button" variant="outline" disabled={!access.canRecover || state.busy || !credential.ready} onClick={find}>{state.busy ? 'Checking original supplier result…' : 'Find original supplier result'}</Button></div></AlertDescription></Alert>;
}
