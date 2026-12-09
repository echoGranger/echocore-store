export const LINKTREE_PATH = '/links';

export const SOCIAL_LINKS = [
  {
    id: 'youtube',
    platform: 'YouTube',
    handle: '@kirito_412',
    href: 'https://youtube.com/@kirito_412',
    accent: '#FF0000',
  },
  {
    id: 'tiktok',
    platform: 'TikTok',
    handle: '@black_fencers412',
    href: 'https://tiktok.com/@black_fencers412',
    accent: '#00F2EA',
  },
  {
    id: 'instagram',
    platform: 'Instagram',
    handle: '@echocor412',
    href: 'https://www.instagram.com/echocor412',
    accent: '#E4405F',
  },
  {
    id: 'telegram',
    platform: 'Telegram',
    handle: '@kiritostore412',
    href: 'https://t.me/kiritostore412',
    accent: '#26A5E4',
  },
  {
    id: 'whatsapp',
    platform: 'WhatsApp',
    handle: 'ECHOCORE Store',
    href: 'https://whatsapp.com/channel/0029Vb6MhA87IUYY7yVezy0O',
    accent: '#25D366',
  },
];

/** Official channels shown in the join popup, in order. */
export const OFFICIAL_CHANNEL_IDS = ['telegram', 'whatsapp'];

const STORE_CONTACT_LINK_IDS = ['instagram', 'telegram'];

export function getStoreContactLinks() {
  return SOCIAL_LINKS.filter((link) => STORE_CONTACT_LINK_IDS.includes(link.id));
}