import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { createPortal } from "react-dom";

type Destination = {
  id: string;
  name: string;
};

type ProcessRecord = {
  id: string;
  processNumber: string;
  registeredAt: string;
  registeredTime?: string;
  destinationId: string | null;
  prefeitura?: string | null;
  detalhamento?: string | null;
};

type AppData = {
  records: ProcessRecord[];
  destinations: Destination[];
};

type RecordForm = {
  processNumber: string;
  registeredAt: string;
  destinationId: string;
  prefeitura: string;
  detalhamento: string;
};

type GpiSyncResult = {
  id: string;
  processNumber: string;
  status: "found" | "not_found" | "error";
  detalhamento: string | null;
  prefeitura?: string | null;
  activityType?: string;
  message?: string;
};

type GpiSyncResponse = {
  updated: ProcessRecord[];
  results: GpiSyncResult[];
};

type View = "dashboard" | "records" | "new" | "message";
type Theme = "light" | "dark";
type UserRole = "admin" | "viewer";
type Season = "spring" | "summer" | "autumn" | "winter" | "christmas";
type DayPeriod = "all" | "morning" | "afternoon";

const seasonalParticles = Array.from({ length: 24 }, (_, index) => index);
const christmasLightBulbs = Array.from({ length: 18 }, (_, index) => index);

type WallpaperPreset = {
  id: string;
  label: string;
  src: string;
};

const wallpaperPresets: WallpaperPreset[] = [
  { id: "xp2000", label: "Anos 2000 (XP)", src: "/images/seasons/xp2000.jpg" },
  { id: "christmas", label: "Natal (Lareira)", src: "/images/seasons/christmas.jpg" },
  { id: "spring", label: "Primavera", src: "/images/seasons/spring.jpg" },
  { id: "summer", label: "Verão", src: "/images/seasons/summer.jpg" },
  { id: "autumn", label: "Outono", src: "/images/seasons/autumn.jpg" },
  { id: "winter", label: "Inverno", src: "/images/seasons/winter.jpg" },
];

const defaultWallpaperId = "xp2000";

function readWallpaperDataUrl(file: File): Promise<string> {
  return new Promise((resolveUrl, rejectUrl) => {
    const reader = new FileReader();
    reader.onerror = () => rejectUrl(new Error("Não foi possível ler a imagem selecionada."));
    reader.onload = () => {
      const rawUrl = typeof reader.result === "string" ? reader.result : "";
      if (!rawUrl) {
        rejectUrl(new Error("Arquivo de imagem inválido."));
        return;
      }

      const image = new Image();
      image.onerror = () => rejectUrl(new Error("O arquivo selecionado não é uma imagem válida."));
      image.onload = () => {
        const maxWidth = 1920;
        const maxHeight = 1080;
        const scale = Math.min(1, maxWidth / image.width, maxHeight / image.height);
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) {
          resolveUrl(rawUrl);
          return;
        }
        context.drawImage(image, 0, 0, width, height);
        resolveUrl(canvas.toDataURL("image/jpeg", 0.86));
      };
      image.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

function SantaHat({ className = "santa-hat" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 64 56"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="santaRed" x1="12" y1="8" x2="50" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ef4444" />
          <stop offset="55%" stopColor="#c62828" />
          <stop offset="100%" stopColor="#8e1919" />
        </linearGradient>
        <linearGradient id="santaFur" x1="8" y1="36" x2="48" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#e5ecf4" />
        </linearGradient>
      </defs>
      {/* Hat cone */}
      <path
        d="M11 39 C13 18, 28 7, 45 10 C52 11, 56 17, 54 24 C49 20, 44 21, 41 25 C43 30, 44 35, 44 39 Z"
        fill="url(#santaRed)"
      />
      {/* Subtle highlight on cone */}
      <path
        d="M17 34 C19 21, 29 13, 41 13 C32 16, 24 23, 22 34 Z"
        fill="rgba(255,255,255,0.22)"
      />
      {/* Fluffy white brim */}
      <path
        d="M8 41 C8 36, 14 35, 19 36 C24 34, 31 34, 36 36 C42 35, 48 36, 48 41 C48 46, 42 47, 36 46 C31 48, 24 48, 19 46 C14 47, 8 46, 8 41 Z"
        fill="url(#santaFur)"
      />
      {/* Pom-pom */}
      <circle cx="55" cy="26" r="6.5" fill="url(#santaFur)" />
    </svg>
  );
}

function getSeason(): Season {
  return "christmas";
}

const today = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
};

const currentLocalTime = () => {
  const date = new Date();
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
};

const emptyForm = (): RecordForm => ({
  processNumber: "",
  registeredAt: formatDate(today()),
  destinationId: "",
  prefeitura: "",
  detalhamento: "",
});

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...init?.headers,
    },
  });
  const result: unknown = await response.json();

  if (!response.ok) {
    const message =
      typeof result === "object" &&
      result !== null &&
      "error" in result &&
      typeof result.error === "string"
        ? result.error
        : "Não foi possível concluir a operação.";
    throw new Error(message);
  }

  return result as T;
}

function formatProcessNumber(processNumber: string): string {
  return `SAC Nº ${processNumber}`;
}

function formatDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

function formatDateInput(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

function toIsoDate(value: string): string | null {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return `${match[3]}-${match[2]}-${match[1]}`;
}

function getDestinationBarColor(destination: Destination, fallbackIndex: number): string {
  const normalizedName = destination.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");

  if (destination.id === "indeferido" || normalizedName === "indeferido") {
    return "bar-color-red";
  }
  if (destination.id === "pending") return "bar-color-amber";
  if (destination.id === "cadastro") return "bar-color-green";
  if (destination.id === "nfse-bancario") return "bar-color-purple";
  if (destination.id === "migracao") return "bar-color-teal";
  if (destination.id === "relatorios" || destination.id === "divida-calculo") {
    return "bar-color-blue";
  }
  if (destination.id === "fiscalizacao" || destination.id === "feedback") {
    return "bar-color-purple";
  }
  return `bar-color-${fallbackIndex % 4}`;
}

function App() {
  const [season] = useState<Season>(() => getSeason());
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const [data, setData] = useState<AppData>({ records: [], destinations: [] });
  const [form, setForm] = useState<RecordForm>(emptyForm);
  const [role, setRole] = useState<UserRole | null>(null);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [loginPassword, setLoginPassword] = useState("");
  const [loginSaving, setLoginSaving] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [activeView, setActiveView] = useState<View>("dashboard");
  const [theme, setTheme] = useState<Theme>(() =>
    window.localStorage.getItem("trb-theme") === "dark" ? "dark" : "light",
  );
  const [customWallpaper, setCustomWallpaper] = useState<string>(() =>
    window.localStorage.getItem("trb-custom-wallpaper") ?? "",
  );
  const [wallpaperId, setWallpaperId] = useState<string>(() => {
    const saved = window.localStorage.getItem("trb-wallpaper");
    if (saved === "custom" && window.localStorage.getItem("trb-custom-wallpaper")) {
      return "custom";
    }
    if (saved && wallpaperPresets.some((preset) => preset.id === saved)) {
      return saved;
    }
    return defaultWallpaperId;
  });
  const [showWallpaperPicker, setShowWallpaperPicker] = useState(false);
  const [wallpaperError, setWallpaperError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [yearFilter, setYearFilter] = useState("all");
  const [numberFilter, setNumberFilter] = useState("");
  const [prefeituraFilter, setPrefeituraFilter] = useState("");
  const [destinationFilter, setDestinationFilter] = useState("");
  const [registeredAtFilter, setRegisteredAtFilter] = useState("");
  const [periodFilter, setPeriodFilter] = useState<DayPeriod>("all");
  const [messageStartDate, setMessageStartDate] = useState("");
  const [messageEndDate, setMessageEndDate] = useState("");
  const [showExportMessage, setShowExportMessage] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [destinationName, setDestinationName] = useState("");
  const [showDestinationInput, setShowDestinationInput] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [backupSaving, setBackupSaving] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [batchNumbers, setBatchNumbers] = useState("");
  const [batchRegisteredAt, setBatchRegisteredAt] = useState(formatDate(today()));
  const [batchDestinationId, setBatchDestinationId] = useState("");
  const [batchSuccess, setBatchSuccess] = useState("");
  const [gpiConfigured, setGpiConfigured] = useState(false);
  const [autoSyncGpi, setAutoSyncGpi] = useState(true);
  const [syncingGpiIds, setSyncingGpiIds] = useState<string[]>([]);
  const [gpiSyncMessage, setGpiSyncMessage] = useState("");
  const [viewingDetalhamento, setViewingDetalhamento] = useState<ProcessRecord | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    request<{ role: UserRole | null; authEnabled: boolean }>("/api/session")
      .then((session) => {
        setRole(session.role);
        setAuthEnabled(session.authEnabled);
      })
      .catch((cause: unknown) => {
        setLoginError(
          cause instanceof Error
            ? cause.message
            : "Não foi possível verificar o acesso.",
        );
      })
      .finally(() => setSessionChecked(true));
  }, []);

  useEffect(() => {
    if (!role) {
      setLoading(false);
      return;
    }

    setLoading(true);
    request<AppData>("/api/data")
      .then(setData)
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar os processos.",
        );
      })
      .finally(() => setLoading(false));

    request<{ configured: boolean }>("/api/gpi/status")
      .then((status) => setGpiConfigured(status.configured))
      .catch(() => setGpiConfigured(false));
  }, [role]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("trb-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!viewingDetalhamento && !showWallpaperPicker) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setViewingDetalhamento(null);
        setShowWallpaperPicker(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showWallpaperPicker, viewingDetalhamento]);

  const activeWallpaperSrc = useMemo(() => {
    if (wallpaperId === "custom" && customWallpaper) {
      return customWallpaper;
    }
    return (
      wallpaperPresets.find((preset) => preset.id === wallpaperId)?.src ??
      wallpaperPresets[0].src
    );
  }, [customWallpaper, wallpaperId]);

  function selectWallpaper(id: string) {
    setWallpaperError("");
    setWallpaperId(id);
    window.localStorage.setItem("trb-wallpaper", id);
  }

  async function handleWallpaperUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setWallpaperError("");
    if (!file.type.startsWith("image/")) {
      setWallpaperError("Selecione um arquivo de imagem (JPG, PNG, WebP...).");
      return;
    }

    try {
      const dataUrl = await readWallpaperDataUrl(file);
      window.localStorage.setItem("trb-custom-wallpaper", dataUrl);
      window.localStorage.setItem("trb-wallpaper", "custom");
      setCustomWallpaper(dataUrl);
      setWallpaperId("custom");
    } catch (cause) {
      setWallpaperError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar a imagem (tente um arquivo menor).",
      );
    }
  }

  function clearCustomWallpaper() {
    window.localStorage.removeItem("trb-custom-wallpaper");
    setCustomWallpaper("");
    selectWallpaper(defaultWallpaperId);
  }

  const years = useMemo(
    () =>
      Array.from(
        new Set(
          data.records
            .map((record) => record.processNumber.split("/")[1])
            .filter(Boolean),
        ),
      ).sort((left, right) => right.localeCompare(left)),
    [data.records],
  );

  const municipalityNames = useMemo(
    () =>
      Array.from(
        new Set(
          data.records
            .map((record) => record.prefeitura?.trim())
            .filter((name): name is string => Boolean(name)),
        ),
      ).sort((left, right) => left.localeCompare(right, "pt-BR")),
    [data.records],
  );

  const filteredRecords = useMemo(() => {
    const numberSearch = numberFilter.trim().toLocaleLowerCase("pt-BR");
    const prefeituraSearch = prefeituraFilter.trim().toLocaleLowerCase("pt-BR");
    const dateFilterTrimmed = registeredAtFilter.trim();
    const dateFilterIso = toIsoDate(dateFilterTrimmed);
    return data.records
      .filter((record) => {
        const year = record.processNumber.split("/")[1];
        const prefeitura = record.prefeitura?.toLocaleLowerCase("pt-BR") ?? "";
        const matchesDate =
          !dateFilterTrimmed ||
          (dateFilterIso
            ? record.registeredAt === dateFilterIso
            : formatDate(record.registeredAt).startsWith(dateFilterTrimmed));
        return (
          (yearFilter === "all" || year === yearFilter) &&
          (!numberSearch ||
            record.processNumber.toLocaleLowerCase("pt-BR").includes(numberSearch)) &&
          (!prefeituraSearch || prefeitura.includes(prefeituraSearch)) &&
          (!destinationFilter ||
            (destinationFilter === "pending"
              ? !record.destinationId
              : record.destinationId === destinationFilter)) &&
          matchesDate &&
          (periodFilter === "all" ||
            (record.registeredTime !== undefined &&
              (periodFilter === "morning"
                ? record.registeredTime < "12:00"
                : record.registeredTime >= "12:00")))
        );
      })
      .sort((left, right) =>
        right.registeredAt.localeCompare(left.registeredAt) ||
        (right.registeredTime ?? "").localeCompare(left.registeredTime ?? ""),
      );
  }, [
    data.records,
    destinationFilter,
    numberFilter,
    prefeituraFilter,
    periodFilter,
    registeredAtFilter,
    yearFilter,
  ]);

  const messageStartIso = toIsoDate(messageStartDate.trim());
  const messageEndIso = toIsoDate(messageEndDate.trim());
  const invalidMessageDateInput = Boolean(
    (messageStartDate.trim() && !messageStartIso) ||
    (messageEndDate.trim() && !messageEndIso),
  );

  const messageRecords = useMemo(
    () =>
      data.records
        .filter(
          (record) =>
            (!messageStartIso || record.registeredAt >= messageStartIso) &&
            (!messageEndIso || record.registeredAt <= messageEndIso),
        )
        .sort((left, right) =>
          right.registeredAt.localeCompare(left.registeredAt) ||
          (right.registeredTime ?? "").localeCompare(left.registeredTime ?? ""),
        ),
    [data.records, messageEndIso, messageStartIso],
  );

  const exportMessage = useMemo(
    () =>
      messageRecords
        .map((record) => {
          const destination = data.destinations.find(
            (item) => item.id === record.destinationId,
          );
          const destinationName =
            record.destinationId === "cadastro"
              ? "Des. Cadastro"
              : record.destinationId === "relatorios"
                ? "Relatório"
                : destination?.name ?? "Aguardando destino";
          return `${formatProcessNumber(record.processNumber)} - ${destinationName}`;
        })
        .join("\n"),
    [data.destinations, messageRecords],
  );

  useEffect(() => {
    setCopyStatus("");
  }, [exportMessage]);

  const invalidMessageDateRange = Boolean(
    messageStartIso && messageEndIso && messageStartIso > messageEndIso,
  );

  async function copyExportMessage() {
    if (!navigator.clipboard?.writeText) {
      setCopyStatus("Cópia automática indisponível. Selecione e copie o texto abaixo.");
      return;
    }

    try {
      await navigator.clipboard.writeText(exportMessage);
      setCopyStatus("Mensagem copiada. Agora é só colar e encaminhar.");
    } catch {
      setCopyStatus("Não foi possível copiar automaticamente. Selecione e copie o texto abaixo.");
    }
  }

  async function downloadBackup() {
    setBackupSaving(true);
    setError("");

    try {
      const response = await fetch("/api/admin/backup");
      if (!response.ok) {
        const result: unknown = await response.json();
        const message =
          typeof result === "object" &&
          result !== null &&
          "error" in result &&
          typeof result.error === "string"
            ? result.error
            : "Não foi possível baixar o backup.";
        throw new Error(message);
      }

      const backupUrl = window.URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = backupUrl;
      link.download = `processos-backup-${today()}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(backupUrl), 1000);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível baixar o backup.",
      );
    } finally {
      setBackupSaving(false);
    }
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginSaving(true);
    setLoginError("");

    try {
      const session = await request<{ role: UserRole }>("/api/login", {
        method: "POST",
        body: JSON.stringify({ password: loginPassword }),
      });
      setRole(session.role);
      setAuthEnabled(true);
      setLoginPassword("");
    } catch (cause) {
      setLoginError(
        cause instanceof Error ? cause.message : "Não foi possível entrar.",
      );
    } finally {
      setLoginSaving(false);
    }
  }

  async function logout() {
    setError("");

    try {
      await request<{ success: boolean }>("/api/logout", { method: "POST" });
      setData({ records: [], destinations: [] });
      setRole(null);
      setActiveView("dashboard");
      setEditingId(null);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível encerrar a sessão.",
      );
    }
  }

  const canManageRecords = role === "admin";

  const destinationCounts = useMemo(() => {
    const counts = data.destinations.map((destination) => ({
      ...destination,
      count: data.records.filter(
        (record) => record.destinationId === destination.id,
      ).length,
    }));
    const pendingCount = data.records.filter(
      (record) => !record.destinationId,
    ).length;
    if (pendingCount > 0) {
      counts.push({
        id: "pending",
        name: "Aguardando destino",
        count: pendingCount,
      });
    }
    return counts.sort((left, right) => right.count - left.count);
  }, [data.destinations, data.records]);

  const maxDestinationCount = Math.max(
    1,
    ...destinationCounts.map((destination) => destination.count),
  );
  const pendingCount = data.records.filter(
    (record) => !record.destinationId,
  ).length;

  function resetForm() {
    setForm(emptyForm());
    setEditingId(null);
    setError("");
    setShowDestinationInput(false);
    setDestinationName("");
  }

  function openNewRecord() {
    resetForm();
    setBatchMode(false);
    setActiveView("new");
  }

  function cancelEdit() {
    resetForm();
    setActiveView("records");
  }

  async function syncRecordsWithGpi(recordIds?: string[]) {
    const syncKeys = recordIds && recordIds.length > 0 ? recordIds : ["all"];
    setSyncingGpiIds((current) => Array.from(new Set([...current, ...syncKeys])));
    setError("");
    setGpiSyncMessage("Consultando detalhamentos no GPI...");

    try {
      const response = await request<GpiSyncResponse>("/api/gpi/sync", {
        method: "POST",
        body: JSON.stringify(recordIds ? { recordIds } : {}),
      });

      if (response.updated.length > 0) {
        const updatedById = new Map(
          response.updated.map((record) => [record.id, record]),
        );
        setData((current) => ({
          ...current,
          records: current.records.map(
            (record) => updatedById.get(record.id) ?? record,
          ),
        }));
      }

      const foundCount = response.results.filter((r) => r.status === "found").length;
      const notFoundCount = response.results.filter((r) => r.status === "not_found").length;
      const errorCount = response.results.filter((r) => r.status === "error").length;

      if (response.results.length === 1) {
        const single = response.results[0];
        if (single.status === "found") {
          setGpiSyncMessage(
            `GPI: ${formatProcessNumber(single.processNumber)} atualizado (${single.activityType ?? "atividade"}).`,
          );
        } else {
          setGpiSyncMessage(
            `GPI: ${formatProcessNumber(single.processNumber)} — ${single.message ?? "nenhum detalhamento encontrado."}`,
          );
        }
      } else {
        setGpiSyncMessage(
          `Sincronização GPI concluída: ${foundCount} atualizado(s), ${notFoundCount} sem detalhamento alvo${errorCount > 0 ? `, ${errorCount} erro(s)` : ""}.`,
        );
      }
    } catch (cause) {
      setGpiSyncMessage("");
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível sincronizar com o GPI.",
      );
    } finally {
      setSyncingGpiIds((current) =>
        current.filter((key) => !syncKeys.includes(key)),
      );
    }
  }

  async function submitRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");

    try {
      const registeredAt = toIsoDate(form.registeredAt);
      if (!registeredAt) {
        throw new Error("Informe uma data válida no formato DD/MM/AAAA.");
      }

      const url = editingId ? `/api/records/${editingId}` : "/api/records";
      const savedRecord = await request<ProcessRecord>(url, {
        method: editingId ? "PUT" : "POST",
        body: JSON.stringify({
          ...form,
          registeredAt,
          ...(!editingId ? { registeredTime: currentLocalTime() } : {}),
          destinationId: form.destinationId || null,
          prefeitura: form.prefeitura.trim() || null,
          detalhamento: form.detalhamento.trim() || null,
        }),
      });

      setData((current) => ({
        ...current,
        records: editingId
          ? current.records.map((record) =>
              record.id === editingId ? savedRecord : record,
            )
          : [savedRecord, ...current.records],
      }));
      const shouldSyncGpi =
        !editingId &&
        autoSyncGpi &&
        gpiConfigured &&
        (!form.detalhamento.trim() || !form.prefeitura.trim());
      resetForm();
      setActiveView("records");
      if (shouldSyncGpi) {
        void syncRecordsWithGpi([savedRecord.id]);
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar o processo.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function submitBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setBatchSuccess("");

    try {
      const registeredAt = toIsoDate(batchRegisteredAt);
      if (!registeredAt) {
        throw new Error("Informe uma data válida no formato DD/MM/AAAA.");
      }

      const processNumbers = batchNumbers
        .split(/\r?\n/)
        .map((processNumber) => processNumber.trim())
        .filter(Boolean);
      if (processNumbers.length === 0) {
        throw new Error("Informe ao menos um número de processo.");
      }

      const savedRecords = await request<ProcessRecord[]>("/api/records/batch", {
        method: "POST",
        body: JSON.stringify({
          processNumbers,
          registeredAt,
          registeredTime: currentLocalTime(),
          destinationId: batchDestinationId || null,
        }),
      });

      setData((current) => ({
        ...current,
        records: [...savedRecords, ...current.records],
      }));
      setBatchNumbers("");
      setBatchSuccess(
        `${savedRecords.length} ${savedRecords.length === 1 ? "processo cadastrado" : "processos cadastrados"} com sucesso.`,
      );
      if (autoSyncGpi && gpiConfigured && savedRecords.length > 0) {
        void syncRecordsWithGpi(savedRecords.map((record) => record.id));
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível cadastrar os processos em lote.",
      );
    } finally {
      setSaving(false);
    }
  }

  function editRecord(record: ProcessRecord) {
    setForm({
      processNumber: record.processNumber,
      registeredAt: formatDate(record.registeredAt),
      destinationId: record.destinationId ?? "",
      prefeitura: record.prefeitura ?? "",
      detalhamento: record.detalhamento ?? "",
    });
    setEditingId(record.id);
    setBatchMode(false);
    setError("");
    setActiveView("new");
  }

  async function deleteRecord(record: ProcessRecord) {
    if (!window.confirm(`Excluir ${formatProcessNumber(record.processNumber)}?`)) {
      return;
    }
    setError("");

    try {
      await request<{ success: boolean }>(`/api/records/${record.id}`, {
        method: "DELETE",
      });
      setData((current) => ({
        ...current,
        records: current.records.filter((item) => item.id !== record.id),
      }));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível excluir o processo.",
      );
    }
  }

  async function addDestination() {
    setError("");

    try {
      const destination = await request<Destination>("/api/destinations", {
        method: "POST",
        body: JSON.stringify({ name: destinationName }),
      });
      setData((current) => ({
        ...current,
        destinations: [...current.destinations, destination],
      }));
      setForm((current) => ({ ...current, destinationId: destination.id }));
      setDestinationName("");
      setShowDestinationInput(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível cadastrar o destino.",
      );
    }
  }

  const pageContent = {
    dashboard: {
      eyebrow: "VISÃO GERAL",
      title: "Painel",
      description: "Resumo dos processos e da distribuição por destino.",
    },
    records: {
      eyebrow: "CONSULTA",
      title: "Acompanhamento",
      description: canManageRecords
        ? "Pesquise, filtre e atualize seus processos cadastrados."
        : "Pesquise e filtre seus processos cadastrados.",
    },
    message: {
      eyebrow: "ENCAMINHAMENTO",
      title: "Mensagem para encaminhar",
      description: "Gere uma lista de processos e destinos para copiar e enviar.",
    },
    new: {
      eyebrow: editingId ? "ATUALIZAÇÃO" : "NOVO REGISTRO",
      title: editingId ? "Editar processo" : "Novo processo",
      description: editingId
        ? "Atualize os dados ou altere o destino do processo."
        : "Registre o processo e, se desejar, informe a prefeitura e o destino.",
    },
  }[activeView];

  if (!sessionChecked) {
    return (
      <div className="app-shell" data-season={season}>
        <div className="seasonal-scene" aria-hidden="true">
          <img
            key={activeWallpaperSrc}
            className="seasonal-landscape"
            src={activeWallpaperSrc}
            alt=""
          />
          {seasonalParticles.map((particle) => (
            <span className="seasonal-particle" key={particle} />
          ))}
        </div>
        <main className="login-page" aria-live="polite">
          <p>Verificando acesso...</p>
        </main>
      </div>
    );
  }

  if (!role) {
    return (
      <div className="app-shell" data-season={season}>
        <div className="seasonal-scene" aria-hidden="true">
          <img
            key={activeWallpaperSrc}
            className="seasonal-landscape"
            src={activeWallpaperSrc}
            alt=""
          />
          {seasonalParticles.map((particle) => (
            <span className="seasonal-particle" key={particle} />
          ))}
        </div>
        <header className="topbar">
          <div className="christmas-lights" aria-hidden="true">
            {christmasLightBulbs.map((bulb) => (
              <span className="christmas-bulb" key={bulb} />
            ))}
          </div>
          <div className="brand">
            <span className="brand-mark">
              <SantaHat className="santa-hat santa-hat-mini" />
              T
            </span>
            <span>TRB <span className="brand-divider">/</span> Processos</span>
          </div>
        </header>
        <main className="login-page">
          <section className="panel login-panel">
            <SantaHat className="santa-hat santa-hat-menu" />
            <p className="eyebrow">ACESSO RESTRITO</p>
            <h1>Processos de entrada</h1>
            <p className="page-description">
              Informe sua senha para consultar os processos.
            </p>
            {loginError && <div className="alert" role="alert">{loginError}</div>}
            <form className="login-form" onSubmit={submitLogin}>
              <label htmlFor="access-password">Senha de acesso</label>
              <input
                id="access-password"
                type="password"
                autoComplete="current-password"
                required
                value={loginPassword}
                onChange={(event) => setLoginPassword(event.target.value)}
              />
              <button type="submit" className="primary-button" disabled={loginSaving}>
                {loginSaving ? "Entrando..." : "Entrar"}
              </button>
            </form>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell" data-season={season}>
      <div className="seasonal-scene" aria-hidden="true">
        <img
          key={activeWallpaperSrc}
          className="seasonal-landscape"
          src={activeWallpaperSrc}
          alt=""
        />
        {seasonalParticles.map((particle) => (
          <span className="seasonal-particle" key={particle} />
        ))}
      </div>
      <header className="topbar">
        <div className="christmas-lights" aria-hidden="true">
          {christmasLightBulbs.map((bulb) => (
            <span className="christmas-bulb" key={bulb} />
          ))}
        </div>
        <a
          className="brand"
          href="/"
          aria-label="Processos de entrada"
          onClick={(event) => {
            event.preventDefault();
            setActiveView("dashboard");
          }}
        >
          <span className="brand-mark">
            <SantaHat className="santa-hat santa-hat-mini" />
            T
          </span>
          <span>TRB <span className="brand-divider">/</span> Processos</span>
        </a>
        <div className="topbar-actions">
          <time
            className="live-clock"
            dateTime={currentTime.toISOString()}
            aria-label={`Horário local: ${currentTime.toLocaleTimeString("pt-BR")}`}
          >
            <span aria-hidden="true">◷</span>
            {currentTime.toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })}
          </time>
          <button
            type="button"
            className="theme-toggle"
            onClick={() => {
              setWallpaperError("");
              setShowWallpaperPicker(true);
            }}
            aria-label="Escolher imagem de plano de fundo"
          >
            <span aria-hidden="true">🖼</span>
            <span>Fundo</span>
          </button>
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme((current) => current === "light" ? "dark" : "light")}
            aria-label={theme === "light" ? "Ativar tema escuro" : "Ativar tema claro"}
            aria-pressed={theme === "dark"}
          >
            <span aria-hidden="true">{theme === "light" ? "☾" : "☀"}</span>
            <span>{theme === "light" ? "Tema escuro" : "Tema claro"}</span>
          </button>
          <span className="topbar-note">
            <span className="date-dot" />
            {authEnabled ? "Dados persistidos na nuvem" : "Dados salvos neste computador"}
          </span>
          {authEnabled && (
            <>
              <span className="role-badge">
                {canManageRecords ? "Administrador" : "Somente leitura"}
              </span>
              <button
                type="button"
                className="logout-button"
                onClick={() => void logout()}
              >
                Sair
              </button>
            </>
          )}
        </div>
      </header>

      <div className="app-layout">
        <nav className="side-nav" aria-label="Navegação principal">
          <SantaHat className="santa-hat santa-hat-menu" />
          <p className="nav-caption">MENU PRINCIPAL</p>
          <button
            type="button"
            className={`nav-item ${activeView === "dashboard" ? "active" : ""}`}
            aria-current={activeView === "dashboard" ? "page" : undefined}
            onClick={() => setActiveView("dashboard")}
          >
            <span className="nav-icon">▦</span>
            <span>Painel</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeView === "records" ? "active" : ""}`}
            aria-current={activeView === "records" ? "page" : undefined}
            onClick={() => setActiveView("records")}
          >
            <span className="nav-icon">☷</span>
            <span>Acompanhamento</span>
            <span className="nav-count">{data.records.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeView === "message" ? "active" : ""}`}
            aria-current={activeView === "message" ? "page" : undefined}
            onClick={() => setActiveView("message")}
          >
            <span className="nav-icon">✉</span>
            <span>Mensagem</span>
          </button>
          {canManageRecords && (
            <button
              type="button"
              className={`nav-item ${activeView === "new" ? "active" : ""}`}
              aria-current={activeView === "new" ? "page" : undefined}
              onClick={openNewRecord}
            >
              <span className="nav-icon">＋</span>
              <span>Novo processo</span>
            </button>
          )}
          <div className="sidebar-note">
            <span className="sidebar-note-icon">i</span>
            <p>
              {canManageRecords
                ? "Cadastre o processo primeiro e escolha o destino agora ou depois."
                : "Acesso de consulta: alterações desativadas."}
            </p>
          </div>
        </nav>

        <main className="view-main">
          {error && (
            <div className="alert" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="alert-close"
                onClick={() => setError("")}
                aria-label="Fechar aviso"
              >
                ×
              </button>
            </div>
          )}

          <section className="page-heading">
            <div>
              <p className="eyebrow">{pageContent.eyebrow}</p>
              <h1>{pageContent.title}</h1>
              <p className="page-description">{pageContent.description}</p>
            </div>
            {canManageRecords && activeView !== "new" && (
              <button
                type="button"
                className="primary-button page-action"
                onClick={openNewRecord}
              >
                <span>＋</span> Novo processo
              </button>
            )}
          </section>

          {activeView === "dashboard" && (
            <>
              <section className="dashboard-grid" aria-label="Resumo dos processos">
                <article className="summary-card summary-primary">
                  <div className="summary-icon icon-blue">▤</div>
                  <div>
                    <p className="summary-label">Processos cadastrados</p>
                    <strong className="summary-value">{data.records.length}</strong>
                    <span className="summary-caption">Todos os anos</span>
                  </div>
                  <span className="card-accent" />
                </article>
                <article className="summary-card">
                  <div className="summary-icon icon-amber">◷</div>
                  <div>
                    <p className="summary-label">Aguardando destino</p>
                    <strong className="summary-value">{pendingCount}</strong>
                    <span className="summary-caption">Podem ser redirecionados</span>
                  </div>
                </article>
                <article className="summary-card">
                  <div className="summary-icon icon-green">⌂</div>
                  <div>
                    <p className="summary-label">Prefeituras informadas</p>
                    <strong className="summary-value">{municipalityNames.length}</strong>
                    <span className="summary-caption">Identificadas nos registros</span>
                  </div>
                </article>
              </section>

              <section className="panel dashboard-panel">
                <div className="panel-heading chart-heading">
                  <div>
                    <p className="eyebrow">DISTRIBUIÇÃO</p>
                    <h2>Processos por destino</h2>
                  </div>
                  <span className="chart-total">{data.records.length} no total</span>
                </div>
                {loading ? (
                  <p className="table-message">Carregando processos...</p>
                ) : data.records.length === 0 ? (
                  <div className="empty-chart">
                    <span className="empty-chart-icon">▥</span>
                    <p>Cadastre seu primeiro processo para visualizar o resumo.</p>
                  </div>
                ) : (
                  <div
                    className="bar-chart"
                    role="img"
                    aria-label="Gráfico de barras de processos por destino"
                  >
                    {destinationCounts.map((destination, index) => (
                      <div className="bar-column" key={destination.id}>
                        <strong className="bar-value">{destination.count}</strong>
                        <div className="bar-track">
                          <span
                            className={`bar-fill ${getDestinationBarColor(destination, index)}`}
                            style={{
                              height: `${(destination.count / maxDestinationCount) * 100}%`,
                            }}
                          />
                        </div>
                        <span className="bar-label" title={destination.name}>
                          {destination.name}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {activeView === "new" && canManageRecords && (
            <section className="form-page">
              {!editingId && (
                <div className="registration-mode-tabs" role="group" aria-label="Tipo de cadastro">
                  <button
                    type="button"
                    className={`registration-mode-tab ${batchMode ? "" : "active"}`}
                    aria-pressed={!batchMode}
                    onClick={() => {
                      setBatchMode(false);
                      setError("");
                    }}
                  >
                    Individual
                  </button>
                  <button
                    type="button"
                    className={`registration-mode-tab ${batchMode ? "active" : ""}`}
                    aria-pressed={batchMode}
                    onClick={() => {
                      setBatchMode(true);
                      setError("");
                    }}
                  >
                    Em lote
                  </button>
                </div>
              )}
              {!batchMode ? (
                <article className="panel form-panel">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">{editingId ? "DADOS DO PROCESSO" : "CADASTRO"}</p>
                    <h2>{editingId ? "Dados e encaminhamento" : "Informações do processo"}</h2>
                  </div>
                  <span className="panel-heading-icon">＋</span>
                </div>
                <form onSubmit={submitRecord} className="record-form">
                  <div className="form-field">
                    <label htmlFor="process-number">Número do processo</label>
                    <div className="input-with-prefix">
                      <span>SAC Nº</span>
                      <input
                        id="process-number"
                        required
                        inputMode="numeric"
                        pattern="(?:SAC\s*(?:N[º°]\s*)?)?\d+\/\d{4}"
                        placeholder="000123/2026"
                        value={form.processNumber}
                        onChange={(event) =>
                          setForm({ ...form, processNumber: event.target.value })
                        }
                      />
                    </div>
                    <p className="field-hint">Use o formato número/ano.</p>
                  </div>

                  <div className="form-field">
                    <label htmlFor="prefeitura">Prefeitura (opcional)</label>
                    <input
                      id="prefeitura"
                      type="text"
                      list="prefeitura-options"
                      maxLength={150}
                      placeholder="Ex.: Prefeitura Municipal de..."
                      value={form.prefeitura}
                      onChange={(event) =>
                        setForm({ ...form, prefeitura: event.target.value })
                      }
                    />
                    <datalist id="prefeitura-options">
                      {municipalityNames.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                    <p className="field-hint">
                      Você pode selecionar um nome já utilizado ou digitar outro.
                    </p>
                  </div>

                  <div className="form-field">
                    <label htmlFor="registered-at">Data de cadastro (DD/MM/AAAA)</label>
                    <input
                      id="registered-at"
                      type="text"
                      required
                      inputMode="numeric"
                      pattern="\d{2}/\d{2}/\d{4}"
                      maxLength={10}
                      placeholder="DD/MM/AAAA"
                      value={form.registeredAt}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          registeredAt: formatDateInput(event.target.value),
                        })
                      }
                    />
                  </div>

                  <div className="form-field">
                    <div className="label-row">
                      <label htmlFor="destination">Destino do processo (opcional)</label>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() =>
                          setShowDestinationInput((visible) => !visible)
                        }
                      >
                        {showDestinationInput ? "Cancelar" : "+ Novo destino"}
                      </button>
                    </div>
                    <select
                      id="destination"
                      value={form.destinationId}
                      onChange={(event) =>
                        setForm({ ...form, destinationId: event.target.value })
                      }
                    >
                      <option value="">Aguardando definição do destino</option>
                      {data.destinations.map((destination) => (
                        <option key={destination.id} value={destination.id}>
                          {destination.name}
                        </option>
                      ))}
                    </select>

                    {showDestinationInput && (
                      <div className="inline-destination">
                        <input
                          aria-label="Nome do novo destino"
                          placeholder="Nome do destino"
                          required
                          value={destinationName}
                          onChange={(event) => setDestinationName(event.target.value)}
                        />
                        <button
                          type="button"
                          className="small-add-button"
                          onClick={() => void addDestination()}
                        >
                          Adicionar
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="form-field form-field-full">
                    <label htmlFor="detalhamento">Detalhamento (opcional)</label>
                    <textarea
                      id="detalhamento"
                      rows={4}
                      maxLength={10000}
                      placeholder="Detalhamento da atividade (Feedback ou Encaminhar ao Teste e Validação.)"
                      value={form.detalhamento}
                      onChange={(event) =>
                        setForm({ ...form, detalhamento: event.target.value })
                      }
                    />
                  </div>

                  {!editingId && gpiConfigured && (
                    <label className="gpi-checkbox">
                      <input
                        type="checkbox"
                        checked={autoSyncGpi}
                        onChange={(event) => setAutoSyncGpi(event.target.checked)}
                      />
                      <span>
                        Buscar detalhamento e prefeitura automaticamente no GPI ao cadastrar
                      </span>
                    </label>
                  )}

                  <div className="form-actions">
                    {editingId && (
                      <button
                        type="button"
                        className="cancel-button"
                        onClick={cancelEdit}
                      >
                        Cancelar
                      </button>
                    )}
                    <button type="submit" className="primary-button" disabled={saving}>
                      {saving
                        ? "Salvando..."
                        : editingId
                          ? "Salvar alterações"
                          : "Cadastrar processo"}
                    </button>
                  </div>
                </form>
                </article>
              ) : (
                <article className="panel form-panel">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">CADASTRO EM LOTE</p>
                      <h2>Vários processos de uma vez</h2>
                    </div>
                    <span className="panel-heading-icon">≡</span>
                  </div>
                  <form onSubmit={submitBatch} className="record-form">
                    <div className="form-field batch-numbers-field">
                      <label htmlFor="batch-process-numbers">Números dos processos</label>
                      <textarea
                        id="batch-process-numbers"
                        required
                        rows={7}
                        placeholder={"SAC Nº 000123/2026 - Cidade Exemplo\nSAC Nº 000456/2026 - Município Modelo"}
                        value={batchNumbers}
                        onChange={(event) => {
                          setBatchNumbers(event.target.value);
                          setBatchSuccess("");
                        }}
                      />
                      <p className="field-hint">
                        Cole uma mensagem recebida ou informe um processo por linha. O sistema extrai o número e, quando informado após o hífen, salva a prefeitura. Linhas vazias serão ignoradas.
                      </p>
                    </div>

                    <div className="form-field">
                      <label htmlFor="batch-registered-at">Data de cadastro (DD/MM/AAAA)</label>
                      <input
                        id="batch-registered-at"
                        type="text"
                        required
                        inputMode="numeric"
                        pattern="\d{2}/\d{2}/\d{4}"
                        maxLength={10}
                        placeholder="DD/MM/AAAA"
                        value={batchRegisteredAt}
                        onChange={(event) => {
                          setBatchRegisteredAt(formatDateInput(event.target.value));
                          setBatchSuccess("");
                        }}
                      />
                    </div>

                    <div className="form-field">
                      <label htmlFor="batch-destination">Destino comum (opcional)</label>
                      <select
                        id="batch-destination"
                        value={batchDestinationId}
                        onChange={(event) => {
                          setBatchDestinationId(event.target.value);
                          setBatchSuccess("");
                        }}
                      >
                        <option value="">Aguardando definição do destino</option>
                        {data.destinations.map((destination) => (
                          <option key={destination.id} value={destination.id}>
                            {destination.name}
                          </option>
                        ))}
                      </select>
                      <p className="field-hint">
                        O destino selecionado será aplicado a todos os processos do lote.
                      </p>
                    </div>

                    {gpiConfigured && (
                      <label className="gpi-checkbox">
                        <input
                          type="checkbox"
                          checked={autoSyncGpi}
                          onChange={(event) => setAutoSyncGpi(event.target.checked)}
                        />
                        <span>
                          Buscar detalhamentos e prefeituras automaticamente no GPI após cadastrar o lote
                        </span>
                      </label>
                    )}

                    <div className="form-actions">
                      <button type="submit" className="primary-button" disabled={saving}>
                        {saving ? "Cadastrando..." : "Cadastrar processos"}
                      </button>
                    </div>
                  </form>
                  {batchSuccess && <p className="batch-success" role="status">{batchSuccess}</p>}
                </article>
              )}
            </section>
          )}

          {activeView === "message" && (
            <section className="panel message-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">FILTRO OPCIONAL</p>
                  <h2>Data de cadastro</h2>
                </div>
                <span className="chart-total">Período</span>
              </div>
              <div className="message-date-filters">
                <label className="message-date-control">
                  <span>De (DD/MM/AAAA)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    placeholder="DD/MM/AAAA"
                    aria-label="Data inicial de cadastro"
                    value={messageStartDate}
                    onChange={(event) => {
                      setMessageStartDate(formatDateInput(event.target.value));
                      setShowExportMessage(false);
                    }}
                  />
                </label>
                <label className="message-date-control">
                  <span>Até (DD/MM/AAAA)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    placeholder="DD/MM/AAAA"
                    aria-label="Data final de cadastro"
                    value={messageEndDate}
                    onChange={(event) => {
                      setMessageEndDate(formatDateInput(event.target.value));
                      setShowExportMessage(false);
                    }}
                  />
                </label>
              </div>
              {invalidMessageDateInput && (
                <p className="message-filter-error" role="alert">
                  Informe as datas completas no formato DD/MM/AAAA.
                </p>
              )}
              {invalidMessageDateRange && (
                <p className="message-filter-error" role="alert">
                  A data inicial deve ser anterior ou igual à data final.
                </p>
              )}
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  setShowExportMessage(true);
                  setCopyStatus("");
                }}
                disabled={loading || invalidMessageDateInput || invalidMessageDateRange}
              >
                Gerar mensagem
              </button>

              {showExportMessage && (
                <section className="export-message" aria-label="Mensagem para encaminhar">
                  {messageRecords.length > 0 ? (
                    <>
                      <div className="export-message-heading">
                        <label htmlFor="export-message-text">
                          Mensagem pronta para encaminhar
                        </label>
                        <button
                          type="button"
                          className="export-button"
                          onClick={() => void copyExportMessage()}
                        >
                          Copiar mensagem
                        </button>
                      </div>
                      <textarea
                        id="export-message-text"
                        readOnly
                        rows={Math.min(Math.max(messageRecords.length, 2), 8)}
                        value={exportMessage}
                        onFocus={(event) => event.currentTarget.select()}
                      />
                      {copyStatus && <p role="status">{copyStatus}</p>}
                    </>
                  ) : (
                    <p role="status">Nenhum processo encontrado no período selecionado.</p>
                  )}
                </section>
              )}
            </section>
          )}

          {activeView === "records" && (
            <>
              <section className="record-summary">
                <div>
                  <strong>{filteredRecords.length}</strong>
                  <span>processos encontrados</span>
                </div>
                <div>
                  <strong>{pendingCount}</strong>
                  <span>aguardando destino</span>
                </div>
                <p>Ordenados por data, mais recentes primeiro</p>
              </section>

              <section className="panel records-panel">
                <div className="records-heading">
                  <div>
                    <p className="eyebrow">LISTA DE PROCESSOS</p>
                    <h2>Registros</h2>
                  </div>
                  <div className="records-actions">
                    {canManageRecords && (
                      <button
                        type="button"
                        className="clear-filters gpi-sync-button"
                        disabled={
                          !gpiConfigured ||
                          syncingGpiIds.length > 0 ||
                          filteredRecords.length === 0
                        }
                        title={
                          gpiConfigured
                            ? "Buscar detalhamentos no GPI para os processos filtrados"
                            : "Configure GPI_URL, GPI_USERNAME e GPI_PASSWORD no .env para habilitar"
                        }
                        onClick={() =>
                          void syncRecordsWithGpi(
                            filteredRecords.map((record) => record.id),
                          )
                        }
                      >
                        {syncingGpiIds.length > 0
                          ? "Sincronizando GPI..."
                          : "Sincronizar GPI"}
                      </button>
                    )}
                    {canManageRecords && (
                      <button
                        type="button"
                        className="clear-filters"
                        disabled={backupSaving}
                        onClick={() => void downloadBackup()}
                      >
                        {backupSaving ? "Preparando backup..." : "Baixar backup JSON"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="clear-filters"
                      onClick={() => {
                        setNumberFilter("");
                        setPrefeituraFilter("");
                        setDestinationFilter("");
                        setRegisteredAtFilter("");
                        setPeriodFilter("all");
                        setYearFilter("all");
                      }}
                    >
                      Limpar filtros
                    </button>
                  </div>
                </div>

                <div className="filters">
                  <label className="search-control">
                    <span className="search-icon" aria-hidden="true">⌕</span>
                    <input
                      type="search"
                      placeholder="Número do processo"
                      aria-label="Buscar por número do processo"
                      value={numberFilter}
                      onChange={(event) => setNumberFilter(event.target.value)}
                    />
                  </label>
                  <label className="search-control municipality-filter">
                    <span className="search-icon" aria-hidden="true">⌕</span>
                    <input
                      type="search"
                      placeholder="Prefeitura"
                      aria-label="Filtrar por prefeitura"
                      value={prefeituraFilter}
                      onChange={(event) => setPrefeituraFilter(event.target.value)}
                    />
                  </label>
                  <label className="year-control">
                    <span>Ano</span>
                    <select
                      value={yearFilter}
                      onChange={(event) => setYearFilter(event.target.value)}
                    >
                      <option value="all">Todos</option>
                      {years.map((year) => (
                        <option key={year} value={year}>{year}</option>
                      ))}
                    </select>
                  </label>
                  <label className="year-control destination-filter">
                    <span>Destino</span>
                    <select
                      aria-label="Filtrar por destino"
                      value={destinationFilter}
                      onChange={(event) => setDestinationFilter(event.target.value)}
                    >
                      <option value="">Todos</option>
                      {data.destinations.map((destination) => (
                        <option key={destination.id} value={destination.id}>
                          {destination.name}
                        </option>
                      ))}
                      <option value="pending">Aguardando destino</option>
                    </select>
                  </label>
                  <label className="year-control date-control">
                    <span>Data</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={10}
                      placeholder="DD/MM/AAAA"
                      aria-label="Filtrar por data de cadastro"
                      value={registeredAtFilter}
                      onChange={(event) =>
                        setRegisteredAtFilter(formatDateInput(event.target.value))
                      }
                    />
                  </label>
                  <label className="year-control period-filter">
                    <span>Período</span>
                    <select
                      aria-label="Filtrar por período de cadastro"
                      value={periodFilter}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        if (
                          value === "all" ||
                          value === "morning" ||
                          value === "afternoon"
                        ) {
                          setPeriodFilter(value);
                        }
                      }}
                    >
                      <option value="all">Todos</option>
                      <option value="morning">Manhã (até 11:59)</option>
                      <option value="afternoon">Tarde (a partir de 12:00)</option>
                    </select>
                  </label>
                </div>
                <p className="period-filter-note">
                  Registros antigos sem horário aparecem apenas em “Todos”.
                </p>

                {gpiSyncMessage && (
                  <p className="gpi-sync-banner" role="status">
                    {gpiSyncMessage}
                  </p>
                )}

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Número do processo</th>
                        <th>Prefeitura</th>
                        <th>Cadastro</th>
                        <th>Destino</th>
                        <th>Detalhamento</th>
                        {canManageRecords && <th><span className="sr-only">Ações</span></th>}
                      </tr>
                    </thead>
                    <tbody>
                      {loading ? (
                        <tr>
                          <td className="table-message" colSpan={canManageRecords ? 6 : 5}>
                            Carregando processos...
                          </td>
                        </tr>
                      ) : filteredRecords.length === 0 ? (
                        <tr>
                          <td className="table-message" colSpan={canManageRecords ? 6 : 5}>
                            {data.records.length === 0
                              ? canManageRecords
                                ? "Nenhum processo cadastrado. Clique em Novo processo para começar."
                                : "Nenhum processo cadastrado."
                              : "Nenhum processo encontrado com esses filtros."}
                          </td>
                        </tr>
                      ) : (
                        filteredRecords.map((record) => {
                          const destination = data.destinations.find(
                            (item) => item.id === record.destinationId,
                          );
                          const isRowSyncing =
                            syncingGpiIds.includes("all") ||
                            syncingGpiIds.includes(record.id);
                          return (
                            <tr key={record.id}>
                              <td>
                                <span className="process-badge">
                                  {formatProcessNumber(record.processNumber)}
                                </span>
                              </td>
                              <td>
                                {record.prefeitura ? (
                                  <span className="municipality-name">{record.prefeitura}</span>
                                ) : (
                                  <span className="muted-cell">Não informada</span>
                                )}
                              </td>
                              <td className="date-cell">
                                {formatDate(record.registeredAt)}
                                <span className={`date-time${record.registeredTime ? "" : " muted-cell"}`}>
                                  {record.registeredTime ?? "Horário não registrado"}
                                </span>
                              </td>
                              <td>
                                {destination ? (
                                  <span className="destination-cell">
                                    <span className="destination-dot" />
                                    {destination.name}
                                  </span>
                                ) : (
                                  <span className="destination-cell pending-destination">
                                    <span className="destination-dot" />
                                    Aguardando destino
                                  </span>
                                )}
                              </td>
                              <td className="detalhamento-cell">
                                {record.detalhamento ? (
                                  <div className="detalhamento-preview-wrap">
                                    <p
                                      className="detalhamento-preview"
                                      title={record.detalhamento}
                                    >
                                      {record.detalhamento}
                                    </p>
                                    <button
                                      type="button"
                                      className="text-button detalhamento-more"
                                      onClick={() => setViewingDetalhamento(record)}
                                    >
                                      Ver completo
                                    </button>
                                  </div>
                                ) : (
                                  <span className="muted-cell">Sem detalhamento</span>
                                )}
                              </td>
                              {canManageRecords && (
                                <td>
                                  <div className="row-actions">
                                    {gpiConfigured && (
                                      <button
                                        type="button"
                                        className="redirect-action"
                                        disabled={syncingGpiIds.length > 0}
                                        onClick={() =>
                                          void syncRecordsWithGpi([record.id])
                                        }
                                        aria-label={`Buscar detalhamento no GPI para ${formatProcessNumber(record.processNumber)}`}
                                      >
                                        {isRowSyncing ? "Buscando..." : "GPI"}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="redirect-action"
                                      onClick={() => editRecord(record)}
                                      aria-label={`${record.destinationId ? "Editar" : "Redirecionar"} ${formatProcessNumber(record.processNumber)}`}
                                    >
                                      {record.destinationId ? "Editar" : "Redirecionar"}
                                    </button>
                                    <button
                                      type="button"
                                      className="delete-action"
                                      onClick={() => void deleteRecord(record)}
                                      aria-label={`Excluir ${formatProcessNumber(record.processNumber)}`}
                                    >
                                      Excluir
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          <footer className="page-footer">
            TRB · Gerenciador de processos de entrada
          </footer>
        </main>
      </div>
      {viewingDetalhamento &&
        createPortal(
          <div
            className="detalhamento-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`Detalhamento de ${formatProcessNumber(viewingDetalhamento.processNumber)}`}
            onClick={() => setViewingDetalhamento(null)}
          >
            <div
              className="detalhamento-modal"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="detalhamento-modal-header">
                <div>
                  <p className="eyebrow">DETALHAMENTO DO PROCESSO</p>
                  <h3>{formatProcessNumber(viewingDetalhamento.processNumber)}</h3>
                </div>
                <button
                  type="button"
                  className="clear-filters"
                  onClick={() => setViewingDetalhamento(null)}
                >
                  Fechar
                </button>
              </div>
              <pre className="detalhamento-modal-body">
                {viewingDetalhamento.detalhamento}
              </pre>
            </div>
          </div>,
          document.body,
        )}
      {showWallpaperPicker &&
        createPortal(
          <div
            className="detalhamento-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Escolher plano de fundo"
            onClick={() => setShowWallpaperPicker(false)}
          >
            <div
              className="detalhamento-modal wallpaper-modal"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="detalhamento-modal-header">
                <div>
                  <p className="eyebrow">PERSONALIZAÇÃO</p>
                  <h3>Plano de fundo</h3>
                </div>
                <button
                  type="button"
                  className="clear-filters"
                  onClick={() => setShowWallpaperPicker(false)}
                >
                  Fechar
                </button>
              </div>
              {wallpaperError && (
                <div className="alert" role="alert">
                  <span>{wallpaperError}</span>
                </div>
              )}
              <div className="wallpaper-grid">
                {wallpaperPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`wallpaper-option${wallpaperId === preset.id ? " active" : ""}`}
                    onClick={() => selectWallpaper(preset.id)}
                  >
                    <img src={preset.src} alt="" />
                    <span>{preset.label}</span>
                  </button>
                ))}
                {customWallpaper && (
                  <button
                    type="button"
                    className={`wallpaper-option${wallpaperId === "custom" ? " active" : ""}`}
                    onClick={() => selectWallpaper("custom")}
                  >
                    <img src={customWallpaper} alt="" />
                    <span>Minha imagem</span>
                  </button>
                )}
              </div>
              <div className="wallpaper-actions">
                <label className="primary-button wallpaper-upload-button">
                  <span>Enviar imagem do computador</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(event) => void handleWallpaperUpload(event)}
                  />
                </label>
                {customWallpaper && (
                  <button
                    type="button"
                    className="cancel-button"
                    onClick={clearCustomWallpaper}
                  >
                    Remover imagem enviada
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export default App;
