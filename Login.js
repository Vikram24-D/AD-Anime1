const USERS_STORAGE_KEY = "animedex_users";
const SESSION_STORAGE_KEY = "animedex_session";
const LOGIN_GUARD_KEY = "animedex_login_guard";
const SUPABASE_CFG_STORAGE_KEY = "animedex_supabase_cfg";

const PBKDF2_ITERATIONS = 120000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;
const OTP_RESEND_COOLDOWN_SEC = 60;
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

function isAllowedGmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!isValidEmail(clean)) return false;
  if (clean === RESERVED_ADMIN_EMAIL) return false;
  return /^[^\s@]+@gmail\.com$/i.test(clean);
}

function isValidOtpCode(code) {
  return /^\d{6}$/.test(String(code || "").trim());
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

// -------------------- Supabase Config & Auth REST Client --------------------

function getSupabaseConfig(storage = localStorage) {
  const fileCfg = (typeof window !== "undefined" && window.ANIMEDEX_CONFIG) || {};
  let localCfg = {};
  try {
    localCfg = JSON.parse(storage.getItem(SUPABASE_CFG_STORAGE_KEY) || "{}") || {};
  } catch (_) {
    localCfg = {};
  }

  const url = String(fileCfg.SUPABASE_URL || localCfg.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = String(fileCfg.SUPABASE_ANON_KEY || localCfg.SUPABASE_ANON_KEY || "").trim();
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && anonKey.length > 20;

  return { url, anonKey, configured };
}

function buildSupabaseHeaders(cfg, accessToken = null) {
  const headers = {
    "Content-Type": "application/json",
    apikey: cfg.anonKey
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  } else if (cfg.anonKey && cfg.anonKey.startsWith("eyJ")) {
    headers.Authorization = `Bearer ${cfg.anonKey}`;
  }
  return headers;
}

async function supabaseAuthRequest(cfg, endpointPath, body = {}, accessToken = null) {
  if (!cfg || !cfg.configured) {
    throw new Error("Supabase Auth is not configured yet. Add your Supabase URL & Anon Key in config.js or Setup.");
  }

  const response = await fetch(`${cfg.url}/auth/v1${endpointPath}`, {
    method: "POST",
    headers: buildSupabaseHeaders(cfg, accessToken),
    body: JSON.stringify(body)
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = payload.msg || payload.error_description || payload.message || payload.error || `HTTP ${response.status}`;
    throw new Error(msg);
  }
  return payload;
}

// -------------------- Signed Sessions --------------------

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
    : (user.expiresInSec ? Number(user.expiresInSec) * 1000 : (remember ? SESSION_REMEMBER_MS : SESSION_SHORT_MS));

  const session = {
    token: randomHex(32),
    provider: user.provider || (isGuest ? "guest" : "supabase"),
    accessToken: user.accessToken || "",
    refreshToken: user.refreshToken || "",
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

function startResendCooldown(btn, baseLabel = "Resend OTP") {
  if (!btn) return;
  let remaining = OTP_RESEND_COOLDOWN_SEC;
  btn.disabled = true;
  btn.textContent = `${baseLabel} (${remaining}s)`;
  const timer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(timer);
      btn.disabled = false;
      btn.textContent = baseLabel;
    } else {
      btn.textContent = `${baseLabel} (${remaining}s)`;
    }
  }, 1000);
}

function wireSupabaseSetupBanner(alertEl) {
  const banner = document.getElementById("supabase-setup-banner");
  const toggleBtn = document.getElementById("toggle-setup-btn");
  const panel = document.getElementById("supabase-setup-panel");
  const urlInput = document.getElementById("cfg-supabase-url");
  const keyInput = document.getElementById("cfg-supabase-key");
  const saveBtn = document.getElementById("save-setup-btn");

  const cfg = getSupabaseConfig();
  if (!banner) return;
  banner.style.display = cfg.configured ? "none" : "block";

  if (toggleBtn && panel) {
    toggleBtn.addEventListener("click", () => {
      const open = panel.style.display !== "none";
      panel.style.display = open ? "none" : "grid";
      if (urlInput && cfg.url) urlInput.value = cfg.url;
      if (keyInput && cfg.anonKey) keyInput.value = cfg.anonKey;
    });
  }

  if (saveBtn) {
    saveBtn.addEventListener("click", () => {
      const url = (urlInput?.value || "").trim().replace(/\/+$/, "");
      const anonKey = (keyInput?.value || "").trim();
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) || anonKey.length < 20) {
        showAlert(alertEl, "Please enter a valid https://<ref>.supabase.co URL and Anon Key.");
        return;
      }
      localStorage.setItem(SUPABASE_CFG_STORAGE_KEY, JSON.stringify({ SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey }));
      banner.style.display = "none";
      showAlert(alertEl, "Supabase connected in this browser! You can now send real Gmail OTPs.", "success");
    });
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
    wireSupabaseSetupBanner(alertEl);

    const params = new URLSearchParams(window.location.search);
    const reason = params.get("reason");
    if (reason === "auth_required") {
      showAlert(alertEl, "Please sign in with your Gmail account or choose Guest mode.");
    } else if (reason === "expired") {
      showAlert(alertEl, "Your session expired. Please sign in again.");
    } else if (reason === "idle") {
      showAlert(alertEl, "Signed out due to 30 minutes of inactivity.");
    } else if (reason === "invalid_session") {
      showAlert(alertEl, "Session verification failed. Please sign in again.");
    }

    try {
      await ensureStoredUsers();
    } catch (_) {
      // Ignore storage cleanup errors
    }

    const loginForm = document.getElementById("login-form");
    if (loginForm) {
      const emailInput = document.getElementById("login-email");
      const passwordInput = document.getElementById("login-password");
      const passwordGroup = document.getElementById("login-password-group");
      const otpSection = document.getElementById("login-otp-section");
      const otpInput = document.getElementById("login-otp-code");
      const verifyOtpBtn = document.getElementById("login-verify-otp-btn");
      const resendOtpBtn = document.getElementById("login-resend-otp-btn");
      const rememberInput = document.getElementById("remember-me");
      const guestBtn = document.getElementById("guest-btn");
      const submitBtn = document.getElementById("login-submit-btn");

      let loginMode = "password";
      let pendingOtpType = "email";
      const triggerLockoutWatch = syncLockoutUi(alertEl, submitBtn);

      document.querySelectorAll(".mode-btn").forEach((tab) => {
        tab.addEventListener("click", () => {
          loginMode = tab.getAttribute("data-mode") || "password";
          document.querySelectorAll(".mode-btn").forEach((t) => {
            const active = t === tab;
            t.classList.toggle("active", active);
            t.setAttribute("aria-selected", String(active));
          });
          if (passwordGroup) passwordGroup.style.display = loginMode === "password" ? "block" : "none";
          if (otpSection) otpSection.style.display = "none";
          if (submitBtn) submitBtn.textContent = loginMode === "password" ? "SIGN IN" : "SEND GMAIL OTP";
        });
      });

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

      const verifyLoginOtp = async () => {
        const email = emailInput.value.trim().toLowerCase();
        const code = (otpInput?.value || "").trim();
        if (!isAllowedGmail(email)) {
          showAlert(alertEl, "Please enter a valid @gmail.com address.");
          return;
        }
        if (!isValidOtpCode(code)) {
          showAlert(alertEl, "Please enter the 6-digit OTP code from your Gmail.");
          return;
        }

        const cfg = getSupabaseConfig();
        try {
          const data = await supabaseAuthRequest(cfg, "/verify", {
            email,
            token: code,
            type: pendingOtpType
          });
          clearLoginGuard();
          await saveSession(
            {
              provider: "supabase",
              accessToken: data.access_token,
              refreshToken: data.refresh_token,
              expiresInSec: data.expires_in,
              name: data.user?.user_metadata?.full_name || email.split("@")[0],
              email: data.user?.email || email,
              role: "Explorer",
              isGuest: false
            },
            Boolean(rememberInput && rememberInput.checked)
          );
          showAlert(alertEl, "Gmail verified! Launching AnimeDex...", "success");
          setTimeout(() => {
            window.location.href = "AD-Anime.html";
          }, 250);
        } catch (err) {
          const guardResult = recordFailedLoginAttempt();
          if (guardResult.lockedUntil) triggerLockoutWatch();
          else showAlert(alertEl, err.message || "Invalid or expired OTP code.");
        }
      };

      if (verifyOtpBtn) verifyOtpBtn.addEventListener("click", verifyLoginOtp);
      if (resendOtpBtn) {
        resendOtpBtn.addEventListener("click", async () => {
          const email = emailInput.value.trim().toLowerCase();
          if (!isAllowedGmail(email)) {
            showAlert(alertEl, "Enter a valid @gmail.com address first.");
            return;
          }
          try {
            const cfg = getSupabaseConfig();
            if (pendingOtpType === "signup") {
              await supabaseAuthRequest(cfg, "/resend", { type: "signup", email });
            } else {
              await supabaseAuthRequest(cfg, "/otp", { email, create_user: false });
            }
            startResendCooldown(resendOtpBtn, "Resend Code");
            showAlert(alertEl, `A new 6-digit OTP has been sent to ${email}.`, "success");
          } catch (err) {
            showAlert(alertEl, err.message || "Could not resend OTP.");
          }
        });
      }

      loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (getLockoutRemainingMs() > 0) {
          triggerLockoutWatch();
          return;
        }

        const email = emailInput.value.trim().toLowerCase();
        if (!isAllowedGmail(email)) {
          showAlert(alertEl, "Only valid @gmail.com addresses are allowed.");
          return;
        }

        const cfg = getSupabaseConfig();
        if (!cfg.configured) {
          showAlert(alertEl, "Supabase Auth is not configured yet. Click Setup above (or use Guest mode).");
          return;
        }

        if (loginMode === "otp") {
          if (submitBtn) submitBtn.disabled = true;
          try {
            await supabaseAuthRequest(cfg, "/otp", { email, create_user: false });
            pendingOtpType = "email";
            if (otpSection) otpSection.style.display = "block";
            startResendCooldown(resendOtpBtn, "Resend Code");
            showAlert(alertEl, `6-digit OTP sent to ${email}. Check your Gmail inbox.`, "success");
          } catch (err) {
            showAlert(alertEl, err.message || "Could not send Gmail OTP.");
          } finally {
            if (submitBtn) submitBtn.disabled = false;
          }
          return;
        }

        const password = passwordInput.value;
        if (!password) {
          showAlert(alertEl, "Please enter your password.");
          return;
        }

        if (submitBtn) submitBtn.disabled = true;
        try {
          const data = await supabaseAuthRequest(cfg, "/token?grant_type=password", {
            email,
            password
          });

          clearLoginGuard();
          await saveSession(
            {
              provider: "supabase",
              accessToken: data.access_token,
              refreshToken: data.refresh_token,
              expiresInSec: data.expires_in,
              name: data.user?.user_metadata?.full_name || email.split("@")[0],
              email: data.user?.email || email,
              role: "Explorer",
              isGuest: false
            },
            Boolean(rememberInput && rememberInput.checked)
          );
          showAlert(alertEl, `Welcome back! Redirecting...`, "success");
          setTimeout(() => {
            window.location.href = "AD-Anime.html";
          }, 250);
        } catch (err) {
          const msg = String(err.message || "");
          if (/email not confirmed/i.test(msg)) {
            pendingOtpType = "signup";
            if (otpSection) otpSection.style.display = "block";
            showAlert(alertEl, "Your Gmail is not verified yet. Enter your 6-digit OTP or click Resend Code.");
            if (submitBtn) submitBtn.disabled = false;
            return;
          }
          const guardResult = recordFailedLoginAttempt();
          if (guardResult.lockedUntil) {
            triggerLockoutWatch();
          } else {
            showAlert(
              alertEl,
              `${msg || "Invalid email or password"} (${guardResult.remainingAttempts} attempt${guardResult.remainingAttempts === 1 ? "" : "s"} remaining before 60s lockout).`
            );
            if (submitBtn) submitBtn.disabled = false;
          }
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
      const sendOtpBtn = document.getElementById("signup-send-otp-btn");
      const otpSection = document.getElementById("signup-otp-section");
      const otpTargetEmail = document.getElementById("otp-target-email");
      const otpCodeInput = document.getElementById("signup-otp-code");
      const verifyOtpBtn = document.getElementById("signup-verify-otp-btn");
      const resendOtpBtn = document.getElementById("signup-resend-otp-btn");

      let pendingSignup = null;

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
        if (!isAllowedGmail(email)) {
          showAlert(alertEl, "Signup requires a valid @gmail.com address.");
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

        const cfg = getSupabaseConfig();
        if (!cfg.configured) {
          showAlert(alertEl, "Supabase Auth is not configured yet. Click Setup above to connect your project.");
          return;
        }

        if (sendOtpBtn) sendOtpBtn.disabled = true;
        try {
          const data = await supabaseAuthRequest(cfg, "/signup", {
            email,
            password,
            data: { full_name: name }
          });

          pendingSignup = { name, email };

          if (data.access_token && data.user) {
            // Email confirmations disabled in Supabase settings
            await saveSession(
              {
                provider: "supabase",
                accessToken: data.access_token,
                refreshToken: data.refresh_token,
                expiresInSec: data.expires_in,
                name,
                email,
                role: "Explorer",
                isGuest: false
              },
              true
            );
            showAlert(alertEl, "Account created! Launching AnimeDex...", "success");
            setTimeout(() => {
              window.location.href = "AD-Anime.html";
            }, 300);
            return;
          }

          if (otpTargetEmail) otpTargetEmail.textContent = email;
          if (otpSection) otpSection.style.display = "block";
          startResendCooldown(resendOtpBtn, "Resend OTP");
          showAlert(alertEl, `6-digit verification OTP sent to ${email}. Enter it below to finish signup.`, "success");
        } catch (err) {
          const msg = String(err.message || "Could not send Gmail OTP.");
          if (/already registered/i.test(msg)) {
            pendingSignup = { name, email };
            if (otpTargetEmail) otpTargetEmail.textContent = email;
            if (otpSection) otpSection.style.display = "block";
            showAlert(alertEl, "This Gmail is already registered. Sign in, or click Resend OTP if unconfirmed.");
          } else {
            showAlert(alertEl, msg);
          }
        } finally {
          if (sendOtpBtn) sendOtpBtn.disabled = false;
        }
      });

      if (resendOtpBtn) {
        resendOtpBtn.addEventListener("click", async () => {
          const email = (pendingSignup?.email || emailInput.value || "").trim().toLowerCase();
          if (!isAllowedGmail(email)) {
            showAlert(alertEl, "Enter a valid @gmail.com address first.");
            return;
          }
          try {
            const cfg = getSupabaseConfig();
            await supabaseAuthRequest(cfg, "/resend", { type: "signup", email });
            startResendCooldown(resendOtpBtn, "Resend OTP");
            showAlert(alertEl, `New 6-digit OTP sent to ${email}.`, "success");
          } catch (err) {
            showAlert(alertEl, err.message || "Failed to resend OTP.");
          }
        });
      }

      if (verifyOtpBtn) {
        verifyOtpBtn.addEventListener("click", async () => {
          const email = (pendingSignup?.email || emailInput.value || "").trim().toLowerCase();
          const name = (pendingSignup?.name || nameInput.value || email.split("@")[0]).trim();
          const code = (otpCodeInput?.value || "").trim();

          if (!isAllowedGmail(email)) {
            showAlert(alertEl, "Valid @gmail.com address is required.");
            return;
          }
          if (!isValidOtpCode(code)) {
            showAlert(alertEl, "Please enter the 6-digit OTP code from your Gmail.");
            return;
          }

          const cfg = getSupabaseConfig();
          verifyOtpBtn.disabled = true;
          try {
            const data = await supabaseAuthRequest(cfg, "/verify", {
              email,
              token: code,
              type: "signup"
            });

            await saveSession(
              {
                provider: "supabase",
                accessToken: data.access_token,
                refreshToken: data.refresh_token,
                expiresInSec: data.expires_in,
                name: data.user?.user_metadata?.full_name || name,
                email: data.user?.email || email,
                role: "Explorer",
                isGuest: false
              },
              true
            );

            showAlert(alertEl, "Gmail verified! Launching AnimeDex...", "success");
            setTimeout(() => {
              window.location.href = "AD-Anime.html";
            }, 300);
          } catch (err) {
            showAlert(alertEl, err.message || "Invalid or expired OTP code.");
            verifyOtpBtn.disabled = false;
          }
        });
      }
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
    isAllowedGmail,
    isValidOtpCode,
    validateNewPassword,
    evaluatePasswordStrength,
    computeSessionIntegrity,
    createSignedSession,
    getLockoutRemainingMs,
    recordFailedLoginAttempt,
    clearLoginGuard,
    ensureStoredUsers,
    getSupabaseConfig,
    buildSupabaseHeaders
  };
}
