import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const adminPassword = "test-admin-password";
const viewerPassword = "test-viewer-password";
let server: ChildProcessWithoutNullStreams | undefined;
let temporaryDirectory: string;
let baseUrl: string;
let serverOutput = "";

async function findAvailablePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolveListen, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolveListen);
  });
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolveClose, reject) => {
    listener.close((error) => error ? reject(error) : resolveClose());
  });
  return address.port;
}

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server?.exitCode !== null && server?.exitCode !== undefined) {
      throw new Error(`A API encerrou antes de iniciar.\n${serverOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    }
  }
  throw new Error(`A API não iniciou a tempo.\n${serverOutput}`);
}

async function login(password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie);
  return cookie.split(";")[0];
}

function request(
  path: string,
  init: RequestInit = {},
  cookie?: string,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...init.headers,
    },
  });
}

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), "processos-api-test-"));
  await writeFile(
    join(temporaryDirectory, "data.json"),
    JSON.stringify({
      records: [
        {
          id: "legacy-record",
          processNumber: "999999/2025",
          registeredAt: "2025-01-01",
          destinationId: null,
        },
      ],
      destinations: [{ id: "custom-destination", name: "Destino existente" }],
    }),
    "utf8",
  );
  const port = await findAvailablePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(
    process.execPath,
    ["--import", "tsx", resolve("server/index.ts")],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ADMIN_PASSWORD: adminPassword,
        VIEWER_PASSWORD: viewerPassword,
        DATA_FILE: join(temporaryDirectory, "data.json"),
        HOST: "127.0.0.1",
        NODE_ENV: "development",
        PORT: String(port),
        STORAGE_PROVIDER: "file",
      },
      stdio: "pipe",
    },
  );
  server.stdout.on("data", (chunk: Buffer) => {
    serverOutput += chunk.toString();
  });
  server.stderr.on("data", (chunk: Buffer) => {
    serverOutput += chunk.toString();
  });
  await waitForServer();
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("API validates access, records, batches, destinations and administrator backups", async () => {
  const anonymousResponse = await request("/api/data");
  assert.equal(anonymousResponse.status, 401);

  const viewerCookie = await login(viewerPassword);
  const viewerSession = await request("/api/session", {}, viewerCookie);
  assert.deepEqual(await viewerSession.json(), {
    role: "viewer",
    authEnabled: true,
  });
  assert.equal((await request("/api/admin/backup", {}, viewerCookie)).status, 403);
  assert.equal(
    (await request(
      "/api/records",
      {
        method: "POST",
        body: JSON.stringify({ processNumber: "000101/2026" }),
      },
      viewerCookie,
    )).status,
    403,
  );

  const adminCookie = await login(adminPassword);
  const initialDataResponse = await request("/api/data", {}, adminCookie);
  const initialData = await initialDataResponse.json() as {
    records: Array<{ id: string }>;
    destinations: Array<{ id: string; name: string }>;
  };
  assert.ok(initialData.records.some((record) => record.id === "legacy-record"));
  assert.ok(
    initialData.destinations.some(
      (destination) =>
        destination.id === "feedback" && destination.name === "Feedback",
    ),
  );
  assert.ok(
    initialData.destinations.some(
      (destination) => destination.id === "custom-destination",
    ),
  );

  const invalidRecord = await request(
    "/api/records",
    {
      method: "POST",
      body: JSON.stringify({
        processNumber: "numero-invalido",
        registeredAt: "2026-11-19",
      }),
    },
    adminCookie,
  );
  assert.equal(invalidRecord.status, 400);

  const createdResponse = await request(
    "/api/records",
    {
      method: "POST",
      body: JSON.stringify({
        processNumber: "SAC Nº 000101/2026",
        registeredAt: "2026-11-19",
        registeredTime: "10:42",
        destinationId: "feedback",
        prefeitura: "  Prefeitura Teste  ",
        detalhamento: "  Texto de detalhamento inicial  ",
      }),
    },
    adminCookie,
  );
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json() as {
    id: string;
    processNumber: string;
    registeredTime: string;
    destinationId: string;
    prefeitura: string;
    detalhamento: string | null;
  };
  assert.equal(created.processNumber, "000101/2026");
  assert.equal(created.registeredTime, "10:42");
  assert.equal(created.destinationId, "feedback");
  assert.equal(created.prefeitura, "Prefeitura Teste");
  assert.equal(created.detalhamento, "Texto de detalhamento inicial");

  const invalidTimeResponse = await request(
    "/api/records",
    {
      method: "POST",
      body: JSON.stringify({
        processNumber: "000107/2026",
        registeredAt: "2026-11-19",
        registeredTime: "24:00",
      }),
    },
    adminCookie,
  );
  assert.equal(invalidTimeResponse.status, 400);

  const duplicateResponse = await request(
    "/api/records",
    {
      method: "POST",
      body: JSON.stringify({
        processNumber: "000101/2026",
        registeredAt: "2026-11-19",
      }),
    },
    adminCookie,
  );
  assert.equal(duplicateResponse.status, 409);

  const rejectedBatch = await request(
    "/api/records/batch",
    {
      method: "POST",
      body: JSON.stringify({
        processNumbers: ["000103/2026", "000103/2026"],
        registeredAt: "2026-11-19",
      }),
    },
    adminCookie,
  );
  assert.equal(rejectedBatch.status, 409);

  const batchResponse = await request(
    "/api/records/batch",
    {
      method: "POST",
      body: JSON.stringify({
        processNumbers: [
          "SAC Nº 000201/2026 - Cidade Alpha",
          "SAC Nº 000202/2026 - Cidade Beta",
          "000203/2026",
        ],
        registeredAt: "2026-11-20",
        registeredTime: "14:35",
      }),
    },
    adminCookie,
  );
  assert.equal(batchResponse.status, 201);
  const batch = await batchResponse.json() as Array<{
    id: string;
    processNumber: string;
    registeredTime: string;
    prefeitura: string | null;
  }>;
  assert.ok(batch.every(({ registeredTime }) => registeredTime === "14:35"));
  assert.deepEqual(
    batch.map(({ processNumber, prefeitura }) => [processNumber, prefeitura]),
    [
      ["000201/2026", "Cidade Alpha"],
      ["000202/2026", "Cidade Beta"],
      ["000203/2026", null],
    ],
  );

  const updateResponse = await request(
    `/api/records/${created.id}`,
    {
      method: "PUT",
      body: JSON.stringify({
        processNumber: "000105/2026",
        registeredAt: "2026-11-21",
        destinationId: null,
        prefeitura: null,
      }),
    },
    adminCookie,
  );
  assert.equal(updateResponse.status, 200);
  const updatedRecord = await updateResponse.json() as {
    registeredTime: string;
    detalhamento: string | null;
  };
  assert.equal(updatedRecord.registeredTime, "10:42");
  assert.equal(updatedRecord.detalhamento, "Texto de detalhamento inicial");

  const updateDetalhamentoResponse = await request(
    `/api/records/${created.id}`,
    {
      method: "PUT",
      body: JSON.stringify({
        processNumber: "000105/2026",
        registeredAt: "2026-11-21",
        destinationId: null,
        prefeitura: null,
        detalhamento: "Detalhamento atualizado",
      }),
    },
    adminCookie,
  );
  assert.equal(updateDetalhamentoResponse.status, 200);
  assert.equal(
    (await updateDetalhamentoResponse.json() as { detalhamento: string | null }).detalhamento,
    "Detalhamento atualizado",
  );

  const gpiStatusResponse = await request("/api/gpi/status", {}, adminCookie);
  assert.equal(gpiStatusResponse.status, 200);
  assert.equal(typeof (await gpiStatusResponse.json() as { configured: boolean }).configured, "boolean");

  const destinationResponse = await request(
    "/api/destinations",
    {
      method: "POST",
      body: JSON.stringify({ name: "Destino de teste" }),
    },
    adminCookie,
  );
  assert.equal(destinationResponse.status, 201);
  assert.equal(
    (await request(
      "/api/destinations",
      {
        method: "POST",
        body: JSON.stringify({ name: "destino de teste" }),
      },
      adminCookie,
    )).status,
    409,
  );

  const backupResponse = await request("/api/admin/backup", {}, adminCookie);
  assert.equal(backupResponse.status, 200);
  assert.match(
    backupResponse.headers.get("content-disposition") ?? "",
    /^attachment; filename="processos-backup-\d{4}-\d{2}-\d{2}\.json"$/,
  );
  const backup = await backupResponse.json();
  const dataResponse = await request("/api/data", {}, adminCookie);
  assert.deepEqual(backup, await dataResponse.json());

  const deleteResponse = await request(
    `/api/records/${created.id}`,
    { method: "DELETE" },
    adminCookie,
  );
  assert.equal(deleteResponse.status, 200);
});
