export interface PluginDefinition {
  id: string;
  name: string;
  shortName: string;
  version: string;
  category: 'stack' | 'network' | 'storage' | 'system';
  description: string;
  requirements: string[];
  comingSoon?: boolean;
}

export const PLUGIN_REGISTRY: PluginDefinition[] = [
  {
    id: 'web-stack',
    name: 'Web Stack (Nginx, PHP, MariaDB)',
    shortName: 'Web Stack',
    version: '1.0.0',
    category: 'stack',
    description:
      'Jalankan atau hentikan stack web (Nginx, PHP-FPM, MariaDB) langsung dari dashboard sebagai plugin terpisah. Bisa diaktifkan sendiri atau bersamaan dengan CasaOS.',
    requirements: ['Debian / Armbian', 'systemd', 'SSH root'],
  },
  {
    id: 'casaos',
    name: 'CasaOS',
    shortName: 'CasaOS',
    version: '1.0.0',
    category: 'stack',
    description:
      'Pasang, aktifkan, atau nonaktifkan dashboard CasaOS secara terpisah dengan opsi port kustom (default :81 agar tidak bentrok dengan Nginx :80).',
    requirements: ['Debian / Armbian', 'systemd', 'SSH root'],
  },
  {
    id: 'docker',
    name: 'Docker Engine',
    shortName: 'Docker',
    version: '1.0.0',
    category: 'stack',
    description:
      'Pasang, aktifkan, atau nonaktifkan Docker Engine secara mandiri (dukungan data-root USB /mnt/* dan remember running containers).',
    requirements: ['Debian / Armbian', 'systemd', 'SSH root'],
  },
  {
    id: 'samba-nas',
    name: 'Samba / NAS Share',
    shortName: 'Samba NAS',
    version: '1.0.0',
    category: 'storage',
    description:
      'Deteksi dan kelola layanan Samba/SMB (smbd/nmbd) untuk folder share jaringan lokal langsung dari dashboard.',
    requirements: ['samba', 'systemd'],
  },
  {
    id: 'gdrive-backup',
    name: 'Google Drive Cloud Backup',
    shortName: 'Google Drive',
    version: '1.0.0',
    category: 'storage',
    description:
      'Hubungkan akun Google Drive dengan Login Web (rclone tanpa setup atau OAuth 2.0 langsung), cek kuota, jelajahi file backup, dan jadwalkan backup berkala database + source code.',
    requirements: ['rclone (bisa install 1-klik)', 'Akun Google', 'Koneksi internet'],
  },
  {
    id: 'wifi-nmcli',
    name: 'WiFi Manager (nmcli)',
    shortName: 'WiFi Control',
    version: '1.0.0',
    category: 'network',
    description:
      'Deteksi dan kelola layanan NetworkManager (nmcli) serta pantau status koneksi WiFi langsung dari dashboard.',
    requirements: ['NetworkManager (nmcli)'],
  },
  {
    id: 'bluetooth',
    name: 'Bluetooth Control',
    shortName: 'Bluetooth',
    version: '1.0.0',
    category: 'network',
    description:
      'Aktifkan atau matikan radio Bluetooth (rfkill + bluez) secara hemat daya. Default mati agar tidak membebani RAM dan boot STB saat tidak dipakai.',
    requirements: ['Hardware Bluetooth (hci*)', 'rfkill / bluez (opsional)'],
  },
  {
    id: 'tunnel-helper',
    name: 'Tailscale Tunnel',
    shortName: 'Tailscale Tunnel',
    version: '1.1.0',
    category: 'network',
    description:
      'Login web Tailscale, lalu kelola Tailscale Serve (privat) & Funnel (publik, termasuk subpath seperti /umpeg atau /chat) langsung dari dashboard.',
    requirements: ['tailscale (tailscaled)'],
  },
  {
    id: 'cloudflare-tunnel',
    name: 'Cloudflare Tunnel Controller',
    shortName: 'Cloudflare Tunnel',
    version: '1.0.0',
    category: 'network',
    description:
      'Kontrol penuh Cloudflare Tunnel langsung dari panel dengan Login OAuth browser (cloudflared tunnel login) atau API Token Cloudflare terenkripsi: kelola tunnel, public hostname/ingress, DNS CNAME, service systemd, dan log.',
    requirements: ['Akun Cloudflare', 'cloudflared (bisa install 1-klik)'],
  },
  {
    id: 'fluffychat',
    name: 'FluffyChat Web',
    shortName: 'FluffyChat',
    version: '1.0.0',
    category: 'stack',
    description:
      'Install, aktifkan, arahkan (homeserver Matrix & port/domain Nginx), dan atur FluffyChat Web (config.json, update otomatis dari GitHub Releases, cek koneksi homeserver) langsung dari dashboard — sangat ringan tanpa Docker.',
    requirements: ['Nginx (Web Stack)', 'SSH root'],
  },
  {
    id: 'aapanel-legacy',
    name: 'aaPanel Legacy / Bekas aaPanel',
    shortName: 'aaPanel Legacy',
    version: '1.0.0',
    category: 'stack',
    description:
      'Kelola & pulihkan environment bekas aaPanel (Apache & Nginx vhost, /www/wwwroot, PHP-FPM socket, dan site Stopped) secara terpisah tanpa membebani menu Websites utama.',
    requirements: ['/www/server/apache, /www/server/nginx, atau /www/wwwroot', 'SSH root'],
  },
  {
    id: 'telegram-notify',
    name: 'Telegram Bot & Notifikasi IP',
    shortName: 'Telegram Bot',
    version: '2.0.0',
    category: 'system',
    description:
      'Hubungkan bot Telegram untuk mengirim IP server otomatis (boot/reconnect/IP berubah) sekaligus cek & kontrol server 2-arah secara hemat resource (termasuk mode Telegram-Only & Web On-Demand). Saat dinonaktifkan, monitor, bot poller & timer berhenti penuh (0 RAM).',
    requirements: ['Bot Token (@BotFather)', 'Koneksi internet'],
  },
];

export function getPluginDefinition(pluginId: string): PluginDefinition | null {
  return PLUGIN_REGISTRY.find((p) => p.id === pluginId) || null;
}
