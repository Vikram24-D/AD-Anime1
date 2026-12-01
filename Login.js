const USERS_STORAGE_KEY = "animedex_users";
const SESSION_STORAGE_KEY = "animedex_session";

const DEFAULT_DEMO_USER = {
  name: "Admin",
  email: "admin@gmail.com",
  password: "123456",
  role: "Administrator"
};

function getStoredUsers() {
  try {
    const parsed = JSON.parse(localStorage.getItem(USERS_STORAGE_KEY) || "[]");
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch (_) {
    // Ignore malformed storage and reset cleanly below.
  }
  const initial = [DEFAULT_DEMO_USER];
  localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(initial));
  return initial;
}

function saveSession(user, remember = true) {
  const payload = JSON.stringify({
    name: user.name,
    email: user.email,
    role: user.role || "Member",
    isGuest: Boolean(user.isGuest),
    loggedInAt: Date.now()
  });

  if (remember) {
    localStorage.setItem(SESSION_STORAGE_KEY, payload);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } else {
    sessionStorage.setItem(SESSION_STORAGE_KEY, payload);
    localStorage.removeItem(SESSION_STORAGE_KEY);
  }
}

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

function evaluatePasswordStrength(password) {
  let score = 0;
  if (password.length >= 6) score += 1;
  if (password.length >= 10) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/[0-9]/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;

  if (!password) return { width: "0%", color: "transparent", text: "Minimum 6 characters" };
  if (score <= 2) return { width: "33%", color: "#f43f5e", text: "Weak password" };
  if (score <= 3) return { width: "66%", color: "#f59e0b", text: "Medium strength" };
  return { width: "100%", color: "#10b981", text: "Strong password" };
}

document.addEventListener("DOMContentLoaded", () => {
  wirePasswordToggles();
  const alertEl = document.getElementById("auth-alert");

  const loginForm = document.getElementById("login-form");
  if (loginForm) {
    const emailInput = document.getElementById("login-email");
    const passwordInput = document.getElementById("login-password");
    const rememberInput = document.getElementById("remember-me");
    const autofillBtn = document.getElementById("autofill-btn");
    const guestBtn = document.getElementById("guest-btn");

    if (autofillBtn) {
      autofillBtn.addEventListener("click", () => {
        emailInput.value = DEFAULT_DEMO_USER.email;
        passwordInput.value = DEFAULT_DEMO_USER.password;
        showAlert(alertEl, "Demo credentials filled. Click Sign In to continue.", "success");
      });
    }

    if (guestBtn) {
      guestBtn.addEventListener("click", () => {
        saveSession(
          {
            name: "Guest Explorer",
            email: "guest@animedex.local",
            role: "Guest",
            isGuest: true
          },
          true
        );
        window.location.href = "AD-Anime.html";
      });
    }

    loginForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;

      if (!email || !password) {
        showAlert(alertEl, "Please enter both your email and password.");
        return;
      }

      const users = getStoredUsers();
      const matched = users.find(
        (u) => u.email.toLowerCase() === email && u.password === password
      );

      if (!matched) {
        showAlert(alertEl, "Invalid email or password. Try demo Auto Fill or Guest Mode.");
        return;
      }

      saveSession(matched, Boolean(rememberInput && rememberInput.checked));
      showAlert(alertEl, `Welcome back, ${matched.name}! Redirecting...`, "success");
      setTimeout(() => {
        window.location.href = "AD-Anime.html";
      }, 300);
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
      });
    }

    signupForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;
      const confirm = confirmInput.value;

      if (name.length < 2) {
        showAlert(alertEl, "Please enter your display name (at least 2 characters).");
        return;
      }
      if (!email.includes("@")) {
        showAlert(alertEl, "Please enter a valid email address.");
        return;
      }
      if (password.length < 6) {
        showAlert(alertEl, "Password must be at least 6 characters long.");
        return;
      }
      if (password !== confirm) {
        showAlert(alertEl, "Passwords do not match.");
        return;
      }

      const users = getStoredUsers();
      if (users.some((u) => u.email.toLowerCase() === email)) {
        showAlert(alertEl, "An account with that email already exists. Please sign in.");
        return;
      }

      const newUser = { name, email, password, role: "Explorer" };
      users.push(newUser);
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
      saveSession(newUser, true);

      showAlert(alertEl, "Account created! Launching AnimeDex...", "success");
      setTimeout(() => {
        window.location.href = "AD-Anime.html";
      }, 350);
    });
  }
});
