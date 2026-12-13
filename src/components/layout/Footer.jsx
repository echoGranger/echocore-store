import { Link, useLocation } from 'react-router-dom';
import EchoLogo from '../ui/EchoLogo';
import SocialLinkIcon from '../social/SocialLinkIcon';
import { APP_VERSION, DEVELOPER_PAGE_PATH } from '../../lib/buildInfo';
import { followUsOnLabel, formatMessage } from '../../lib/i18n';
import { LINKTREE_PATH, SOCIAL_LINKS } from '../../lib/socialLinks';
import './footer.css';

/** Compact footer: brand, one row of links, socials, legal — about a third of a phone screen. */
export default function Footer({ lang = 'en', t = {} }) {
  const { pathname } = useLocation();
  // The admin dashboard is a work tool — the store footer is just extra scrolling there
  const onDashboard = pathname === '/dashboard' || pathname.startsWith('/dashboard/');
  const links = [
    { to: '/games', label: t.footerLinkGames },
    { to: '/sale', label: t.footerLinkSales },
    { to: '/how', label: t.footerLinkHow },
    { to: '/faq', label: t.footerLinkFaq },
    { to: '/contact', label: t.footerLinkContact },
  ];

  if (onDashboard) return null;

  return (
    <footer className="site-foot text-sm">
      <div className="site-foot__inner">
        <div className="site-foot__top">
          <Link to="/" className="site-foot__brand">
            <EchoLogo className="w-8 h-8 shrink-0" />
            <span>
              <span className="site-foot__name block">ECHOCORE</span>
              <span className="site-foot__tag block">{t.footerTagline}</span>
            </span>
          </Link>
          <div className="site-foot__socials">
            {SOCIAL_LINKS.map((social) => (
              <a
                key={social.id}
                href={social.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={followUsOnLabel(lang, social.platform)}
                title={`${social.platform} ${social.handle}`}
                style={social.accent ? { '--social-accent': social.accent } : undefined}
              >
                <SocialLinkIcon id={social.id} className="w-[18px] h-[18px]" />
              </a>
            ))}
          </div>
        </div>

        <nav className="site-foot__links" aria-label={t.footerShop}>
          {links.map((l) => <Link key={l.to} to={l.to}>{l.label}</Link>)}
          <Link to={LINKTREE_PATH}>{t.allSocialLinks}</Link>
        </nav>

        <div className="site-foot__legal">
          <span>{formatMessage(t.footerCopyright, { version: APP_VERSION })}</span>
          <Link to="/privacy">{t.footerLinkPrivacy}</Link>
          <Link to="/terms">{t.footerLinkTerms}</Link>
          <Link to={DEVELOPER_PAGE_PATH} className="site-foot__dev">{t.footerCodedByGh}</Link>
        </div>
      </div>
    </footer>
  );
}
