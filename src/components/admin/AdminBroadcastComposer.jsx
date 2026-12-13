import { useState } from 'react';
import { ChevronDown, Send } from 'lucide-react';
import { adminBroadcastMessage } from '../../lib/adminModeration';
import { formatMessage } from '../../lib/i18n';
import { useNotify } from '../../hooks/useNotify';

const BROADCAST_KINDS = ['announcement', 'warning', 'maintenance'];

/**
 * "Message everyone" composer. Lives on the Announcements page, right above the list of what was sent,
 * instead of at the bottom of Users. Folded by default so the history stays in view.
 */
export default function AdminBroadcastComposer({ t = {}, onNotify, onSent }) {
  const { notifyError, notifySuccess } = useNotify(onNotify);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('announcement');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const [sending, setSending] = useState(false);

  const kindLabel = {
    announcement: t.adminBroadcastKindAnnouncement,
    warning: t.adminBroadcastKindWarning,
    maintenance: t.adminBroadcastKindMaintenance,
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!title.trim() || !body.trim()) {
      notifyError(t.adminBroadcastRequired);
      return;
    }
    setSending(true);
    try {
      const count = await adminBroadcastMessage({
        kind,
        title: title.trim(),
        body: body.trim(),
        link: link.trim() || null,
      });
      notifySuccess(formatMessage(t.adminBroadcastSent, { count }));
      setTitle('');
      setBody('');
      setLink('');
      setOpen(false);
      onSent?.();
    } catch (err) {
      notifyError(err.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 p-4 text-start"
        aria-expanded={open}
      >
        <Send className="w-4 h-4 text-[var(--accent)] shrink-0" />
        <span className="font-bold flex-1">{t.adminBroadcastTitle}</span>
        <ChevronDown className={`w-4 h-4 text-[var(--text-muted)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <form onSubmit={submit} className="px-4 pb-4 space-y-3">
          <p className="text-xs text-[var(--text-sec)] leading-relaxed">{t.adminBroadcastDesc}</p>
          <div className="inbox-filter-bar">
            {BROADCAST_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={`inbox-filter-chip ${kind === k ? 'inbox-filter-chip--active' : ''}`}
              >
                {kindLabel[k]}
              </button>
            ))}
          </div>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="input w-full" placeholder={t.adminBroadcastTitlePlaceholder} maxLength={120} />
          <textarea value={body} onChange={(e) => setBody(e.target.value)} className="input w-full min-h-[110px]" placeholder={t.adminBroadcastBodyPlaceholder} maxLength={2000} />
          <input value={link} onChange={(e) => setLink(e.target.value)} className="input w-full" placeholder={t.adminBroadcastLinkPlaceholder} dir="ltr" />
          <button type="submit" disabled={sending} className="btn btn-primary w-full sm:w-auto">
            {sending ? t.sending : t.adminBroadcastSend}
          </button>
        </form>
      )}
    </section>
  );
}
