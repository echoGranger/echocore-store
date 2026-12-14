import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Loader2,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
  ArrowLeft,
  ArrowRight,
  User,
} from 'lucide-react';
import { Spinner } from '../routing/PageLoader';
import {
  buildContactTimeline,
  fetchContactMessages,
  fetchContactThread,
  sendContactReply,
  updateContactMessageStatus,
} from '../../lib/contactMessages';
import { getAdminDashboardPath } from '../../lib/adminRoutes';
import AlertBanner from '../ui/AlertBanner';
import { formatNotificationRelativeTime } from '../../lib/notificationTime';
import { formatDate, formatDateTime, formatTime } from '../../lib/i18n';

/** Messages shown before "show more" — the full 200 made the page ~9 phone screens. */
const LIST_PAGE = 20;

const isNarrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches;

function statusTone(status) {
  if (status === 'new') return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  if (status === 'archived') return 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border-[var(--border)]';
  return 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25';
}

export default function AdminContactMessages({
  t = {},
  lang = 'ar',
  onNotify,
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const chatEndRef = useRef(null);
  const replyInputRef = useRef(null);

  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState([]);
  const [filter, setFilter] = useState('all');
  const [selectedId, setSelectedId] = useState(null);

  const [threadLoading, setThreadLoading] = useState(false);
  const [replies, setReplies] = useState([]);
  const [replyDraft, setReplyDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [visibleCount, setVisibleCount] = useState(LIST_PAGE);
  // True when we pushed the open message onto history ourselves (so "back to list" can pop it)
  const pushedOpenRef = useRef(false);

  const highlightId = useMemo(() => {
    const fromQuery = new URLSearchParams(location.search).get('message');
    const fromState = location.state?.highlightContactMessageId;
    return String(fromQuery || fromState || '').trim() || null;
  }, [location.search, location.state]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await fetchContactMessages({ limit: 200 });
      setMessages(rows);
    } catch (err) {
      setError(err.message || t.adminContactLoadFailed);
      setMessages([]);
    } finally {
      setLoading(false);
    }
  }, [t.adminContactLoadFailed]);

  useEffect(() => {
    load();
  }, [load]);

  // Open message from notification deep-link (?message= or location.state)
  useEffect(() => {
    if (!highlightId) return;
    if (loading) return;
    if (!messages.length) {
      setError((prev) => prev || (t.adminContactNotFound || ''));
      return;
    }
    const exists = messages.some((row) => String(row.id) === String(highlightId));
    if (exists) {
      setSelectedId(String(highlightId));
      setFilter('all');
      setError('');
      window.requestAnimationFrame(() => {
        document.getElementById('admin-contact-detail')?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
        if (!isNarrow()) replyInputRef.current?.focus();
      });
    } else {
      setError((prev) => prev || (t.adminContactNotFound || ''));
    }
  }, [highlightId, messages, loading, t.adminContactNotFound]);

  // Phone Back (or the close button) drops ?message= → back to the list
  useEffect(() => {
    if (!highlightId) {
      pushedOpenRef.current = false;
      setSelectedId(null);
    }
  }, [highlightId]);

  useEffect(() => {
    setVisibleCount(LIST_PAGE);
  }, [filter]);

  const loadThread = useCallback(async (messageId) => {
    if (!messageId) {
      setReplies([]);
      return;
    }
    setThreadLoading(true);
    try {
      const { message, replies: rows } = await fetchContactThread(messageId);
      setReplies(rows);
      if (message) {
        setMessages((prev) => prev.map((item) => (
          item.id === message.id ? { ...item, ...message } : item
        )));
      }
    } catch (err) {
      setError(err.message || t.adminContactThreadFailed);
      setReplies([]);
    } finally {
      setThreadLoading(false);
    }
  }, [t.adminContactThreadFailed]);

  useEffect(() => {
    if (!selectedId) {
      setReplies([]);
      setReplyDraft('');
      return;
    }
    loadThread(selectedId);
  }, [selectedId, loadThread]);

  // Auto-mark new as read when opened
  useEffect(() => {
    if (!selectedId) return undefined;
    const row = messages.find((item) => String(item.id) === String(selectedId));
    if (!row || row.status !== 'new') return undefined;

    let cancelled = false;
    (async () => {
      try {
        const updated = await updateContactMessageStatus(row.id, 'read');
        if (cancelled) return;
        setMessages((prev) => prev.map((item) => (
          item.id === updated.id ? updated : item
        )));
      } catch {
        /* keep new status if update fails */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedId, messages]);

  const filtered = useMemo(() => {
    if (filter === 'all') return messages;
    return messages.filter((row) => row.status === filter);
  }, [messages, filter]);

  const selected = useMemo(
    () => messages.find((row) => String(row.id) === String(selectedId)) || null,
    [messages, selectedId],
  );

  // Reply line grows with its text (up to max-h-36) and shrinks back after sending.
  useEffect(() => {
    const el = replyInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight leaves out the border; add it back so no scrollbar shows.
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, [replyDraft, selectedId]);

  const timeline = useMemo(
    () => buildContactTimeline(selected, replies),
    [selected, replies],
  );

  useEffect(() => {
    if (!timeline.length) return;
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [timeline.length, selectedId]);

  const newCount = useMemo(
    () => messages.filter((row) => row.status === 'new').length,
    [messages],
  );

  const selectMessage = (rowId) => {
    if (!selectedId) pushedOpenRef.current = true;
    setSelectedId(rowId);
    setReplyDraft('');
    navigate(
      {
        pathname: getAdminDashboardPath('contact'),
        search: `?message=${encodeURIComponent(rowId)}`,
      },
      // Push (not replace) so the phone's Back button closes the message and returns to the list
      { replace: String(selectedId || '') !== '', state: { highlightContactMessageId: rowId } },
    );
    if (isNarrow()) window.scrollTo({ top: 0, behavior: 'auto' });
    window.requestAnimationFrame(() => {
      if (!isNarrow()) replyInputRef.current?.focus();
    });
  };

  const closeMessage = () => {
    if (pushedOpenRef.current) {
      pushedOpenRef.current = false;
      navigate(-1);
      return;
    }
    navigate(getAdminDashboardPath('contact'), { replace: true });
  };
  const BackIcon = lang === 'ar' ? ArrowRight : ArrowLeft;

  const setStatus = async (id, status) => {
    setSavingId(id);
    setError('');
    try {
      const updated = await updateContactMessageStatus(id, status);
      setMessages((prev) => prev.map((item) => (
        item.id === updated.id ? updated : item
      )));
      onNotify?.(
        status === 'archived' ? t.adminContactArchived : t.adminContactMarkedRead,
        'success',
      );
    } catch (err) {
      setError(err.message || t.adminContactUpdateFailed);
      onNotify?.(err.message || t.adminContactUpdateFailed, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const handleSendReply = async (event) => {
    event?.preventDefault?.();
    if (!selected || sending) return;
    const text = replyDraft.trim();
    if (!text) return;

    setSending(true);
    setError('');
    try {
      const row = await sendContactReply(selected.id, text);
      setReplies((prev) => [...prev, row]);
      setReplyDraft('');
      setMessages((prev) => prev.map((item) => (
        item.id === selected.id && item.status === 'new'
          ? { ...item, status: 'read' }
          : item
      )));
      onNotify?.(t.adminContactReplySent, 'success');
      window.requestAnimationFrame(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
        replyInputRef.current?.focus();
      });
    } catch (err) {
      const msg = err.message || t.adminContactReplyFailed;
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setSending(false);
    }
  };

  const statusLabel = (status) => {
    if (status === 'new') return t.adminContactStatusNew;
    if (status === 'archived') return t.adminContactStatusArchived;
    return t.adminContactStatusRead;
  };

  const textDir = lang === 'ar' ? 'rtl' : 'ltr';

  return (
    <div className="space-y-4" dir={textDir}>
      <div className={`card p-3 sm:p-5${selected ? ' hidden lg:block' : ''}`}>
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-[var(--text-sec)] min-w-0">
            {newCount > 0
              ? <span className="text-sky-300 font-semibold">{t.adminContactNewCount?.replace('{count}', String(newCount))}</span>
              : t.adminContactDesc}
          </p>
          <button type="button" onClick={load} className="sam-send__icon-btn shrink-0" title={t.refresh} aria-label={t.refresh}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="inbox-filter-bar admin-chip-row mt-3" role="tablist">
          {[
            { id: 'all', label: t.adminContactFilterAll },
            { id: 'new', label: t.adminContactStatusNew },
            { id: 'read', label: t.adminContactStatusRead },
            { id: 'archived', label: t.adminContactStatusArchived },
          ].map((option) => {
            const active = filter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(option.id)}
                className={`inbox-filter-chip ${active ? 'inbox-filter-chip--active' : ''}`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <AlertBanner tone="amber" className="card p-3">
          {error}
        </AlertBanner>
      )}

      {loading && messages.length === 0 ? (
        <div className="card p-10 text-center">
          <Spinner size="w-7" className="mx-auto text-[var(--accent)]" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="card p-10 text-center text-[var(--text-sec)]">
          <MessageSquare className="w-9 h-9 mx-auto mb-3 opacity-35" />
          <p>{t.adminContactEmpty}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          <div className={`lg:col-span-2 space-y-1.5${selected ? ' hidden lg:block' : ''}`}>
            {filtered.slice(0, visibleCount).map((row) => {
              const active = String(row.id) === String(selectedId);
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => selectMessage(row.id)}
                  className={`w-full text-start card px-3 py-2.5 border transition-colors ${
                    active
                      ? 'border-[var(--accent)]/50 bg-[var(--accent)]/8'
                      : row.status === 'new'
                        ? 'border-sky-500/25 bg-sky-500/5'
                        : 'border-[var(--border)]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {row.status === 'new' && <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" aria-label={statusLabel(row.status)} />}
                    <span className={`text-sm truncate flex-1 min-w-0 ${row.status === 'new' ? 'font-bold' : 'font-semibold text-[var(--text-sec)]'}`}>
                      {row.name?.trim() || t.adminContactAnonymous}
                    </span>
                    {row.status === 'archived' && (
                      <span className={`text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${statusTone(row.status)}`}>
                        {statusLabel(row.status)}
                      </span>
                    )}
                    <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                      {formatNotificationRelativeTime(row.created_at, t)}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-1 truncate leading-relaxed">
                    {row.message}
                  </p>
                </button>
              );
            })}
            {filtered.length > visibleCount && (
              <button
                type="button"
                onClick={() => setVisibleCount((n) => n + LIST_PAGE)}
                className="btn btn-secondary w-full text-sm"
              >
                {t.showMorePlain} ({filtered.length - visibleCount})
              </button>
            )}
          </div>

          <div className={`lg:col-span-3 scroll-mt-24 lg:sticky lg:top-24 lg:self-start${selected ? '' : ' hidden lg:block'}`} id="admin-contact-detail">
            {!selected ? (
              <div className="card p-10 text-center text-[var(--text-sec)] min-h-[240px] flex flex-col items-center justify-center">
                <Mail className="w-9 h-9 mb-3 opacity-35" />
                <p>{t.adminContactSelectHint}</p>
              </div>
            ) : (
              <div className="card p-0 overflow-hidden flex flex-col h-[calc(100dvh-16rem)] min-h-[360px] lg:h-auto lg:min-h-[420px] lg:max-h-[min(720px,75vh)]">
                {/* Header — one compact bar so the conversation gets the space */}
                <div className="px-3 py-2.5 sm:px-4 border-b border-[var(--border)]">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={closeMessage}
                      className="lg:hidden sam-send__icon-btn shrink-0"
                      title={t.adminContactBackToList}
                      aria-label={t.adminContactBackToList}
                    >
                      <BackIcon className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <h3 className="text-sm sm:text-base font-black truncate">
                          {selected.name?.trim() || t.adminContactAnonymous}
                        </h3>
                        <span className={`shrink-0 text-[10px] leading-none px-1.5 py-1 rounded-full border ${statusTone(selected.status)}`}>
                          {statusLabel(selected.status)}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5 flex items-center gap-1 whitespace-nowrap">
                        <User className="w-3 h-3 shrink-0" aria-hidden="true" />
                        {selected.user_id ? t.adminContactRegisteredUser : t.adminContactGuest}
                        {selected.created_at ? (
                          <span title={formatDateTime(selected.created_at, lang)}>
                            {' · '}
                            {formatNotificationRelativeTime(selected.created_at, t)}
                          </span>
                        ) : null}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] truncate text-start" dir="ltr">
                        {selected.email}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {selected.status === 'new' && (
                        <button
                          type="button"
                          disabled={savingId === selected.id}
                          onClick={() => setStatus(selected.id, 'read')}
                          className="sam-send__icon-btn"
                          title={t.adminContactMarkRead}
                          aria-label={t.adminContactMarkRead}
                        >
                          {savingId === selected.id
                            ? <Loader2 className="w-4 h-4 animate-spin" />
                            : <CheckCircle2 className="w-4 h-4" />}
                        </button>
                      )}
                      {selected.status !== 'archived' ? (
                        <button
                          type="button"
                          disabled={savingId === selected.id}
                          onClick={() => setStatus(selected.id, 'archived')}
                          className="sam-send__icon-btn"
                          title={t.adminContactArchive}
                          aria-label={t.adminContactArchive}
                        >
                          <Archive className="w-4 h-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={savingId === selected.id}
                          onClick={() => setStatus(selected.id, 'read')}
                          className="sam-send__icon-btn"
                          title={t.adminContactRestore}
                          aria-label={t.adminContactRestore}
                        >
                          <ArchiveRestore className="w-4 h-4" />
                        </button>
                      )}
                      <a
                        href={`mailto:${String(selected.email || '').trim()}?subject=${encodeURIComponent(
                          t.adminContactReplySubject || 'ECHOCORE',
                        )}`}
                        className="sam-send__icon-btn"
                        title={t.adminContactEmailInstead}
                        aria-label={t.adminContactEmailInstead}
                      >
                        <Mail className="w-4 h-4" />
                      </a>
                    </div>
                  </div>
                  {!selected.user_id && (
                    <p className="text-[11px] text-amber-300/90 leading-snug mt-1.5">
                      {t.adminContactGuestReplyHint}
                    </p>
                  )}
                </div>

                {/* Chat timeline */}
                <div className="flex-1 overflow-y-auto px-3 py-3 sm:p-4 bg-[var(--bg-surface)]/40">
                  {threadLoading && replies.length === 0 ? (
                    <div className="flex justify-center py-8">
                      <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
                    </div>
                  ) : (
                    timeline.map((item, index) => {
                      const fromAdmin = item.sender_role === 'admin';
                      const dayKey = item.created_at ? new Date(item.created_at).toDateString() : '';
                      const prev = timeline[index - 1];
                      const prevDayKey = prev?.created_at ? new Date(prev.created_at).toDateString() : '';
                      const newDay = dayKey && dayKey !== prevDayKey;
                      const sameSenderAsPrev = !newDay && prev && prev.sender_role === item.sender_role;
                      return (
                        <div key={item.id} className={sameSenderAsPrev ? 'mt-1' : 'mt-3 first:mt-0'}>
                          {newDay && (
                            <div className="flex justify-center my-2">
                              <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-muted)]">
                                {formatDate(item.created_at, lang, { weekday: 'short', day: 'numeric', month: 'short' })}
                              </span>
                            </div>
                          )}
                          <div className={`flex ${fromAdmin ? 'justify-end' : 'justify-start'}`}>
                            <div
                              className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-3 py-1.5 border ${
                                fromAdmin
                                  ? 'bg-[var(--accent)]/15 border-[var(--accent)]/30 rounded-ee-md'
                                  : 'bg-[var(--bg-elevated)] border-[var(--border)] rounded-es-md'
                              }`}
                            >
                              {fromAdmin && !sameSenderAsPrev && (
                                <div className="text-[10px] font-semibold text-[var(--accent)] mb-0.5">
                                  {t.adminContactYou}
                                </div>
                              )}
                              <p className="text-sm leading-relaxed whitespace-pre-wrap break-words text-[var(--text-primary)]">
                                {item.body}
                              </p>
                              <div className="text-[10px] text-[var(--text-muted)] text-end leading-none mt-1" title={formatDateTime(item.created_at, lang)}>
                                {item.created_at ? formatTime(item.created_at, lang, { hour: 'numeric', minute: '2-digit' }) : ''}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={chatEndRef} />
                </div>

                {/* Composer */}
                <form
                  onSubmit={handleSendReply}
                  className="px-2.5 py-2 sm:p-3 border-t border-[var(--border)] bg-[var(--bg-card)]"
                >
                  <label className="sr-only" htmlFor="admin-contact-reply">
                    {t.adminContactReplyPlaceholder}
                  </label>
                  <div className="flex items-end gap-2">
                    <textarea
                      id="admin-contact-reply"
                      ref={replyInputRef}
                      value={replyDraft}
                      onChange={(e) => setReplyDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !isNarrow()) {
                          e.preventDefault();
                          handleSendReply(e);
                        }
                      }}
                      rows={1}
                      maxLength={4000}
                      disabled={sending || selected.status === 'archived'}
                      placeholder={
                        selected.status === 'archived'
                          ? t.adminContactArchivedComposer
                          : t.adminContactReplyPlaceholder
                      }
                      className="flex-1 min-w-0 resize-none max-h-36 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-sm leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                    />
                    <button
                      type="submit"
                      disabled={sending || !replyDraft.trim() || selected.status === 'archived'}
                      className="btn btn-primary shrink-0 w-11 h-11 !p-0 rounded-full justify-center"
                      title={t.adminContactSendReply}
                      aria-label={t.adminContactSendReply}
                    >
                      {sending
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <Send className="w-4 h-4 rtl:-scale-x-100" />}
                    </button>
                  </div>
                  <p className="hidden sm:block text-[10px] text-[var(--text-muted)] mt-1.5">
                    {t.adminContactReplyHint}
                  </p>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
