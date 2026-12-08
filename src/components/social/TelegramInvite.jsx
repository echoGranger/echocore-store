import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { BadgePercent, BellRing, Sparkles, X } from 'lucide-react';
import SocialLinkIcon from './SocialLinkIcon';
import { SOCIAL_LINKS } from '../../lib/socialLinks';
import { followUsOnLabel } from '../../lib/i18n';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';

/**
 * Invites shoppers to the store's Telegram channel, once they have looked around
 * for a bit. Closing it keeps it away for a week; joining keeps it away for half a year.
 */
const STORAGE_KEY = 'echocore-tg-invite';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
const JOINED_MS = 180 * 24 * 60 * 60 * 1000;
/** Time on the site, or scrolling well into a page, before it may open. */
const DELAY_MS = 25_000;
/** Screens scrolled (the home grid keeps growing, so a share of the page would drift). */
const SCROLL_SCREENS = 2;
/** Pages where it would interrupt something: paying, signing in, admin work. */
const QUIET_PATHS = /^\/(checkout|cart|login|register|reset|dashboard|admin|success|invoice|recharge|banned|links|telegram)/;

function snoozedUntil() {
  try {
    return Number(localStorage.getItem(STORAGE_KEY) || 0);
  } catch {
    return Number.POSITIVE_INFINITY; // no storage: never nag
  }
}

function snooze(ms) {
  try {
    localStorage.setItem(STORAGE_KEY, String(Date.now() + ms));
  } catch {
    // ignore
  }
}

export default function TelegramInvite({ t = {}, lang = 'ar' }) {
  const { pathname } = useLocation();
  const quiet = QUIET_PATHS.test(pathname);
  const [open, setOpen] = useState(false);
  const [due, setDue] = useState(false);

  // Arm once per visit: after the delay or a deep scroll, whichever comes first.
  useEffect(() => {
    if (due || snoozedUntil() > Date.now()) return undefined;
    const arm = () => setDue(true);
    const timer = setTimeout(arm, DELAY_MS);
    const onScroll = () => {
      if (window.scrollY >= window.innerHeight * SCROLL_SCREENS) arm();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
    };
  }, [due]);

  // Open on a page where it does not get in the way, and not over another dialog.
  useEffect(() => {
    if (!due || open || quiet) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    setOpen(true);
  }, [due, open, quiet]);

  if (!open) return null;
  return (
    <InviteDialog
      t={t}
      lang={lang}
      onClose={() => {
        snooze(SNOOZE_MS);
        setDue(false);
        setOpen(false);
      }}
      onJoin={() => {
        snooze(JOINED_MS);
        setDue(false);
        setOpen(false);
      }}
    />
  );
}

function InviteDialog({ t, lang, onClose, onJoin }) {
  const joinRef = useRef(null);
  useBodyScrollLock(true);
  useEffect(() => {
    joinRef.current?.focus({ preventScroll: true });
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const telegram = SOCIAL_LINKS.find((link) => link.id === 'telegram');
  const others = SOCIAL_LINKS.filter((link) => link.id !== 'telegram');
  if (!telegram) return null;

  const perks = [
    { icon: BadgePercent, text: t.tgInvitePerkDeals },
    { icon: Sparkles, text: t.tgInvitePerkNew },
    { icon: BellRing, text: t.tgInvitePerkNews },
  ];

  return createPortal(
    <div className="tg-invite" role="presentation" dir={lang === 'ar' ? 'rtl' : 'ltr'} onClick={onClose}>
      <div
        className="tg-invite__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tg-invite-title"
        aria-describedby="tg-invite-lead"
        onClick={(event) => event.stopPropagation()}
      >
        <button type="button" className="tg-invite__close" onClick={onClose} aria-label={t.tgInviteClose}>
          <X className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="tg-invite__hero" aria-hidden="true">
          <span className="tg-invite__orbit" />
          <span className="tg-invite__badge">
            <SocialLinkIcon id="telegram" className="w-8 h-8" />
          </span>
        </div>

        <p className="tg-invite__eyebrow"><bdi dir="ltr">{telegram.handle}</bdi></p>
        <h2 id="tg-invite-title" className="tg-invite__title">{t.tgInviteTitle}</h2>
        <p id="tg-invite-lead" className="tg-invite__lead">{t.tgInviteLead}</p>

        <ul className="tg-invite__perks">
          {perks.map(({ icon: Icon, text }) => (
            <li key={text} className="tg-invite__perk">
              <span className="tg-invite__perk-icon"><Icon className="w-4 h-4" aria-hidden="true" /></span>
              <span>{text}</span>
            </li>
          ))}
        </ul>

        <a
          ref={joinRef}
          href={telegram.href}
          target="_blank"
          rel="noopener noreferrer"
          className="tg-invite__join"
          onClick={onJoin}
        >
          <SocialLinkIcon id="telegram" className="w-5 h-5" />
          {t.tgInviteJoin}
        </a>

        {others.length > 0 && (
          <div className="tg-invite__more">
            <span className="tg-invite__more-label">{t.tgInviteAlsoOn}</span>
            <div className="tg-invite__socials">
              {others.map((link) => (
                <a
                  key={link.id}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tg-invite__social"
                  style={{ '--social-accent': link.accent }}
                  aria-label={followUsOnLabel(lang, link.platform)}
                  title={link.platform}
                >
                  <SocialLinkIcon id={link.id} className="w-[18px] h-[18px]" />
                </a>
              ))}
            </div>
          </div>
        )}

        <button type="button" className="tg-invite__later" onClick={onClose}>{t.tgInviteLater}</button>
      </div>
    </div>,
    document.body,
  );
}
