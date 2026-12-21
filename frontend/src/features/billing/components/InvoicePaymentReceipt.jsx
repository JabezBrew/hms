import { useQuery } from '@tanstack/react-query';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { keyWith } from '@/shared/lib/queryKeys';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { billingApi } from '../api';
import { formatInvoiceAmount } from '../invoiceMoney';
import { paymentCommandId } from '../paymentCommand';

export function InvoicePaymentReceipt({ invoice, paymentId, printingId, onPrintReceipt }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const valid = paymentCommandId(paymentId) && paymentCommandId(invoice.id);
  const query = useQuery({
    queryKey: keyWith('billing', 'payments', 'invoice-receipt', scope, hashQueryValue(invoice.id), hashQueryValue(paymentId), invoice.currency),
    queryFn: ({ signal }) => billingApi.getInvoicePaymentReceipt(invoice.id, paymentId, invoice.currency, { signal }),
    enabled: valid,
    retry: false,
    gcTime: 0,
  });
  if (!valid || query.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p role="alert">The selected payment could not be confirmed for this invoice.</p>
        {valid && <Button variant="outline" onClick={() => query.refetch()}>Retry payment lookup</Button>}
      </div>
    );
  }
  const receipt = query.data;
  if (!receipt || query.isPlaceholderData) return <p role="status">Checking selected payment…</p>;
  return (
    <section aria-label="Selected payment receipt" data-omni-target="true" className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h2 className="font-semibold">Receipt {receipt.receipt_number}</h2>
        <p className="text-sm text-muted-foreground">Issued {new Date(receipt.issued_at).toLocaleString()}</p>
      </div>
      <span className="tabular-nums">{formatInvoiceAmount(receipt.amount, receipt.currency)}</span>
      <Button
        variant="outline"
        disabled={Boolean(printingId)}
        onClick={() => onPrintReceipt({
          id: receipt.payment_id, receipt_id: receipt.id, receipt_number: receipt.receipt_number,
          invoice_id: invoice.id, invoice_number: invoice.invoice_number, patient_code: invoice.patient_code,
          amount_minor: receipt.amount_minor, currency: receipt.currency,
        })}
      >
        Print Receipt
      </Button>
    </section>
  );
}
