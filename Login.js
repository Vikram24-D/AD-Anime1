const USERS_STORAGE_KEY = "animedex_users";
const SESSION_STORAGE_KEY = "animedex_session";
const LOGIN_GUARD_KEY = "animedex_login_guard";

const PBKDF2_ITERATIONS = 120000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;
const SESSION_SHORT_MS = 2 * 60 * 60 * 1000;
const SESSION_REMEMBER_MS = 24 * 60 * 60 * 1000;
const GUEST_SESSION_MS = 60 * 60 * 1000;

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

const DEFAULT_DEMO_EMAIL = "admin@gmail.com";
const DEFAULT_DEMO_SECRET = "123456";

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
  // Legacy fallback for unmigrated storage entries
  if (typeof userRecord.password === "string") {
    return timingSafeEqualHex(password, userRecord.password);
  }
  return false;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim());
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

async function ensureStoredUsers() {
  let parsed = [];
  try {
    const raw = JSON.parse(localStorage.getItem(USERS_STORAGE_KEY) || "[]");
    if (Array.isArray(raw)) parsed = raw;
  } catch (_) {
    parsed = [];
  }

  let changed = false;
  const migrated = [];

  for (const user of parsed) {
    if (!user || !user.email) continue;
    if (user.password && !user.passwordHash) {
      const hashed = await hashPassword(user.password);
      migrated.push({
        name: user.name || "Explorer",
        email: user.email.toLowerCase(),
        role: user.role || "Explorer",
        salt: hashed.salt,
        iterations: hashed.iterations,
        passwordHash: hashed.passwordHash,
        createdAt: user.createdAt || Date.now()
      });
      changed = true;
    } else if (user.passwordHash && user.salt) {
      migrated.push(user);
    }
  }

  if (migrated.length === 0) {
    const demoHashed = await hashPassword(DEFAULT_DEMO_SECRET);
    migrated.push({
      name: "Admin",
      email: DEFAULT_DEMO_EMAIL,
      role: "Administrator",
      salt: demoHashed.salt,
      iterations: demoHashed.iterations,
      passwordHash: demoHashed.passwordHash,
      createdAt: Date.now()
    });
    changed = true;
  }

  if (changed) {
    localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(migrated));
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
  const ttl = isGuest ? GUEST_SESSION_MS : (remember ? SESSION_REMEMBER_MS : SESSION_SHORT_MS);
  const session = {
    token: randomHex(32),
    name: user.name,
    email: user.email,
    role: user.role || "Explorer",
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
    localStorage.setItem(SESSION_STORAGE_KEY, payload);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } else {
    sessionStorage.setItem(SESSION_STORAGE_KEY, payload);
    localStorage.removeItem(SESSION_STORAGE_KEY);
  }
  return session;
}

// -------------------- Rate Limit & Lockout Guard --------------------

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

// -------------------- UI Wiring --------------------

function showAlert(el, message, type = "error") {
  if (!el) return;
  el.textContent = message;
  el.className = `auth-alert show ${type}`;
}

function wirePasswordToggles() {
  document.querySelectorAll(".toggle-password").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-target");
      const input = document.getElementById(targetId);
      if (!input) return;
      const isHidden = input.type === "password";
      input.type = isHidden ? "text" : "password";
      const icon = btn.querySelector("i");
      if (icon) {
        icon.className = isHidden ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
      }
      btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
    });
  });
}

function updateRuleIndicator(id, met) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle("met", met);
  const icon = el.querySelector("i");
  if (icon) {
    icon.className = met ? "fa-solid fa-circle-check" : "fa-regular fa-circle";
  }
}

function syncLockoutUi(alertEl, submitBtn) {
  let timerId = null;

  const refresh = () => {
    const remainingMs = getLockoutRemainingMs();
    if (remainingMs > 0) {
      const secs = Math.ceil(remainingMs / 1000);
      if (submitBtn) submitBtn.disabled = true;
      showAlert(alertEl, `Too many failed sign-in attempts. Locked for ${secs}s.`);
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

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", async () => {
    wirePasswordToggles();
    const alertEl = document.getElementById("auth-alert");

    const params = new URLSearchParams(window.location.search);
    const reason = params.get("reason");
    if (reason === "auth_required") {
      showAlert(alertEl, "Please sign in or choose Guest mode to access AnimeDex.");
    } else if (reason === "expired") {
      showAlert(alertEl, "Your session expired. Please sign in again.");
    } else if (reason === "idle") {
      showAlert(alertEl, "Signed out due to 30 minutes of inactivity.");
    } else if (reason === "invalid_session") {
      showAlert(alertEl, "Session verification failed. Please sign in again.");
    }

    try {
      await ensureStoredUsers();
    } catch (err) {
      showAlert(alertEl, err.message || "Secure crypto unavailable in this browser context.");
    }

    const loginForm = document.getElementById("login-form");
    if (loginForm) {
      const emailInput = document.getElementById("login-email");
      const passwordInput = document.getElementById("login-password");
      const rememberInput = document.getElementById("remember-me");
      const autofillBtn = document.getElementById("autofill-btn");
      const guestBtn = document.getElementById("guest-btn");
      const submitBtn = document.getElementById("login-submit-btn");

      const triggerLockoutWatch = syncLockoutUi(alertEl, submitBtn);

      if (autofillBtn) {
        autofillBtn.addEventListener("click", () => {
          emailInput.value = DEFAULT_DEMO_EMAIL;
          passwordInput.value = DEFAULT_DEMO_SECRET;
          showAlert(alertEl, "Demo credentials filled. Click Sign In to continue.", "success");
        });
      }

      if (guestBtn) {
        guestBtn.addEventListener("click", async () => {
          await saveSession(
            {
              name: "Guest Explorer",
              email: "guest@animedex.local",
              role: "Guest",
              isGuest: true
            },
            false
          );
          window.location.href = "AD-Anime.html";
        });
      }

      loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (getLockoutRemainingMs() > 0) {
          triggerLockoutWatch();
          return;
        }

        const email = emailInput.value.trim().toLowerCase();
        const password = passwordInput.value;

        if (!isValidEmail(email) || !password) {
          showAlert(alertEl, "Please enter a valid email address and password.");
          return;
        }

        if (submitBtn) submitBtn.disabled = true;
        try {
          const users = await ensureStoredUsers();
          const candidate = users.find((u) => u.email.toLowerCase() === email);
          const valid = candidate ? await verifyPassword(password, candidate) : false;

          if (!valid) {
            const guardResult = recordFailedLoginAttempt();
            if (guardResult.lockedUntil) {
              triggerLockoutWatch();
            } else {
              showAlert(
                alertEl,
                `Invalid email or password (${guardResult.remainingAttempts} attempt${guardResult.remainingAttempts === 1 ? "" : "s"} remaining before 60s lockout).`
              );
              if (submitBtn) submitBtn.disabled = false;
            }
            return;
          }

          clearLoginGuard();
          await saveSession(candidate, Boolean(rememberInput && rememberInput.checked));
          showAlert(alertEl, `Welcome back, ${candidate.name}! Redirecting...`, "success");
          setTimeout(() => {
            window.location.href = "AD-Anime.html";
          }, 250);
        } catch (err) {
          if (submitBtn) submitBtn.disabled = false;
          showAlert(alertEl, err.message || "Authentication error.");
        }
      });
    }

    const signupForm = document.getElementById("signup-form");
    if (signupForm) {
      const nameInput = document.getElementById("signup-name");
      const emailInput = document.getElementById("signup-email");
      const passwordInput = document.getElementById("signup-password");
      const confirmInput = document.getElementById("signup-confirm");
      const strengthBar = document.getElementById("strength-bar");
      const strengthLabel = document.getElementById("strength-label");

      if (passwordInput && strengthBar && strengthLabel) {
        passwordInput.addEventListener("input", () => {
          const result = evaluatePasswordStrength(passwordInput.value);
          strengthBar.style.width = result.width;
          strengthBar.style.backgroundColor = result.color;
          strengthLabel.textContent = result.text;
          updateRuleIndicator("rule-len", result.rules.length);
          updateRuleIndicator("rule-case", result.rules.mixedCase);
          updateRuleIndicator("rule-num", result.rules.number);
        });
      }

      signupForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = nameInput.value.trim();
        const email = emailInput.value.trim().toLowerCase();
        const password = passwordInput.value;
        const confirm = confirmInput.value;

        if (name.length < 2 || name.length > 50) {
          showAlert(alertEl, "Display name must be between 2 and 50 characters.");
          return;
        }
        if (!isValidEmail(email)) {
          showAlert(alertEl, "Please enter a valid email address.");
          return;
        }
        const pwCheck = validateNewPassword(password);
        if (!pwCheck.valid) {
          showAlert(alertEl, pwCheck.reason);
          return;
        }
        if (password !== confirm) {
          showAlert(alertEl, "Passwords do not match.");
          return;
        }

        try {
          const users = await ensureStoredUsers();
          if (users.some((u) => u.email.toLowerCase() === email)) {
            showAlert(alertEl, "An account with that email already exists. Please sign in.");
            return;
          }

          const hashed = await hashPassword(password);
          const newUser = {
            name,
            email,
            role: "Explorer",
            salt: hashed.salt,
            iterations: hashed.iterations,
            passwordHash: hashed.passwordHash,
            createdAt: Date.now()
          };
          users.push(newUser);
          localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
          await saveSession(newUser, true);

          showAlert(alertEl, "Account created securely! Launching AnimeDex...", "success");
          setTimeout(() => {
            window.location.href = "AD-Anime.html";
          }, 300);
        } catch (err) {
          showAlert(alertEl, err.message || "Could not create account.");
        }
      });
    }
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    PBKDF2_ITERATIONS,
    MAX_FAILED_ATTEMPTS,
    LOCKOUT_MS,
    timingSafeEqualHex,
    hashPassword,
    verifyPassword,
    isValidEmail,
    validateNewPassword,
    evaluatePasswordStrength,
    computeSessionIntegrity,
    createSignedSession,
    getLockoutRemainingMs,
    recordFailedLoginAttempt,
    clearLoginGuard
  };
}
