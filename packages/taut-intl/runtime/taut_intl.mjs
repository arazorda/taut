// Taut Tier-2 Package (`taut-intl`) — Host `LiveIntl` & Deterministic `SimIntl` Runtime
// Zero npm dependencies; portable across Node, Bun, browsers, and Cloudflare Workers.
//
// `LiveIntl` wraps standard JS `Intl.*` with explicit `locale` and explicit IANA `timeZone`.
// `SimIntl` is 100% self-contained and deterministic (zero host ICU/timezone dependency).

const PLURAL_CODE = {
  zero: 0,
  one: 1,
  two: 2,
  few: 3,
  many: 4,
  other: 5,
};

function okText(value) {
  return { ok: true, value: String(value), message: "" };
}

function errText(err) {
  return { ok: false, value: "", message: String(err?.message ?? err) };
}

// ===========================================================================
// 1. LiveIntl (Standard JS Intl.* with explicit locale & explicit IANA tz)
// ===========================================================================

export function live_format_datetime(locale, tz, dateStyle, timeStyle, epochMs) {
  try {
    const opts = { timeZone: tz };
    if (dateStyle && dateStyle !== "none") opts.dateStyle = dateStyle;
    if (timeStyle && timeStyle !== "none") opts.timeStyle = timeStyle;
    const fmt = new Intl.DateTimeFormat(locale, opts);
    return okText(fmt.format(new Date(epochMs)));
  } catch (e) {
    return errText(e);
  }
}

export function live_format_number(locale, style, currency, value, minFrac, maxFrac) {
  try {
    const opts = { style };
    if (style === "currency") opts.currency = currency;
    if (minFrac >= 0) opts.minimumFractionDigits = minFrac;
    if (maxFrac >= 0) opts.maximumFractionDigits = maxFrac;
    const fmt = new Intl.NumberFormat(locale, opts);
    return okText(fmt.format(value));
  } catch (e) {
    return errText(e);
  }
}

export function live_select_plural(locale, ruleType, n) {
  try {
    const pr = new Intl.PluralRules(locale, { type: ruleType });
    const cat = pr.select(n);
    return PLURAL_CODE[cat] ?? 5;
  } catch {
    return 5;
  }
}

export function live_format_relative(locale, style, value, unit) {
  try {
    const rtf = new Intl.RelativeTimeFormat(locale, { style, numeric: "auto" });
    return okText(rtf.format(value, unit));
  } catch (e) {
    return errText(e);
  }
}

export function live_compare(locale, sensitivity, a, b) {
  try {
    const col = new Intl.Collator(locale, { sensitivity });
    const d = col.compare(a, b);
    return d < 0 ? -1 : d > 0 ? 1 : 0;
  } catch {
    return a < b ? -1 : a > b ? 1 : 0;
  }
}

// ===========================================================================
// 2. SimIntl (100% Deterministic, Zero Host ICU / Ambient TimeZone Drift)
// ===========================================================================

const SIM_TZ_OFFSET_MINUTES = {
  UTC: 0,
  "Etc/UTC": 0,
  "Etc/GMT": 0,
  "Europe/London": 0,
  "Europe/Berlin": 60,
  "Europe/Paris": 60,
  "Europe/Zurich": 60,
  "Asia/Tokyo": 540,
  "Asia/Seoul": 540,
  "Asia/Singapore": 480,
  "Asia/Kolkata": 330,
  "America/New_York": -300,
  "America/Chicago": -360,
  "America/Denver": -420,
  "America/Los_Angeles": -480,
  "America/Sao_Paulo": -180,
  "Australia/Sydney": 600,
};

function simTzOffsetMinutes(tz) {
  if (Object.prototype.hasOwnProperty.call(SIM_TZ_OFFSET_MINUTES, tz)) {
    return SIM_TZ_OFFSET_MINUTES[tz];
  }
  // Support POSIX Etc/GMT+N (west) and Etc/GMT-N (east)
  const m = /^Etc\/GMT([+-])(\d{1,2})$/.exec(tz);
  if (m) {
    const h = Number(m[2]);
    if (h >= 0 && h <= 14) {
      return m[1] === "+" ? -h * 60 : h * 60;
    }
  }
  return null;
}

function pad(n, w = 2) {
  return String(Math.abs(Math.trunc(n))).padStart(w, "0");
}

function simCivilFromEpochMs(epochMs) {
  const dayMs = 86400000;
  const z = Math.floor(epochMs / dayMs);
  const rem = epochMs - z * dayMs;
  const hour = Math.floor(rem / 3600000);
  const remH = rem - hour * 3600000;
  const minute = Math.floor(remH / 60000);
  const remM = remH - minute * 60000;
  const second = Math.floor(remM / 1000);
  // Howard Hinnant civil-from-days
  const zz = z + 719468;
  const era = Math.floor((zz >= 0 ? zz : zz - 146096) / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = month <= 2 ? y + 1 : y;
  return { year, month, day, hour, minute, second };
}

const SIM_MONTHS = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  de: ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."],
  fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
  ja: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
};

function primaryLang(locale) {
  return String(locale || "en").split("-")[0].toLowerCase();
}

export function sim_format_datetime(locale, tz, dateStyle, timeStyle, epochMs) {
  const offMin = simTzOffsetMinutes(tz);
  if (offMin === null) return errText(`Unknown SimIntl timezone: ${tz}`);
  const c = simCivilFromEpochMs(epochMs + offMin * 60000);
  const lang = primaryLang(locale);
  const months = SIM_MONTHS[lang] ?? SIM_MONTHS.en;
  const offSign = offMin >= 0 ? "+" : "-";
  const offH = pad(Math.floor(Math.abs(offMin) / 60), 2);
  const offM = pad(Math.abs(offMin) % 60, 2);
  const tzLabel = offMin === 0 ? "UTC" : `UTC${offSign}${offH}:${offM}`;

  let dPart = "";
  if (dateStyle && dateStyle !== "none") {
    if (dateStyle === "short") {
      if (lang === "de") dPart = `${pad(c.day)}.${pad(c.month)}.${pad(c.year, 4)}`;
      else if (lang === "fr") dPart = `${pad(c.day)}/${pad(c.month)}/${pad(c.year, 4)}`;
      else if (lang === "ja") dPart = `${pad(c.year, 4)}/${pad(c.month)}/${pad(c.day)}`;
      else dPart = `${c.month}/${c.day}/${pad(c.year, 4)}`;
    } else if (lang === "ja") {
      dPart = `${pad(c.year, 4)}年${c.month}月${c.day}日`;
    } else if (lang === "de") {
      dPart = `${c.day}. ${months[c.month - 1]} ${pad(c.year, 4)}`;
    } else if (lang === "fr") {
      dPart = `${c.day} ${months[c.month - 1]} ${pad(c.year, 4)}`;
    } else {
      dPart = `${months[c.month - 1]} ${c.day}, ${pad(c.year, 4)}`;
    }
  }

  let tPart = "";
  if (timeStyle && timeStyle !== "none") {
    if (timeStyle === "short") {
      tPart = `${pad(c.hour)}:${pad(c.minute)}`;
    } else if (timeStyle === "medium") {
      tPart = `${pad(c.hour)}:${pad(c.minute)}:${pad(c.second)}`;
    } else {
      tPart = `${pad(c.hour)}:${pad(c.minute)}:${pad(c.second)} ${tzLabel}`;
    }
  }

  if (dPart && tPart) return okText(`${dPart}, ${tPart}`);
  if (dPart) return okText(dPart);
  if (tPart) return okText(tPart);
  return okText(`${pad(c.year, 4)}-${pad(c.month)}-${pad(c.day)}T${pad(c.hour)}:${pad(c.minute)}:${pad(c.second)} ${tzLabel}`);
}

const CURRENCY_SYM = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  CHF: "CHF",
  CAD: "CA$",
};

const CURRENCY_ZERO_DEC = new Set(["JPY", "KRW"]);

function formatGrouped(absVal, minFrac, maxFrac, groupSep, decSep) {
  const effMax = Math.max(0, Math.min(20, maxFrac));
  const effMin = Math.max(0, Math.min(effMax, minFrac));
  const fixed = absVal.toFixed(effMax);
  const [intRaw, fracRaw = ""] = fixed.split(".");
  let grouped = "";
  for (let i = 0; i < intRaw.length; i++) {
    if (i > 0 && (intRaw.length - i) % 3 === 0) grouped += groupSep;
    grouped += intRaw[i];
  }
  let frac = fracRaw;
  while (frac.length > effMin && frac.endsWith("0")) {
    frac = frac.slice(0, -1);
  }
  return frac.length > 0 ? `${grouped}${decSep}${frac}` : grouped;
}

export function sim_format_number(locale, style, currency, value, minFrac, maxFrac) {
  if (!Number.isFinite(value)) return errText("non-finite number");
  const lang = primaryLang(locale);
  const neg = value < 0;
  const abs = Math.abs(value);
  const groupSep = lang === "de" ? "." : lang === "fr" ? " " : ",";
  const decSep = lang === "de" || lang === "fr" ? "," : ".";
  const sign = neg ? "-" : "";

  if (style === "percent") {
    const num = formatGrouped(abs * 100, minFrac, maxFrac, groupSep, decSep);
    return okText(lang === "de" || lang === "fr" ? `${sign}${num} %` : `${sign}${num}%`);
  }
  if (style === "currency") {
    const sym = CURRENCY_SYM[currency] ?? currency;
    const isZeroDec = CURRENCY_ZERO_DEC.has(currency);
    const lo = isZeroDec ? 0 : minFrac;
    const hi = isZeroDec ? 0 : maxFrac;
    const num = formatGrouped(abs, lo, hi, groupSep, decSep);
    if (lang === "de" || lang === "fr") {
      return okText(`${sign}${num} ${sym}`);
    }
    return okText(`${sign}${sym}${num}`);
  }
  const num = formatGrouped(abs, minFrac, maxFrac, groupSep, decSep);
  return okText(`${sign}${num}`);
}

export function sim_select_plural(locale, ruleType, n) {
  const lang = primaryLang(locale);
  const a = Math.abs(Math.trunc(n));
  if (ruleType === "ordinal") {
    if (lang === "en") {
      const m10 = a % 10;
      const m100 = a % 100;
      if (m10 === 1 && m100 !== 11) return 1; // One
      if (m10 === 2 && m100 !== 12) return 2; // Two
      if (m10 === 3 && m100 !== 13) return 3; // Few
    }
    return 5; // Other
  }
  if (lang === "ja" || lang === "zh" || lang === "ko") return 5;
  if (lang === "fr") return a <= 1 ? 1 : 5;
  if (lang === "pl") {
    if (a === 1) return 1;
    const m10 = a % 10;
    const m100 = a % 100;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 3;
    return 4;
  }
  if (lang === "ar") {
    if (a === 0) return 0;
    if (a === 1) return 1;
    if (a === 2) return 2;
    const m100 = a % 100;
    if (m100 >= 3 && m100 <= 10) return 3;
    if (m100 >= 11 && m100 <= 99) return 4;
    return 5;
  }
  return a === 1 ? 1 : 5;
}

const SIM_REL_UNITS = {
  en: {
    second: ["second", "seconds", "sec.", "s"],
    minute: ["minute", "minutes", "min.", "m"],
    hour: ["hour", "hours", "hr.", "h"],
    day: ["day", "days", "day", "d"],
    week: ["week", "weeks", "wk.", "w"],
    month: ["month", "months", "mo.", "mo"],
    quarter: ["quarter", "quarters", "qtr.", "q"],
    year: ["year", "years", "yr.", "y"],
  },
  de: {
    second: ["Sekunde", "Sekunden", "Sek.", "Sek."],
    minute: ["Minute", "Minuten", "Min.", "Min."],
    hour: ["Stunde", "Stunden", "Std.", "Std."],
    day: ["Tag", "Tagen", "Tag(en)", "T"],
    week: ["Woche", "Wochen", "Wo.", "W"],
    month: ["Monat", "Monaten", "Mon.", "M"],
    quarter: ["Quartal", "Quartalen", "Quart.", "Q"],
    year: ["Jahr", "Jahren", "J.", "J"],
  },
  ja: {
    second: ["秒", "秒", "秒", "秒"],
    minute: ["分", "分", "分", "分"],
    hour: ["時間", "時間", "時間", "時間"],
    day: ["日", "日", "日", "日"],
    week: ["週間", "週間", "週間", "週間"],
    month: ["か月", "か月", "か月", "か月"],
    quarter: ["四半期", "四半期", "四半期", "四半期"],
    year: ["年", "年", "年", "年"],
  },
};

export function sim_format_relative(locale, style, value, unit) {
  const lang = primaryLang(locale);
  const table = SIM_REL_UNITS[lang] ?? SIM_REL_UNITS.en;
  const entry = table[unit];
  if (!entry) return errText(`Unsupported relative unit: ${unit}`);
  const abs = Math.abs(Math.trunc(value));
  const label =
    style === "narrow" ? entry[3] : style === "short" ? entry[2] : abs === 1 ? entry[0] : entry[1];

  if (lang === "de") {
    if (value === 0 && unit === "day") return okText("heute");
    if (value === -1 && unit === "day") return okText("gestern");
    if (value === 1 && unit === "day") return okText("morgen");
    return okText(value < 0 ? `vor ${abs} ${label}` : `in ${abs} ${label}`);
  }
  if (lang === "ja") {
    if (value === 0 && unit === "day") return okText("今日");
    if (value === -1 && unit === "day") return okText("昨日");
    if (value === 1 && unit === "day") return okText("明日");
    return okText(value < 0 ? `${abs}${label}前` : `${abs}${label}後`);
  }
  if (value === 0 && unit === "day") return okText("today");
  if (value === -1 && unit === "day") return okText("yesterday");
  if (value === 1 && unit === "day") return okText("tomorrow");
  return okText(value < 0 ? `${abs} ${label} ago` : `in ${abs} ${label}`);
}

function stripDiacritics(s) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function sim_compare(_locale, sensitivity, a, b) {
  let sa = String(a);
  let sb = String(b);
  if (sensitivity === "base") {
    sa = stripDiacritics(sa).toLowerCase();
    sb = stripDiacritics(sb).toLowerCase();
  } else if (sensitivity === "accent") {
    sa = sa.toLowerCase();
    sb = sb.toLowerCase();
  } else if (sensitivity === "case") {
    sa = stripDiacritics(sa);
    sb = stripDiacritics(sb);
  }
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

// ===========================================================================
// 3. Show: text for a page, from formatters that are made once
// ===========================================================================

const made = new Map();

function once(key, make) {
  let f = made.get(key);
  if (f === undefined) {
    // A page needs a few formatters. The limit only matters to a server that gets locales from visitors.
    if (made.size >= 500) made.clear();
    f = make();
    made.set(key, f);
  }
  return f;
}

// An unknown locale reads as English, and an unknown currency as its code.
function orEnglish(locale, make) {
  try {
    return make(locale);
  } catch {
    return make("en-US");
  }
}

export function show_money(locale, currency, digits, minor) {
  const known = /^[A-Za-z]{3}$/.test(currency);
  const f = once(`m ${locale} ${currency} ${digits}`, () =>
    orEnglish(locale, (tag) =>
      new Intl.NumberFormat(tag, {
        style: known ? "currency" : "decimal",
        currency: known ? currency : undefined,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })));
  return f.format(minor / 10 ** digits);
}

export function show_money_with(locale, symbol, digits, minor) {
  return show_money(locale, "EUR", digits, minor).replace("€", () => symbol);
}

export function show_day(locale, style, day) {
  const f = once(`d ${locale} ${style}`, () =>
    orEnglish(locale, (tag) => new Intl.DateTimeFormat(tag, { dateStyle: style, timeZone: "UTC" })));
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? day : f.format(at);
}

export function show_whole_money(locale, currency, digits, minor) {
  const known = /^[A-Za-z]{3}$/.test(currency);
  const f = once(`w ${locale} ${currency}`, () =>
    orEnglish(locale, (tag) =>
      new Intl.NumberFormat(tag, {
        style: known ? "currency" : "decimal",
        currency: known ? currency : undefined,
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      })));
  return f.format(minor / 10 ** digits);
}

export function show_month(locale, style, hasYear, month) {
  const f = once(`o ${locale} ${style} ${hasYear}`, () =>
    orEnglish(locale, (tag) =>
      new Intl.DateTimeFormat(tag, { month: style, year: hasYear ? "numeric" : undefined, timeZone: "UTC" })));
  const at = Date.parse(`${month}-01T00:00:00Z`);
  return Number.isNaN(at) ? month : f.format(at);
}

export function show_percent(locale, part, whole) {
  const f = once(`p ${locale}`, () =>
    orEnglish(locale, (tag) => new Intl.NumberFormat(tag, { style: "percent", maximumFractionDigits: 0 })));
  return f.format(whole === 0 ? 0 : part / whole);
}

export function plural_of(locale, n) {
  return once(`n ${locale}`, () => orEnglish(locale, (tag) => new Intl.PluralRules(tag))).select(n);
}

function inZone(zone, make) {
  try {
    return make(zone);
  } catch {
    return make("UTC");
  }
}

export function show_time(locale, zone, at) {
  const f = once(`t ${locale} ${zone}`, () =>
    orEnglish(locale, (tag) =>
      inZone(zone, (timeZone) => new Intl.DateTimeFormat(tag, { timeStyle: "short", timeZone }))));
  return Math.abs(at) <= 8.64e15 ? f.format(at).replace(/\u202f/g, " ") : "";
}

export function day_in_zone(zone, at) {
  // `Date` knows the zone of this computer, and does not need a `DateTimeFormat` for it.
  if (zone === (globalThis.Temporal?.Now?.timeZoneId?.() ?? "")) {
    const day = new Date(at);
    const year = day.getFullYear();
    const two = (n) => String(n).padStart(2, "0");
    if (year > 1900 && year < 10000) return `${year}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
  }
  const f = once(`z ${zone}`, () =>
    inZone(zone, (timeZone) =>
      new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone })));
  if (!(Math.abs(at) <= 8.64e15)) return "";
  const part = {};
  for (const { type, value } of f.formatToParts(at)) part[type] = value;
  return `${part.year.padStart(4, "0")}-${part.month}-${part.day}`;
}

export function local_zone_name() {
  // The first `DateTimeFormat` of a page takes 40 ms on a slow phone.
  return globalThis.Temporal?.Now?.timeZoneId?.() || new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
