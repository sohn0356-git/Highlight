/**
 * 드라노 QT 자동 가져오기 스크립트 (plain fetch 사용 - supabase-js 불필요)
 * GitHub Actions에서 매일 실행, supabase REST API에 저장
 */
import { pathToFileURL } from "node:url";
import { koreanDate } from "./resolve-daily-qt-recovery.mjs";

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

async function sbRest(method, path, body) {
  const headers = {
    "apikey": SUPABASE_KEY,
    "Authorization": `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    "Prefer": method === "POST" ? "return=representation" : "return=representation",
  };
  const url = `${SUPABASE_URL}${path}`;
  const resp = await fetch(url, { method, headers, signal: AbortSignal.timeout(15000), body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!resp.ok) {
    throw new Error(`Supabase ${method} ${path} -> ${resp.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

async function fetchDurannoHTML(qtDate) {
  const url = `https://www.duranno.com/qt/view/bible.asp?qtDate=${qtDate}&d=k`;
  console.log(`Fetching: ${url}`);
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(18000), headers: { "User-Agent": "Mozilla/5.0 (compatible; HighlightBot/1.0)" } });
    if (!resp.ok) {
      console.error(`HTTP ${resp.status}`);
      return null;
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    try {
      const decoder = new TextDecoder("euc-kr");
      return decoder.decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  } catch (e) {
    console.error("fetch error:", e.message);
    return null;
  }
}

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    // Remove <p class="title"> section headers (e.g. "방황하는 종을 찾으소서 119:176")
    .replace(/<p[^>]*class="[^"]*title[^"]*"[^>]*>[\s\S]*?<\/p>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateDate(input) {
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    throw new Error("Invalid QT date (expected YYYY-MM-DD).");
  }
  const parsed = new Date(`${input}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input) {
    throw new Error("Invalid QT calendar date.");
  }
  return input;
}

const referencePattern = /^([가-힣]+)\s+(\d+)\s*:\s*(\d+)(?:\s*[-~–]\s*(?:(\d+)\s*:\s*)?(\d+))?$/;

export function parseDurannoHTML(html, qtDate) {
  validateDate(qtDate);
  const date = html.match(/\b(?:var|let|const)\s+qtDate\s*=\s*["'](\d{4})-(\d{1,2})-(\d{1,2})["']/);
  const sourceDate = date ? [date[1], date[2].padStart(2, "0"), date[3].padStart(2, "0")].join("-") : "";
  if (sourceDate !== qtDate) throw new Error(`Requested ${qtDate}, source returned ${sourceDate || "no date"}.`);

  const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  const bibleReference = headings.flatMap(([, heading]) => [
    ...[...heading.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)].map(([, span]) => stripTags(span)),
    stripTags(heading),
  ]).find(value => referencePattern.test(value)) || "";
  const reference = bibleReference.match(referencePattern);
  if (!reference) throw new Error("Missing Korean QT passage reference.");
  const [, , chapter, first, finalChapter, last] = reference;

  const bible = html.match(/<div\b[^>]*class=["'][^"']*\bbible\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
  const rows = [...bible.matchAll(/<tr\b[^>]*>\s*<th\b[^>]*>\s*(\d+)\s*<\/th>\s*<td\b[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi)]
    .map(([, n, body]) => ({ n: Number(n), body: stripTags(body) }));
  const firstNumber = Number(first);
  const lastNumber = Number(last || first);
  const lastChapter = Number(finalChapter || chapter);
  let currentChapter = Number(chapter);
  let expected = firstNumber;
  if (!rows.length || firstNumber < 1 || lastNumber < 1 || !Number(chapter)) throw new Error("Missing Korean QT verses.");
  for (const row of rows) {
    if (row.n === 1 && expected > 1 && row !== rows[0] && currentChapter < lastChapter) {
      currentChapter++;
      expected = 1;
    }
    if (row.n !== expected++ || !/[가-힣]/.test(row.body)) throw new Error("Missing or invalid Korean QT verses.");
  }
  if (currentChapter !== lastChapter || rows.at(-1).n !== lastNumber) throw new Error("Incomplete Korean QT passage.");
  const bibleText = rows.map(({ n, body }) => `${n} ${body}`).join("\n");

  const medStart = html.indexOf("묵상 도우미");
  let meditation = "";
  if (medStart > -1) {
    const medText = html.substring(medStart + "묵상 도우미".length);
    const nextSection = medText.indexOf("오늘의 기도");
    let med = nextSection > -1 ? medText.substring(0, nextSection) : medText;
    med = med.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const contentIdx = med.search(/[가-힣]/);
    if (contentIdx > -1) med = med.substring(contentIdx);
    meditation = med;
  }

  const prayStart = html.indexOf("오늘의 기도");
  let prayer = "";
  if (prayStart > -1) {
    const prayText = html.substring(prayStart + "오늘의 기도".length);
    const endIdx = prayText.indexOf("다이어리 쓰기");
    let pr = endIdx > -1 ? prayText.substring(0, endIdx) : prayText;
    pr = pr.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const contentIdx = pr.search(/[가-힣]/);
    if (contentIdx > -1) pr = pr.substring(contentIdx);
    prayer = pr;
  }

  const songStart = html.indexOf("오늘의 찬송");
  let song = "";
  if (songStart > -1) {
    const songText = html.substring(songStart + "오늘의 찬송".length);
    const endIdx = songText.indexOf("역본 선택");
    let sg = endIdx > -1 ? songText.substring(0, endIdx) : songText;
    sg = sg.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const contentIdx = sg.search(/[가-힣]/);
    if (contentIdx > -1) sg = sg.substring(contentIdx);
    song = sg;
  }

  return {
    passage: bibleReference,
    content: bibleText,
    prayer,
    song,
    helper: meditation,
    question1: "",
    question2: "",
  };
}

async function readQT(date) {
  const params = new URLSearchParams({ select: "id,date,passage,content,updated_at", date: `eq.${date}`, limit: "1" });
  const result = await sbRest("GET", `/rest/v1/qt_today?${params}`);
  if (!Array.isArray(result)) throw new Error("Could not verify existing QT.");
  return result[0] || null;
}

async function storeQT(qtData, date, prior, recoveryOnly) {
  const payload = {
    date, passage: qtData.passage, verse: null, content: qtData.content,
    prayer: qtData.prayer, song: qtData.song, helper: qtData.helper,
    question1: qtData.question1, question2: qtData.question2,
    source: "duranno", updated_at: new Date().toISOString(),
  };
  if (prior) {
    const params = new URLSearchParams({ date: `eq.${date}` });
    if (recoveryOnly) {
      params.set("id", `eq.${prior.id}`);
      params.set("updated_at", prior.updated_at ? `eq.${prior.updated_at}` : "is.null");
      // Keep editor-written notes, titles and other fields when filling a partial row.
      for (const key of ["verse", "prayer", "song", "helper", "question1", "question2"]) delete payload[key];
    }
    const result = await sbRest("PATCH", `/rest/v1/qt_today?${params}`, payload);
    if (!Array.isArray(result) || !result.length) throw new Error("QT changed before recovery; recheck without overwriting.");
    return "updated";
  }
  const result = await sbRest("POST", "/rest/v1/qt_today", [{ id: crypto.randomUUID(), ...payload, created_at: new Date().toISOString() }]);
  if (!Array.isArray(result) || !result.length) throw new Error("QT insert not confirmed.");
  return "inserted";
}

export function hasPublishedQT(row, date) {
  // Preserve teacher-edited Korean scripture even if their text is not numbered.
  return row?.date === date && referencePattern.test(row.passage?.trim() || "") &&
    /[가-힣]/.test(row.content || "");
}

export async function updateQT({
  date, recoveryOnly = false, now = () => new Date(), read = readQT,
  fetchSource = fetchDurannoHTML, store = storeQT,
}) {
  validateDate(date);
  const ensureCurrent = () => {
    if (recoveryOnly && date !== koreanDate(now())) throw new Error("Recovery only accepts the current KST date.");
  };
  ensureCurrent();
  const prior = await read(date);
  if (recoveryOnly && hasPublishedQT(prior, date)) return { action: "already published" };
  const html = await fetchSource(date);
  if (!html) throw new Error(`Failed to fetch Duranno for ${date}.`);
  const qt = parseDurannoHTML(html, date);
  ensureCurrent();
  const latest = recoveryOnly ? await read(date) : prior;
  if (recoveryOnly && hasPublishedQT(latest, date)) return { action: "already published" };
  ensureCurrent();
  const action = await store(qt, date, latest, recoveryOnly);
  return { action, passage: qt.passage, bodyLength: qt.content.length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const date = process.argv[2] || koreanDate();
  try {
    if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing Supabase workflow configuration.");
    const result = await updateQT({ date, recoveryOnly: process.env.QT_RECOVERY_ONLY === "1" });
    console.log(`[QT Fetcher] SUCCESS for ${date}: ${JSON.stringify(result)}`);
  } catch (error) {
    console.error(`[QT Fetcher] FAILED for ${date}: ${error.message}`);
    process.exitCode = 1;
  }
}
