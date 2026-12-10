import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getDatabase, type Reference } from "firebase-admin/database";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import {
  fetchProcessesDetalhamento,
  hasGpiCredentials,
  type GpiFetchResult,
} from "./gpi.js";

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

type UserRole = "admin" | "viewer";

type Session = {
  role: UserRole;
  expiresAt: number;
};

type LoginAttempt = {
  count: number;
  windowStartedAt: number;
  blockedUntil: number;
};

class HttpError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

const dataPath = resolve(process.env.DATA_FILE ?? resolve(process.cwd(), "data.json"));
const staticDirectory = resolve(process.cwd(), "dist");
const storageProvider = process.env.STORAGE_PROVIDER ?? "file";
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "127.0.0.1";
const adminPassword = process.env.ADMIN_PASSWORD;
const viewerPassword = process.env.VIEWER_PASSWORD;
const isProduction =
  process.env.NODE_ENV === "production" || host === "0.0.0.0";
const localAuthBypass =
  !isProduction && !adminPassword && !viewerPassword;
const sessionCookieName = "trb_session";
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const sessions = new Map<string, Session>();
const loginAttempts = new Map<string, LoginAttempt>();
const loginAttemptWindowMs = 15 * 60 * 1000;
const maxLoginAttempts = 10;
let firebaseDataRef: Reference | undefined;
const defaultDestinations: Destination[] = [
  { id: "divida-calculo", name: "Dívida/calculo" },
  { id: "cadastro", name: "Cadastro" },
  { id: "fiscalizacao", name: "Fiscalizacao" },
  { id: "nfse-bancario", name: "NFS-e e Bancário" },
  { id: "relatorios", name: "Relatórios" },
  { id: "migracao", name: "Migração" },
  { id: "indeferido", name: "Indeferido" },
  { id: "feedback", name: "Feedback" },
];
const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
let mutationQueue: Promise<void> = Promise.resolve();

function parseAppData(data: unknown): AppData {
  if (
    typeof data !== "object" ||
    data === null ||
    !("records" in data) ||
    !Array.isArray(data.records) ||
    !("destinations" in data) ||
    !Array.isArray(data.destinations)
  ) {
    throw new Error("O arquivo data.json não possui uma estrutura válida.");
  }

  return data as AppData;
}

async function loadFileData(): Promise<AppData> {
  const contents = await readFile(dataPath, "utf8");
  return parseAppData(JSON.parse(contents));
}

async function loadData(): Promise<AppData> {
  if (firebaseDataRef) {
    const snapshot = await firebaseDataRef.get();
    return parseAppData(snapshot.val());
  }
  return loadFileData();
}

function saveData(data: AppData): Promise<void> {
  if (firebaseDataRef) {
    return firebaseDataRef.set(data);
  }

  const temporaryPath = `${dataPath}.${process.pid}.tmp`;
  return writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, "utf8")
    .then(() => rename(temporaryPath, dataPath));
}

async function mutateData<T>(mutator: (data: AppData) => T): Promise<T> {
  if (!firebaseDataRef) {
    const data = await loadFileData();
    const result = mutator(data);
    await saveData(data);
    return result;
  }

  let result: { value: T } | undefined;
  let mutationError: unknown;
  const transaction = await firebaseDataRef.transaction((current: unknown) => {
    result = undefined;
    mutationError = undefined;

    try {
      const data = parseAppData(current);
      const value = mutator(data);
      result = { value };
      return data;
    } catch (cause) {
      mutationError = cause;
      return undefined;
    }
  });

  if (!transaction.committed) {
    if (mutationError) {
      throw mutationError;
    }
    throw new Error("A alteração foi cancelada pelo Firebase.");
  }
  if (!result) {
    throw new Error("O Firebase confirmou a alteração sem retornar o resultado.");
  }
  return result.value;
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

async function ensureFeedbackDestination(): Promise<void> {
  const data = await loadData();
  if (
    data.destinations.some(
      (destination) =>
        destination.id === "feedback" ||
        destination.name.toLocaleLowerCase("pt-BR") === "feedback",
    )
  ) {
    return;
  }

  await mutateData((currentData) => {
    if (
      !currentData.destinations.some(
        (destination) =>
          destination.id === "feedback" ||
          destination.name.toLocaleLowerCase("pt-BR") === "feedback",
      )
    ) {
      currentData.destinations.push({ id: "feedback", name: "Feedback" });
    }
  });
}

async function ensureDataFile(): Promise<void> {
  try {
    await readFile(dataPath);
    return;
  } catch (cause) {
    if (!hasErrorCode(cause, "ENOENT")) {
      throw cause;
    }
  }

  const initialContents = `${JSON.stringify(
    { records: [], destinations: defaultDestinations },
    null,
    2,
  )}\n`;
  await writeFile(dataPath, initialContents, "utf8");
}

function configureStorage(): void {
  if (storageProvider === "file") {
    return;
  }
  if (storageProvider !== "firebase") {
    throw new Error("STORAGE_PROVIDER deve ser 'file' ou 'firebase'.");
  }

  const databaseUrl = process.env.FIREBASE_DATABASE_URL;
  const serviceAccountContents = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!databaseUrl || !serviceAccountContents) {
    throw new Error(
      "Configure FIREBASE_DATABASE_URL e FIREBASE_SERVICE_ACCOUNT para usar o Firebase.",
    );
  }

  let credentials: unknown;
  try {
    credentials = JSON.parse(serviceAccountContents);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT deve conter um JSON válido.");
  }
  if (
    typeof credentials !== "object" ||
    credentials === null ||
    !("project_id" in credentials) ||
    typeof credentials.project_id !== "string" ||
    !("client_email" in credentials) ||
    typeof credentials.client_email !== "string" ||
    !("private_key" in credentials) ||
    typeof credentials.private_key !== "string"
  ) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT não contém as credenciais necessárias.",
    );
  }

  const serviceAccount: ServiceAccount = {
    projectId: credentials.project_id,
    clientEmail: credentials.client_email,
    privateKey: credentials.private_key,
  };
  const app = initializeApp({
    credential: cert(serviceAccount),
    databaseURL: databaseUrl,
  });
  firebaseDataRef = getDatabase(app).ref("appData");
}

async function initializeDataStore(): Promise<void> {
  if (!firebaseDataRef) {
    await mkdir(dirname(dataPath), { recursive: true });
    await ensureDataFile();
    await loadData();
    await ensureFeedbackDestination();
    return;
  }

  const snapshot = await firebaseDataRef.get();
  if (snapshot.exists()) {
    parseAppData(snapshot.val());
    await ensureFeedbackDestination();
    return;
  }

  let initialData: AppData;
  try {
    initialData = await loadFileData();
    console.info(`Importando ${initialData.records.length} registros locais para o Firebase.`);
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) {
      throw error;
    }
    initialData = { records: [], destinations: defaultDestinations };
  }

  const initialization = await firebaseDataRef.transaction((current: unknown) =>
    current === null ? initialData : undefined,
  );
  if (!initialization.committed) {
    parseAppData(initialization.snapshot.val());
  }
  await ensureFeedbackDestination();
}

function getSessionToken(request: IncomingMessage): string | null {
  const cookiePrefix = `${sessionCookieName}=`;
  const cookie = request.headers.cookie
    ?.split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(cookiePrefix));
  return cookie ? cookie.slice(cookiePrefix.length) : null;
}

function getSessionRole(request: IncomingMessage): UserRole | null {
  if (localAuthBypass) {
    return "admin";
  }

  const token = getSessionToken(request);
  if (!token) {
    return null;
  }

  const session = sessions.get(token);
  if (!session) {
    return null;
  }
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }

  return session.role;
}

function getLoginAddress(request: IncomingMessage): string {
  const forwardedFor = request.headers["x-forwarded-for"];
  const forwardedAddress =
    typeof forwardedFor === "string"
      ? forwardedFor.split(",").map((address) => address.trim()).at(-1)
      : undefined;
  return forwardedAddress || request.socket.remoteAddress || "unknown";
}

function assertLoginAllowed(request: IncomingMessage): string {
  const address = getLoginAddress(request);
  const now = Date.now();
  for (const [attemptAddress, attempt] of loginAttempts) {
    if (
      attempt.blockedUntil <= now &&
      now - attempt.windowStartedAt >= loginAttemptWindowMs
    ) {
      loginAttempts.delete(attemptAddress);
    }
  }

  const attempt = loginAttempts.get(address);
  if (attempt && attempt.blockedUntil > now) {
    throw new HttpError("Muitas tentativas. Aguarde 15 minutos para tentar novamente.", 429);
  }
  if (attempt && now - attempt.windowStartedAt >= loginAttemptWindowMs) {
    loginAttempts.delete(address);
  }
  return address;
}

function recordFailedLogin(address: string): void {
  const now = Date.now();
  const current = loginAttempts.get(address);
  const attempt =
    current && now - current.windowStartedAt < loginAttemptWindowMs
      ? current
      : { count: 0, windowStartedAt: now, blockedUntil: 0 };
  attempt.count += 1;
  if (attempt.count >= maxLoginAttempts) {
    attempt.blockedUntil = now + loginAttemptWindowMs;
  }
  loginAttempts.set(address, attempt);
}

function passwordMatches(password: string, configuredPassword: string): boolean {
  const candidateHash = createHash("sha256").update(password).digest();
  const configuredHash = createHash("sha256").update(configuredPassword).digest();
  return timingSafeEqual(candidateHash, configuredHash);
}

async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<void> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError("O endereço solicitado é inválido.", 400);
  }

  const relativePath = pathname.replace(/^[/\\]+/, "") || "index.html";
  let filePath = resolve(staticDirectory, relativePath);
  if (
    filePath !== staticDirectory &&
    !filePath.startsWith(`${staticDirectory}${sep}`)
  ) {
    throw new HttpError("Arquivo não encontrado.", 404);
  }

  let contents: Buffer;
  try {
    contents = await readFile(filePath);
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT") && !extname(relativePath)) {
      filePath = resolve(staticDirectory, "index.html");
      contents = await readFile(filePath);
    } else if (hasErrorCode(cause, "ENOENT") || hasErrorCode(cause, "EISDIR")) {
      throw new HttpError("Arquivo não encontrado.", 404);
    } else {
      throw cause;
    }
  }

  response.writeHead(200, {
    "content-type": contentTypes[extname(filePath)] ?? "application/octet-stream",
    "cache-control":
      extname(filePath) === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
    "content-length": String(contents.length),
  });
  response.end(request.method === "HEAD" ? undefined : contents);
}

async function readRequestBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) {
      throw new HttpError("O corpo da solicitação excede o limite permitido.", 413);
    }
    chunks.push(Buffer.from(chunk));
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError("O conteúdo enviado não é um JSON válido.", 400);
  }
}

function requireObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError("Os dados enviados são inválidos.", 400);
  }
  return value as Record<string, unknown>;
}

function normalizeProcessNumber(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError("Informe o número do processo.", 400);
  }

  const match = value.trim().match(/^(?:SAC\s*(?:N[º°]\s*)?)?(\d+)\/(\d{4})$/i);
  if (!match) {
    throw new HttpError("Use o formato número/ano, por exemplo 000123/2026.", 400);
  }

  return `${match[1]}/${match[2]}`;
}

function parseBatchProcessLine(
  value: unknown,
  lineNumber: number,
): { processNumber: string; prefeitura: string | null } {
  const match =
    typeof value === "string"
      ? value.trim().match(
          /^(?:SAC\s*(?:N[º°]\s*)?)?(\d+)\/(\d{4})(?:\s*[-–—]\s*(.*))?$/i,
        )
      : null;
  if (!match) {
    throw new HttpError(
      `Linha ${lineNumber}: use o formato 000123/2026 ou SAC Nº 000123/2026 - Prefeitura.`,
      400,
    );
  }

  return {
    processNumber: `${match[1]}/${match[2]}`,
    prefeitura: requirePrefeitura(match[3] ?? null),
  };
}

function requireDate(value: unknown): string {
  const match = typeof value === "string" ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  const date = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    : null;
  if (
    !match ||
    !date ||
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() !== Number(match[2]) - 1 ||
    date.getUTCDate() !== Number(match[3])
  ) {
    throw new HttpError("Informe uma data de cadastro válida.", 400);
  }
  return match[0];
}

function requireTime(value: unknown): string {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new HttpError("Informe um horário válido no formato HH:MM.", 400);
  }
  return value;
}

function requireDestination(
  data: AppData,
  value: unknown,
): string | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (
    typeof value !== "string" ||
    !data.destinations.some((destination) => destination.id === value)
  ) {
    throw new HttpError("Selecione um destino válido.", 400);
  }
  return value;
}

function requirePrefeitura(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new HttpError("O nome da prefeitura deve ser um texto.", 400);
  }

  const prefeitura = value.trim();
  if (prefeitura.length > 150) {
    throw new HttpError("O nome da prefeitura deve ter até 150 caracteres.", 400);
  }
  return prefeitura || null;
}

function requireDetalhamento(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new HttpError("O detalhamento deve ser um texto.", 400);
  }

  const detalhamento = value.trim();
  if (detalhamento.length > 10_000) {
    throw new HttpError("O detalhamento deve ter até 10.000 caracteres.", 400);
  }
  return detalhamento || null;
}

function ensureUniqueProcessNumber(
  data: AppData,
  processNumber: string,
  excludingId?: string,
): void {
  if (
    data.records.some(
      (record) =>
        record.id !== excludingId && record.processNumber === processNumber,
    )
  ) {
    throw new HttpError("Este processo já está cadastrado.", 409);
  }
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const { method } = request;

  if (method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { status: "ok" });
    return;
  }

  if (method === "GET" && url.pathname === "/api/session") {
    sendJson(response, 200, {
      role: getSessionRole(request),
      authEnabled: !localAuthBypass,
    });
    return;
  }

  if (method === "POST" && url.pathname === "/api/login") {
    if (localAuthBypass) {
      sendJson(response, 200, { role: "admin" });
      return;
    }

    const loginAddress = assertLoginAllowed(request);
    const body = requireObject(await readRequestBody(request));
    if (
      typeof body.password !== "string" ||
      body.password.length === 0 ||
      body.password.length > 1024
    ) {
      throw new HttpError("Informe uma senha válida.", 400);
    }
    if (!adminPassword || !viewerPassword) {
      throw new Error("As senhas de acesso não foram configuradas.");
    }

    const isAdmin = passwordMatches(body.password, adminPassword);
    const isViewer = passwordMatches(body.password, viewerPassword);
    const role = isAdmin ? "admin" : isViewer ? "viewer" : null;
    if (!role) {
      recordFailedLogin(loginAddress);
      throw new HttpError("Senha incorreta.", 401);
    }

    loginAttempts.delete(loginAddress);
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, {
      role,
      expiresAt: Date.now() + sessionLifetimeMs,
    });
    const secureCookie = isProduction ? "; Secure" : "";
    sendJson(
      response,
      200,
      { role },
      {
        "set-cookie": `${sessionCookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeMs / 1000}${secureCookie}`,
      },
    );
    return;
  }

  if (method === "POST" && url.pathname === "/api/logout") {
    const token = getSessionToken(request);
    if (token) {
      sessions.delete(token);
    }
    const secureCookie = isProduction ? "; Secure" : "";
    sendJson(
      response,
      200,
      { success: true },
      {
        "set-cookie": `${sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookie}`,
      },
    );
    return;
  }

  const isApiPath = url.pathname === "/api" || url.pathname.startsWith("/api/");
  if (!isApiPath) {
    if (method === "GET" || method === "HEAD") {
      await serveStatic(request, response, url);
      return;
    }
    throw new HttpError("Rota não encontrada.", 404);
  }

  const role = getSessionRole(request);
  if (!role) {
    sendJson(response, 401, { error: "Faça login para acessar os dados." });
    return;
  }
  if (method !== "GET" && method !== "HEAD" && role !== "admin") {
    sendJson(response, 403, { error: "Acesso somente para consulta." });
    return;
  }

  if (method === "GET" && url.pathname === "/api/data") {
    sendJson(response, 200, await loadData());
    return;
  }

  if (method === "GET" && url.pathname === "/api/gpi/status") {
    sendJson(response, 200, { configured: await hasGpiCredentials() });
    return;
  }

  if (method === "POST" && url.pathname === "/api/gpi/sync") {
    const body = requireObject(await readRequestBody(request));
    let targetIds: Set<string> | null = null;
    if (body.recordIds !== undefined) {
      if (
        !Array.isArray(body.recordIds) ||
        body.recordIds.some((item) => typeof item !== "string")
      ) {
        throw new HttpError("Informe uma lista válida de processos para sincronizar.", 400);
      }
      if (body.recordIds.length > 0) {
        targetIds = new Set(body.recordIds);
      }
    }

    const snapshot = await loadData();
    const targetRecords = targetIds
      ? snapshot.records.filter((record) => targetIds.has(record.id))
      : snapshot.records;

    if (targetRecords.length === 0) {
      sendJson(response, 200, { updated: [], results: [] });
      return;
    }

    let fetchResults: GpiFetchResult[];
    try {
      fetchResults = await fetchProcessesDetalhamento(
        targetRecords.map((record) => record.processNumber),
      );
    } catch (cause: unknown) {
      throw new HttpError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível consultar o GPI.",
        502,
      );
    }

    const resultByNumber = new Map(
      fetchResults.map((item) => [item.processNumber, item]),
    );
    const updatedRecords = await mutateData((data) => {
      const changed: ProcessRecord[] = [];
      for (const record of data.records) {
        if (targetIds && !targetIds.has(record.id)) {
          continue;
        }
        const match = resultByNumber.get(record.processNumber);
        let didChange = false;
        if (match?.status === "found" && match.detalhamento) {
          record.detalhamento = match.detalhamento;
          didChange = true;
        }
        if (match?.prefeitura && !record.prefeitura) {
          record.prefeitura = match.prefeitura;
          didChange = true;
        }
        if (didChange) {
          changed.push(record);
        }
      }
      return changed;
    });

    sendJson(response, 200, {
      updated: updatedRecords,
      results: targetRecords.map((record) => {
        const result = resultByNumber.get(record.processNumber);
        return {
          id: record.id,
          processNumber: record.processNumber,
          status: result?.status ?? "error",
          detalhamento: result?.detalhamento ?? null,
          prefeitura: result?.prefeitura ?? null,
          activityType: result?.activityType,
          message: result?.message,
        };
      }),
    });
    return;
  }

  if (method === "GET" && url.pathname === "/api/admin/backup") {
    if (role !== "admin") {
      sendJson(response, 403, { error: "Somente administradores podem baixar o backup." });
      return;
    }

    const backup = await loadData();
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="processos-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
    });
    response.end(`${JSON.stringify(backup, null, 2)}\n`);
    return;
  }

  if (method === "POST" && url.pathname === "/api/records/batch") {
    const body = requireObject(await readRequestBody(request));
    if (!Array.isArray(body.processNumbers) || body.processNumbers.length === 0) {
      throw new HttpError("Informe ao menos um número de processo.", 400);
    }
    const submittedProcessNumbers = body.processNumbers;

    const records = await mutateData((data) => {
      const submittedProcesses = submittedProcessNumbers.map((value, index) =>
        parseBatchProcessLine(value, index + 1),
      );
      const existingNumbers = new Set(
        data.records.map((record) => record.processNumber),
      );
      const submittedNumbers = new Set<string>();
      const conflicts = new Set<string>();

      for (const { processNumber } of submittedProcesses) {
        if (existingNumbers.has(processNumber) || submittedNumbers.has(processNumber)) {
          conflicts.add(processNumber);
        }
        submittedNumbers.add(processNumber);
      }

      if (conflicts.size > 0) {
        throw new HttpError(
          `Processos já cadastrados ou repetidos no lote: ${Array.from(conflicts).join(", ")}.`,
          409,
        );
      }

      const registeredAt = requireDate(body.registeredAt);
      const registeredTime =
        body.registeredTime === undefined
          ? undefined
          : requireTime(body.registeredTime);
      const destinationId = requireDestination(data, body.destinationId);
      const detalhamento = requireDetalhamento(body.detalhamento);
      const records: ProcessRecord[] = submittedProcesses.map(({ processNumber, prefeitura }) => ({
        id: randomUUID(),
        processNumber,
        registeredAt,
        ...(registeredTime ? { registeredTime } : {}),
        destinationId,
        prefeitura,
        detalhamento,
      }));

      data.records.unshift(...records);
      return records;
    });
    sendJson(response, 201, records);
    return;
  }

  if (method === "POST" && url.pathname === "/api/records") {
    const body = requireObject(await readRequestBody(request));
    const record = await mutateData((data) => {
      const processNumber = normalizeProcessNumber(body.processNumber);
      ensureUniqueProcessNumber(data, processNumber);
      const newRecord: ProcessRecord = {
        id: randomUUID(),
        processNumber,
        registeredAt: requireDate(body.registeredAt),
        ...(body.registeredTime === undefined
          ? {}
          : { registeredTime: requireTime(body.registeredTime) }),
        destinationId: requireDestination(data, body.destinationId),
        prefeitura: requirePrefeitura(body.prefeitura),
        detalhamento: requireDetalhamento(body.detalhamento),
      };

      data.records.unshift(newRecord);
      return newRecord;
    });
    sendJson(response, 201, record);
    return;
  }

  const recordRoute = url.pathname.match(/^\/api\/records\/([^/]+)$/);
  if (recordRoute && (method === "PUT" || method === "DELETE")) {
    const id = decodeURIComponent(recordRoute[1]);
    if (method === "DELETE") {
      await mutateData((data) => {
        const recordIndex = data.records.findIndex((record) => record.id === id);
        if (recordIndex === -1) {
          throw new HttpError("Processo não encontrado.", 404);
        }
        data.records.splice(recordIndex, 1);
      });
      sendJson(response, 200, { success: true });
      return;
    }

    const body = requireObject(await readRequestBody(request));
    const updatedRecord = await mutateData((data) => {
      const recordIndex = data.records.findIndex((record) => record.id === id);
      if (recordIndex === -1) {
        throw new HttpError("Processo não encontrado.", 404);
      }

      const existingRecord = data.records[recordIndex];
      const processNumber = normalizeProcessNumber(body.processNumber);
      ensureUniqueProcessNumber(data, processNumber, id);
      const record: ProcessRecord = {
        id,
        processNumber,
        registeredAt: requireDate(body.registeredAt),
        ...(existingRecord.registeredTime
          ? { registeredTime: existingRecord.registeredTime }
          : {}),
        destinationId: requireDestination(data, body.destinationId),
        prefeitura: requirePrefeitura(body.prefeitura),
        detalhamento:
          body.detalhamento === undefined
            ? (existingRecord.detalhamento ?? null)
            : requireDetalhamento(body.detalhamento),
      };

      data.records[recordIndex] = record;
      return record;
    });
    sendJson(response, 200, updatedRecord);
    return;
  }

  if (method === "POST" && url.pathname === "/api/destinations") {
    const body = requireObject(await readRequestBody(request));
    if (typeof body.name !== "string" || !body.name.trim()) {
      throw new HttpError("Informe o nome do destino.", 400);
    }

    const name = body.name.trim();
    const destination = await mutateData((data) => {
      if (
        data.destinations.some(
          (item) =>
            item.name.toLocaleLowerCase("pt-BR") ===
            name.toLocaleLowerCase("pt-BR"),
        )
      ) {
        throw new HttpError("Este destino já está cadastrado.", 409);
      }

      const newDestination: Destination = {
        id: randomUUID(),
        name,
      };
      data.destinations.push(newDestination);
      return newDestination;
    });
    sendJson(response, 201, destination);
    return;
  }

  throw new HttpError("Rota não encontrada.", 404);
}

async function start(): Promise<void> {
  configureStorage();
  if (!localAuthBypass) {
    if (!adminPassword || !viewerPassword) {
      throw new Error("Configure ADMIN_PASSWORD e VIEWER_PASSWORD antes de iniciar.");
    }
    if (adminPassword === viewerPassword) {
      throw new Error("ADMIN_PASSWORD e VIEWER_PASSWORD devem ser diferentes.");
    }
  }

  await initializeDataStore();
  if (isProduction) {
    await readFile(resolve(staticDirectory, "index.html"));
  }

  createServer((request, response) => {
    const operation = () => handleRequest(request, response);
    const pending =
      request.method === "GET"
        ? operation()
        : mutationQueue.then(operation);

    if (request.method !== "GET") {
      mutationQueue = pending.then(
        () => undefined,
        () => undefined,
      );
    }

    void pending.catch((error: unknown) => {
      if (error instanceof HttpError) {
        sendJson(response, error.statusCode, { error: error.message });
        return;
      }

      console.error("Erro ao processar solicitação:", error);
      sendJson(response, 500, { error: "Não foi possível concluir a operação." });
    });
  }).listen(port, host, () => {
    console.log(`Aplicação disponível em http://${host}:${port}`);
  });
}

start().catch((error: unknown) => {
  console.error("Não foi possível iniciar a API:", error);
  process.exitCode = 1;
});
