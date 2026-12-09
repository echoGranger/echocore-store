import { ExternalLink } from 'lucide-react';
import { getUsdtExplorerUrl } from '../../lib/paymentMethods';

/** USDT recharge: which network, and a one-tap link to check the transfer on the explorer. */
export default function UsdtTxnLink({ req, t = {} }) {
  if (req?.payment_method !== 'USDT') return null;
  const url = getUsdtExplorerUrl(req.payment_network, req.payment_txn_ref);
  return (
    <div className="flex items-center justify-between gap-2 text-xs py-1">
      <span className="text-[var(--text-muted)]">{t.usdtNetwork}</span>
      <span className="flex items-center gap-2">
        <span className="font-mono font-bold" dir="ltr">{req.payment_network || '—'}</span>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[var(--accent)] font-semibold hover:underline"
          >
            {t.adminUsdtOpenExplorer}
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        )}
      </span>
    </div>
  );
}
