# MyLight Panel

**MyLight Panel** adalah dashboard pengendali **banyak server & STB Linux** (Armbian, Ubuntu, Debian, Raspberry Pi, OpenWrt, VPS) bergaya **aaPanel** yang ringan, cepat, dan berjalan lewat **SSH & SFTP** — **tanpa perlu memasang agent apa pun di server target**.

Cocok dijalankan di **komputer desktop pribadi** (Windows / macOS / Linux) maupun langsung di **server / STB / VPS** (akses dari browser HP/laptop lengkap dengan halaman login).

> **Keamanan:** Semua kredensial SSH, token GitHub, token Telegram, dan Discord Webhook disimpan **terenkripsi (AES-256-GCM)** di folder `server/data/` (tidak pernah di-commit ke Git).

---

## Fitur Utama

- **Multi-Server Fleet Control** — kelola banyak STB/VPS sekaligus, status online paralel, filter grup, *Bulk Import* CSV, batch command, dan batch power action.
- **Monitoring Real-Time** — grafik CPU, suhu SoC, RAM, Swap, Disk, Network RX/TX via WebSocket, CPU Governor, dan Quick Actions (*Drop Cache*, *Sync NTP*, *Reboot*, *Shutdown*).
- **Websites (Nginx)** — tambah/edit/toggle/hapus website, penentuan **root folder site** dengan **folder picker inline**, preset cepat, & pembuatan folder otomatis, validasi `nginx -t` + backup & rollback otomatis, log viewer, deteksi URL Tailscale Funnel.
- **Databases (MariaDB) & phpMyAdmin** — CRUD database/user, backup `.sql.gz`, import SQL, dan **buka phpMyAdmin tanpa login** lewat SSH loopback tunnel yang aman.
- **GitHub Deploy Manager** — deploy repo GitHub (publik, PAT, atau Deploy Key `ed25519`), adopsi folder existing, auto-check/auto-deploy, preset post-deploy (Static/PHP, Laravel, Node/Vite, Docker), rollback per commit.
- **File Manager (SFTP) & Code Editor** — upload/download, rename, chmod, delete, dan editor kode inline (**CodeMirror 6 + One Dark**) dengan syntax highlighting otomatis.
- **Storage / Disk Manager** — deteksi USB/HDD eksternal dengan proteksi eMMC/ZRAM, format `ext4`, auto-mount `fstab` berbasis `UUID`, dan migrasi penyimpanan web.
- **Plugins** — manajemen stack populer seperti **Web Stack**, **CasaOS**, **WiFi Manager (`nmcli`)**, **Samba NAS**, **Docker**, dan **Tunnel Helper** (Tailscale Serve/Funnel).
- **Backups, Alerts & Health** — backup terjadwal ke USB / `rclone` (Google Drive, dll.), notifikasi **Telegram / Discord**, Process Manager, ZRAM guard, Services Manager, Cron & Security, Web Terminal (`xterm.js`).
- **Export / Import Konfigurasi Terenkripsi** — pindahkan seluruh daftar server dalam 1 file `.mylight.enc` (kompatibel juga dengan `.stbpanel.enc` lama).
- **Cek Versi & Auto-Update GitHub Releases** — cek rilis terbaru langsung dari menu **Servers & Settings** (atau badge versi di sidebar), unduh paket prebuilt ringan dengan verifikasi **SHA-256**, ganti `dist/` secara aman tanpa menyentuh `.env`/`server/data/`, dan **auto-restart `systemd`** otomatis. Tersedia opsi auto-cek tiap 6 jam dan auto-update otomatis.
- **Login Dashboard & Kode Gerbang Akses** — ubah username/password login (di-hash `scrypt`) langsung dari menu **Servers & Settings**, dan sembunyikan halaman login di balik URL gerbang acak otomatis atau kustom (contoh: `http://IP:PORT/kodeakses`, mirip aaPanel; akses langsung ke `/` menampilkan `404`).
- **Port Otomatis, Kustom & Manajemen Firewall (UFW)** — installer otomatis memilih port acak yang bebas (`10000–49999`) dan kode gerbang acak, otomatis membuka port di **UFW** saat instalasi (`HOST=0.0.0.0`), serta menyediakan pengaturan port & **editor rule UFW** (Allow/Deny/Hapus/Toggle dengan perlindungan anti-lockout SSH) langsung dari menu **Servers & Settings**.

---

## Pilih Mode Instalasi

| Pilihan | Cocok Untuk | Cara Jalan | Login Dashboard |
| :--- | :--- | :--- | :--- |
| **Desktop (Windows / macOS / Linux)** | Pengguna pribadi yang ingin mengontrol server dari PC/laptop sendiri | Klik ganda / 1 perintah → buka `http://127.0.0.1:4100` | Aktif (default: `admin` / `admin123`) |
| **Server / VPS / STB Linux** | Ingin akses dashboard kapan saja dari HP/laptop/browser lain | 1 perintah installer otomatis → jalan terus 24/7 via `systemd` | Aktif (default: `admin` / `admin123`, bisa diubah saat install) |

---

## A. Tutorial Install di Desktop (Dari 0 Sampai Jalan)

### 1. Windows (Paling Gampang — Tinggal Klik Ganda)

**Langkah 1 — Unduh MyLight Panel**
- **Cara mudah (tanpa Git):** Klik tombol hijau **`Code` → `Download ZIP`** di halaman GitHub ini, lalu ekstrak ke folder yang mudah diingat (misalnya `C:\MyLight-Panel`).
- **Cara dengan Git:** Buka PowerShell atau Command Prompt, lalu jalankan:
  ```powershell
  git clone https://github.com/mhdr1zky/MyLight-Panel.git
  cd MyLight-Panel
  ```

**Langkah 2 — Jalankan Installer Otomatis**
- Buka folder `MyLight-Panel`, lalu **klik ganda file `start-windows.bat`**.
- Apa yang dilakukan script ini secara otomatis?
  1. Mengecek **Node.js 18+**. Jika belum terpasang, Anda bisa ketik **`Y`** agar otomatis terpasang lewat `winget` (atau unduh manual dari <https://nodejs.org/>).
  2. Menginstal semua dependensi (hanya saat pertama kali, butuh internet 1–3 menit).
  3. Mem-build aplikasi server dan tampilan web (hanya saat pertama kali).
  4. Menyalakan server dan **otomatis membuka browser** ke **`http://127.0.0.1:4100`**.

> **Tips:**
> - Pada pemakaian berikutnya, proses start hanya butuh **2 detik**!
> - Ingin berjalan **tanpa jendela hitam (CMD)**? Setelah instalasi pertama selesai, cukup klik ganda **`start-windows-hidden.vbs`**.
> - Ingin **menghentikan** MyLight Panel? Klik ganda **`stop-windows.bat`**.
> - Ingin **memperbarui** ke versi terbaru (jika install lewat Git)? Klik ganda **`update-windows.bat`**.

---

### 2. macOS & Linux Desktop

**Langkah 1 — Pastikan Node.js 18+ terpasang**
- **macOS (Homebrew):**
  ```bash
  brew install node
  ```
- **Ubuntu / Debian / Linux Mint:**
  ```bash
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs git
  ```
- Atau unduh dari <https://nodejs.org/>.

**Langkah 2 — Download & Jalankan**
```bash
git clone https://github.com/mhdr1zky/MyLight-Panel.git
cd MyLight-Panel
chmod +x start-desktop.sh update.sh
./start-desktop.sh
```
Script akan otomatis memasang dependensi, mem-build aplikasi, menjalankan server, dan membuka browser ke **`http://127.0.0.1:4100`**.

---

## B. Tutorial Install di Server / VPS / STB Linux (Dari 0 Sampai Jalan)

Mendukung **Debian, Ubuntu, Armbian, Raspberry Pi OS** (arsitektur `amd64`, `arm64`, maupun `armhf`).

### Cara 1: Otomatis 1 Perintah (Paling Direkomendasikan untuk Pemula)

Masuk ke server/STB Anda lewat SSH, lalu salin-tempel perintah ini:

```bash
curl -fsSL https://raw.githubusercontent.com/mhdr1zky/MyLight-Panel/main/deploy/install-server.sh | sudo bash
```

**Script otomatis ini akan mengerjakan semuanya untuk Anda:**
1. Memasang `curl`, `git`, `openssl`, dan **Node.js 20 LTS** (jika belum ada / versinya terlalu lama).
2. Mengunduh MyLight Panel ke `/opt/mylight-panel`.
3. Memasang dependensi dan mem-build aplikasi (otomatis mendeteksi RAM kecil STB).
4. Memandu Anda dengan **6 pertanyaan singkat** (bisa tekan **Enter** terus untuk memakai nilai otomatis/default):
   - **Port dashboard** (otomatis memilih port acak yang bebas di rentang `10000–49999`, bisa diganti kustom)
   - **Mode akses:**
     - `1` = Langsung buka lewat IP server/LAN/Tailscale (`http://IP-SERVER:PORT`)
     - `2` = Hanya localhost (paling aman jika Anda akan memakai domain Nginx atau Tailscale Serve)
   - **Kode gerbang akses rahasia** (otomatis dibuat 10 karakter acak; bisa ketik kode kustom atau `off` untuk menonaktifkan)
   - **Username login** (default: `admin`)
   - **Password login** (default: `admin123`, sangat disarankan segera diubah)
   - **Mode hemat RAM STB** (otomatis disarankan `y` jika RAM < 2 GB)
5. Memasang & menyalakan layanan otomatis **`systemd` (`mylight-panel.service`)** sehingga panel **langsung aktif dan otomatis menyala lagi setelah server reboot**.
6. **Membuka port di firewall `UFW` secara otomatis** (`ufw allow <PORT>/tcp comment 'MyLight Panel'`) jika UFW terpasang, berstatus aktif, dan Anda memilih mode akses `1` (`HOST=0.0.0.0`). Installer juga menulis `MYLIGHT_AUTO_UFW=1` agar saat panel start ulang/ganti port nanti, port tetap dipastikan terbuka di UFW.

Di akhir instalasi, layar akan menampilkan **URL akses lengkap beserta kode gerbang** (mis. `http://IP-SERVER:PORT/KODE_GERBANG`), **Username**, **Password**, dan status **Firewall UFW** untuk langsung Anda buka di browser!

> **Catatan Firewall Cloud VPS:** UFW otomatis hanya mengatur firewall di dalam OS Linux server. Jika Anda memakai VPS cloud yang memiliki firewall eksternal terpisah (mis. **Oracle Cloud Security List / NSG**, **AWS Security Group**, **GCP Firewall**, atau **Alibaba Cloud**), Anda tetap perlu mengizinkan port TCP panel tersebut di dashboard penyedia VPS Anda.

---

### Cara 2: Clone Manual Lalu Jalankan Script

Jika Anda lebih suka meng-clone repository terlebih dahulu:

```bash
git clone https://github.com/mhdr1zky/MyLight-Panel.git
cd MyLight-Panel
sudo bash deploy/install-server.sh
```

> Saat dijalankan ulang di kemudian hari, file `/opt/mylight-panel/.env` dan data server Anda di `/opt/mylight-panel/server/data/` **tetap aman dan tidak tertimpa**.

---

### Cara 3: Khusus STB / VPS RAM Sangat Kecil (< 1 GB)

Jika proses build di STB gagal karena kehabisan RAM (`JavaScript heap out of memory`), lakukan build di PC terlebih dahulu:

1. **Di PC Anda**, jalankan:
   ```bash
   npm install
   npm --prefix server install
   npm --prefix client install
   npm run build
   ```
2. **Salin ke server** (`/opt/mylight-panel`) folder berikut saja:
   - `server/dist/`
   - `server/package.json` & `server/package-lock.json`
   - `client/dist/`
   - `deploy/`
   - `package.json`
   *(Contoh via `scp` dari PC)*:
   ```bash
   ssh root@IP_SERVER "mkdir -p /opt/mylight-panel/server /opt/mylight-panel/client"
   scp -r server/dist server/package.json server/package-lock.json root@IP_SERVER:/opt/mylight-panel/server/
   scp -r client/dist root@IP_SERVER:/opt/mylight-panel/client/
   scp -r deploy package.json root@IP_SERVER:/opt/mylight-panel/
   ```
3. **Di server**, jalankan:
   ```bash
   cd /opt/mylight-panel
   sudo bash deploy/install-prebuilt.sh
   ```

---

### Opsional: Pakai Domain + HTTPS (Nginx + Certbot)

Jika Anda memilih **Mode akses `2` (localhost `127.0.0.1`)** dan ingin mengakses dengan `https://panel.domainanda.com`:

1. Salin contoh konfigurasi Nginx yang sudah disediakan:
   ```bash
   sudo cp /opt/mylight-panel/deploy/nginx-reverse-proxy.conf.example /etc/nginx/sites-available/mylight-panel
   sudo nano /etc/nginx/sites-available/mylight-panel
   ```
2. Ubah `panel.domainanda.com` menjadi domain Anda (pastikan DNS A-record sudah mengarah ke IP server).
3. Aktifkan situs dan pasang SSL gratis Certbot:
   ```bash
   sudo ln -s /etc/nginx/sites-available/mylight-panel /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d panel.domainanda.com
   ```
> Header WebSocket (`Upgrade` dan `Connection "upgrade"`) sudah disiapkan agar **grafik live** dan **Web Terminal** langsung berjalan normal lewat HTTPS.

---

### Opsional: Akses Pribadi Aman dengan Tailscale Serve

Jika server sudah terhubung ke Tailscale (tanpa perlu buka port publik):

```bash
sudo tailscale serve --bg 4100
```

### Opsional: Akses di Subpath (`http://domain/panel` atau `https://host.ts.net/panel`)

1. Tambahkan di `/opt/mylight-panel/.env` lalu restart panel:
   ```env
   MYLIGHT_BASE_PATH=/panel
   ```
   ```bash
   sudo systemctl restart mylight-panel
   ```
2. Arahkan reverse proxy ke port panel (misalnya `4100` atau port dari `.env`):
   - **Nginx:** gunakan contoh **Opsi B** di `deploy/nginx-reverse-proxy.conf.example`.
   - **Tailscale Serve (privat):**
     ```bash
     sudo tailscale serve --bg --set-path=/panel http://127.0.0.1:4100
     ```
   - **Tailscale Funnel (publik):**
     ```bash
     sudo tailscale funnel --bg --set-path=/panel http://127.0.0.1:4100
     ```
3. Buka di browser: `https://host.ts.net/panel/` (atau `https://host.ts.net/panel/<KODE_GERBANG>` jika kode gerbang aktif).

---

## C. Panduan Pertama Kali Pakai

1. Buka alamat MyLight Panel di browser:
   - Desktop: `http://127.0.0.1:4100`
   - Server: `http://IP-SERVER:4100` (atau domain Anda)
2. Masukkan **Username** dan **Password** login (default: `admin` / `admin123`, atau yang Anda atur saat instalasi).
3. Klik tombol **`Add Server`** (atau **`+ Add`** di sidebar kiri).
4. Isi data server/STB yang ingin dikelola:
   - **Nama:** bebas (contoh: `STB-Rumah` atau `VPS-Utama`)
   - **Host / IP:** IP LAN, IP Publik, atau IP Tailscale server target
   - **Port SSH:** biasanya `22`
   - **Username:** misalnya `root` atau `ubuntu`
   - **Auth:** Password atau Private Key SSH
5. Klik **Test Connection** → **Simpan**.
6. Selesai! Grafik live, suhu, Services, Websites, Databases, Files, Terminal, dan Plugins langsung siap dipakai.

---

## D. Perintah Sehari-hari (Server)

| Kebutuhan | Perintah |
| :--- | :--- |
| Menu manajemen CLI (mirip `bt` di aaPanel) | `sudo mylight` |
| **Reset password login dashboard** | `sudo mylight reset` |
| Ubah username login dashboard | `sudo mylight user` |
| Lihat URL akses, port & kode gerbang | `sudo mylight info` |
| Matikan / acak / ubah kode gerbang | `sudo mylight gate off` / `sudo mylight gate random` |
| Cek status apakah berjalan | `sudo systemctl status mylight-panel` (atau `sudo mylight status`) |
| Lihat log real-time | `sudo journalctl -u mylight-panel -f` (atau `sudo mylight logs`) |
| Restart panel | `sudo systemctl restart mylight-panel` (atau `sudo mylight restart`) |
| Hentikan panel | `sudo systemctl stop mylight-panel` |
| Update otomatis ke versi terbaru | `sudo bash /opt/mylight-panel/update.sh` |
| Ganti port / setting env | `sudo nano /opt/mylight-panel/.env` lalu `sudo mylight restart` |
| Hapus instalasi (uninstall aman) | `sudo bash /opt/mylight-panel/deploy/uninstall-server.sh` |

**Backup & Pindah Perangkat:**
Buka menu **Servers & Settings** di dalam dashboard → masukkan passphrase minimal 6 karakter → klik **Export** untuk mengunduh file `.mylight.enc`. File ini bisa di-**Import** kapan saja di komputer/server lain.

---

## E. Troubleshooting untuk Pemula

| Masalah | Solusi |
| :--- | :--- |
| **`Node.js belum terpasang` di Windows** | Ketik `Y` saat diminta `start-windows.bat`, atau install Node.js LTS dari <https://nodejs.org/>, lalu tutup & buka ulang `start-windows.bat`. |
| **Port sudah dipakai aplikasi lain** | Ubah port langsung lewat **Servers & Settings → Port Panel & Firewall (UFW)** (tersedia tombol **Port Acak** + auto-restart `systemd`), atau edit `PORT=` di `/opt/mylight-panel/.env` lalu restart service. |
| **Tidak bisa dibuka dari HP/laptop lain (Server)** | Pastikan `HOST=0.0.0.0` di `/opt/mylight-panel/.env`, klik **Buka Port di UFW** pada menu **Servers & Settings → Port Panel & Firewall (UFW)** (atau jalankan `sudo ufw allow <PORT>/tcp`), dan pastikan port juga dibuka di firewall cloud VPS (Oracle / AWS / GCP / dll.). |
| **Build gagal kehabisan RAM di STB** | Tambahkan swap sementara atau gunakan **Cara 3 (Prebuilt)** di atas. |
| **Lupa password login dashboard / kode gerbang** | Jalankan **`sudo mylight reset`** lewat SSH untuk mereset password langsung (input tersembunyi, otomatis restart & hapus lockout). Gunakan **`sudo mylight info`** untuk melihat URL & kode gerbang, atau **`sudo mylight gate off`** untuk mematikan gerbang. (Di Windows/desktop: `npm run reset-password`). |
| **Muncul `404 Not Found` saat buka IP panel** | Fitur **Kode Gerbang Akses** sedang aktif. Buka link lengkapnya, misalnya `http://IP-SERVER:PORT/kodeakses` (atau cek `MYLIGHT_GATE_CODE` di `/opt/mylight-panel/.env`). |
| **Terminal / grafik live tidak mau konek lewat Nginx** | Pastikan config Nginx memuat `proxy_http_version 1.1;`, `Upgrade`, dan `Connection "upgrade";` seperti di `deploy/nginx-reverse-proxy.conf.example`. |
| **Error `npm` execution policy di PowerShell** | Gunakan `start-windows.bat` atau ketik `npm.cmd` sebagai pengganti `npm`. |

---

## F. Catatan Keamanan

- Folder **`server/data/`** menyimpan kunci enkripsi `.master.key` dan data server Anda — sudah otomatis dilindungi `.gitignore` dan permission `700` di Linux.
- File **`.env`** di server otomatis diberi permission `600` (hanya bisa dibaca `root`).
- **Segera ganti password default (`admin123`)** melalui menu **Servers & Settings** atau `MYLIGHT_PASSWORD` jika mengatur `HOST=0.0.0.0` di server publik.
- Fitur **phpMyAdmin tanpa login** hanya berjalan lewat **SSH loopback tunnel lokal (`127.0.0.1`)** dan tidak pernah diekspos ke publik.

---

## Teknologi

- **Backend:** Node.js, Express, TypeScript, `ws`, `ssh2`
- **Frontend:** React 18, Vite, Tailwind CSS v4, Recharts, `xterm.js`, CodeMirror 6, Lucide Icons

---

## Struktur Proyek

```text
├── start-windows.bat           # Launcher otomatis Windows (install + build + buka browser)
├── start-windows-hidden.vbs    # Launcher Windows tanpa jendela CMD
├── stop-windows.bat            # Hentikan MyLight Panel di Windows
├── update-windows.bat          # Update otomatis Windows
├── start-desktop.sh            # Launcher otomatis macOS & Linux Desktop
├── update.sh                   # Update otomatis Linux/macOS/Server
├── deploy/
│   ├── install-server.sh       # Installer otomatis 1 perintah Server / VPS / STB
│   ├── install-prebuilt.sh     # Installer prebuilt untuk STB RAM sangat kecil
│   ├── mylight-cli.sh          # Wrapper CLI singkat "mylight" (reset password, info, dll.)
│   ├── uninstall-server.sh     # Uninstaller aman
│   ├── mylight-panel.service   # Template systemd service
│   ├── .env.example            # Template konfigurasi environment
│   └── nginx-reverse-proxy.conf.example
├── server/src/                 # Backend API, SSH/SFTP pool, WebSocket, Auth
└── client/src/                 # Frontend React Dashboard
```

## Lisensi

Bebas digunakan dan dimodifikasi untuk kebutuhan pengelolaan infrastruktur server / STB Anda.
