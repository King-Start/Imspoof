import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { StatusBar } from "expo-status-bar";
import { ScreenContainer } from "@/components/screen-container";
import { getApiBaseUrl } from "@/constants/oauth";
import { readBridgeSession, readApiOrigin, readPendingPairing, writeApiOrigin, writeBridgeSession, writePendingPairing } from "@/lib/bridge-session";
import { readRobloxCredentials, writeRobloxCredentials, writeRotatedRobloxCookie, type RobloxCredentials } from "@/lib/roblox-credentials";
import {
  createPairingSession,
  getPairingStatus,
  getPluginScan,
  normalizeApiOrigin,
  revokePairing,
  submitMappings,
  type BridgeCredentials,
  type BridgeStatus,
  type Mapping,
  type PluginScan,
} from "@/lib/pairing-api";
import { uploadRobloxAsset, type RobloxUploadStatus } from "@/lib/roblox-upload";

const C = {
  bg: "#0B1110",
  surface: "#131C1A",
  raised: "#182320",
  border: "#263A34",
  text: "#F1F7F4",
  muted: "#9AAEA6",
  mint: "#78E4BE",
  amber: "#F2C879",
  red: "#F08F83",
};
const MAX_ROWS = 250;
const MAPPINGS_KEY = "ispoofermotion.mappings.v1";
const HISTORY_KEY = "ispoofermotion.upload-history.v1";
type Notice = { kind: "success" | "error" | "info"; text: string } | null;
type SourceAssetType = "Animation" | "Audio";
type UploadHistoryItem = {
  id: string;
  sourceId: string;
  assetType: SourceAssetType;
  name: string;
  resultId?: string;
  status: "completed" | "failed";
  detail: string;
  createdAt: string;
};

function validId(value: string): boolean {
  return /^\d{7,20}$/.test(value.trim()) && !/^0+$/.test(value.trim());
}

function parseBulk(value: string): Mapping[] {
  const rows: Mapping[] = [];
  for (const line of value.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d{7,20})\s*(?:->|=>|=|,|:)\s*(\d{7,20})\s*$/);
    if (!match) continue;
    const from = match[1] ?? "";
    const to = match[2] ?? "";
    if (validId(from) && validId(to) && from !== to) rows.push({ from, to });
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

function Button({ label, onPress, disabled = false, secondary = false }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[styles.button, secondary && styles.secondaryButton, disabled && styles.disabled]}>
      <Text style={[styles.buttonText, secondary && styles.secondaryButtonText]}>{label}</Text>
    </Pressable>
  );
}

function Field({ label, value, onChangeText, placeholder, secureTextEntry = false, keyboardType, multiline = false }: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  secureTextEntry?: boolean;
  keyboardType?: "default" | "number-pad" | "url";
  multiline?: boolean;
}) {
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="#73867E"
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType ?? "default"}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multiline}
        textAlignVertical={multiline ? "top" : "center"}
        style={[styles.inputBox, multiline && styles.multiline]}
      />
    </View>
  );
}

function progressLabel(status: RobloxUploadStatus, assetType: SourceAssetType): string {
  if (status === "download") return `Mengambil sumber ${assetType.toLowerCase()} dari Roblox…`;
  if (status === "upload") return `Mengirim salinan ${assetType.toLowerCase()} ke Open Cloud…`;
  if (status === "processing") return "Roblox sedang memproses salinan…";
  return "ID salinan baru siap.";
}

export default function HomeScreen() {
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const mappingsRef = useRef<Mapping[]>([]);
  const [credentials, setCredentials] = useState<BridgeCredentials | null>(null);
  const [pairingCode, setPairingCode] = useState("");
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [apiOrigin, setApiOrigin] = useState(getApiBaseUrl());
  const [robloxCredentials, setRobloxCredentials] = useState<RobloxCredentials>({ cookie: "", apiKey: "", groupId: "" });
  const [scan, setScan] = useState<PluginScan | null>(null);
  const currentScanId = useRef<string | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [sourceAssetType, setSourceAssetType] = useState<SourceAssetType>("Animation");
  const [sourceName, setSourceName] = useState("");
  const [sourcePlaceId, setSourcePlaceId] = useState("");
  const [oldId, setOldId] = useState("");
  const [newId, setNewId] = useState("");
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [bulkText, setBulkText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState("");
  const [history, setHistory] = useState<UploadHistoryItem[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const exported = useMemo(() => mappings.map((row) => `${row.from} -> ${row.to}`).join("\n"), [mappings]);
  const paired = bridgeStatus?.status === "paired";
  const statusText = paired ? "TERHUBUNG" : credentials ? "MENUNGGU STUDIO" : "OFFLINE";
  const statusColor = paired ? C.mint : credentials ? C.amber : C.muted;
  const animationCandidates = scan?.assets.filter((asset) => asset.assetTypeName === "Animation") ?? [];
  const audioCandidates = scan?.assets.filter((asset) => asset.assetTypeName === "Audio") ?? [];
  const scannedCandidates = scan?.assets ?? [];

  const persistMappings = useCallback((next: Mapping[]) => {
    mappingsRef.current = next;
    setMappings(next);
    void AsyncStorage.setItem(MAPPINGS_KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  const addHistory = useCallback((item: UploadHistoryItem) => {
    setHistory((current) => {
      const next = [item, ...current].slice(0, 15);
      void AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const [session, savedOrigin, secrets, savedMappings, savedHistory, pendingPairing] = await Promise.all([
        readBridgeSession(),
        readApiOrigin(),
        readRobloxCredentials(),
        AsyncStorage.getItem(MAPPINGS_KEY),
        AsyncStorage.getItem(HISTORY_KEY),
        readPendingPairing(),
      ]);
      if (!mounted) return;
      if (session) setCredentials(session);
      if (session && pendingPairing?.sessionId === session.sessionId && Date.parse(session.expiresAt) > Date.now()) setPairingCode(pendingPairing.code);
      else if (pendingPairing) void writePendingPairing(null);
      if (savedOrigin) setApiOrigin(savedOrigin);
      setRobloxCredentials(secrets);
      try {
        if (savedMappings) {
          const restored = JSON.parse(savedMappings) as Mapping[];
          mappingsRef.current = restored;
          setMappings(restored);
        }
      } catch { await AsyncStorage.removeItem(MAPPINGS_KEY); }
      try { if (savedHistory) setHistory(JSON.parse(savedHistory) as UploadHistoryItem[]); } catch { await AsyncStorage.removeItem(HISTORY_KEY); }
      setReady(true);
    })();
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!credentials || !ready) return;
    let active = true;
    const refresh = async () => {
      try {
        const status = await getPairingStatus(credentials, apiOrigin || undefined);
        if (active) {
          setBridgeStatus(status);
          if (status.status !== "waiting") {
            setPairingCode("");
            void writePendingPairing(null);
          }
        }
      } catch {
        if (active) setBridgeStatus((current) => current);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [credentials, apiOrigin, ready]);

  useEffect(() => {
    if (!credentials || !ready || !paired) return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await getPluginScan(credentials, apiOrigin || undefined);
        if (active && response.scan?.scanId !== currentScanId.current) {
          currentScanId.current = response.scan?.scanId ?? null;
          setScan(response.scan);
          setSourceId("");
          setSourceAssetType("Animation");
          setSourceName("");
          setSourcePlaceId("");
        }
      } catch {
        // The pairing status panel owns the user-visible session error; polling stays quiet.
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 6000);
    return () => { active = false; clearInterval(timer); };
  }, [credentials, apiOrigin, paired, ready]);

  const saveOrigin = useCallback(async () => {
    try {
      const normalized = normalizeApiOrigin(apiOrigin);
      setApiOrigin(normalized);
      await writeApiOrigin(normalized);
      setNotice({ kind: "success", text: "Alamat server bridge tersimpan." });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Alamat server tidak valid." });
    }
  }, [apiOrigin]);

  async function saveSecrets(): Promise<boolean> {
    try {
      const normalized = { ...robloxCredentials, groupId: robloxCredentials.groupId.replace(/\D/g, "") };
      await writeRobloxCredentials(normalized);
      setRobloxCredentials(normalized);
      setNotice({ kind: "success", text: "Kredensial disimpan aman di perangkat ini." });
      return true;
    } catch {
      setNotice({ kind: "error", text: "SecureStore tidak dapat menyimpan kredensial. Tidak ada kredensial yang dikirim." });
      return false;
    }
  }

  async function startPairing() {
    setBusy(true);
    setNotice(null);
    try {
      const origin = normalizeApiOrigin(apiOrigin || getApiBaseUrl());
      setApiOrigin(origin);
      await writeApiOrigin(origin);
      const created = await createPairingSession(origin);
      const session = { sessionId: created.sessionId, appToken: created.appToken, expiresAt: created.expiresAt };
      await writeBridgeSession(session);
      await writePendingPairing({ sessionId: session.sessionId, code: created.pairingCode });
      setCredentials(session);
      setPairingCode(created.pairingCode);
      setBridgeStatus({ sessionId: session.sessionId, status: "waiting", expiresAt: session.expiresAt, hasPendingBatch: false, sentAt: null, appliedAt: null });
      setScan(null);
      currentScanId.current = null;
      setNotice({ kind: "success", text: "Kode siap. Masukkan ke plugin Roblox Studio pada PC." });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Tidak dapat memulai pairing." });
    } finally { setBusy(false); }
  }

  async function refreshScan() {
    if (!credentials || !paired) {
      setNotice({ kind: "error", text: "Pasangkan plugin Studio terlebih dahulu untuk mengambil hasil scan." });
      return;
    }
    try {
      const response = await getPluginScan(credentials, apiOrigin || undefined);
      if (response.scan?.scanId !== currentScanId.current) {
        currentScanId.current = response.scan?.scanId ?? null;
        setScan(response.scan);
        setSourceId("");
        setSourceAssetType("Animation");
        setSourceName("");
        setSourcePlaceId("");
      }
      if (!response.scan) setNotice({ kind: "info", text: "Belum ada scan. Pindai aset di widget plugin Studio." });
      else setNotice({ kind: "success", text: `${response.scan.assets.length} kandidat diterima dari Studio.` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Hasil scan tidak dapat diambil." });
    }
  }

  async function endPairing() {
    if (!credentials) return;
    setBusy(true);
    try { await revokePairing(credentials, apiOrigin || undefined); } catch { /* remove local token even when offline */ }
    await writeBridgeSession(null);
    await writePendingPairing(null);
    setCredentials(null);
    setBridgeStatus(null);
    setPairingCode("");
    setScan(null);
    currentScanId.current = null;
    setBusy(false);
    setNotice({ kind: "info", text: "Sesi pairing diakhiri dan token lokal dihapus." });
  }

  function selectScannedAsset(asset: PluginScan["assets"][number]) {
    setSourceId(asset.id);
    setSourceAssetType(asset.assetTypeName);
    setSourceName(asset.name || `${asset.assetTypeName} ${asset.id}`);
    setSourcePlaceId(scan?.placeId ?? "");
    setNotice({ kind: "info", text: `ID sumber ${asset.assetTypeName} ${asset.id} dipilih untuk dibuatkan salinan dan mapping.` });
  }

  async function runUpload() {
    const assetId = sourceId.trim();
    const name = sourceName.trim() || `${sourceAssetType} ${assetId}`;
    const cookie = robloxCredentials.cookie.trim().replace(/^\.ROBLOSECURITY=/i, "");
    const apiKey = robloxCredentials.apiKey.trim();
    const groupId = robloxCredentials.groupId.trim();
    if (!validId(assetId)) { setNotice({ kind: "error", text: "ID sumber harus berupa angka 7–20 digit." }); return; }
    if (mappingsRef.current.some((mapping) => mapping.from === assetId)) { setNotice({ kind: "error", text: "ID sumber sudah memiliki mapping. Edit/hapus mapping lama sebelum upload ulang." }); return; }
    if (!cookie || !apiKey) { setNotice({ kind: "error", text: "Masukkan cookie Roblox dan Open Cloud API key untuk mulai upload." }); return; }
    if (mappingsRef.current.length >= MAX_ROWS) { setNotice({ kind: "error", text: `Daftar mapping penuh (${MAX_ROWS}). Kirim batch atau hapus mapping sebelum upload.` }); return; }
    const saved = await saveSecrets();
    if (!saved) return;
    setUploading(true);
    setUploadStatus(`Menyiapkan salin-ID ${sourceAssetType.toLowerCase()} langsung ke Roblox…`);
    setNotice(null);
    const createdAt = new Date().toISOString();
    try {
      const result = await uploadRobloxAsset({
        assetId,
        assetType: sourceAssetType,
        roblosecurity: cookie,
        apiKey,
        displayName: name,
        groupId: groupId || undefined,
        placeId: sourcePlaceId.trim() || undefined,
        onProgress: (progress) => setUploadStatus(progressLabel(progress.status, sourceAssetType)),
        onCookieRotated: writeRotatedRobloxCookie,
      });
      setUploadStatus(`Selesai: ${assetId} → ${result.assetId}`);
      addHistory({ id: `${Date.now()}`, sourceId: assetId, assetType: sourceAssetType, name, resultId: result.assetId, status: "completed", detail: "Asset baru berhasil dibuat lewat Open Cloud.", createdAt });
      const currentMappings = mappingsRef.current;
      if (currentMappings.some((mapping) => mapping.from === assetId)) {
        setNotice({ kind: "info", text: `Upload berhasil dengan ID ${result.assetId}, tetapi ${assetId} sudah mendapat mapping selama upload. Mapping tidak ditimpa.` });
      } else if (currentMappings.length >= MAX_ROWS) {
        setNotice({ kind: "info", text: `Upload berhasil dengan ID ${result.assetId}, tetapi daftar mapping mencapai ${MAX_ROWS} saat upload berlangsung. Tambahkan ID baru secara manual setelah mengosongkan slot.` });
      } else {
        persistMappings([...currentMappings, { from: assetId, to: result.assetId }]);
        setNotice({ kind: "success", text: `Salinan ${sourceAssetType} dibuat. Mapping ID sumber ${assetId} → ID baru ${result.assetId} ditambahkan.` });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upload gagal.";
      setUploadStatus(`Gagal: ${message}`);
      addHistory({ id: `${Date.now()}`, sourceId: assetId, assetType: sourceAssetType, name, status: "failed", detail: message, createdAt });
      setNotice({ kind: "error", text: `${message} Kredensial tidak dikirim ke bridge.` });
    } finally { setUploading(false); }
  }

  function addMapping() {
    const from = oldId.trim();
    const to = newId.trim();
    if (!validId(from) || !validId(to)) { setNotice({ kind: "error", text: "Masukkan ID numerik valid pada kedua kolom." }); return; }
    if (from === to) { setNotice({ kind: "error", text: "ID lama dan ID pengganti harus berbeda." }); return; }
    if (mappings.some((row, index) => index !== editingIndex && row.from === from)) { setNotice({ kind: "error", text: `ID lama ${from} sudah terdaftar.` }); return; }
    if (editingIndex === null && mappings.length >= MAX_ROWS) { setNotice({ kind: "error", text: `Maksimum ${MAX_ROWS} pasangan per batch.` }); return; }
    const next = editingIndex === null ? [...mappings, { from, to }] : mappings.map((row, index) => index === editingIndex ? { from, to } : row);
    persistMappings(next);
    setOldId(""); setNewId(""); setEditingIndex(null);
    setNotice({ kind: "success", text: editingIndex === null ? "Pasangan ditambahkan." : "Perubahan pasangan disimpan." });
  }

  function importBulk() {
    const incoming = parseBulk(bulkText);
    if (!incoming.length) { setNotice({ kind: "error", text: "Format belum terbaca. Gunakan satu baris: ID lama -> ID baru." }); return; }
    const seen = new Set(mappings.map((row) => row.from));
    const unique = incoming.filter((row) => { if (seen.has(row.from)) return false; seen.add(row.from); return true; });
    const accepted = unique.slice(0, Math.max(0, MAX_ROWS - mappings.length));
    if (!accepted.length) { setNotice({ kind: "error", text: "Tidak ada pasangan baru yang bisa ditambahkan; daftar penuh atau semua ID lama duplikat." }); return; }
    persistMappings([...mappings, ...accepted]);
    setBulkText("");
    setNotice({ kind: "success", text: `${accepted.length} pasangan ditambahkan${accepted.length < unique.length ? `; ${unique.length - accepted.length} melewati batas.` : "."}` });
  }

  async function sendMappings() {
    if (!credentials || bridgeStatus?.status !== "paired") { setNotice({ kind: "error", text: "Pasangkan plugin Studio terlebih dahulu." }); return; }
    if (!mappings.length || mappings.length > MAX_ROWS || mappings.some((row) => !validId(row.from) || !validId(row.to) || row.from === row.to)) { setNotice({ kind: "error", text: "Periksa lagi mapping yang tidak lengkap atau tidak valid." }); return; }
    setBusy(true);
    try {
      const result = await submitMappings(credentials, mappings, apiOrigin || undefined);
      setBridgeStatus((current) => current ? { ...current, hasPendingBatch: true, sentAt: result.sentAt } : current);
      setNotice({ kind: "success", text: `${result.acceptedCount} pasangan dikirim. Tinjau lalu terapkan di Studio.` });
    } catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : "Mapping gagal dikirim." }); }
    finally { setBusy(false); }
  }

  async function copy(value: string, label: string) {
    try { await Clipboard.setStringAsync(value); setNotice({ kind: "success", text: `${label} disalin.` }); }
    catch { setNotice({ kind: "error", text: "Clipboard tidak dapat diakses." }); }
  }

  return (
    <ScreenContainer style={styles.screen}>
      <StatusBar style="light" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.topLine}>
            <View style={styles.brand}>
              <Image source={require("@/assets/images/icon.png")} style={styles.logo} />
              <View><Text style={styles.eyebrow}>ISPOOFERMOTION</Text><Text style={styles.brandSub}>ANDROID PORT · STUDIO LINK</Text></View>
            </View>
            <View style={[styles.statusPill, { borderColor: `${statusColor}66` }]}><View style={[styles.dot, { backgroundColor: statusColor }]} /><Text style={[styles.statusText, { color: statusColor }]}>{statusText}</Text></View>
          </View>

          <View style={styles.hero}>
            <Text style={styles.kicker}>ASSET SPOOFER</Text>
            <Text style={styles.heroTitle}>Spoof ID Animation dan Audio</Text>
            <Text style={styles.heroText}>Scan ID sumber di place Roblox Studio pada PC. Android mengambil konten yang akun Anda berhak akses, membuat salinan baru lewat Open Cloud, lalu mengirim mapping ID lama → baru kembali ke plugin.</Text>
          </View>

          <View style={styles.card}>
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>01 · Pasangkan Studio</Text><Text style={styles.smallCaps}>HTTPS</Text></View>
            <Text style={styles.helper}>Roblox Studio tetap berjalan di PC. Masukkan origin HTTPS yang sama di aplikasi dan plugin; keduanya tidak perlu satu Wi-Fi.</Text>
            <Text style={styles.fieldLabel}>SERVER HTTPS</Text>
            <View style={styles.inlineInput}>
              <TextInput value={apiOrigin} onChangeText={setApiOrigin} onBlur={() => void saveOrigin()} placeholder="https://alamat-server" placeholderTextColor="#73867E" autoCapitalize="none" autoCorrect={false} keyboardType="url" style={styles.input} />
              <TouchableOpacity onPress={() => void saveOrigin()} style={styles.miniButton}><Text style={styles.miniButtonText}>SIMPAN</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => void copy(apiOrigin, "Alamat server")} style={styles.miniButton}><Text style={styles.miniButtonText}>SALIN</Text></TouchableOpacity>
            </View>
            {!apiOrigin.trim() ? <Text style={styles.warning}>Alamat HTTPS bridge belum diatur. Isi origin server yang aktif dan gunakan origin yang sama di plugin Studio; tanpa server, kode pairing tidak bisa dibuat.</Text> : null}
            {credentials ? (
              <View style={styles.sessionBox}>
                <View style={styles.sessionTop}><View style={[styles.dot, { backgroundColor: statusColor }]} /><Text style={[styles.sessionStatus, { color: statusColor }]}>{paired ? "Plugin terpasang" : "Menunggu kode di Studio"}</Text></View>
                {pairingCode ? <><Text style={styles.fieldLabel}>KODE SEKALI PAKAI · 10 MENIT</Text><Text style={styles.pairCode}>{pairingCode.match(/.{1,4}/g)?.join(" ") ?? pairingCode}</Text><Button label="Salin kode pairing" secondary onPress={() => void copy(pairingCode, "Kode pairing")} /></> : null}
                <Text style={styles.helper}>Sesi berakhir {new Date(bridgeStatus?.expiresAt || credentials.expiresAt).toLocaleTimeString()}.</Text>
                {paired ? <Button label="Ambil hasil scan sekarang" secondary onPress={() => void refreshScan()} /> : null}
                <Button label="Akhiri sesi" secondary onPress={() => void endPairing()} disabled={busy} />
              </View>
            ) : <Button label={busy ? "Membuat sesi…" : "Buat kode pairing"} onPress={() => void startPairing()} disabled={busy || !ready} />}
            {busy ? <ActivityIndicator color={C.mint} style={styles.spinner} /> : null}
          </View>

          <View style={styles.card}>
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>02 · Hasil scan Studio</Text><Text style={styles.count}>{animationCandidates.length} animasi · {audioCandidates.length} audio</Text></View>
            <Text style={styles.helper}>Di plugin PC, pindai aset place ini untuk mengirim kandidat Animation dan Audio. Kandidat berisi ID dan konteks Place ID; scan dibatasi 500 item.</Text>
            {scan ? <Text style={styles.scanMeta}>Place ID {scan.placeId || "—"} · {new Date(scan.scannedAt).toLocaleString()}</Text> : null}
            {!scan ? <View style={styles.emptyState}><Text style={styles.emptyTitle}>Belum ada hasil scan</Text><Text style={styles.helper}>Pasangkan plugin dan jalankan scan aset dari Roblox Studio.</Text></View> : scannedCandidates.length === 0 ? <Text style={styles.helper}>Tidak ada kandidat Animation atau Audio pada scan terakhir.</Text> : scannedCandidates.map((asset) => (
              <View key={`${asset.assetTypeName}-${asset.id}`} style={styles.scanRow}>
                <View style={styles.scanText}><Text style={styles.mappingId}>{asset.assetTypeName} · {asset.id}{asset.confirmed ? " · terdeteksi" : " · kandidat"}</Text><Text style={styles.helper} numberOfLines={1}>{asset.name || asset.assetTypeName}</Text></View>
                <TouchableOpacity onPress={() => selectScannedAsset(asset)} style={styles.selectButton}><Text style={styles.selectButtonText}>PILIH {asset.assetTypeName === "Audio" ? "AUDIO" : "ANIMASI"}</Text></TouchableOpacity>
              </View>
            ))}
          </View>

          <View style={styles.card}>
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>03 · Salin ID sumber ke Roblox</Text><Text style={styles.smallCaps}>ID → ID BARU</Text></View>
            <Text style={styles.helper}>Bukan unggah file lokal: aplikasi mengambil konten dari ID sumber memakai sesi Roblox di perangkat, lalu membuat asset baru. Cookie dan API key dikirim langsung ke endpoint Roblox, bukan ke server pairing.</Text>
            <View style={styles.actionRow}>
              <View style={styles.actionHalf}><Button label="ANIMATION" onPress={() => setSourceAssetType("Animation")} secondary={sourceAssetType !== "Animation"} /></View>
              <View style={styles.actionHalf}><Button label="AUDIO" onPress={() => setSourceAssetType("Audio")} secondary={sourceAssetType !== "Audio"} /></View>
            </View>
            <Field label={`ID SUMBER · ${sourceAssetType.toUpperCase()}`} value={sourceId} onChangeText={setSourceId} placeholder="Pilih dari hasil scan atau masukkan ID" keyboardType="number-pad" />
            <Field label={`NAMA ${sourceAssetType.toUpperCase()} BARU`} value={sourceName} onChangeText={setSourceName} placeholder={`Nama salinan ${sourceAssetType.toLowerCase()}`} />
            <Field label="PLACE ID (OPSIONAL, DARI SCAN)" value={sourcePlaceId} onChangeText={setSourcePlaceId} placeholder="Bantu akses asset delivery" keyboardType="number-pad" />
            <Field label="COOKIE .ROBLOSECURITY" value={robloxCredentials.cookie} onChangeText={(value) => setRobloxCredentials((current) => ({ ...current, cookie: value }))} placeholder="Tempel nilai cookie secara manual" secureTextEntry />
            <Text style={styles.warning}>Android tidak mengambil cookie dari PC. Gunakan sesi akun milik Anda yang memang memiliki akses ke ID sumber; jangan kirim cookie ke chat/orang lain. Nilainya disimpan di SecureStore perangkat. Jika Roblox menolak aset private, aplikasi tidak melewati izin tersebut.</Text>
            <Field label="OPEN CLOUD API KEY" value={robloxCredentials.apiKey} onChangeText={(value) => setRobloxCredentials((current) => ({ ...current, apiKey: value }))} placeholder="Creator Dashboard → Open Cloud" secureTextEntry />
            <Field label="GROUP ID (OPSIONAL)" value={robloxCredentials.groupId} onChangeText={(value) => setRobloxCredentials((current) => ({ ...current, groupId: value.replace(/\D/g, "") }))} placeholder="Kosongkan untuk user pemilik key" keyboardType="number-pad" />
            <Text style={styles.warning}>Salin hanya Animation/Audio yang Anda miliki atau memang berhak Anda gunakan. Roblox tetap memoderasi semua salinan. Audio: MP3, OGG, WAV, FLAC; ukuran maksimal 20 MiB. Roblox dapat menolak audio berdurasi 7 menit atau lebih.</Text>
            <Button label="Simpan kredensial di perangkat" secondary onPress={() => void saveSecrets()} />
            <Button label={uploading ? "Menyalin asset…" : `Spoof ${sourceAssetType.toLowerCase()} ID & buat mapping`} onPress={() => void runUpload()} disabled={uploading || busy} />
            {uploading ? <ActivityIndicator color={C.mint} style={styles.spinner} /> : null}
            {uploadStatus ? <Text style={styles.uploadStatus}>{uploadStatus}</Text> : null}
          </View>

          <View style={styles.card}>
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>04 · Riwayat salin ID</Text><Text style={styles.count}>{history.length}</Text></View>
            {history.length === 0 ? <Text style={styles.helper}>Belum ada salinan pada perangkat ini.</Text> : history.slice(0, 8).map((item) => (
              <View key={item.id} style={styles.historyRow}>
                <View style={styles.historyText}><Text style={[styles.historyTitle, item.status === "failed" && { color: C.red }]}>{item.assetType ?? "Animation"} · {item.status === "completed" ? `${item.sourceId} → ${item.resultId}` : `${item.sourceId} · gagal`}</Text><Text style={styles.helper} numberOfLines={2}>{item.name} · {item.detail}</Text></View>
              </View>
            ))}
          </View>

          <View style={styles.card}>
            <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>05 · Tinjau mapping</Text><Text style={styles.count}>{mappings.length}/{MAX_ROWS}</Text></View>
            <Text style={styles.helper}>Setiap spoof yang berhasil otomatis menambah mapping ID sumber → ID salinan. Anda juga dapat memasukkan mapping manual atau menempel teks keluaran lain.</Text>
            <View style={styles.inputRow}>
              <View style={styles.inputColumn}><Text style={styles.fieldLabel}>ID LAMA</Text><TextInput value={oldId} onChangeText={setOldId} placeholder="123456789" placeholderTextColor="#73867E" keyboardType="number-pad" style={styles.inputBox} /></View>
              <Text style={styles.arrow}>→</Text>
              <View style={styles.inputColumn}><Text style={styles.fieldLabel}>ID BARU</Text><TextInput value={newId} onChangeText={setNewId} placeholder="987654321" placeholderTextColor="#73867E" keyboardType="number-pad" style={styles.inputBox} /></View>
            </View>
            <Button label={editingIndex === null ? "Tambah pasangan manual" : "Simpan perubahan"} onPress={addMapping} disabled={editingIndex === null && mappings.length >= MAX_ROWS} />
            {editingIndex !== null ? <Button label="Batal edit" secondary onPress={() => { setEditingIndex(null); setOldId(""); setNewId(""); }} /> : null}
            <Text style={styles.fieldLabel}>TEMPEL BANYAK PASANGAN</Text>
            <TextInput value={bulkText} onChangeText={setBulkText} placeholder={'Satu baris per pasangan\n123456789 -> 987654321'} placeholderTextColor="#73867E" multiline textAlignVertical="top" style={[styles.inputBox, styles.multiline]} />
            <Button label="Impor dari teks" secondary onPress={importBulk} disabled={!bulkText.trim()} />
            <View style={styles.mappingList}>
              {mappings.length === 0 ? <View style={styles.emptyState}><Text style={styles.emptyMark}>↳</Text><Text style={styles.emptyTitle}>Daftar masih kosong</Text><Text style={styles.helper}>Hasil upload atau tambah mapping manual.</Text></View> : mappings.map((item, index) => (
                <View key={`${item.from}-${index}`} style={styles.mappingRow}>
                  <Text style={styles.mappingIndex}>{String(index + 1).padStart(2, "0")}</Text><Text style={styles.mappingId}>{item.from}</Text><Text style={styles.mappingArrow}>→</Text><Text style={styles.mappingIdNew}>{item.to}</Text>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Edit ID ${item.from}`} onPress={() => { setOldId(item.from); setNewId(item.to); setEditingIndex(index); setNotice({ kind: "info", text: "Pasangan dimuat ke editor. Simpan atau batalkan." }); }} style={styles.edit}><Text style={styles.editText}>Ubah</Text></TouchableOpacity>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Hapus ID ${item.from}`} onPress={() => { persistMappings(mappings.filter((_, rowIndex) => rowIndex !== index)); setEditingIndex((current) => current === null ? null : current === index ? null : current > index ? current - 1 : current); if (editingIndex === index) { setOldId(""); setNewId(""); } }} style={styles.remove}><Text style={styles.removeText}>×</Text></TouchableOpacity>
                </View>
              ))}
            </View>
            {mappings.length > 0 ? <View style={styles.actionRow}>
              <View style={styles.actionHalf}><Button label="Salin" secondary onPress={() => void copy(exported, "Daftar mapping")} /></View>
              <View style={styles.actionHalf}><Button label="Bagikan" secondary onPress={() => void Share.share({ message: exported, title: "Pemetaan ID" })} /></View>
              <View style={styles.actionHalf}><Button label={bridgeStatus?.hasPendingBatch ? "Menunggu" : "Kirim"} onPress={() => void sendMappings()} disabled={!paired || busy || bridgeStatus?.hasPendingBatch} /></View>
            </View> : null}
            {bridgeStatus?.hasPendingBatch ? <Text style={styles.pendingText}>Batch terkirim. Selesaikan di Studio sebelum mengirim batch berikutnya.</Text> : null}
          </View>

          {notice ? <View style={[styles.notice, notice.kind === "error" ? styles.noticeError : notice.kind === "success" ? styles.noticeSuccess : styles.noticeInfo]}><Text style={styles.noticeText}>{notice.text}</Text></View> : null}
          <View style={styles.steps}>
            <Text style={styles.fieldLabel}>ALUR PORT ANDROID</Text>
            <Text style={styles.stepLine}><Text style={styles.stepNo}>1</Text> Pair plugin lalu scan place di Studio.</Text>
            <Text style={styles.stepLine}><Text style={styles.stepNo}>2</Text> Pilih ID sumber Animation/Audio, buat salinan ke akun/grup Anda, lalu tinjau mapping.</Text>
            <Text style={styles.stepLine}><Text style={styles.stepNo}>3</Text> Kirim ke PC dan konfirmasi apply di Studio.</Text>
          </View>
          <Text style={styles.footer}>Tidak ada upload otomatis ke place. Gunakan hanya aset dan akun yang berhak Anda kelola. APK dibuat lewat Dashboard setelah checkpoint.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 }, screen: { flex: 1, backgroundColor: C.bg },
  content: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 34, gap: 14 },
  topLine: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 3 },
  brand: { flexDirection: "row", alignItems: "center", gap: 10 }, logo: { width: 38, height: 38, borderRadius: 10 },
  eyebrow: { color: C.text, fontSize: 12, fontWeight: "800", letterSpacing: 1.2 }, brandSub: { color: C.muted, fontSize: 8, fontWeight: "700", letterSpacing: 1.15, marginTop: 2 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 20, paddingVertical: 6, paddingHorizontal: 9 },
  dot: { width: 7, height: 7, borderRadius: 5 }, statusText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.5 },
  hero: { paddingVertical: 15, paddingHorizontal: 2, gap: 7 }, kicker: { color: C.mint, fontSize: 10, fontWeight: "800", letterSpacing: 2 },
  heroTitle: { color: C.text, fontSize: 27, lineHeight: 32, fontWeight: "800", maxWidth: 340 }, heroText: { color: C.muted, fontSize: 14, lineHeight: 21, maxWidth: 360 },
  card: { backgroundColor: C.surface, borderColor: C.border, borderWidth: 1, borderRadius: 18, padding: 16, gap: 12 },
  sectionHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, sectionTitle: { color: C.text, fontSize: 15, fontWeight: "800" },
  smallCaps: { color: C.mint, fontSize: 9, fontWeight: "800", letterSpacing: 1.4 }, count: { color: C.mint, fontSize: 12, fontWeight: "700" },
  helper: { color: C.muted, fontSize: 12, lineHeight: 18 }, fieldLabel: { color: C.muted, fontSize: 9, fontWeight: "800", letterSpacing: 1.3, marginTop: 3 },
  inlineInput: { flexDirection: "row", gap: 8, alignItems: "center" }, input: { flex: 1, minHeight: 42, backgroundColor: C.raised, borderWidth: 1, borderColor: C.border, borderRadius: 11, color: C.text, fontSize: 12, paddingHorizontal: 11 },
  miniButton: { paddingHorizontal: 6, paddingVertical: 12 }, miniButtonText: { color: C.mint, fontSize: 9, fontWeight: "800", letterSpacing: 0.8 },
  button: { minHeight: 44, borderRadius: 12, backgroundColor: C.mint, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 }, buttonText: { color: C.bg, fontSize: 13, fontWeight: "800" },
  secondaryButton: { backgroundColor: C.raised, borderWidth: 1, borderColor: C.border }, secondaryButtonText: { color: C.text }, disabled: { opacity: 0.45 }, spinner: { marginTop: 2 },
  sessionBox: { backgroundColor: C.raised, borderColor: C.border, borderWidth: 1, borderRadius: 13, padding: 12, gap: 9 }, sessionTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  sessionStatus: { fontSize: 12, fontWeight: "700" }, pairCode: { color: C.mint, fontSize: 27, fontWeight: "800", letterSpacing: 2.2, textAlign: "center", paddingVertical: 5, fontVariant: ["tabular-nums"] },
  fieldWrap: { gap: 6 }, inputBox: { minHeight: 42, backgroundColor: C.raised, borderWidth: 1, borderColor: C.border, borderRadius: 11, color: C.text, fontSize: 13, paddingHorizontal: 10 },
  warning: { color: C.amber, fontSize: 11, lineHeight: 16 }, uploadStatus: { color: C.mint, fontSize: 12, lineHeight: 18 }, scanMeta: { color: C.amber, fontSize: 11 },
  scanRow: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: C.raised, borderColor: C.border, borderWidth: 1, borderRadius: 11, paddingVertical: 9, paddingHorizontal: 10 },
  scanText: { flex: 1, gap: 3 }, selectButton: { paddingHorizontal: 11, paddingVertical: 9, borderRadius: 9, backgroundColor: "#20392F" }, selectButtonText: { color: C.mint, fontSize: 9, fontWeight: "800", letterSpacing: 1 },
  historyRow: { flexDirection: "row", backgroundColor: C.raised, borderRadius: 10, padding: 10 }, historyText: { flex: 1, gap: 3 }, historyTitle: { color: C.mint, fontSize: 12, fontWeight: "800" },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 7 }, inputColumn: { flex: 1, gap: 6 }, multiline: { minHeight: 83, paddingTop: 10, lineHeight: 19 }, mappingList: { gap: 7 },
  arrow: { color: C.mint, fontSize: 18, paddingBottom: 10, fontWeight: "800" },
  emptyState: { minHeight: 90, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: C.border, borderStyle: "dashed", borderRadius: 12, gap: 4, padding: 12 },
  emptyMark: { color: C.mint, fontSize: 20, fontWeight: "800" }, emptyTitle: { color: C.text, fontSize: 13, fontWeight: "700" },
  mappingRow: { flexDirection: "row", alignItems: "center", backgroundColor: C.raised, borderColor: C.border, borderWidth: 1, borderRadius: 11, paddingVertical: 10, paddingHorizontal: 9, gap: 7 },
  mappingIndex: { width: 19, color: C.muted, fontSize: 9, fontWeight: "800" }, mappingId: { flex: 1, color: C.text, fontSize: 11, fontVariant: ["tabular-nums"] },
  mappingArrow: { color: C.mint, fontSize: 13, fontWeight: "800" }, mappingIdNew: { flex: 1, color: C.mint, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
  edit: { paddingHorizontal: 5, paddingVertical: 6 }, editText: { color: C.mint, fontSize: 9, fontWeight: "800" }, remove: { width: 25, height: 25, alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: "#2C211F" }, removeText: { color: C.red, fontSize: 18, lineHeight: 20 },
  actionRow: { flexDirection: "row", gap: 8, marginTop: 2 }, actionHalf: { flex: 1 }, pendingText: { color: C.amber, fontSize: 11, lineHeight: 16 },
  notice: { padding: 12, borderRadius: 12, borderWidth: 1 }, noticeSuccess: { backgroundColor: "#10251E", borderColor: "#28533F" }, noticeError: { backgroundColor: "#2B1B19", borderColor: "#70413A" }, noticeInfo: { backgroundColor: "#171F1D", borderColor: C.border }, noticeText: { color: C.text, fontSize: 12, lineHeight: 17 },
  steps: { paddingHorizontal: 4, paddingTop: 4, gap: 8 }, stepLine: { color: C.muted, fontSize: 12 }, stepNo: { color: C.mint, fontWeight: "800" }, footer: { color: "#71847B", textAlign: "center", fontSize: 10, lineHeight: 15, paddingTop: 2 },
});
