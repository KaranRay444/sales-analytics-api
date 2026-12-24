// AI column detection for the report discrepancy checker.
//
// When GEMINI_API_KEY is set, the two reports' headers and up to five
// sample rows each are sent to Gemini (Interactions API) and it maps
// every header to a role, so custom or Hinglish column names
// ("Samaan", "Shuruaat Stock", "Dukaan") are picked up automatically
// instead of only known English aliases.
//
// Every column is kept: a header that matches no known role comes
// back as a custom column (custom:<clean_name>) instead of being
// dropped; only blank / serial-index columns may be "ignore".
//
// The AI output is never trusted blindly: it is validated strictly
// (headers must exist, roles from an allowlist or a sanitized custom
// name, no duplicate role in a file, at least one common key and one
// common measure or custom column). Any
// failure — no key, timeout, HTTP error, invalid JSON, invalid
// mapping — returns null and the caller falls back to the built-in
// alias detection, so the checker keeps working with no key set.
//
// The API key comes only from the server environment and is never
// sent to the client or stored in the repo.

const KEY_ROLES = ['item', 'restaurant', 'date'];
const MEASURE_ROLES = [
  'opening',
  'closing',
  'purchase',
  'consumption',
  'wastage',
  'quantity',
  'amount',
];
const ALL_ROLES = [...KEY_ROLES, ...MEASURE_ROLES, 'ignore'];

const INTERACTIONS_URL =
  'https://generativelanguage.googleapis.com/v1beta/interactions';
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const TIMEOUT_MS = 15000;
const SAMPLE_ROWS = 5;

function buildPrompt(parsedA, parsedB) {
  const describe = (label, parsed) => ({
    report: label,
    headers: parsed.headers,
    sampleRows: parsed.rows.slice(0, SAMPLE_ROWS),
  });

  return [
    'You map spreadsheet column headers to fixed roles for comparing two stock/sales reports.',
    'Headers may be in English, Hinglish or Hindi transliteration, abbreviations, or custom names. Use the sample values to decide.',
    '',
    'Roles:',
    '- item: the thing being tracked (raw material, product, ingredient, SKU, samaan, maal)',
    '- restaurant: outlet / branch / store / dukaan / kitchen name',
    '- date: report or transaction date',
    '- opening: opening stock / balance / quantity at period start (shuruaat, pehle ka stock)',
    '- closing: closing stock / balance / quantity at period end (aakhri stock, bacha hua)',
    '- purchase: purchases, inward, received, GRN (kharid, aaya hua)',
    '- consumption: usage, consumed, issued (khapat, istemal)',
    '- wastage: waste, spoilage, damage (barbaad, kharab)',
    '- quantity: a plain quantity/qty/units column that is not opening/closing/purchase/consumption/wastage',
    '- amount: money value, total amount, sales value (rakam, kul paisa)',
    '- custom:<clean_snake_case_name>: ANY other column that does not confidently fit a role above (supplier, remarks, unit, tax %, brand, godown, etc.). Suggest a clean snake_case name, e.g. "Supplier Name" -> custom:supplier_name. Use the SAME custom name in both reports when the columns mean the same thing, even if the headers differ. Never drop a column.',
    '- ignore: ONLY a blank header or a serial/index column (S.No, #, row number). Nothing else may be ignored.',
    '',
    'Rules:',
    '- Reply with strict JSON only. No markdown, no explanation.',
    '- Shape: {"reportA":[{"header":"<exact header>","role":"<role>","confidence":0.0}],"reportB":[...]}',
    '- Include every header of each report exactly once, copied character for character.',
    '- Each role except "ignore" may be used at most once per report, custom roles included.',
    '- Include every column: known role when confident, otherwise custom:<name>. No column may be left out.',
    '- confidence is a number between 0 and 1.',
    '',
    'Reports:',
    JSON.stringify([describe('reportA', parsedA), describe('reportB', parsedB)]),
  ].join('\n');
}

// The Interactions API response has changed shape over time
// (steps[].content[].text now, outputs[].text before, output_text
// sugar in SDKs). Collect text from every known location.
function extractText(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text;
  }
  const texts = [];
  const collect = (blocks) => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (typeof block.text === 'string') texts.push(block.text);
      if (Array.isArray(block.content)) collect(block.content);
    }
  };
  if (Array.isArray(payload.steps)) {
    for (const step of payload.steps) {
      if (step && (step.type === 'model_output' || !step.type)) {
        collect(step.content);
        if (typeof step.text === 'string') texts.push(step.text);
      }
    }
  }
  collect(payload.outputs);
  collect(payload.output);
  const joined = texts.join('').trim();
  return joined || null;
}

// Model replies sometimes wrap JSON in code fences despite being told
// not to; strip fences and take the outermost object.
function parseJsonReply(text) {
  if (!text) return null;
  let cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  cleaned = cleaned.slice(start, end + 1);
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

// Validate one file's AI mapping. Returns the same shape as
// detectColumns() in discrepancy.js, plus a confidence map, or null
// when the mapping is not trustworthy.
function validateFileMapping(entries, headers) {
  if (!Array.isArray(entries)) return null;

  const keys = {};
  const measures = {};
  const custom = {};
  const ignored = [];
  const confidence = {};
  const seenHeaders = new Set();
  const usedRoles = new Set();

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') return null;
    const { header, role } = entry;
    if (typeof header !== 'string' || !headers.includes(header)) return null;
    if (seenHeaders.has(header)) return null;
    seenHeaders.add(header);
    const isCustom =
      typeof role === 'string' && /^custom:[a-z][a-z0-9_]{0,60}$/.test(role);
    if (!ALL_ROLES.includes(role) && !isCustom) return null;

    let conf = entry.confidence;
    if (conf !== undefined) {
      if (typeof conf !== 'number' || Number.isNaN(conf) || conf < 0 || conf > 1) {
        return null;
      }
    } else {
      conf = null;
    }

    if (role === 'ignore') {
      ignored.push(header);
      continue;
    }
    if (usedRoles.has(role)) return null;
    usedRoles.add(role);
    confidence[role] = conf;
    if (KEY_ROLES.includes(role)) keys[role] = header;
    else if (isCustom) custom[role] = header;
    else measures[role] = header;
  }

  // Headers the AI did not mention at all are kept as custom columns
  // under their own clean name rather than dropped.
  for (const header of headers) {
    if (seenHeaders.has(header)) continue;
    let role = `custom:${header
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'column'}`;
    if (/^custom:\d/.test(role)) role = role.replace('custom:', 'custom:col_');
    if (custom[role]) {
      let suffix = 2;
      while (custom[`${role}_${suffix}`]) suffix++;
      role = `${role}_${suffix}`;
    }
    custom[role] = header;
  }
  return { keys, measures, custom, ignored, unmappedHeaders: ignored, confidence };
}

function validateAiMapping(reply, parsedA, parsedB) {
  if (!reply || typeof reply !== 'object') return null;
  const mappingA = validateFileMapping(reply.reportA, parsedA.headers);
  const mappingB = validateFileMapping(reply.reportB, parsedB.headers);
  if (!mappingA || !mappingB) return null;

  const commonKeys = Object.keys(mappingA.keys).filter((role) => mappingB.keys[role]);
  const commonMeasures = Object.keys(mappingA.measures).filter(
    (role) => mappingB.measures[role]
  );
  const commonCustom = Object.keys(mappingA.custom).filter(
    (role) => mappingB.custom[role]
  );
  if (
    commonKeys.length === 0 ||
    (commonMeasures.length === 0 && commonCustom.length === 0)
  ) {
    return null;
  }

  return { mappingA, mappingB };
}

/**
 * Ask Gemini to map both reports' columns. Resolves to
 * { mappingA, mappingB } on success, or null on any failure
 * (including no API key) so the caller can fall back to alias
 * detection. Never throws.
 */
async function aiMapColumns(parsedA, parsedB, options = {}) {
  const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = options.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || TIMEOUT_MS);

  try {
    const response = await fetchImpl(INTERACTIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model,
        input: buildPrompt(parsedA, parsedB),
        store: false,
      }),
      signal: controller.signal,
    });
    if (!response || !response.ok) return null;

    const payload = await response.json();
    const reply = parseJsonReply(extractText(payload));
    return validateAiMapping(reply, parsedA, parsedB);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  aiMapColumns,
  buildPrompt,
  extractText,
  parseJsonReply,
  validateAiMapping,
  KEY_ROLES,
  MEASURE_ROLES,
};
