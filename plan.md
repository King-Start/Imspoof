# Rencana Implementasi — Port ISpooferMotion Android

## Tujuan dan cakupan

Port aplikasi desktop Electron ISpooferMotion dari ZIP sumber menjadi aplikasi Android berbasis Expo, bukan hanya companion untuk memasukkan mapping. Sasaran utamanya adalah spoof ID sumber yang terbaca oleh Roblox Studio: plugin PC memindai place yang terbuka, Android mengambil aset Animation atau Audio memakai sesi Roblox pengguna, Open Cloud membuat aset salinan, dan plugin mengganti referensi lama dengan ID baru setelah pengguna menyetujui mapping.

Port mencakup scan Animation dan Audio, input mapping manual/bulk, penyimpanan kredensial lokal, pembuatan salinan ID terpilih, riwayat/status, pairing, serta penerapan mapping terkonfirmasi. Image spoofing bukan bagian cakupan. Fitur desktop yang bergantung pada sistem operasi—termasuk deteksi cookie browser/Studio otomatis, download-folder lokal Windows/macOS/Linux, jendela desktop, auto-updater, dan seluruh halaman pengaturan—tidak dijanjikan setara di Android.

## Alur produk

1. Pengguna memasangkan Android dan plugin Studio dengan kode satu-kali 16 karakter, lewat HTTPS yang sama dan sesi terbatas.
2. Plugin memindai objek Animation dan HumanoidDescription serta sumber Audio dari `Sound`, `AudioPlayer`, dan script yang dapat dibaca. Plugin mengirim ID, tipe aset, nama/konteks, Place ID, waktu scan dan status konfirmasi lewat HTTPS. Android menampilkan jumlah serta kandidat setiap tipe; pengguna dapat memilih hasil scan atau memasukkan ID sumber secara manual.
3. Pengguna memasukkan `.ROBLOSECURITY` untuk mengambil aset yang dapat diakses akunnya, Open Cloud API key, dan Group ID opsional. Android tidak dapat membaca cookie browser PC. Cookie dan API key disimpan di SecureStore dan hanya dikirim langsung dari Android ke endpoint Roblox, bukan ke bridge atau database proyek.
4. Untuk Animation atau Audio terpilih, Android mengunduh konten ID sumber melalui Asset Delivery. Jika scan memberi Place ID, request menggunakan konteks place dan header Studio yang sama dengan source PC. Aplikasi menolak payload Animation/Audio yang tidak dikenali. Audio dibatasi ke MP3, OGG, WAV, FLAC dan ukuran maksimum 20 MiB; Roblox dapat menolak Audio berdurasi 7 menit atau lebih. Open Cloud membuat salinan dengan tipe yang sama untuk user pemilik key atau Group ID; setelah operasi berhasil aplikasi menambahkan mapping ID sumber → ID baru. Roblox tetap mengendalikan hak akses, moderasi dan keberhasilan pembuatan salinan.
5. Pengguna memeriksa/edit/hapus mapping, atau menempel daftar bulk dalam format `ID lama -> ID baru`; ID lama harus unik, ID numeric 7–20 digit, pasangan tidak identik, dan batas batch 250.
6. Pengguna menekan **Kirim**. Plugin mengambil batch, menampilkan preview, dan hanya menerapkan setelah pengguna menekan **Terapkan ke proyek terbuka**. Plugin membuat waypoint Undo, memberi ringkasan jumlah perubahan/gagal, lalu mengirim acknowledgement.
7. Sesi dapat dicabut dari Android. Data bridge hanya sementara dengan retensi terbatas; mapping riwayat aplikasi disimpan lokal seperlunya dan tidak berisi cookie/API key.

## Arsitektur dan struktur proyek

- `app/(tabs)/index.tsx`: workspace portrait untuk scan/seleksi, kredensial, upload, status/hasil, editor mapping, pairing dan pengiriman; mempertahankan desain satu tangan dan status terlihat.
- `lib/roblox-upload.ts`: klien HTTP langsung Android → Roblox untuk mengunduh, memeriksa payload, mengunggah lewat Open Cloud, mem-poll operasi dan menangani error/rate limit; tidak pernah memakai relay proyek untuk rahasia.
- `lib/roblox-credentials.ts`: baca/tulis/hapus cookie, Open Cloud key, dan Group ID dengan `expo-secure-store`; cookie tidak dideteksi dari browser desktop.
- `lib/pairing-api.ts` / `lib/bridge-session.ts`: REST client untuk sesi, mapping, status, dan hasil scan plugin; token bridge tetap di SecureStore.
- `server/bridge.ts` / `server/bridge-logic.ts`: sesi HTTPS, claim kode, pengiriman mapping, hasil scan terbatas, validasi payload, rate limiting, expiry dan revoke. Kredensial Roblox tidak diterima oleh endpoint ini.
- `drizzle/schema.ts` dan migrasi additive: tambahkan payload scan singkat dan waktu scan pada sesi, tanpa menambah kolom kredensial.
- `plugin/ISpooferMotionAndroidBridge.lua`: plugin PC mempertahankan pairing dan konfirmasi apply serta memindai Animation, Sound, AudioPlayer dan referensi script yang dapat dibaca; penerapan mapping juga mencakup properti audio.
- `plugin/ISpooferMotionAndroidBridge.rbxmx` dan `plugin/README.md`: paket plugin Studio yang dibangun dari source terbaru beserta cara pemasangan, izin HTTP, batas scan, dan alur penggunaan.
- `plan.md` dan `TODO.md`: ruang lingkup port, batasan, dan hasil yang benar-benar sudah selesai.

## Keamanan, privasi, dan batasan teknis

- Cookie `.ROBLOSECURITY` adalah kredensial sensitif: input manual saja, penyimpanan lokal melalui SecureStore, redaksi dari UI/log/error, kirim langsung hanya ke endpoint Roblox yang diperlukan; tidak dibaca dari browser, tidak diunggah ke backend bridge, dan tidak dipakai untuk mengakses akun tanpa tindakan pengguna.
- Open Cloud API key disimpan di SecureStore dan dikirim langsung sebagai `x-api-key` hanya ke Roblox Open Cloud. Bridge tidak menerima kredensial/API key dan hanya menyimpan hash token pairing/session serta data scan/mapping terbatas.
- Pairing memakai kode acak satu kali yang di-hash server, expiry, batas klaim, token app/plugin, rate limiting, batas ukuran scan/batch, validasi ID, dan revoke. Sesi hanya berlaku sementara.
- Plugin hanya mengubah proyek lokal yang sedang terbuka setelah pengguna memeriksa mapping dan menekan Apply; perubahan mempunyai waypoint Undo. Tidak ada auto-apply atau unggah perubahan place.
- Pengambilan sumber memerlukan sesi Roblox yang sah serta akses ke aset pada akun/place tersebut. Aplikasi tidak melewati private-asset permission. Pembuatan salinan memerlukan izin Open Cloud dan hak penggunaan atas aset; Roblox tetap menentukan akses, moderasi, kuota dan hasil upload.
- API/plugin harus dapat dijangkau melalui HTTPS dan Roblox Studio mengizinkan HTTP Requests. Uji langsung di Roblox Studio bergantung pada perangkat pengguna.
- Build APK/AAB native dilakukan pemilik proyek melalui Dashboard setelah checkpoint; Expo Web/Go bukan APK dan hasil native tidak diklaim tersedia sebelum build benar-benar berhasil.

## Desain

Tiga arah yang dipertimbangkan (probabilitas pilihan ekor, masing-masing < 0,10):
- 0,07 — **Kartu Arsip**: katalog putih hangat dan tabel teknis padat.
- 0,04 — **Neon Grid**: indigo eksperimen dengan garis neon dan kontras tajam.
- 0,08 — **Studio Saku**: meja kerja gelap, aksen mint, komponen compact untuk satu tangan.

**Pilihan: Studio Saku** — menggunakan bahasa visual utilitas desktop ISpooferMotion yang dipadatkan untuk ponsel, tanpa menyalin layout desktop.

- **Design Movement**: studio kreator digital kontemporer; panel gelap dan aksen hijau-mint yang memberi kesan alat profesional, bukan halaman promosi.
- **Core Principles**: satu tindakan utama per keadaan; status sesi selalu terlihat; input angka mudah disentuh; risiko perubahan dijelaskan sebelum apply.
- **Color Philosophy**: graphite sangat gelap sebagai permukaan kerja; mint untuk status siap dan tindakan primer; amber untuk pairing/masa berlaku; coral hanya untuk error atau revoke.
- **Layout Paradigm**: layar portrait satu kolom dengan kartu berurutan dan CTA bawah yang tetap mudah dijangkau; ringkasan scan/mapping di atas, detail edit dalam kartu.
- **Signature Elements**: chip status berbentuk pil; panah mint antara ID lama dan baru; indikator langkah Scan → Upload → Apply.
- **Interaction Philosophy**: setiap tindakan memberi umpan balik langsung; upload tidak sama dengan apply; sesi pairing punya aksi berhenti yang jelas.
- **Animation**: transisi pendek 140–200 ms pada kartu/status; tanpa dekorasi bergerak terus-menerus; hormati reduced motion.
- **Typography System**: gunakan font sistem/Manrope bila sudah tersedia; hierarki numerik yang kuat untuk ID dan label ringkas untuk status.
- **Brand Essence**: penghubung saku antara spoof ID Animation/Audio di Android dan Roblox Studio di PC; tiga karakter: cermat, praktis, transparan.
- **Brand Voice**: ringkas dan teknis. Contoh: “Pilih animasi dari hasil scan.”; “Tinjau mapping sebelum diterapkan.”
- **Wordmark & Logo**: pertahankan identitas ikon yang sudah disertakan pengguna bila cocok untuk launcher; hindari menambahkan logo Roblox resmi atau aset merek yang tidak diberikan.
- **Signature Brand Color**: mint #78E4BE untuk status dan CTA yang dapat dipercaya.

## Implementasi proyek

Gunakan starter Expo Router/React Native/TypeScript, REST Express dan Drizzle yang sudah ada. Pertahankan scheme, bundle ID, icon dan listener API 3000/Metro 8081. Gunakan `expo-secure-store` yang sudah terpasang dan tambahkan hanya dependensi Expo yang benar-benar dibutuhkan. Tambahkan skema scan secara additive dan jalankan migrasi sebelum memakai route baru. Kredensial Roblox hanya dipakai dari perangkat Android ke Roblox. Source plugin menjadi sumber `.rbxmx`; kedua file harus konsisten. Setelah implementasi, jalankan TypeScript, lint, test API/klien dengan mock, health check dan Expo export. APK native belum dibuat; pemilik proyek menjalankan APK Personal Use dari Dashboard setelah checkpoint. Uji claim/scan/apply final di Roblox Studio harus dinyatakan belum diverifikasi bila Studio tidak tersedia.

## Downloader fix status (2026-12-10)
The Android upload flow now normalizes `.ROBLOSECURITY`, sends it only to HTTPS Roblox hosts, consumes `Set-Cookie` rotations, persists rotated cookies through SecureStore, retries one authenticated lookup after rotation, and requests Asset Delivery with `expectedAssetType` plus scanned `placeId`. Unit tests and TypeScript checks pass. The Android downloader now mirrors the desktop place-aware `/v2/assets/batch` lookup followed by direct Asset Delivery URL variants. Mock tests cover signed CDN credential isolation and fallback after 403. Live Roblox behavior and `Set-Cookie` rotation still require validation; asset permissions are not bypassed. This implementation does not bypass Roblox asset permissions.

## Pairing code recovery
A pending pairing code is stored in SecureStore, bound to its session ID, and removed when paired or when the session is ended. Native APKs require a configured HTTPS bridge origin; the app explains this when the field is empty. Bulk spoofing remains a separate queued feature because it creates multiple Roblox assets and needs an explicit user confirmation step.
