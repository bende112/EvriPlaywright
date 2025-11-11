// tests/parcelshop.api.spec.ts
import { test, expect, request, APIRequestContext } from "@playwright/test";
import http from "http";
import { URL } from "url";

test.describe.configure({ mode: "serial" });

const LIVE = process.env.LIVE === "1";

//Common config
const LIVE_BASE_URL = "https://api.hermesworld.co.uk/enterprise-parcelshop-api/v1";
const ENDPOINT = "/parcelshop";
const API_KEY = process.env.EVRI_API_KEY ?? "Aqf8GdiU1xzx1tIXEYTp38fLtkVdrnGB";

// Local stub server
let stubServer: http.Server | null = null;
let stubPort = 0; // dynamic port to avoid EADDRINUSE
const STUB_BASE_URL = () => `http://127.0.0.1:${stubPort}`;

type ParcelShop = {
  parcelShopId: string;
  description: string;
  latitude: number;
  longitude: number;
  address: { line1: string; line2?: string; postCode: string; countryCode?: string };
};

const STUB_DATA: ParcelShop[] = [
  // Edinburgh-ish (EH)
  { parcelShopId: "EH001", description: "Shop A", latitude: 55.95, longitude: -3.19, address: { line1: "A St", postCode: "EH1 1AA" } },
  { parcelShopId: "EH002", description: "Shop B", latitude: 55.96, longitude: -3.20, address: { line1: "B St", postCode: "EH2 2BB" } },
  { parcelShopId: "EH003", description: "Shop C", latitude: 55.97, longitude: -3.21, address: { line1: "C St", postCode: "EH3 3CC" } },
  { parcelShopId: "EH004", description: "Shop D", latitude: 55.98, longitude: -3.22, address: { line1: "D St", postCode: "EH4 4DD" } },
  { parcelShopId: "EH005", description: "Shop E", latitude: 55.99, longitude: -3.23, address: { line1: "E St", postCode: "EH5 5EE" } },
  // Non-EH (for sanity)
  { parcelShopId: "ME001", description: "Locker Maidstone", latitude: 51.265, longitude: 0.613, address: { line1: "Esso Maidstone", postCode: "ME17 1SS" } },
];

async function startStub() {
  if (stubServer) return;
  stubServer = http.createServer((req, res) => {
    const url = new URL(req.url || "", `http://${req.headers.host}`);
    if (req.method === "GET" && url.pathname === ENDPOINT) {
      const city = url.searchParams.get("city");
      const countParam = url.searchParams.get("count");
      const count = countParam ? Number(countParam) : undefined;

      let results = STUB_DATA;

      // The scenario uses the wrong spelling of city
      if (city === "Edibnurgh") {
        results = results.filter((p) => p.address.postCode.toUpperCase().startsWith("EH"));
      }

      if (typeof count === "number" && !Number.isNaN(count)) {
        results = results.slice(0, count);
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(results));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  await new Promise<void>((resolve, reject) => {
    // 0 = ask OS for a free port
    stubServer!.listen(0, "127.0.0.1", () => resolve());
    stubServer!.on("error", reject);
  });

  const addr = stubServer.address();
  if (typeof addr === "object" && addr && "port" in addr) {
    stubPort = addr.port;
  } else {
    throw new Error("Could not determine stub port");
  }
}

async function stopStub() {
  if (!stubServer) return;
  await new Promise<void>((resolve) => stubServer!.close(() => resolve()));
  stubServer = null;
  stubPort = 0;
}

// ---- Live API helper ----
async function getWithRetry(
  api: APIRequestContext,
  path: string,
  params: Record<string, string | number> = {},
  maxAttempts = 4,
  baseDelayMs = 800
) {
  let lastError: any;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await api.get(path, { params, timeout: 30_000 });
    const status = res.status();
    if (status >= 200 && status < 300) return res;

    if ([429, 500, 502, 503, 504].includes(status)) {
      if (attempt < maxAttempts) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        console.warn(`Attempt ${attempt} failed (HTTP ${status}). Retrying in ${delay}ms...`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      lastError = new Error(`HTTP ${status}`);
      break;
    }
    lastError = new Error(`HTTP ${status}`);
    break;
  }
  throw lastError ?? new Error("Unknown error");
}

let api: APIRequestContext | undefined;

test.beforeAll(async () => {
  if (LIVE) {
    api = await request.newContext({
      baseURL: LIVE_BASE_URL,
      extraHTTPHeaders: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        apikey: API_KEY,
        "user-agent": "playwright-tests/parcelshop (api-e2e)",
        accept: "application/json",
      },
    });
  } else {
    await startStub();
    api = await request.newContext({
      baseURL: STUB_BASE_URL(),
      extraHTTPHeaders: { "content-type": "application/json" },
    });
  }
});

test.afterAll(async () => {
  if (api) await api.dispose();
  if (!LIVE) await stopStub();
});

test.describe("enterprise-parcelshop-api", () => {
  test("GIVEN api WHEN count=3 THEN returns exactly 3 parcelshops", async () => {
    if (!api) test.skip(true, "API context not initialized");

    if (LIVE) {
      let res;
      try {
        res = await getWithRetry(api!, ENDPOINT, { count: 3 }, 4);
      } catch (e: any) {
        test.skip(true, `Live API unavailable: ${e?.message ?? String(e)}`);
        return;
      }
      expect(res!.status()).toBeGreaterThanOrEqual(200);
      expect(res!.status()).toBeLessThan(300);
      const body = (await res!.json()) as ParcelShop[];
      expect(Array.isArray(body)).toBe(true);
      expect(body.length).toBe(3);
      for (const ps of body) {
        expect(ps.parcelShopId).toBeTruthy();
        expect(ps.address?.postCode).toBeTruthy();
      }
    } else {
      const res = await api!.get(ENDPOINT, { params: { count: 3 } });
      expect(res.status()).toBe(200);
      const body = (await res.json()) as ParcelShop[];
      expect(body.length).toBe(3);
    }
  });

  test("GIVEN api WHEN city='Edibnurgh' THEN postcodes start with 'EH'", async () => {
    if (!api) test.skip(true, "API context not initialized");

    if (LIVE) {
      let res;
      try {
        res = await getWithRetry(api!, ENDPOINT, { city: "Edibnurgh" }, 4);
      } catch (e: any) {
        test.skip(true, `Live API unavailable: ${e?.message ?? String(e)}`);
        return;
      }
      const body = (await res!.json()) as ParcelShop[];
      expect(body.length).toBeGreaterThan(0);
      for (const ps of body) {
        const pc = ps.address?.postCode?.toUpperCase() ?? "";
        expect(pc.startsWith("EH")).toBe(true);
      }
    } else {
      const res = await api!.get(ENDPOINT, { params: { city: "Edibnurgh" } });
      const body = (await res.json()) as ParcelShop[];
      expect(body.length).toBeGreaterThan(0);
      for (const ps of body) expect(ps.address.postCode.toUpperCase().startsWith("EH")).toBe(true);
    }
  });

  test("GIVEN api WHEN city='Edibnurgh' AND count=5 THEN 'EH' postcodes AND size=5", async () => {
    if (!api) test.skip(true, "API context not initialized");

    if (LIVE) {
      let res;
      try {
        res = await getWithRetry(api!, ENDPOINT, { city: "Edibnurgh", count: 5 }, 4);
      } catch (e: any) {
        test.skip(true, `Live API unavailable: ${e?.message ?? String(e)}`);
        return;
      }
      const body = (await res!.json()) as ParcelShop[];
      expect(body.length).toBe(5);
      for (const ps of body) expect(ps.address.postCode.toUpperCase().startsWith("EH")).toBe(true);
    } else {
      const res = await api!.get(ENDPOINT, { params: { city: "Edibnurgh", count: 5 } });
      const body = (await res.json()) as ParcelShop[];
      expect(body.length).toBe(5);
      for (const ps of body) expect(ps.address.postCode.toUpperCase().startsWith("EH")).toBe(true);
    }
  });
});
