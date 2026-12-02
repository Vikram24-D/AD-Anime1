const ANILIST_ENDPOINT = "https://graphql.anilist.co";
const JIKAN_ENDPOINT = "https://api.jikan.moe/v4";
const SESSION_KEY = "animedex_session";
const FAVORITES_KEY = "animedex_favorites_v2";
const CUSTOM_STATS_KEY = "animedex_custom_stats_v1";

const CHARACTER_FIELDS = `
  id
  name { full native alternative }
  image { large medium }
  description(asHtml: false)
  gender
  age
  dateOfBirth { year month day }
  bloodType
  favourites
  siteUrl
  media(sort: [POPULARITY_DESC], perPage: 10) {
    edges {
      characterRole
      voiceActors(language: JAPANESE, sort: [FAVOURITES_DESC]) {
        id
        name { full native }
        image { medium }
        languageV2
        siteUrl
      }
      node {
        id
        type
        format
        title { romaji english native }
        coverImage { large medium }
        startDate { year }
        episodes
        chapters
        averageScore
        genres
        siteUrl
      }
    }
  }
`;

const MEDIA_FIELDS = `
  id
  type
  format
  title { romaji english native }
  coverImage { extraLarge large medium }
  bannerImage
  description(asHtml: false)
  episodes
  chapters
  volumes
  status
  averageScore
  popularity
  favourites
  genres
  startDate { year }
  studios(isMain: true) { nodes { name } }
  characters(sort: [ROLE, FAVOURITES_DESC], perPage: 12) {
    edges {
      role
      node {
        id
        name { full native }
        image { large medium }
        gender
        age
        favourites
        siteUrl
      }
    }
  }
  siteUrl
`;

const state = {
  activeTab: "characters",
  searchType: "characters",
  query: "",
  sort: "popular",
  filter: "all",
  page: 1,
  hasNextPage: false,
  items: [],
  favorites: [],
  characterCache: new Map(),
  mediaCache: new Map(),
  jikanCache: new Map(),
  debounceTimer: null,
  isLoading: false
};

// -------------------- Pure Utility & Parsing Helpers --------------------

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHttpUrl(url) {
  if (typeof url !== "string") return "#";
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return "#";
}

function formatDateOfBirth(dob) {
  if (!dob) return "";
  const months = [
    "", "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
  ];
  const parts = [];
  if (dob.month && months[dob.month]) parts.push(months[dob.month]);
  if (dob.day) parts.push(String(dob.day));
  if (dob.year) parts.push(String(dob.year));
  return parts.join(" ").trim();
}

function normalizeText(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/__(.+?)__/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1");
}

function stripMarkdownForPreview(raw) {
  if (!raw) return "";
  return normalizeText(raw)
    .replace(/~!([\s\S]*?)!~/g, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const KEY_FIELD_MAP = [
  { key: "height", labels: ["height", "stature"] },
  { key: "weight", labels: ["weight", "mass"] },
  { key: "age", labels: ["age"] },
  { key: "birthday", labels: ["birthday", "birth date", "date of birth", "born", "dob"] },
  { key: "bloodType", labels: ["blood type", "blood"] },
  { key: "gender", labels: ["gender", "sex"] },
  { key: "origin", labels: ["origin", "birthplace", "hometown", "home", "nationality", "species", "race"] },
  { key: "occupation", labels: ["occupation", "profession", "job", "role", "position"] },
  { key: "affiliation", labels: ["affiliation", "affiliations", "team", "organization", "guild", "squad", "faction", "crew"] },
  { key: "rank", labels: ["rank", "grade", "class", "tier", "status"] },
  { key: "bounty", labels: ["bounty", "reward"] },
  {
    key: "abilities",
    labels: [
      "abilities", "ability", "powers", "power", "cursed technique", "technique",
      "techniques", "devil fruit", "quirk", "nen", "nen type", "breathing style",
      "magic", "weapons", "weapon", "zanpakuto", "stand", "skills", "specialties"
    ]
  }
];

function matchMetadataField(rawLabel) {
  const clean = rawLabel.trim().toLowerCase().replace(/[:*_-]+$/g, "").trim();
  for (const entry of KEY_FIELD_MAP) {
    if (entry.labels.includes(clean)) {
      return entry.key;
    }
  }
  return null;
}

function parseCharacterIntel(character, extraAbout = "") {
  const combinedSource = [character?.description || "", extraAbout || ""]
    .filter(Boolean)
    .join("\n");

  const normalized = normalizeText(combinedSource);
  const lines = normalized.split("\n");
  const parsed = {};
  const narrativeLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (narrativeLines.length > 0 && narrativeLines[narrativeLines.length - 1] !== "") {
        narrativeLines.push("");
      }
      continue;
    }

    const colonIndex = trimmed.indexOf(":");
    if (colonIndex > 0 && colonIndex <= 32) {
      const labelPart = trimmed.slice(0, colonIndex);
      const valuePart = trimmed.slice(colonIndex + 1).trim();
      const fieldKey = matchMetadataField(labelPart);

      if (fieldKey) {
        const cleanVal = stripMarkdownForPreview(valuePart);
        if (cleanVal && !/^[-–—?]+$/.test(cleanVal) && !/^unknown$/i.test(cleanVal)) {
          if (!parsed[fieldKey]) {
            parsed[fieldKey] = cleanVal;
          }
        }
        // Always drop metadata lines from narrative so empty fields like "Bounty:" never leak!
        continue;
      }
    }

    narrativeLines.push(trimmed);
  }

  const dobFromApi = formatDateOfBirth(character?.dateOfBirth);
  const info = {
    age: character?.age ? String(character.age) : parsed.age || "",
    gender: character?.gender || parsed.gender || "",
    birthday: dobFromApi || parsed.birthday || "",
    bloodType: character?.bloodType || parsed.bloodType || "",
    height: parsed.height || "",
    weight: parsed.weight || "",
    origin: parsed.origin || "",
    occupation: parsed.occupation || "",
    affiliation: parsed.affiliation || "",
    rank: parsed.rank || "",
    bounty: parsed.bounty || "",
    abilities: parsed.abilities || ""
  };

  const narrativeRaw = narrativeLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const previewText = stripMarkdownForPreview(narrativeRaw) ||
    [info.occupation, info.affiliation, info.abilities].filter(Boolean).join(" • ") ||
    "No detailed biography available yet.";

  return {
    info,
    narrativeRaw,
    previewText
  };
}

function formatBioHtml(rawText) {
  if (!rawText) {
    return "<p>No biography text provided for this character yet.</p>";
  }

  // Tokenize spoilers ~! ... !~ and markdown links [text](url) safely
  let working = escapeHtml(rawText);

  working = working.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    const safeUrl = escapeHtml(sanitizeHttpUrl(url));
    return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  working = working.replace(/~!([\s\S]*?)!~/g, (_, spoilerBody) => {
    return `<span class="spoiler-tag" role="button" tabindex="0" title="Click to reveal spoiler">${spoilerBody}</span>`;
  });

  return working.replace(/\n/g, "<br>");
}

function extractAbilitiesList(intel, character) {
  const tokens = [];
  if (intel.info.abilities) {
    intel.info.abilities.split(/[,;/•]+/).forEach((part) => {
      const clean = part.trim();
      if (clean && clean.length <= 48) tokens.push(clean);
    });
  }
  if (intel.info.rank) tokens.push(`Rank: ${intel.info.rank}`);
  if (intel.info.bounty) tokens.push(`Bounty: ${intel.info.bounty}`);

  const genres = new Set();
  (character?.media?.edges || []).forEach((edge) => {
    (edge?.node?.genres || []).forEach((g) => genres.add(g));
  });

  if (tokens.length === 0 && genres.size > 0) {
    Array.from(genres).slice(0, 4).forEach((g) => tokens.push(`${g} Universe`));
  }

  return Array.from(new Set(tokens)).slice(0, 8);
}

function hashSeed(input) {
  const str = String(input || "animedex");
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function deriveCombatProfile(character, intel, customStore = null) {
  const idKey = String(character?.id || "");
  if (customStore && customStore[idKey]) {
    return { ...customStore[idKey], isCustom: true };
  }

  const edges = character?.media?.edges || [];
  const isMain = edges.some((e) => e.characterRole === "MAIN");
  const allGenres = edges.flatMap((e) => e.node?.genres || []);
  const hasAction = allGenres.some((g) => ["Action", "Adventure", "Fantasy", "Supernatural", "Sci-Fi"].includes(g));
  const hasMystery = allGenres.some((g) => ["Mystery", "Psychological", "Thriller", "Drama"].includes(g));
  const hasAbilities = Boolean(intel.info.abilities || intel.info.rank || intel.info.bounty);
  const popBoost = Math.min(18, Math.round(Math.log10((character?.favourites || 10) + 10) * 4));
  const seed = hashSeed(character?.id || character?.name?.full);

  const clamp = (val) => Math.max(30, Math.min(99, Math.round(val)));
  const base = isMain ? 66 : 52;
  const actionBonus = hasAction ? 14 : -4;

  return {
    isCustom: false,
    strength: clamp(base + actionBonus + (hasAbilities ? 8 : 0) + (seed % 11) + popBoost * 0.4),
    speed: clamp(base + actionBonus + ((seed >> 3) % 13) + popBoost * 0.35),
    intelligence: clamp((hasMystery ? 78 : 64) + (isMain ? 6 : 2) + ((seed >> 6) % 12)),
    durability: clamp(base + (hasAction ? 12 : -2) + ((seed >> 9) % 12) + popBoost * 0.3),
    energy: clamp((hasAbilities ? 76 : 50) + (hasAction ? 8 : 0) + ((seed >> 12) % 14))
  };
}

function getMediaTitle(media) {
  if (!media?.title) return "Unknown Series";
  return media.title.english || media.title.romaji || media.title.native || "Unknown Series";
}

function getPrimaryMedia(character) {
  const edge = character?.media?.edges?.[0];
  if (!edge?.node) return null;
  return {
    id: edge.node.id,
    type: edge.node.type || "ANIME",
    format: edge.node.format || edge.node.type || "ANIME",
    title: getMediaTitle(edge.node),
    role: edge.characterRole || ""
  };
}

function filterAndSortItems(items, { tab, filter, sort }) {
  let list = [...items];

  if (tab === "characters" || tab === "search-characters") {
    if (filter === "Male" || filter === "Female") {
      list = list.filter((c) => (c.gender || "").toLowerCase() === filter.toLowerCase());
    } else if (filter === "has-age") {
      list = list.filter((c) => Boolean(parseCharacterIntel(c).info.age));
    }

    if (sort === "name") {
      list.sort((a, b) => (a.name?.full || "").localeCompare(b.name?.full || ""));
    } else {
      list.sort((a, b) => (b.favourites || 0) - (a.favourites || 0));
    }
  } else if (tab === "trending" || tab === "manga" || tab === "search-media") {
    if (filter && filter !== "all") {
      list = list.filter((m) => (m.format || m.type) === filter);
    }
    if (sort === "name") {
      list.sort((a, b) => getMediaTitle(a).localeCompare(getMediaTitle(b)));
    } else if (sort === "score") {
      list.sort((a, b) => (b.averageScore || 0) - (a.averageScore || 0));
    } else {
      list.sort((a, b) => (b.popularity || b.favourites || 0) - (a.popularity || a.favourites || 0));
    }
  }

  return list;
}

// -------------------- Storage Helpers --------------------

const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const GUEST_MAX_SEARCH_CREDITS = 5;
const GUEST_CREDITS_KEY = "animedex_guest_search_credits";
const USERS_STORAGE_KEY = "animedex_users";
const LOGIN_GUARD_KEY = "animedex_login_guard";
const PBKDF2_ITERATIONS = 120000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;
const SESSION_SHORT_MS = 2 * 60 * 60 * 1000;
const SESSION_REMEMBER_MS = 24 * 60 * 60 * 1000;
const GUEST_SESSION_MS = 60 * 60 * 1000;
const RESERVED_ADMIN_EMAIL = "admin@gmail.com";

const COMMON_WEAK_PASSWORDS = new Set([
  "123456",
  "12345678",
  "123456789",
  "password",
  "password1",
  "qwerty123",
  "admin123",
  "letmein",
  "welcome1"
]);

function getCryptoApi() {
  if (typeof globalThis !== "undefined" && globalThis.crypto) {
    return globalThis.crypto;
  }
  return null;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const clean = String(hex || "");
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function randomHex(byteLength = 16) {
  const cryptoApi = getCryptoApi();
  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const bytes = new Uint8Array(byteLength);
    cryptoApi.getRandomValues(bytes);
    return bytesToHex(bytes);
  }
  throw new Error("Web Crypto random generator unavailable.");
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text) {
  const cryptoApi = getCryptoApi();
  if (!cryptoApi || !cryptoApi.subtle) {
    throw new Error("Web Crypto API requires HTTPS or localhost.");
  }
  const encoded = new TextEncoder().encode(String(text));
  const digest = await cryptoApi.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassword(password, saltHex = null, iterations = PBKDF2_ITERATIONS) {
  const cryptoApi = getCryptoApi();
  if (!cryptoApi || !cryptoApi.subtle) {
    throw new Error("Web Crypto API requires HTTPS or localhost.");
  }
  const salt = saltHex || randomHex(16);
  const enc = new TextEncoder();
  const keyMaterial = await cryptoApi.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await cryptoApi.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: hexToBytes(salt),
      iterations,
      hash: "SHA-256"
    },
    keyMaterial,
    256
  );
  return {
    salt,
    iterations,
    passwordHash: bytesToHex(new Uint8Array(derived))
  };
}

async function verifyPassword(password, userRecord) {
  if (!userRecord || typeof password !== "string") return false;
  if (userRecord.passwordHash && userRecord.salt) {
    const derived = await hashPassword(
      password,
      userRecord.salt,
      userRecord.iterations || PBKDF2_ITERATIONS
    );
    return timingSafeEqualHex(derived.passwordHash, userRecord.passwordHash);
  }
  if (typeof userRecord.password === "string") {
    return timingSafeEqualHex(password, userRecord.password);
  }
  return false;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim());
}

function isAllowedEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!isValidEmail(clean)) return false;
  if (clean === RESERVED_ADMIN_EMAIL) return false;
  return true;
}

function validateNewPassword(password) {
  const value = String(password || "");
  if (value.length < 8) {
    return { valid: false, reason: "Password must be at least 8 characters long." };
  }
  if (!(/[A-Z]/.test(value) && /[a-z]/.test(value))) {
    return { valid: false, reason: "Password must include both uppercase and lowercase letters." };
  }
  if (!/[0-9]/.test(value)) {
    return { valid: false, reason: "Password must include at least one number." };
  }
  if (COMMON_WEAK_PASSWORDS.has(value.toLowerCase())) {
    return { valid: false, reason: "That password is too common. Please choose a stronger one." };
  }
  return { valid: true, reason: "" };
}

function evaluatePasswordStrength(password) {
  const value = String(password || "");
  const rules = {
    length: value.length >= 8,
    mixedCase: /[A-Z]/.test(value) && /[a-z]/.test(value),
    number: /[0-9]/.test(value),
    special: /[^A-Za-z0-9]/.test(value),
    long: value.length >= 12
  };

  let score = 0;
  if (rules.length) score += 1;
  if (rules.mixedCase) score += 1;
  if (rules.number) score += 1;
  if (rules.special) score += 1;
  if (rules.long) score += 1;

  if (!value) {
    return {
      width: "0%",
      color: "transparent",
      text: "Minimum 8 characters with upper, lower, and number",
      rules
    };
  }
  if (score <= 2) {
    return { width: "33%", color: "#f43f5e", text: "Weak password", rules };
  }
  if (score <= 3) {
    return { width: "66%", color: "#f59e0b", text: "Medium strength", rules };
  }
  return { width: "100%", color: "#10b981", text: "Strong password", rules };
}

async function ensureStoredUsers(storage = localStorage) {
  let parsed = [];
  try {
    const raw = JSON.parse(storage.getItem(USERS_STORAGE_KEY) || "[]");
    if (Array.isArray(raw)) parsed = raw;
  } catch (_) {
    parsed = [];
  }

  let changed = false;
  const migrated = [];

  for (const user of parsed) {
    if (!user || !user.email) {
      changed = true;
      continue;
    }
    const normalizedEmail = String(user.email).trim().toLowerCase();
    if (normalizedEmail === RESERVED_ADMIN_EMAIL || user.role === "Administrator") {
      changed = true;
      continue;
    }
    if (user.password && !user.passwordHash) {
      const hashed = await hashPassword(user.password);
      migrated.push({
        name: user.name || "Explorer",
        email: normalizedEmail,
        role: "Explorer",
        salt: hashed.salt,
        iterations: hashed.iterations,
        passwordHash: hashed.passwordHash,
        createdAt: user.createdAt || Date.now()
      });
      changed = true;
    } else if (user.passwordHash && user.salt) {
      migrated.push({ ...user, email: normalizedEmail, role: "Explorer" });
    }
  }

  if (changed) {
    storage.setItem(USERS_STORAGE_KEY, JSON.stringify(migrated));
  }
  return migrated;
}

async function computeSessionIntegrity(session) {
  return sha256Hex(
    `${session.token}|${session.email}|${session.role}|${session.isGuest}|${session.issuedAt}|${session.expiresAt}`
  );
}

async function createSignedSession(user, remember = true) {
  const now = Date.now();
  const isGuest = Boolean(user.isGuest);
  const ttl = isGuest
    ? GUEST_SESSION_MS
    : (remember ? SESSION_REMEMBER_MS : SESSION_SHORT_MS);

  const session = {
    token: randomHex(32),
    provider: user.provider || (isGuest ? "guest" : "local"),
    name: user.name,
    email: user.email,
    role: isGuest ? "Guest" : "Explorer",
    isGuest,
    issuedAt: now,
    expiresAt: now + ttl
  };
  session.integrity = await computeSessionIntegrity(session);
  return session;
}

async function saveSession(user, remember = true) {
  const session = await createSignedSession(user, remember);
  const payload = JSON.stringify(session);

  if (remember) {
    localStorage.setItem(SESSION_KEY, payload);
    sessionStorage.removeItem(SESSION_KEY);
  } else {
    sessionStorage.setItem(SESSION_KEY, payload);
    localStorage.removeItem(SESSION_KEY);
  }
  return session;
}

function readLoginGuard(storage = localStorage) {
  try {
    const raw = JSON.parse(storage.getItem(LOGIN_GUARD_KEY) || "{}");
    return {
      failures: Number(raw.failures || 0),
      lockedUntil: Number(raw.lockedUntil || 0)
    };
  } catch (_) {
    return { failures: 0, lockedUntil: 0 };
  }
}

function getLockoutRemainingMs(now = Date.now(), storage = localStorage) {
  const guard = readLoginGuard(storage);
  if (guard.lockedUntil > now) {
    return guard.lockedUntil - now;
  }
  return 0;
}

function recordFailedLoginAttempt(now = Date.now(), storage = localStorage) {
  const guard = readLoginGuard(storage);
  const nextFailures = (guard.lockedUntil > now ? MAX_FAILED_ATTEMPTS : guard.failures) + 1;
  const lockedUntil = nextFailures >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_MS : 0;
  const nextState = {
    failures: lockedUntil ? 0 : nextFailures,
    lockedUntil
  };
  storage.setItem(LOGIN_GUARD_KEY, JSON.stringify(nextState));
  return {
    failures: nextFailures,
    remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - nextFailures),
    lockedUntil
  };
}

function clearLoginGuard(storage = localStorage) {
  storage.removeItem(LOGIN_GUARD_KEY);
}

function getGuestSearchCredits(storage = localStorage) {
  const raw = storage.getItem(GUEST_CREDITS_KEY);
  if (raw === null || raw === undefined || raw === "") {
    storage.setItem(GUEST_CREDITS_KEY, String(GUEST_MAX_SEARCH_CREDITS));
    return GUEST_MAX_SEARCH_CREDITS;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    storage.setItem(GUEST_CREDITS_KEY, String(GUEST_MAX_SEARCH_CREDITS));
    return GUEST_MAX_SEARCH_CREDITS;
  }
  return Math.max(0, Math.min(GUEST_MAX_SEARCH_CREDITS, Math.floor(num)));
}

function consumeGuestSearchCredit(storage = localStorage) {
  const current = getGuestSearchCredits(storage);
  if (current <= 0) {
    return { allowed: false, remaining: 0 };
  }
  const next = current - 1;
  storage.setItem(GUEST_CREDITS_KEY, String(next));
  return { allowed: true, remaining: next };
}

function isSearchLockedForSession(session, storage = localStorage) {
  if (!session || !session.isGuest) return false;
  return getGuestSearchCredits(storage) <= 0;
}

async function verifySessionRecord(parsed, now = Date.now()) {
  if (!parsed || !parsed.token || !parsed.email || !parsed.issuedAt || !parsed.expiresAt || !parsed.integrity) {
    return { valid: false, reason: "auth_required" };
  }
  if (Number(parsed.expiresAt) <= now) {
    return { valid: false, reason: "expired" };
  }
  const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : null;
  if (cryptoApi && cryptoApi.subtle) {
    const raw = `${parsed.token}|${parsed.email}|${parsed.role}|${parsed.isGuest}|${parsed.issuedAt}|${parsed.expiresAt}`;
    const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    const expectedHex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    if (expectedHex !== parsed.integrity) {
      return { valid: false, reason: "invalid_session" };
    }
  }
  if (String(parsed.email).toLowerCase() === "admin@gmail.com" || parsed.role === "Administrator") {
    return { valid: false, reason: "auth_required" };
  }
  return { valid: true, session: parsed };
}

function clearStoredSession() {
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
}

async function createGuestSessionRecord() {
  return saveSession(
    {
      name: "Guest Explorer",
      email: "guest@animedex.local",
      role: "Guest",
      isGuest: true,
      provider: "guest"
    },
    false
  );
}

async function requireOrInitSession() {
  const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const check = await verifySessionRecord(parsed);
      if (check.valid) {
        return check.session;
      }
    } catch (_) {
      // Fall back to Guest session
    }
    clearStoredSession();
  }
  return createGuestSessionRecord();
}

function getScopedFavoritesKey(session) {
  const email = (session?.email || "guest").toLowerCase().replace(/[^a-z0-9@._-]/g, "");
  return `${FAVORITES_KEY}_${email}`;
}

function loadFavorites(session) {
  try {
    const key = getScopedFavoritesKey(session);
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveFavorites(list, session) {
  localStorage.setItem(getScopedFavoritesKey(session), JSON.stringify(list));
}

function loadCustomStats() {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_STATS_KEY) || "{}") || {};
  } catch (_) {
    return {};
  }
}

function saveCustomStats(id, stats) {
  const all = loadCustomStats();
  all[String(id)] = stats;
  localStorage.setItem(CUSTOM_STATS_KEY, JSON.stringify(all));
}

// -------------------- API Clients --------------------

async function fetchAniList(query, variables = {}) {
  const cleanVars = Object.fromEntries(
    Object.entries(variables).filter(([, v]) => v !== undefined && v !== null && v !== "")
  );

  const response = await fetch(ANILIST_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ query, variables: cleanVars })
  });

  if (!response.ok) {
    throw new Error(`AniList API returned HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload.errors && payload.errors.length > 0) {
    throw new Error(payload.errors[0].message || "AniList GraphQL error");
  }
  return payload.data;
}

async function searchCharactersApi(search, page = 1, perPage = 12) {
  const gql = `
    query ($page: Int, $perPage: Int, $search: String, $sort: [CharacterSort]) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { hasNextPage total }
        characters(search: $search, sort: $sort) {
          ${CHARACTER_FIELDS}
        }
      }
    }
  `;
  const sort = search ? ["SEARCH_MATCH", "FAVOURITES_DESC"] : ["FAVOURITES_DESC"];
  const data = await fetchAniList(gql, { page, perPage, search: search || undefined, sort });
  return {
    items: data.Page.characters || [],
    hasNextPage: Boolean(data.Page.pageInfo?.hasNextPage)
  };
}

async function searchMediaApi(type, search, page = 1, perPage = 12) {
  const gql = `
    query ($page: Int, $perPage: Int, $search: String, $type: MediaType, $sort: [MediaSort]) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { hasNextPage total }
        media(search: $search, type: $type, sort: $sort, isAdult: false) {
          ${MEDIA_FIELDS}
        }
      }
    }
  `;
  const sort = search ? ["SEARCH_MATCH", "POPULARITY_DESC"] : ["TRENDING_DESC", "POPULARITY_DESC"];
  const data = await fetchAniList(gql, { page, perPage, search: search || undefined, type, sort });
  return {
    items: data.Page.media || [],
    hasNextPage: Boolean(data.Page.pageInfo?.hasNextPage)
  };
}

async function fetchCharacterById(id) {
  if (state.characterCache.has(id)) return state.characterCache.get(id);
  const gql = `
    query ($id: Int) {
      Character(id: $id) {
        ${CHARACTER_FIELDS}
      }
    }
  `;
  const data = await fetchAniList(gql, { id: Number(id) });
  if (data.Character) {
    state.characterCache.set(id, data.Character);
  }
  return data.Character;
}

async function fetchMediaById(id) {
  if (state.mediaCache.has(id)) return state.mediaCache.get(id);
  const gql = `
    query ($id: Int) {
      Media(id: $id) {
        ${MEDIA_FIELDS}
      }
    }
  `;
  const data = await fetchAniList(gql, { id: Number(id) });
  if (data.Media) {
    state.mediaCache.set(id, data.Media);
  }
  return data.Media;
}

async function fetchJikanCharacterExtras(name) {
  if (!name) return null;
  const cacheKey = name.toLowerCase().trim();
  if (state.jikanCache.has(cacheKey)) {
    return state.jikanCache.get(cacheKey);
  }

  try {
    const candidates = [name.trim()];
    const normalizedName = name.trim().replace(/ou/gi, "o").replace(/uu/gi, "u");
    if (normalizedName.toLowerCase() !== candidates[0].toLowerCase()) {
      candidates.push(normalizedName);
    }

    let match = null;
    for (const queryName of candidates) {
      const searchResp = await fetch(`${JIKAN_ENDPOINT}/characters?q=${encodeURIComponent(queryName)}&limit=3`);
      if (!searchResp.ok) continue;
      const searchJson = await searchResp.json();
      if (searchJson.data && searchJson.data.length > 0) {
        match = searchJson.data[0];
        break;
      }
    }
    if (!match) return null;

    let pictures = [];
    try {
      const picResp = await fetch(`${JIKAN_ENDPOINT}/characters/${match.mal_id}/pictures`);
      if (picResp.ok) {
        const picJson = await picResp.json();
        pictures = (picJson.data || [])
          .map((p) => p?.jpg?.image_url)
          .filter((url) => Boolean(url));
      }
    } catch (_) {
      // Optional pictures gallery; ignore if rate-limited.
    }

    const result = {
      malId: match.mal_id,
      about: match.about || "",
      nicknames: match.nicknames || [],
      pictures: Array.from(new Set(pictures)).slice(0, 8)
    };
    state.jikanCache.set(cacheKey, result);
    return result;
  } catch (_) {
    return null;
  }
}

// -------------------- UI Rendering --------------------

function showToast(message) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  container.innerHTML = "";
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 2600);
}

function setStatus(message = "", isError = false) {
  const el = document.getElementById("status");
  if (!el) return;
  if (!message) {
    el.style.display = "none";
    el.textContent = "";
    el.className = "status-banner";
    return;
  }
  el.style.display = "block";
  el.textContent = message;
  el.className = isError ? "status-banner error" : "status-banner";
}

function renderSkeletons(count = 8) {
  const grid = document.getElementById("results");
  if (!grid) return;
  grid.innerHTML = Array.from({ length: count }, () => '<div class="skeleton-card"></div>').join("");
}

function isFavorited(kind, id) {
  return state.favorites.some((item) => item._kind === kind && Number(item.id) === Number(id));
}

function updateFavoritesCount() {
  const badge = document.getElementById("fav-count");
  if (badge) badge.textContent = String(state.favorites.length);
}

function toggleFavoriteItem(kind, itemData) {
  const idx = state.favorites.findIndex((f) => f._kind === kind && Number(f.id) === Number(itemData.id));
  if (idx >= 0) {
    state.favorites.splice(idx, 1);
    showToast("Removed from Favorites");
  } else {
    state.favorites.unshift({ ...itemData, _kind: kind });
    showToast(`Saved ${kind === "character" ? itemData.name?.full : getMediaTitle(itemData)} to Favorites`);
  }
  saveFavorites(state.favorites, state.session);
  updateFavoritesCount();
  if (state.activeTab === "favorites") {
    renderResults();
  } else {
    // Sync heart states on visible cards
    document.querySelectorAll(`.card-fav-btn[data-kind="${kind}"][data-id="${itemData.id}"]`).forEach((btn) => {
      const active = isFavorited(kind, itemData.id);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }
}

function buildCharacterCardHtml(char) {
  const intel = parseCharacterIntel(char);
  const primaryMedia = getPrimaryMedia(char);
  const favActive = isFavorited("character", char.id);
  const imgUrl = escapeHtml(sanitizeHttpUrl(char.image?.large || char.image?.medium || ""));
  const fullName = escapeHtml(char.name?.full || "Unknown Character");
  const nativeName = escapeHtml(char.name?.native || "");
  const favCount = Number(char.favourites || 0).toLocaleString();

  const facts = [];
  if (intel.info.age) facts.push(`<span class="mini-fact">Age: ${escapeHtml(intel.info.age)}</span>`);
  if (intel.info.height) facts.push(`<span class="mini-fact purple">Height: ${escapeHtml(intel.info.height)}</span>`);
  if (intel.info.gender) facts.push(`<span class="mini-fact">${escapeHtml(intel.info.gender)}</span>`);

  const originIcon = primaryMedia?.type === "MANGA" ? "fa-book-open" : "fa-tv";
  const originLabel = primaryMedia ? escapeHtml(primaryMedia.title) : "Anime & Manga";

  return `
    <article class="card" data-kind="character" data-id="${char.id}">
      <div class="card-media open-detail-trigger" data-kind="character" data-id="${char.id}">
        <img src="${imgUrl}" alt="${fullName}" loading="lazy" />
        <button type="button" class="card-fav-btn ${favActive ? "active" : ""}" data-kind="character" data-id="${char.id}" aria-label="Toggle favorite for ${fullName}" aria-pressed="${favActive}">
          <i class="fa-solid fa-heart" aria-hidden="true"></i>
        </button>
        <span class="card-stat-pill"><i class="fa-solid fa-heart" aria-hidden="true"></i> ${favCount}</span>
      </div>
      <div class="card-body">
        <div class="card-origin"><i class="fa-solid ${originIcon}" aria-hidden="true"></i> <span>${originLabel}</span></div>
        <h4 class="card-title">${fullName}</h4>
        ${nativeName ? `<div class="card-native">${nativeName}</div>` : ""}
        ${facts.length ? `<div class="card-mini-facts">${facts.join("")}</div>` : ""}
        <p class="card-desc">${escapeHtml(intel.previewText)}</p>
        <div class="card-footer">
          <button type="button" class="btn-details open-detail-trigger" data-kind="character" data-id="${char.id}">
            <i class="fa-solid fa-id-card" aria-hidden="true"></i>
            <span>View Dossier</span>
          </button>
        </div>
      </div>
    </article>
  `;
}

function buildMediaCardHtml(media) {
  const favActive = isFavorited("media", media.id);
  const title = escapeHtml(getMediaTitle(media));
  const nativeTitle = escapeHtml(media.title?.native || "");
  const imgUrl = escapeHtml(sanitizeHttpUrl(media.coverImage?.large || media.coverImage?.medium || ""));
  const score = media.averageScore ? `${media.averageScore}%` : "N/A";
  const formatLabel = escapeHtml(media.format || media.type || "ANIME");
  const countText = media.type === "MANGA"
    ? (media.chapters ? `${media.chapters} ch` : "Ongoing")
    : (media.episodes ? `${media.episodes} eps` : "Ongoing");
  const year = media.startDate?.year ? ` • ${media.startDate.year}` : "";
  const preview = stripMarkdownForPreview(media.description) || "No synopsis available.";
  const genres = (media.genres || []).slice(0, 3)
    .map((g) => `<span class="mini-fact">${escapeHtml(g)}</span>`)
    .join("");

  return `
    <article class="card" data-kind="media" data-id="${media.id}">
      <div class="card-media open-detail-trigger" data-kind="media" data-id="${media.id}">
        <img src="${imgUrl}" alt="${title}" loading="lazy" />
        <button type="button" class="card-fav-btn ${favActive ? "active" : ""}" data-kind="media" data-id="${media.id}" aria-label="Toggle favorite for ${title}" aria-pressed="${favActive}">
          <i class="fa-solid fa-heart" aria-hidden="true"></i>
        </button>
        <span class="card-stat-pill score"><i class="fa-solid fa-star" aria-hidden="true"></i> ${score}</span>
      </div>
      <div class="card-body">
        <div class="card-origin"><i class="fa-solid ${media.type === "MANGA" ? "fa-book-open" : "fa-tv"}" aria-hidden="true"></i> <span>${formatLabel} • ${countText}${year}</span></div>
        <h4 class="card-title">${title}</h4>
        ${nativeTitle ? `<div class="card-native">${nativeTitle}</div>` : ""}
        ${genres ? `<div class="card-mini-facts">${genres}</div>` : ""}
        <p class="card-desc">${escapeHtml(preview)}</p>
        <div class="card-footer">
          <button type="button" class="btn-details open-detail-trigger" data-kind="media" data-id="${media.id}">
            <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
            <span>View Details</span>
          </button>
        </div>
      </div>
    </article>
  `;
}

function getEffectiveViewMode() {
  if (state.activeTab === "favorites") return "favorites";
  if (state.query) {
    return state.searchType === "characters" ? "search-characters" : "search-media";
  }
  return state.activeTab;
}

function updateFilterDropdownOptions(mode) {
  const filterSelect = document.getElementById("filter-select");
  const sortSelect = document.getElementById("sort-select");
  if (!filterSelect || !sortSelect) return;

  const isCharMode = mode === "characters" || mode === "search-characters";
  const currentFilter = filterSelect.value;

  if (isCharMode) {
    filterSelect.innerHTML = `
      <option value="all">All Genders</option>
      <option value="Male">Male</option>
      <option value="Female">Female</option>
      <option value="has-age">Has Age Info</option>
    `;
    sortSelect.innerHTML = `
      <option value="popular">Most Popular</option>
      <option value="name">Alphabetical</option>
    `;
  } else if (mode === "favorites") {
    filterSelect.innerHTML = `
      <option value="all">All Saved</option>
      <option value="character">Characters Only</option>
      <option value="media">Anime &amp; Manga Only</option>
    `;
    sortSelect.innerHTML = `
      <option value="recent">Recently Saved</option>
      <option value="name">Alphabetical</option>
    `;
  } else {
    filterSelect.innerHTML = `
      <option value="all">All Formats</option>
      <option value="TV">TV Series</option>
      <option value="MOVIE">Movies</option>
      <option value="MANGA">Manga</option>
      <option value="ONE_SHOT">One-Shot</option>
      <option value="NOVEL">Light Novel</option>
    `;
    sortSelect.innerHTML = `
      <option value="popular">Most Popular</option>
      <option value="score">Highest Rated</option>
      <option value="name">Alphabetical</option>
    `;
  }

  if (Array.from(filterSelect.options).some((o) => o.value === currentFilter)) {
    filterSelect.value = currentFilter;
  } else {
    state.filter = "all";
  }
}

function renderResults() {
  const grid = document.getElementById("results");
  const countBadge = document.getElementById("results-count");
  const loadMoreWrap = document.getElementById("load-more-wrap");
  if (!grid || !countBadge) return;

  const mode = getEffectiveViewMode();
  let displayed = [];

  if (mode === "favorites") {
    displayed = [...state.favorites];
    if (state.filter === "character" || state.filter === "media") {
      displayed = displayed.filter((item) => item._kind === state.filter);
    }
    if (state.sort === "name") {
      displayed.sort((a, b) => {
        const nameA = a._kind === "character" ? (a.name?.full || "") : getMediaTitle(a);
        const nameB = b._kind === "character" ? (b.name?.full || "") : getMediaTitle(b);
        return nameA.localeCompare(nameB);
      });
    }
    if (loadMoreWrap) loadMoreWrap.style.display = "none";
  } else {
    displayed = filterAndSortItems(state.items, {
      tab: mode,
      filter: state.filter,
      sort: state.sort
    });
    if (loadMoreWrap) {
      loadMoreWrap.style.display = state.hasNextPage ? "flex" : "none";
    }
  }

  countBadge.textContent = `${displayed.length} item${displayed.length === 1 ? "" : "s"}`;

  if (displayed.length === 0) {
    setStatus(
      mode === "favorites"
        ? "No favorites saved yet. Click the heart icon on any character, anime, or manga card!"
        : "No results matched your search or filter. Try clearing the filter or searching another name."
    );
    grid.innerHTML = "";
    return;
  }

  setStatus("");
  grid.innerHTML = displayed
    .map((item) => {
      const isChar = item._kind === "character" || Boolean(item.name && !item.title);
      return isChar ? buildCharacterCardHtml(item) : buildMediaCardHtml(item);
    })
    .join("");
}

// -------------------- Dossier Modals --------------------

function openLightbox(url) {
  const overlay = document.getElementById("image-lightbox");
  const img = document.getElementById("lightbox-img");
  if (!overlay || !img) return;
  img.src = sanitizeHttpUrl(url);
  overlay.style.display = "flex";
}

function closeLightbox() {
  const overlay = document.getElementById("image-lightbox");
  if (overlay) overlay.style.display = "none";
}

function openModalShell(html) {
  const overlay = document.getElementById("detail-modal");
  const content = document.getElementById("modal-content");
  if (!overlay || !content) return;
  content.innerHTML = html;
  overlay.style.display = "flex";
  document.body.style.overflow = "hidden";
}

function closeDetailModal() {
  const overlay = document.getElementById("detail-modal");
  if (overlay) overlay.style.display = "none";
  document.body.style.overflow = "";
}

function renderStatsRows(stats, editable = false) {
  const rows = [
    { key: "strength", label: "Strength" },
    { key: "speed", label: "Speed & Agility" },
    { key: "intelligence", label: "Intelligence & Tactics" },
    { key: "durability", label: "Durability" },
    { key: "energy", label: "Energy / Abilities" }
  ];

  return rows
    .map(
      ({ key, label }) => `
        <div class="stat-row">
          <div class="stat-row-top">
            <span>${label}</span>
            <span id="stat-val-${key}">${stats[key]} / 100</span>
          </div>
          <div class="stat-bar-track">
            <div class="stat-bar-fill" id="stat-bar-${key}" style="width:${stats[key]}%;"></div>
          </div>
          ${editable ? `<input type="range" class="stat-slider" data-stat-key="${key}" min="10" max="100" value="${stats[key]}" aria-label="Adjust ${label}" />` : ""}
        </div>
      `
    )
    .join("");
}

function renderCharacterDossierModal(character, jikanExtras = null) {
  const intel = parseCharacterIntel(character, jikanExtras?.about || "");
  const customStore = loadCustomStats();
  let combatProfile = deriveCombatProfile(character, intel, customStore);
  const abilities = extractAbilitiesList(intel, character);
  const favActive = isFavorited("character", character.id);

  const mainImage = sanitizeHttpUrl(character.image?.large || character.image?.medium || "");
  const galleryImages = Array.from(
    new Set([mainImage, ...(jikanExtras?.pictures || [])].filter((u) => u && u !== "#"))
  );

  const aliases = Array.from(
    new Set([...(character.name?.alternative || []), ...(jikanExtras?.nicknames || [])].filter(Boolean))
  );

  const infoEntries = [
    { label: "Age", value: intel.info.age || "Unknown" },
    { label: "Gender", value: intel.info.gender || "Unknown" },
    { label: "Height", value: intel.info.height || "Not listed" },
    { label: "Weight", value: intel.info.weight || "Not listed" },
    { label: "Birthday", value: intel.info.birthday || "Unknown" },
    { label: "Blood Type", value: intel.info.bloodType || "Unknown" },
    { label: "Origin / Species", value: intel.info.origin || "Not listed" },
    { label: "Occupation", value: intel.info.occupation || "Not listed" },
    { label: "Affiliation", value: intel.info.affiliation || "Not listed" }
  ];

  const mediaEdges = character.media?.edges || [];
  const mediaHtml = mediaEdges.length
    ? mediaEdges
        .map((edge) => {
          const m = edge.node;
          if (!m) return "";
          const mTitle = escapeHtml(getMediaTitle(m));
          const mCover = escapeHtml(sanitizeHttpUrl(m.coverImage?.medium || m.coverImage?.large || ""));
          const format = escapeHtml(m.format || m.type || "");
          const role = escapeHtml(edge.characterRole || "");
          const year = m.startDate?.year ? ` • ${m.startDate.year}` : "";
          return `
            <button type="button" class="media-chip-card open-media-from-modal" data-media-id="${m.id}">
              <img src="${mCover}" alt="${mTitle}" />
              <div class="media-chip-info">
                <div class="media-chip-title">${mTitle}</div>
                <div class="media-chip-meta">${format}${year} ${role ? `• ${role}` : ""}</div>
              </div>
            </button>
          `;
        })
        .join("")
    : '<p class="stat-note">No anime or manga appearances returned.</p>';

  const voiceMap = new Map();
  mediaEdges.forEach((edge) => {
    (edge.voiceActors || []).forEach((va) => {
      if (va && !voiceMap.has(va.id)) {
        voiceMap.set(va.id, va);
      }
    });
  });
  const voiceActors = Array.from(voiceMap.values()).slice(0, 6);
  const voiceHtml = voiceActors.length
    ? voiceActors
        .map((va) => {
          const vaName = escapeHtml(va.name?.full || "Unknown");
          const vaImg = escapeHtml(sanitizeHttpUrl(va.image?.medium || ""));
          const vaLang = escapeHtml(va.languageV2 || "Japanese");
          const vaUrl = escapeHtml(sanitizeHttpUrl(va.siteUrl || "#"));
          return `
            <a class="media-chip-card" href="${vaUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
              <img src="${vaImg}" alt="${vaName}" />
              <div class="media-chip-info">
                <div class="media-chip-title">${vaName}</div>
                <div class="media-chip-meta">${vaLang} VA</div>
              </div>
            </a>
          `;
        })
        .join("")
    : "";

  const galleryHtml = galleryImages.length > 1
    ? `
      <div class="gallery-strip" id="dossier-gallery">
        ${galleryImages
          .map(
            (url, idx) => `
              <button type="button" class="gallery-thumb ${idx === 0 ? "active" : ""}" data-img="${escapeHtml(url)}" aria-label="View artwork ${idx + 1}">
                <img src="${escapeHtml(url)}" alt="Artwork ${idx + 1}" />
              </button>
            `
          )
          .join("")}
      </div>
    `
    : `<span class="stat-note" id="gallery-loading-note">${jikanExtras ? "" : "Checking MAL for extra images..."}</span>`;

  openModalShell(`
    <div class="dossier-hero">
      <div class="dossier-media-col">
        <img id="dossier-main-img" class="dossier-portrait" src="${escapeHtml(mainImage)}" alt="${escapeHtml(character.name?.full || "")}" title="Click to enlarge" />
        ${galleryHtml}
      </div>
      <div class="dossier-header">
        <h2 id="modal-title">${escapeHtml(character.name?.full || "Unknown Character")}</h2>
        ${character.name?.native ? `<div class="dossier-native">${escapeHtml(character.name.native)}</div>` : ""}
        ${aliases.length ? `<div class="dossier-aliases"><strong>Also known as:</strong> ${escapeHtml(aliases.join(", "))}</div>` : ""}

        <div class="dossier-badges">
          <span class="dossier-badge pink"><i class="fa-solid fa-heart" aria-hidden="true"></i> ${Number(character.favourites || 0).toLocaleString()} Favorites</span>
          ${intel.info.rank ? `<span class="dossier-badge amber"><i class="fa-solid fa-crown" aria-hidden="true"></i> ${escapeHtml(intel.info.rank)}</span>` : ""}
          ${intel.info.bounty ? `<span class="dossier-badge cyan"><i class="fa-solid fa-coins" aria-hidden="true"></i> Bounty: ${escapeHtml(intel.info.bounty)}</span>` : ""}
        </div>

        <div class="dossier-actions">
          <a href="${escapeHtml(sanitizeHttpUrl(character.siteUrl || "#"))}" target="_blank" rel="noopener noreferrer" class="btn-modal-primary">
            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i> View on AniList
          </a>
          <button type="button" id="modal-fav-btn" class="btn-modal-secondary ${favActive ? "active" : ""}">
            <i class="fa-solid fa-heart" aria-hidden="true"></i> ${favActive ? "Favorited" : "Add to Favorites"}
          </button>
        </div>
      </div>
    </div>

    <section class="dossier-section">
      <h3 class="dossier-section-title"><span><i class="fa-solid fa-address-card" aria-hidden="true"></i> Personal Information</span></h3>
      <div class="info-grid">
        ${infoEntries
          .map(
            (entry) => `
              <div class="info-tile">
                <span class="info-tile-label">${escapeHtml(entry.label)}</span>
                <span class="info-tile-value">${escapeHtml(entry.value)}</span>
              </div>
            `
          )
          .join("")}
      </div>
    </section>

    <section class="dossier-section">
      <div class="dossier-section-title">
        <span><i class="fa-solid fa-bolt" aria-hidden="true"></i> Strength, Abilities &amp; Combat Profile</span>
        <button type="button" id="toggle-edit-stats" class="btn-autofill" style="padding:5px 10px;border-radius:8px;border:1px solid rgba(56,189,248,0.4);background:rgba(56,189,248,0.14);color:#e0f2fe;cursor:pointer;font-size:0.78rem;">
          Customize Stats
        </button>
      </div>
      ${abilities.length ? `<div class="abilities-tags">${abilities.map((a) => `<span class="ability-chip">${escapeHtml(a)}</span>`).join("")}</div>` : ""}
      <div class="stats-grid" id="combat-stats-grid">${renderStatsRows(combatProfile, false)}</div>
      <p class="stat-note" id="combat-stats-note">
        ${combatProfile.isCustom ? "Showing your saved custom combat ratings." : "Auto-estimated from character bio, rank, and series genres (click Customize Stats to set exact ratings)."}
      </p>
    </section>

    <section class="dossier-section">
      <h3 class="dossier-section-title"><span><i class="fa-solid fa-scroll" aria-hidden="true"></i> Biography &amp; Lore</span></h3>
      <div class="bio-text">${formatBioHtml(intel.narrativeRaw)}</div>
    </section>

    <section class="dossier-section">
      <h3 class="dossier-section-title"><span><i class="fa-solid fa-film" aria-hidden="true"></i> Anime &amp; Manga Appearances</span></h3>
      <div class="media-list">${mediaHtml}</div>
    </section>

    ${
      voiceHtml
        ? `
      <section class="dossier-section">
        <h3 class="dossier-section-title"><span><i class="fa-solid fa-microphone-lines" aria-hidden="true"></i> Voice Actors</span></h3>
        <div class="media-list">${voiceHtml}</div>
      </section>
    `
        : ""
    }
  `);

  // Wire gallery switching & zoom
  const mainImgEl = document.getElementById("dossier-main-img");
  if (mainImgEl) {
    mainImgEl.addEventListener("click", () => openLightbox(mainImgEl.src));
  }
  document.querySelectorAll("#dossier-gallery .gallery-thumb").forEach((thumb) => {
    thumb.addEventListener("click", () => {
      const nextUrl = thumb.getAttribute("data-img");
      if (mainImgEl && nextUrl) mainImgEl.src = nextUrl;
      document.querySelectorAll("#dossier-gallery .gallery-thumb").forEach((t) => t.classList.remove("active"));
      thumb.classList.add("active");
    });
  });

  // Wire spoilers
  document.querySelectorAll(".spoiler-tag").forEach((el) => {
    const reveal = () => el.classList.toggle("revealed");
    el.addEventListener("click", reveal);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        reveal();
      }
    });
  });

  // Wire modal favorite button
  const modalFavBtn = document.getElementById("modal-fav-btn");
  if (modalFavBtn) {
    modalFavBtn.addEventListener("click", () => {
      toggleFavoriteItem("character", character);
      const active = isFavorited("character", character.id);
      modalFavBtn.classList.toggle("active", active);
      modalFavBtn.innerHTML = `<i class="fa-solid fa-heart" aria-hidden="true"></i> ${active ? "Favorited" : "Add to Favorites"}`;
    });
  }

  // Wire custom stat editor
  let isEditingStats = false;
  const toggleStatsBtn = document.getElementById("toggle-edit-stats");
  const statsGrid = document.getElementById("combat-stats-grid");
  const statsNote = document.getElementById("combat-stats-note");

  if (toggleStatsBtn && statsGrid) {
    toggleStatsBtn.addEventListener("click", () => {
      isEditingStats = !isEditingStats;
      toggleStatsBtn.textContent = isEditingStats ? "Save Stats" : "Customize Stats";
      statsGrid.innerHTML = renderStatsRows(combatProfile, isEditingStats);

      if (isEditingStats) {
        statsGrid.querySelectorAll(".stat-slider").forEach((slider) => {
          slider.addEventListener("input", () => {
            const key = slider.getAttribute("data-stat-key");
            const val = Number(slider.value);
            combatProfile[key] = val;
            const valLabel = document.getElementById(`stat-val-${key}`);
            const bar = document.getElementById(`stat-bar-${key}`);
            if (valLabel) valLabel.textContent = `${val} / 100`;
            if (bar) bar.style.width = `${val}%`;
          });
        });
      } else {
        combatProfile.isCustom = true;
        saveCustomStats(character.id, combatProfile);
        if (statsNote) statsNote.textContent = "Saved your custom combat ratings locally.";
        showToast("Custom stats saved!");
      }
    });
  }

  // Wire cross-navigation to Anime/Manga modal
  document.querySelectorAll(".open-media-from-modal").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mediaId = Number(btn.getAttribute("data-media-id"));
      if (mediaId) await openMediaDetail(mediaId);
    });
  });
}

function renderMediaDossierModal(media) {
  const title = escapeHtml(getMediaTitle(media));
  const nativeTitle = escapeHtml(media.title?.native || "");
  const cover = escapeHtml(sanitizeHttpUrl(media.coverImage?.extraLarge || media.coverImage?.large || ""));
  const favActive = isFavorited("media", media.id);
  const studios = (media.studios?.nodes || []).map((s) => s.name).filter(Boolean).join(", ") || "N/A";
  const countLabel = media.type === "MANGA"
    ? `${media.chapters || "?"} Chapters / ${media.volumes || "?"} Vols`
    : `${media.episodes || "?"} Episodes`;

  const infoEntries = [
    { label: "Type", value: media.type || "ANIME" },
    { label: "Format", value: media.format || "N/A" },
    { label: "Status", value: media.status || "Unknown" },
    { label: "Length", value: countLabel },
    { label: "Year", value: media.startDate?.year ? String(media.startDate.year) : "TBA" },
    { label: "Studio", value: studios }
  ];

  const charsHtml = (media.characters?.edges || [])
    .map((edge) => {
      const c = edge.node;
      if (!c) return "";
      const cName = escapeHtml(c.name?.full || "Unknown");
      const cImg = escapeHtml(sanitizeHttpUrl(c.image?.medium || c.image?.large || ""));
      return `
        <button type="button" class="media-chip-card open-char-from-modal" data-char-id="${c.id}">
          <img src="${cImg}" alt="${cName}" />
          <div class="media-chip-info">
            <div class="media-chip-title">${cName}</div>
            <div class="media-chip-meta">${escapeHtml(edge.role || "CHARACTER")}</div>
          </div>
        </button>
      `;
    })
    .join("");

  openModalShell(`
    <div class="dossier-hero">
      <div class="dossier-media-col">
        <img class="dossier-portrait" src="${cover}" alt="${title}" />
      </div>
      <div class="dossier-header">
        <h2 id="modal-title">${title}</h2>
        ${nativeTitle ? `<div class="dossier-native">${nativeTitle}</div>` : ""}
        <div class="dossier-badges">
          <span class="dossier-badge amber"><i class="fa-solid fa-star" aria-hidden="true"></i> ${media.averageScore ? `${media.averageScore}% Score` : "Unrated"}</span>
          <span class="dossier-badge pink"><i class="fa-solid fa-heart" aria-hidden="true"></i> ${Number(media.favourites || 0).toLocaleString()} Favorites</span>
        </div>
        <div class="abilities-tags">
          ${(media.genres || []).map((g) => `<span class="ability-chip">${escapeHtml(g)}</span>`).join("")}
        </div>
        <div class="dossier-actions">
          <a href="${escapeHtml(sanitizeHttpUrl(media.siteUrl || "#"))}" target="_blank" rel="noopener noreferrer" class="btn-modal-primary">
            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i> View on AniList
          </a>
          <button type="button" id="modal-fav-btn" class="btn-modal-secondary ${favActive ? "active" : ""}">
            <i class="fa-solid fa-heart" aria-hidden="true"></i> ${favActive ? "Favorited" : "Add to Favorites"}
          </button>
        </div>
      </div>
    </div>

    <section class="dossier-section">
      <h3 class="dossier-section-title"><span><i class="fa-solid fa-circle-info" aria-hidden="true"></i> Series Overview</span></h3>
      <div class="info-grid">
        ${infoEntries
          .map(
            (e) => `
              <div class="info-tile">
                <span class="info-tile-label">${escapeHtml(e.label)}</span>
                <span class="info-tile-value">${escapeHtml(e.value)}</span>
              </div>
            `
          )
          .join("")}
      </div>
    </section>

    <section class="dossier-section">
      <h3 class="dossier-section-title"><span><i class="fa-solid fa-align-left" aria-hidden="true"></i> Synopsis</span></h3>
      <div class="bio-text">${formatBioHtml(normalizeText(media.description || "No synopsis available."))}</div>
    </section>

    ${
      charsHtml
        ? `
      <section class="dossier-section">
        <h3 class="dossier-section-title"><span><i class="fa-solid fa-users" aria-hidden="true"></i> Characters (Click to View Dossier)</span></h3>
        <div class="media-list">${charsHtml}</div>
      </section>
    `
        : ""
    }
  `);

  const modalFavBtn = document.getElementById("modal-fav-btn");
  if (modalFavBtn) {
    modalFavBtn.addEventListener("click", () => {
      toggleFavoriteItem("media", media);
      const active = isFavorited("media", media.id);
      modalFavBtn.classList.toggle("active", active);
      modalFavBtn.innerHTML = `<i class="fa-solid fa-heart" aria-hidden="true"></i> ${active ? "Favorited" : "Add to Favorites"}`;
    });
  }

  document.querySelectorAll(".open-char-from-modal").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const charId = Number(btn.getAttribute("data-char-id"));
      if (charId) await openCharacterDetail(charId);
    });
  });
}

async function openCharacterDetail(charId) {
  let char = state.items.find((c) => Number(c.id) === Number(charId)) ||
    state.favorites.find((c) => c._kind === "character" && Number(c.id) === Number(charId)) ||
    state.characterCache.get(Number(charId));

  if (!char || !char.media) {
    openModalShell('<p style="padding:40px;text-align:center;color:#94a3b8;">Loading character dossier...</p>');
    try {
      char = await fetchCharacterById(charId);
    } catch (err) {
      openModalShell(`<p style="padding:30px;color:#fecdd3;">Failed to load character details: ${escapeHtml(err.message)}</p>`);
      return;
    }
  }

  if (!char) return;
  state.characterCache.set(Number(char.id), char);

  // Render immediately from AniList, then enrich seamlessly with Jikan pictures/about
  renderCharacterDossierModal(char, null);
  const jikanExtras = await fetchJikanCharacterExtras(char.name?.full);
  const modalVisible = document.getElementById("detail-modal")?.style.display !== "none";
  const currentTitle = document.getElementById("modal-title")?.textContent;
  if (modalVisible && currentTitle === (char.name?.full || "Unknown Character")) {
    if (jikanExtras) {
      renderCharacterDossierModal(char, jikanExtras);
    } else {
      const noteEl = document.getElementById("gallery-loading-note");
      if (noteEl) noteEl.remove();
    }
  }
}

async function openMediaDetail(mediaId) {
  openModalShell('<p style="padding:40px;text-align:center;color:#94a3b8;">Loading series details...</p>');
  try {
    const media = await fetchMediaById(mediaId);
    if (media) renderMediaDossierModal(media);
  } catch (err) {
    openModalShell(`<p style="padding:30px;color:#fecdd3;">Failed to load series details: ${escapeHtml(err.message)}</p>`);
  }
}

// -------------------- Data Loading & Autocomplete --------------------

async function loadViewData(append = false) {
  if (state.isLoading) return;
  const mode = getEffectiveViewMode();
  updateFilterDropdownOptions(mode);

  if (mode === "favorites") {
    document.getElementById("section-title").textContent = "Your Saved Favorites";
    renderResults();
    return;
  }

  state.isLoading = true;
  if (!append) {
    state.page = 1;
    renderSkeletons(8);
  }

  const refreshBtn = document.getElementById("refresh-btn");
  if (refreshBtn) refreshBtn.classList.add("spinning");

  const titleEl = document.getElementById("section-title");
  try {
    let result = { items: [], hasNextPage: false };

    if (mode === "search-characters") {
      if (titleEl) titleEl.textContent = `Character Search: "${state.query}"`;
      result = await searchCharactersApi(state.query, state.page, 12);
    } else if (mode === "search-media") {
      const type = state.searchType === "manga" ? "MANGA" : "ANIME";
      if (titleEl) titleEl.textContent = `${type === "MANGA" ? "Manga" : "Anime"} Search: "${state.query}"`;
      result = await searchMediaApi(type, state.query, state.page, 12);
    } else if (mode === "trending") {
      if (titleEl) titleEl.textContent = "Trending Anime";
      result = await searchMediaApi("ANIME", "", state.page, 12);
    } else if (mode === "manga") {
      if (titleEl) titleEl.textContent = "Trending Manga & Light Novels";
      result = await searchMediaApi("MANGA", "", state.page, 12);
    } else {
      if (titleEl) titleEl.textContent = "Popular Anime & Manga Characters";
      result = await searchCharactersApi("", state.page, 12);
    }

    result.items.forEach((item) => {
      if (item.name && !item.title) state.characterCache.set(Number(item.id), item);
      else state.mediaCache.set(Number(item.id), item);
    });

    state.items = append ? [...state.items, ...result.items] : result.items;
    state.hasNextPage = result.hasNextPage;
    renderResults();
  } catch (err) {
    setStatus(`Unable to fetch data from AniList: ${err.message}. Check your internet connection and click Refresh.`, true);
    if (!append) {
      document.getElementById("results").innerHTML = "";
    }
  } finally {
    state.isLoading = false;
    if (refreshBtn) refreshBtn.classList.remove("spinning");
  }
}

async function fetchAutocompleteSuggestions(query) {
  const box = document.getElementById("search-suggestions");
  if (!box) return;
  if (isSearchLockedForSession(state.session)) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  if (!query || query.trim().length < 2) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }

  try {
    if (state.searchType === "characters") {
      const res = await searchCharactersApi(query.trim(), 1, 5);
      if (!res.items.length) {
        box.style.display = "none";
        return;
      }
      box.innerHTML = res.items
        .map((c) => {
          const primary = getPrimaryMedia(c);
          const intel = parseCharacterIntel(c);
          const sub = [primary?.title, intel.info.age ? `Age ${intel.info.age}` : "", intel.info.height]
            .filter(Boolean)
            .join(" • ");
          return `
            <button type="button" class="suggestion-item" data-kind="character" data-id="${c.id}">
              <img src="${escapeHtml(sanitizeHttpUrl(c.image?.medium || c.image?.large || ""))}" alt="" />
              <div class="suggestion-meta">
                <span class="suggestion-title">${escapeHtml(c.name?.full || "")}</span>
                <span class="suggestion-sub">${escapeHtml(sub || "Character")}</span>
              </div>
            </button>
          `;
        })
        .join("");
      box.style.display = "block";
    } else {
      const type = state.searchType === "manga" ? "MANGA" : "ANIME";
      const res = await searchMediaApi(type, query.trim(), 1, 5);
      if (!res.items.length) {
        box.style.display = "none";
        return;
      }
      box.innerHTML = res.items
        .map((m) => `
          <button type="button" class="suggestion-item" data-kind="media" data-id="${m.id}">
            <img src="${escapeHtml(sanitizeHttpUrl(m.coverImage?.medium || m.coverImage?.large || ""))}" alt="" />
            <div class="suggestion-meta">
              <span class="suggestion-title">${escapeHtml(getMediaTitle(m))}</span>
              <span class="suggestion-sub">${escapeHtml(m.format || m.type)} ${m.startDate?.year ? `• ${m.startDate.year}` : ""}</span>
            </div>
          </button>
        `)
        .join("");
      box.style.display = "block";
    }
  } catch (_) {
    box.style.display = "none";
  }
}

// -------------------- Initialization --------------------

function renderUserMenu(session) {
  const avatarEl = document.getElementById("user-avatar");
  const nameEl = document.getElementById("user-name");
  const roleEl = document.getElementById("user-role");
  const logoutBtn = document.getElementById("logout-btn");
  const authLabel = document.getElementById("auth-action-label");
  const authIcon = document.getElementById("auth-action-icon");
  const profileBtn = document.getElementById("profile-btn");

  if (avatarEl) avatarEl.textContent = session.name.trim().charAt(0).toUpperCase() || "G";
  if (nameEl) nameEl.textContent = session.name;
  if (roleEl) roleEl.textContent = session.isGuest ? "Profile · Guest" : (session.role || "Explorer");
  if (authLabel) authLabel.textContent = session.isGuest ? "Login" : "Logout";
  if (authIcon) {
    authIcon.className = session.isGuest ? "fa-solid fa-right-to-bracket" : "fa-solid fa-arrow-right-from-bracket";
  }
  if (logoutBtn) {
    logoutBtn.classList.toggle("is-login", Boolean(session.isGuest));
    logoutBtn.title = session.isGuest ? "Login" : "Sign Out";
    logoutBtn.setAttribute("aria-label", session.isGuest ? "Login" : "Sign Out");
  }
  if (profileBtn) {
    profileBtn.title = session.isGuest ? "Open Profile & Login" : `Profile (${session.email})`;
  }
}

async function applySessionState(session) {
  state.session = session;
  renderUserMenu(session);
  state.favorites = loadFavorites(session);
  updateFavoritesCount();
  applySearchCreditGate();
  if (state.activeTab === "favorites") {
    renderResults();
  }
}

async function switchToGuestSession(noticeMessage = "Signed out to Guest mode.") {
  clearStoredSession();
  const guestSession = await createGuestSessionRecord();
  await applySessionState(guestSession);
  closeProfileModal();
  if (noticeMessage) showToast(noticeMessage);
}

function showProfileAuthAlert(el, message, type = "error") {
  if (!el) return;
  if (!message) {
    el.textContent = "";
    el.className = "profile-auth-alert";
    return;
  }
  el.textContent = message;
  el.className = `profile-auth-alert show ${type}`;
}

function setProfileAuthTab(tabName) {
  const loginForm = document.getElementById("profile-login-form");
  const signupForm = document.getElementById("profile-signup-form");
  const alertEl = document.getElementById("profile-auth-alert");
  showProfileAuthAlert(alertEl, "");

  document.querySelectorAll(".profile-tab-btn").forEach((btn) => {
    const active = btn.getAttribute("data-auth-tab") === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  if (loginForm) loginForm.style.display = tabName === "login" ? "block" : "none";
  if (signupForm) signupForm.style.display = tabName === "signup" ? "block" : "none";
}

function updateRuleIndicator(id, met) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle("met", met);
  const icon = el.querySelector("i");
  if (icon) icon.className = met ? "fa-solid fa-circle-check" : "fa-regular fa-circle";
}

function updateSignupStrengthUi(passwordValue) {
  const strengthBar = document.getElementById("strength-bar");
  const strengthLabel = document.getElementById("strength-label");
  const result = evaluatePasswordStrength(passwordValue);
  if (strengthBar) {
    strengthBar.style.width = result.width;
    strengthBar.style.backgroundColor = result.color;
  }
  if (strengthLabel) strengthLabel.textContent = result.text;
  updateRuleIndicator("rule-len", result.rules.length);
  updateRuleIndicator("rule-case", result.rules.mixedCase);
  updateRuleIndicator("rule-num", result.rules.number);
}

function resetProfileAuthForms() {
  const loginForm = document.getElementById("profile-login-form");
  const signupForm = document.getElementById("profile-signup-form");
  const rememberInput = document.getElementById("remember-me");
  const alertEl = document.getElementById("profile-auth-alert");

  if (loginForm) loginForm.reset();
  if (rememberInput) rememberInput.checked = true;
  if (signupForm) signupForm.reset();
  updateSignupStrengthUi("");
  showProfileAuthAlert(alertEl, "");

  document.querySelectorAll(".profile-toggle-pw").forEach((btn) => {
    const targetId = btn.getAttribute("data-target");
    const input = document.getElementById(targetId);
    if (input) input.type = "password";
    const icon = btn.querySelector("i");
    if (icon) icon.className = "fa-solid fa-eye";
    btn.setAttribute("aria-label", "Show password");
  });
}

function openProfileModal(defaultTab = "login") {
  const modal = document.getElementById("profile-modal");
  const authView = document.getElementById("profile-auth-view");
  const accountView = document.getElementById("profile-account-view");
  const alertEl = document.getElementById("profile-auth-alert");
  if (!modal) return;

  resetProfileAuthForms();

  const isGuest = !state.session || state.session.isGuest;
  if (authView) authView.style.display = isGuest ? "block" : "none";
  if (accountView) accountView.style.display = isGuest ? "none" : "block";

  if (isGuest) {
    setProfileAuthTab(defaultTab);
    const remainingMs = getLockoutRemainingMs();
    if (remainingMs > 0) {
      showProfileAuthAlert(alertEl, `Too many failed sign-in attempts. Locked for ${Math.ceil(remainingMs / 1000)}s.`);
    }
  } else {
    const avatar = document.getElementById("profile-account-avatar");
    const nameEl = document.getElementById("profile-account-name");
    const emailEl = document.getElementById("profile-account-email");
    const favCountEl = document.getElementById("profile-fav-count");
    if (avatar) avatar.textContent = state.session.name.trim().charAt(0).toUpperCase() || "E";
    if (nameEl) nameEl.textContent = state.session.name;
    if (emailEl) emailEl.textContent = state.session.email;
    if (favCountEl) favCountEl.textContent = String(state.favorites.length);
  }

  modal.style.display = "flex";
}

function closeProfileModal() {
  const modal = document.getElementById("profile-modal");
  if (modal) modal.style.display = "none";
  resetProfileAuthForms();
}

function syncLockoutUi(alertEl, submitBtn) {
  let timerId = null;

  const refresh = () => {
    const remainingMs = getLockoutRemainingMs();
    if (remainingMs > 0) {
      const secs = Math.ceil(remainingMs / 1000);
      if (submitBtn) submitBtn.disabled = true;
      showProfileAuthAlert(alertEl, `Too many failed sign-in attempts. Locked for ${secs}s.`);
      return true;
    }
    if (submitBtn) submitBtn.disabled = false;
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    return false;
  };

  if (refresh()) {
    timerId = setInterval(refresh, 1000);
  }

  return () => {
    if (!timerId && refresh()) {
      timerId = setInterval(refresh, 1000);
    }
  };
}

function wireProfileAuthModal() {
  const modal = document.getElementById("profile-modal");
  const closeBtn = document.getElementById("profile-close-btn");
  const alertEl = document.getElementById("profile-auth-alert");
  const signOutBtn = document.getElementById("profile-signout-btn");

  if (closeBtn) closeBtn.addEventListener("click", closeProfileModal);
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeProfileModal();
    });
  }

  document.querySelectorAll(".profile-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setProfileAuthTab(btn.getAttribute("data-auth-tab") || "login");
    });
  });

  document.querySelectorAll(".profile-toggle-pw").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-target");
      const input = document.getElementById(targetId);
      if (!input) return;
      const isHidden = input.type === "password";
      input.type = isHidden ? "text" : "password";
      const icon = btn.querySelector("i");
      if (icon) icon.className = isHidden ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
      btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
    });
  });

  if (signOutBtn) {
    signOutBtn.addEventListener("click", () => switchToGuestSession("Signed out to Guest mode."));
  }

  const loginForm = document.getElementById("profile-login-form");
  if (loginForm) {
    const emailInput = document.getElementById("login-email");
    const passwordInput = document.getElementById("login-password");
    const rememberInput = document.getElementById("remember-me");
    const submitBtn = document.getElementById("login-submit-btn");
    const triggerLockoutWatch = syncLockoutUi(alertEl, submitBtn);

    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (getLockoutRemainingMs() > 0) {
        triggerLockoutWatch();
        return;
      }

      const email = (emailInput?.value || "").trim().toLowerCase();
      if (!isAllowedEmail(email)) {
        showProfileAuthAlert(alertEl, "Please enter a valid email address.");
        return;
      }

      const password = passwordInput?.value || "";
      if (!password) {
        showProfileAuthAlert(alertEl, "Please enter your password.");
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      try {
        const users = await ensureStoredUsers();
        const user = users.find((u) => u.email === email);
        const valid = user ? await verifyPassword(password, user) : false;

        if (!valid) {
          const guardResult = recordFailedLoginAttempt();
          if (guardResult.lockedUntil) {
            triggerLockoutWatch();
          } else {
            showProfileAuthAlert(
              alertEl,
              `Invalid email or password (${guardResult.remainingAttempts} attempt${guardResult.remainingAttempts === 1 ? "" : "s"} remaining before 60s lockout).`
            );
            if (submitBtn) submitBtn.disabled = false;
          }
          return;
        }

        clearLoginGuard();
        const session = await saveSession(
          {
            provider: "local",
            name: user.name || email.split("@")[0],
            email: user.email,
            role: "Explorer",
            isGuest: false
          },
          Boolean(rememberInput && rememberInput.checked)
        );
        loginForm.reset();
        if (rememberInput) rememberInput.checked = true;
        await applySessionState(session);
        closeProfileModal();
        showToast(`Welcome back, ${session.name}!`);
      } catch (err) {
        showProfileAuthAlert(alertEl, err.message || "Could not sign in.");
      } finally {
        if (submitBtn && getLockoutRemainingMs() <= 0) submitBtn.disabled = false;
      }
    });
  }

  const signupForm = document.getElementById("profile-signup-form");
  if (signupForm) {
    const nameInput = document.getElementById("signup-name");
    const emailInput = document.getElementById("signup-email");
    const passwordInput = document.getElementById("signup-password");
    const confirmInput = document.getElementById("signup-confirm");
    const submitBtn = document.getElementById("signup-submit-btn");

    if (passwordInput) {
      passwordInput.addEventListener("input", () => {
        updateSignupStrengthUi(passwordInput.value);
      });
    }

    signupForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = (nameInput?.value || "").trim();
      const email = (emailInput?.value || "").trim().toLowerCase();
      const password = passwordInput?.value || "";
      const confirm = confirmInput?.value || "";

      if (name.length < 2 || name.length > 50) {
        showProfileAuthAlert(alertEl, "Display name must be between 2 and 50 characters.");
        return;
      }
      if (!isAllowedEmail(email)) {
        showProfileAuthAlert(alertEl, "Please enter a valid email address.");
        return;
      }
      const pwCheck = validateNewPassword(password);
      if (!pwCheck.valid) {
        showProfileAuthAlert(alertEl, pwCheck.reason);
        return;
      }
      if (password !== confirm) {
        showProfileAuthAlert(alertEl, "Passwords do not match.");
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      try {
        const users = await ensureStoredUsers();
        if (users.some((u) => u.email === email)) {
          showProfileAuthAlert(alertEl, "An account with this email already exists. Please sign in.");
          return;
        }

        const hashed = await hashPassword(password);
        users.push({
          name,
          email,
          role: "Explorer",
          salt: hashed.salt,
          iterations: hashed.iterations,
          passwordHash: hashed.passwordHash,
          createdAt: Date.now()
        });
        localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));

        const session = await saveSession(
          {
            provider: "local",
            name,
            email,
            role: "Explorer",
            isGuest: false
          },
          true
        );
        signupForm.reset();
        await applySessionState(session);
        closeProfileModal();
        showToast(`Account created! Welcome, ${session.name}.`);
      } catch (err) {
        showProfileAuthAlert(alertEl, err.message || "Could not create account.");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }
}

function initUserMenu(session) {
  renderUserMenu(session);
  const profileBtn = document.getElementById("profile-btn");
  const logoutBtn = document.getElementById("logout-btn");

  if (profileBtn) {
    profileBtn.addEventListener("click", () => openProfileModal("login"));
  }
  if (logoutBtn) {
    logoutBtn.addEventListener("click", () => {
      if (!state.session || state.session.isGuest) {
        openProfileModal("login");
      } else {
        switchToGuestSession("Signed out to Guest mode.");
      }
    });
  }
}

function startIdleTimeoutWatcher() {
  let idleTimer = null;
  const reset = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (state.session && !state.session.isGuest) {
        switchToGuestSession("Signed out due to 30 minutes of inactivity.");
      }
    }, IDLE_TIMEOUT_MS);
  };
  ["click", "keydown", "mousemove", "scroll"].forEach((evt) => {
    window.addEventListener(evt, reset, { passive: true });
  });
  reset();
}

function applySearchCreditGate() {
  const bar = document.getElementById("guest-credits-bar");
  const panel = document.getElementById("search-panel");
  const searchInput = document.getElementById("search-input");
  const searchTypeSelect = document.getElementById("search-type");
  const searchBtn = document.getElementById("search-submit-btn");
  const clearBtn = document.getElementById("clear-search-btn");
  const suggestionsBox = document.getElementById("search-suggestions");
  const tagButtons = document.querySelectorAll(".tag-btn");

  const isGuest = Boolean(state.session && state.session.isGuest);
  if (!isGuest) {
    if (bar) bar.style.display = "none";
    if (panel) panel.classList.remove("search-locked");
    if (searchInput) {
      searchInput.placeholder = "Search character, anime, or manga (e.g. Gojo, Luffy, Sung Jinwoo)...";
    }
    [searchInput, searchTypeSelect, searchBtn, clearBtn, ...tagButtons].forEach((el) => {
      if (el) el.disabled = false;
    });
    return;
  }

  const remaining = getGuestSearchCredits();
  const locked = remaining <= 0;

  if (panel) panel.classList.toggle("search-locked", locked);
  [searchInput, searchTypeSelect, searchBtn, clearBtn, ...tagButtons].forEach((el) => {
    if (el) el.disabled = locked;
  });

  if (locked) {
    if (searchInput) {
      searchInput.value = "";
      searchInput.placeholder = "Search mode locked — 0 guest credits remaining. Sign in to continue searching.";
    }
    if (clearBtn) clearBtn.style.display = "none";
    if (suggestionsBox) {
      suggestionsBox.style.display = "none";
      suggestionsBox.innerHTML = "";
    }
  } else if (searchInput) {
    searchInput.placeholder = `Search character, anime, or manga (${remaining} guest credit${remaining === 1 ? "" : "s"} left)...`;
  }

  if (bar) {
    const dots = Array.from({ length: GUEST_MAX_SEARCH_CREDITS }, (_, idx) => (
      `<span class="credit-dot ${idx < remaining ? "" : "spent"}" aria-hidden="true"></span>`
    )).join("");

    bar.className = locked ? "guest-credits-bar locked" : "guest-credits-bar";
    bar.style.display = "flex";
    bar.innerHTML = `
      <div class="guest-credits-info">
        <i class="fa-solid ${locked ? "fa-lock" : "fa-ticket"}" aria-hidden="true"></i>
        <span>${
          locked
            ? "<strong>Search Mode Off:</strong> All 5 guest search credits used (0 / 5 left). Sign in for unlimited searches."
            : `<strong>Guest Search Credits:</strong> ${remaining} / ${GUEST_MAX_SEARCH_CREDITS} remaining`
        }</span>
        <span class="credit-dots" aria-label="${remaining} of ${GUEST_MAX_SEARCH_CREDITS} credits left">${dots}</span>
      </div>
      <button type="button" id="guest-unlock-btn" class="btn-unlock-search">
        <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i> Sign In for Unlimited
      </button>
    `;

    const unlockBtn = document.getElementById("guest-unlock-btn");
    if (unlockBtn) {
      unlockBtn.addEventListener("click", () => {
        openProfileModal("login");
      });
    }
  }
}

function authorizeSearchAttempt() {
  if (!state.session || !state.session.isGuest) return true;
  const result = consumeGuestSearchCredit();
  applySearchCreditGate();
  if (!result.allowed) {
    showToast("Search mode is turned off in Guest mode (0 credits left). Please sign in!");
    return false;
  }
  if (result.remaining === 0) {
    showToast("Last guest search credit used — search mode is now off. Sign in for unlimited searches.");
  } else {
    showToast(`Guest search credit used (${result.remaining} left).`);
  }
  return true;
}

async function initDashboard() {
  try {
    await ensureStoredUsers();
  } catch (_) {
    // Ignore storage migration errors
  }

  const session = await requireOrInitSession();
  state.session = session;

  initUserMenu(session);
  wireProfileAuthModal();
  startIdleTimeoutWatcher();
  state.favorites = loadFavorites(session);
  updateFavoritesCount();
  applySearchCreditGate();

  const searchForm = document.getElementById("search-form");
  const searchInput = document.getElementById("search-input");
  const searchTypeSelect = document.getElementById("search-type");
  const clearBtn = document.getElementById("clear-search-btn");
  const suggestionsBox = document.getElementById("search-suggestions");

  if (searchTypeSelect) {
    searchTypeSelect.addEventListener("change", () => {
      if (isSearchLockedForSession(state.session)) return;
      state.searchType = searchTypeSelect.value;
      if (state.query) loadViewData(false);
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      if (isSearchLockedForSession(state.session)) return;
      const val = searchInput.value;
      if (clearBtn) clearBtn.style.display = val ? "grid" : "none";
      clearTimeout(state.debounceTimer);
      state.debounceTimer = setTimeout(() => fetchAutocompleteSuggestions(val), 280);
    });
  }

  if (clearBtn && searchInput) {
    clearBtn.addEventListener("click", () => {
      if (isSearchLockedForSession(state.session)) return;
      searchInput.value = "";
      state.query = "";
      clearBtn.style.display = "none";
      if (suggestionsBox) suggestionsBox.style.display = "none";
      loadViewData(false);
    });
  }

  if (suggestionsBox) {
    suggestionsBox.addEventListener("click", async (e) => {
      const btn = e.target.closest(".suggestion-item");
      if (!btn) return;
      suggestionsBox.style.display = "none";
      if (!authorizeSearchAttempt()) return;
      const kind = btn.getAttribute("data-kind");
      const id = Number(btn.getAttribute("data-id"));
      if (kind === "character") await openCharacterDetail(id);
      else await openMediaDetail(id);
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-input-wrap")) {
        suggestionsBox.style.display = "none";
      }
    });
  }

  if (searchForm && searchInput) {
    searchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (suggestionsBox) suggestionsBox.style.display = "none";
      const nextQuery = searchInput.value.trim();
      if (nextQuery && !authorizeSearchAttempt()) return;
      state.query = nextQuery;
      state.activeTab = state.searchType === "characters" ? "characters" : (state.searchType === "manga" ? "manga" : "trending");
      document.querySelectorAll(".tab-btn").forEach((t) => {
        t.classList.toggle("active", t.getAttribute("data-tab") === state.activeTab);
      });
      loadViewData(false);
    });
  }

  // Quick search tags
  document.querySelectorAll(".tag-btn").forEach((tag) => {
    tag.addEventListener("click", () => {
      if (!authorizeSearchAttempt()) return;
      const q = tag.getAttribute("data-query") || "";
      if (searchInput) searchInput.value = q;
      if (clearBtn) clearBtn.style.display = "grid";
      if (searchTypeSelect) searchTypeSelect.value = "characters";
      state.searchType = "characters";
      state.query = q;
      state.activeTab = "characters";
      document.querySelectorAll(".tab-btn").forEach((t) => {
        t.classList.toggle("active", t.getAttribute("data-tab") === "characters");
      });
      loadViewData(false);
    });
  });

  // Top nav tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-tab");
      if (!tab) return;
      state.activeTab = tab;
      if (tab !== "favorites") {
        state.query = "";
        if (searchInput) searchInput.value = "";
        if (clearBtn) clearBtn.style.display = "none";
      }
      document.querySelectorAll(".tab-btn").forEach((t) => t.classList.remove("active"));
      btn.classList.add("active");
      loadViewData(false);
    });
  });

  // Filter, sort, refresh, load more
  const filterSelect = document.getElementById("filter-select");
  if (filterSelect) {
    filterSelect.addEventListener("change", () => {
      state.filter = filterSelect.value;
      renderResults();
    });
  }

  const sortSelect = document.getElementById("sort-select");
  if (sortSelect) {
    sortSelect.addEventListener("change", () => {
      state.sort = sortSelect.value;
      renderResults();
    });
  }

  const refreshBtn = document.getElementById("refresh-btn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", () => loadViewData(false));
  }

  const loadMoreBtn = document.getElementById("load-more-btn");
  if (loadMoreBtn) {
    loadMoreBtn.addEventListener("click", () => {
      if (state.hasNextPage && !state.isLoading) {
        state.page += 1;
        loadViewData(true);
      }
    });
  }

  // Event delegation on cards grid
  const resultsGrid = document.getElementById("results");
  if (resultsGrid) {
    resultsGrid.addEventListener("click", async (e) => {
      const favBtn = e.target.closest(".card-fav-btn");
      if (favBtn) {
        e.stopPropagation();
        const kind = favBtn.getAttribute("data-kind");
        const id = Number(favBtn.getAttribute("data-id"));
        const item = state.items.find((x) => Number(x.id) === id) ||
          state.favorites.find((x) => x._kind === kind && Number(x.id) === id);
        if (item) toggleFavoriteItem(kind, item);
        return;
      }

      const detailTrigger = e.target.closest(".open-detail-trigger");
      if (detailTrigger) {
        const kind = detailTrigger.getAttribute("data-kind");
        const id = Number(detailTrigger.getAttribute("data-id"));
        if (kind === "character") await openCharacterDetail(id);
        else await openMediaDetail(id);
      }
    });
  }

  // Modal & Lightbox close handlers
  const modalOverlay = document.getElementById("detail-modal");
  const modalCloseBtn = document.getElementById("modal-close-btn");
  if (modalCloseBtn) modalCloseBtn.addEventListener("click", closeDetailModal);
  if (modalOverlay) {
    modalOverlay.addEventListener("click", (e) => {
      if (e.target === modalOverlay) closeDetailModal();
    });
  }

  const lightboxOverlay = document.getElementById("image-lightbox");
  const lightboxCloseBtn = document.getElementById("lightbox-close-btn");
  if (lightboxCloseBtn) lightboxCloseBtn.addEventListener("click", closeLightbox);
  if (lightboxOverlay) {
    lightboxOverlay.addEventListener("click", (e) => {
      if (e.target === lightboxOverlay) closeLightbox();
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const profileModal = document.getElementById("profile-modal");
      if (lightboxOverlay && lightboxOverlay.style.display !== "none") {
        closeLightbox();
      } else if (profileModal && profileModal.style.display !== "none") {
        closeProfileModal();
      } else {
        closeDetailModal();
      }
    }
  });

  loadViewData(false);
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initDashboard);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    escapeHtml,
    sanitizeHttpUrl,
    formatDateOfBirth,
    stripMarkdownForPreview,
    parseCharacterIntel,
    formatBioHtml,
    extractAbilitiesList,
    deriveCombatProfile,
    filterAndSortItems,
    getMediaTitle,
    verifySessionRecord,
    hashPassword,
    verifyPassword,
    isValidEmail,
    isAllowedEmail,
    validateNewPassword,
    evaluatePasswordStrength,
    createSignedSession,
    ensureStoredUsers,
    GUEST_MAX_SEARCH_CREDITS,
    getGuestSearchCredits,
    consumeGuestSearchCredit,
    isSearchLockedForSession
  };
}
