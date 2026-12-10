import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type GpiCredentials = {
  url: string;
  username: string;
  password: string;
};

export type GpiFetchResult = {
  processNumber: string;
  status: "found" | "not_found" | "error";
  detalhamento: string | null;
  prefeitura?: string | null;
  activityType?: string;
  message?: string;
};

function parseCredentialsFromText(raw: string): Partial<GpiCredentials> {
  const envUrl = raw.match(/^\s*GPI_URL\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m);
  const envUser = raw.match(/^\s*GPI_USERNAME\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m);
  const envPass = raw.match(/^\s*GPI_PASSWORD\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m);

  const blockUrl = raw.match(/\burl\s*[:=]\s*["']?([^"'\s,}]+)["']?/i);
  const blockUser = raw.match(/username\s*[:=]\s*["']?([^"'\s,}]+)["']?/i);
  const blockPass = raw.match(/password\s*[:=]\s*["']?([^"'\s,}]+)["']?/i);

  return {
    url: (envUrl?.[1] ?? blockUrl?.[1])?.trim(),
    username: (envUser?.[1] ?? blockUser?.[1])?.trim(),
    password: (envPass?.[1] ?? blockPass?.[1])?.trim(),
  };
}

export async function loadGpiCredentials(): Promise<GpiCredentials> {
  let url = process.env.GPI_URL?.trim();
  let username = process.env.GPI_USERNAME?.trim();
  let password = process.env.GPI_PASSWORD?.trim();

  if (url && username && password) {
    return { url, username, password };
  }

  const candidateFiles = process.env.GPI_ENV_FILE
    ? [resolve(process.env.GPI_ENV_FILE)]
    : [
        resolve(process.cwd(), "loginGPI.env"),
        resolve(process.cwd(), ".env"),
      ];

  for (const filePath of candidateFiles) {
    try {
      const contents = await readFile(filePath, "utf8");
      const parsed = parseCredentialsFromText(contents);
      url = url || parsed.url;
      username = username || parsed.username;
      password = password || parsed.password;
      if (url && username && password) {
        return { url, username, password };
      }
    } catch {
      // Try next candidate file
    }
  }

  throw new Error(
    "Configuração do GPI incompleta. Defina GPI_URL, GPI_USERNAME e GPI_PASSWORD no .env (ou url, username e password em loginGPI.env).",
  );
}

export async function hasGpiCredentials(): Promise<boolean> {
  try {
    await loadGpiCredentials();
    return true;
  } catch {
    return false;
  }
}

function normalizeMatchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}

function detectTargetActivity(cardText: string): string | null {
  const normalized = normalizeMatchText(cardText);
  if (normalized.includes("encaminhar ao teste e validacao")) {
    return "Encaminhar ao Teste e Validação.";
  }
  if (normalized.includes("feedback")) {
    return "Feedback";
  }
  return null;
}

function splitProcessNumber(processNumber: string): { numero: string; ano: string } | null {
  const match = processNumber.trim().match(/^(\d+)\/(\d{4})$/);
  if (!match) return null;
  return { numero: match[1], ano: match[2] };
}

function normalizePrefeituraFromOrigem(rawOrigem: string | null): string | null {
  if (!rawOrigem) return null;
  const cleaned = rawOrigem
    .replace(/^Prefeitura\s+Municipal\s+d[eoas]\s+/i, "")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 150);
}

export async function fetchProcessesDetalhamento(
  processNumbers: string[],
): Promise<GpiFetchResult[]> {
  if (processNumbers.length === 0) {
    return [];
  }

  const credentials = await loadGpiCredentials();
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: process.env.GPI_HEADLESS !== "false",
  });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();

  const results: GpiFetchResult[] = [];

  try {
    await page.goto(credentials.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page
      .locator('input[placeholder="Usuário"]')
      .waitFor({ state: "visible", timeout: 45_000 });
    await page.locator('input[placeholder="Usuário"]').fill(credentials.username);
    await page.locator('input[placeholder="Senha"]').fill(credentials.password);
    await page.locator('button:has-text("ENTRAR")').click();

    await page
      .locator('a.has-submenu:has-text("Fluxos")')
      .waitFor({ state: "visible", timeout: 45_000 });
    await page.waitForTimeout(1200);

    const dismissOverlays = async () => {
      const cookieBtn = page.locator('button:has-text("Aceitar e continuar")');
      if (await cookieBtn.isVisible().catch(() => false)) {
        await cookieBtn.click({ force: true }).catch(() => {});
      }
      const tourClose = page.locator("button.driver-popover-close-btn");
      if (await tourClose.isVisible().catch(() => false)) {
        await tourClose.click({ force: true }).catch(() => {});
        await page.waitForTimeout(400);
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const simEl = page.locator(".modal.in").getByText("Sim", { exact: true }).first();
        if (await simEl.isVisible().catch(() => false)) {
          await simEl.click({ force: true }).catch(() => {});
          await page.waitForTimeout(400);
        } else {
          break;
        }
      }
    };

    await dismissOverlays();

    // Open "Pesquisas de Atividades" menu item
    const menuOpened = await page.evaluate(() => {
      const link = Array.from(document.querySelectorAll("a")).find((anchor) =>
        /pesquisas?\s+de\s+atividades/i.test(anchor.textContent || ""),
      );
      if (!link) return false;
      link.click();
      return true;
    });
    if (!menuOpened) {
      throw new Error('Menu "Pesquisas de Atividades" não encontrado no GPI.');
    }

    await page
      .locator('button:has-text("Pesquisar")')
      .first()
      .waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForTimeout(800);
    await dismissOverlays();

    for (const processNumber of processNumbers) {
      const parts = splitProcessNumber(processNumber);
      if (!parts) {
        results.push({
          processNumber,
          status: "error",
          detalhamento: null,
          message: "Número de processo inválido.",
        });
        continue;
      }

      try {
        await dismissOverlays();
        const textBoxes = page.locator("input.gwt-TextBox:visible");
        await textBoxes.nth(0).fill(parts.numero);
        await textBoxes.nth(1).fill(parts.ano);
        await page.locator('button:has-text("Pesquisar")').first().click();

        // Wait until the searched process appears in the protocol details or "0 no Total" is displayed
        const targetPattern = `${parts.numero}/${parts.ano}`;
        const strippedNumero = String(Number(parts.numero));
        const strippedPattern = `${strippedNumero}/${parts.ano}`;

        await page.waitForFunction(
          ({ full, stripped }) => {
            const text = document.body.innerText || "";
            if (/0\s+no\s+Total/i.test(text)) {
              return true;
            }
            const hasProtocol =
              text.includes(`Nº ${full}`) ||
              text.includes(`N° ${full}`) ||
              text.includes(`Nº ${stripped}`) ||
              text.includes(`N° ${stripped}`);
            if (!hasProtocol) return false;
            return Array.from(document.querySelectorAll("div.gwt-HTML")).some(
              (el) =>
                (el as HTMLElement).offsetParent !== null &&
                /^\d+\s+de\s+\d+$/.test((el.textContent || "").trim()),
            );
          },
          { full: targetPattern, stripped: strippedPattern },
          { timeout: 20_000 },
        );
        await page.waitForTimeout(600);

        const isNotFound = await page.evaluate(() =>
          /0\s+no\s+Total/i.test(document.body.innerText || ""),
        );
        if (isNotFound) {
          results.push({
            processNumber,
            status: "not_found",
            detalhamento: null,
            prefeitura: null,
            message: "Processo não encontrado no GPI.",
          });
          continue;
        }

        const rawOrigem = await page.evaluate(() => {
          const text = document.body.innerText || "";
          const match = text.match(/Origem:\s*([^\r\n]+)/i);
          return match?.[1]?.trim() || null;
        });
        const foundPrefeitura = normalizePrefeituraFromOrigem(rawOrigem);

        const readCounter = () =>
          page.evaluate(() => {
            const el = Array.from(document.querySelectorAll("div.gwt-HTML")).find(
              (node) =>
                (node as HTMLElement).offsetParent !== null &&
                /^\d+\s+de\s+\d+$/.test((node.textContent || "").trim()),
            );
            const match = (el?.textContent || "").trim().match(/^(\d+)\s+de\s+(\d+)$/);
            if (!match) return null;
            return { current: Number(match[1]), total: Number(match[2]) };
          });

        let counter = await readCounter();
        if (!counter || counter.total === 0) {
          results.push({
            processNumber,
            status: "not_found",
            detalhamento: null,
            message: "Nenhuma atividade encontrada para o processo.",
          });
          continue;
        }

        // Ensure we start at activity 1 (most recent)
        if (counter.current !== 1) {
          const firstBtn = page.locator('img[src*="icone_nav_primeiro.png"]:visible').first();
          if (await firstBtn.isVisible().catch(() => false)) {
            await firstBtn.click();
            await page.waitForTimeout(700);
            counter = (await readCounter()) ?? counter;
          }
        }

        let foundDetalhamento: string | null = null;
        let foundActivityType: string | undefined;

        for (let index = 1; index <= counter.total; index += 1) {
          const cardInfo = await page.evaluate(() => {
            const verBtn = Array.from(document.querySelectorAll("button.btn-primary")).find(
              (btn) =>
                (btn as HTMLElement).offsetParent !== null &&
                /^\s*Ver\s*$/i.test(btn.textContent || ""),
            );
            const cardContainer =
              verBtn?.closest("table") ??
              Array.from(document.querySelectorAll("td, div")).find((el) => {
                const text = (el as HTMLElement).innerText || "";
                return (
                  (el as HTMLElement).offsetParent !== null &&
                  text.includes("Arquivada") &&
                  text.length < 900
                );
              });
            return {
              hasVer: Boolean(verBtn),
              cardText: (cardContainer as HTMLElement | undefined)?.innerText ?? "",
            };
          });

          const matchedType = detectTargetActivity(cardInfo.cardText);
          if (matchedType && cardInfo.hasVer) {
            await page.locator('button.btn-primary:visible:has-text("Ver")').first().click();
            await page
              .locator('button:visible:has-text("Fechar")')
              .first()
              .waitFor({ state: "visible", timeout: 15_000 });
            await page.waitForTimeout(800);

            const extracted = await page.evaluate(() => {
              const textareas = Array.from(document.querySelectorAll("textarea"))
                .filter((el) => (el as HTMLElement).offsetParent !== null)
                .map((el) => el.value.trim())
                .filter(Boolean);
              const uniqueTexts = Array.from(new Set(textareas));
              if (uniqueTexts.length > 0) {
                return uniqueTexts.join("\n\n");
              }

              const bodyText = document.body.innerText || "";
              const justMatch = bodyText.match(/Justificativa:\s*([^\n]+)/i);
              return justMatch?.[1]?.trim() || "";
            });

            await page.locator('button:visible:has-text("Fechar")').first().click();
            await page.waitForTimeout(600);

            if (extracted) {
              foundDetalhamento = extracted;
              foundActivityType = matchedType;
              break;
            }
          }

          if (index < counter.total) {
            const previousIndex = index;
            await page.locator('img[src*="icone_nav_proximo.png"]:visible').first().click();
            await page
              .waitForFunction(
                (prev) => {
                  const el = Array.from(document.querySelectorAll("div.gwt-HTML")).find(
                    (node) =>
                      (node as HTMLElement).offsetParent !== null &&
                      /^\d+\s+de\s+\d+$/.test((node.textContent || "").trim()),
                  );
                  const match = (el?.textContent || "").trim().match(/^(\d+)\s+de\s+(\d+)$/);
                  return Boolean(match && Number(match[1]) !== prev);
                },
                previousIndex,
                { timeout: 10_000 },
              )
              .catch(() => {});
            await page.waitForTimeout(400);
          }
        }

        if (!foundDetalhamento) {
          const initialDetalhamento = await page.evaluate(() => {
            const selectedLink = document.querySelector<HTMLAnchorElement>(
              'td.selecionado a[title]',
            );
            const selectedTitle = selectedLink?.getAttribute("title")?.trim();
            if (selectedTitle) {
              return selectedTitle;
            }

            const blueLink = Array.from(
              document.querySelectorAll<HTMLAnchorElement>('td a[title]'),
            ).find(
              (anchor) =>
                anchor.offsetParent !== null &&
                (anchor.getAttribute("style") || "").includes("0066cc") &&
                Boolean(anchor.getAttribute("title")?.trim()),
            );
            return blueLink?.getAttribute("title")?.trim() || null;
          });

          if (initialDetalhamento) {
            foundDetalhamento = initialDetalhamento;
            foundActivityType = "Detalhamento inicial do protocolo";
          }
        }

        if (foundDetalhamento || foundPrefeitura) {
          results.push({
            processNumber,
            status: "found",
            detalhamento: foundDetalhamento,
            prefeitura: foundPrefeitura,
            activityType: foundActivityType,
          });
        } else {
          results.push({
            processNumber,
            status: "not_found",
            detalhamento: null,
            prefeitura: null,
            message:
              'Nenhuma atividade "Feedback" ou "Encaminhar ao Teste e Validação." com detalhamento encontrada.',
          });
        }
      } catch (cause: unknown) {
        results.push({
          processNumber,
          status: "error",
          detalhamento: null,
          message:
            cause instanceof Error
              ? cause.message
              : "Erro ao consultar processo no GPI.",
        });
      }
    }
  } finally {
    await browser.close();
  }

  return results;
}
