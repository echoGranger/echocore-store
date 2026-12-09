import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { BadgePercent, BellRing, Check, Sparkles, X } from 'lucide-react';
import SocialLinkIcon from './SocialLinkIcon';
import { OFFICIAL_CHANNEL_IDS, SOCIAL_LINKS } from '../../lib/socialLinks';
import { followUsOnLabel } from '../../lib/i18n';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';

/**
 * Invites shoppers to the store's official channels (Telegram + WhatsApp).
 * It opens shortly after every visit until the shopper taps "I've joined";
 * "Maybe later" only hides it for the rest of this visit.
 */
const JOINED_KEY = 'echocore-channels-joined';
const LATER_KEY = 'echocore-channels-later';
/** A short pause after opening the site, so it doesn't cover the page as it loads. */
const DELAY_MS = 3_000;
/** Pages where it would interrupt something: paying, signing in, admin work. */
const QUIET_PATHS = /^\/(checkout|cart|login|register|reset|dashboard|admin|success|invoice|recharge|banned|links|telegram|game\/[^/]+\/[^/]+\/buy|buy\/)/;

function read(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(storage, key, value) {
  try {
    storage.setItem(key, value);
  } catch {
    // ignore
  }
}

const hasJoined = () => read(window.localStorage, JOINED_KEY) === '1';
const laterThisVisit = () => read(window.sessionStorage, LATER_KEY) === '1';

export default function TelegramInvite({ t = {}, lang = 'ar' }) {
  const { pathname } = useLocation();
  const quiet = QUIET_PATHS.test(pathname);
  const [open, setOpen] = useState(false);
  const [due, setDue] = useState(false);
  const [retry, setRetry] = useState(0);

  // Arm once per visit, a moment after the site opens.
  useEffect(() => {
    if (due || hasJoined() || laterThisVisit()) return undefined;
    const timer = setTimeout(() => setDue(true), DELAY_MS);
    return () => clearTimeout(timer);
  }, [due]);

  // Open on a page where it does not get in the way, and not over another dialog.
  useEffect(() => {
    if (!due || open || quiet) return undefined;
    if (!document.querySelector('[aria-modal="true"]')) {
      setOpen(true);
      return undefined;
    }
    // Another dialog is up: try again shortly.
    const timer = setTimeout(() => setRetry((n) => n + 1), 1500);
    return () => clearTimeout(timer);
  }, [due, open, quiet, retry]);

  if (!open) return null;
  return (
    <InviteDialog
      t={t}
      lang={lang}
      onClose={() => {
        write(window.sessionStorage, LATER_KEY, '1');
        setDue(false);
        setOpen(false);
      }}
      onJoined={() => {
        write(window.localStorage, JOINED_KEY, '1');
        setDue(false);
        setOpen(false);
      }}
    />
  );
}

function InviteDialog({ t, lang, onClose, onJoined }) {
  const firstRef = useRef(null);
  const [tapped, setTapped] = useState({});
  useBodyScrollLock(true);
  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true });
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const channels = OFFICIAL_CHANNEL_IDS
    .map((id) => SOCIAL_LINKS.find((link) => link.id === id))
    .filter(Boolean);
  const others = SOCIAL_LINKS.filter((link) => !OFFICIAL_CHANNEL_IDS.includes(link.id));
  if (channels.length === 0) return null;
  const joinLabel = { telegram: t.tgInviteJoinTelegram, whatsapp: t.tgInviteJoinWhatsapp };
  const anyTapped = Object.keys(tapped).length > 0;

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

        <div className="tg-invite__hero tg-invite__hero--pair" aria-hidden="true">
          <span className="tg-invite__orbit" />
          {channels.map((link) => (
            <span key={link.id} className={`tg-invite__badge tg-invite__badge--${link.id}`}>
              <SocialLinkIcon id={link.id} className="w-7 h-7" />
            </span>
          ))}
        </div>

        <p className="tg-invite__eyebrow">{t.tgInviteOfficial}</p>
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

        <div className="tg-invite__joins">
          {channels.map((link, index) => (
            <a
              key={link.id}
              ref={index === 0 ? firstRef : undefined}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`tg-invite__join tg-invite__join--${link.id}`}
              onClick={() => setTapped((prev) => ({ ...prev, [link.id]: true }))}
            >
              <SocialLinkIcon id={link.id} className="w-5 h-5" />
              {joinLabel[link.id] || link.platform}
              {tapped[link.id] && <Check className="w-4 h-4" aria-hidden="true" />}
            </a>
          ))}
        </div>

        <button
          type="button"
          className={`tg-invite__joined${anyTapped ? ' is-ready' : ''}`}
          onClick={onJoined}
        >
          {t.tgInviteJoined}
        </button>
        <p className="tg-invite__hint">{t.tgInviteJoinedHint}</p>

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
